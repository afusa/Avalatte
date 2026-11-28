"""Avalatte sync server.

One shared connection map per "room" (e.g. one room per hideout/party).
Rooms aren't publicly readable: whoever opens a room first sets its
password, and everyone after has to know it to read or write that room's
data. Rooms live in memory and are temporary — a room and everything in it
(connections, presence, password) is dropped once its last live WebSocket
connection closes (after a short grace period so a page refresh doesn't wipe
it), or after an hour unused with nobody viewing it. The only thing ever
written to disk is an optional one-shot snapshot taken on shutdown so a
redeploy doesn't wipe live sessions (see AVALATTE_STATE_PATH below); it's
deleted as soon as the next start reads it back.

Run:  uvicorn server.main:app --host 0.0.0.0 --port 8420
(or:  avalatte serve --port 8420)

Environment:
  AVALATTE_ZONES_PATH               zone list (default data/zones.json)
  AVALATTE_STATIC_CONNECTIONS_PATH  Royal/Outlands graph (default data/static_connections.json)
  AVALATTE_ADMIN_TOKEN              enables POST /zones/reload for callers sending it as
                                    X-Avalatte-Admin-Token; unset = endpoint disabled
  AVALATTE_CLIENT_IP_HEADER         header carrying the real client IP when behind a proxy
                                    (e.g. CF-Connecting-IP for a Cloudflare Tunnel) — used
                                    only to rate-limit wrong-password attempts per client
  AVALATTE_STATE_PATH               file to snapshot rooms to on shutdown and resume from on
                                    the next start (e.g. /app/state/rooms.json on a volume);
                                    unset = rooms don't survive a restart
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import os
import re
import time
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated

from fastapi import FastAPI, Header, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import AwareDatetime, BaseModel, ConfigDict, StringConstraints

from .layout import full_layout, radial_layout
from .stats import PAGES, Stats

STATIC_DIR = Path(__file__).resolve().parent / "static"

# The zone list (name/type/tier/chests/resources) that fetch-zones/
# import-mapdata produce — served read-only for the web UI's search, zone
# detail panel, and Add Connection pickers. Not room-scoped: the same game
# data applies to every room on this server, and it's not secret, so it stays
# on disk (unlike room state below) and isn't password-gated.
ZONES_PATH = Path(os.environ.get("AVALATTE_ZONES_PATH", "data/zones.json"))

# The static Royal/Outlands connection graph (avalatte build-static-map) —
# id-keyed, not name-keyed like ZONES_PATH, because several distinct zones
# share a display name (e.g. "Smuggler's Den" appears dozens of times) and a
# name-keyed graph would silently merge them. Served read-only, same
# treatment as zones: not room-scoped, not secret.
STATIC_CONNECTIONS_PATH = Path(os.environ.get("AVALATTE_STATIC_CONNECTIONS_PATH", "data/static_connections.json"))
ROOM_RE = re.compile(r"^[A-Za-z0-9_-]{1,40}$")

# Shared secret for operator-only endpoints (POST /zones/reload). Empty means
# those endpoints are disabled outright rather than open to anyone.
ADMIN_TOKEN = os.environ.get("AVALATTE_ADMIN_TOKEN", "")

# Behind a reverse proxy/tunnel every request arrives from the proxy's own
# address, so per-client rate limiting needs the proxy's forwarded-IP header
# instead. Only set this when the server is reachable solely through that
# proxy — otherwise a client can put anything in the header.
CLIENT_IP_HEADER = os.environ.get("AVALATTE_CLIENT_IP_HEADER", "").strip().lower()

# How long a room is kept alive with zero open WebSockets before it's torn
# down — long enough to survive a page reload/reconnect, short enough that
# "temporary" actually means something.
ROOM_GRACE_SECONDS = 20

# A room nobody is viewing (no open WebSocket) is also dropped once it's gone
# this long without any successful access at all. The grace teardown above
# only arms when a viewer's socket closes, so without this a room that only
# ever received agent pushes — or a name someone claimed with a single REST
# call — would live (password and all) until the server restarted.
ROOM_IDLE_SECONDS = 60 * 60

PRESENCE_TTL_SECONDS = 20 * 60

# --- input limits ---
# Everything below is stored in memory and rebroadcast to every viewer, so
# none of it can be unbounded.
MAX_BODY_BYTES = 16 * 1024
MAX_ZONE_NAME = 80
MAX_PLAYER_NAME = 40
MAX_PASSWORD = 200
MAX_ROOMS = 2000
MAX_CONNECTIONS_PER_ROOM = 5000
MAX_PRESENCE_PER_ROOM = 500
# Roads portals live 12–24h; the agent already refuses anything past 26h as
# a misread, and the web UI's manual add caps at 24h59m. A little slack on
# top covers clock skew between the reporter and this server.
MAX_CONNECTION_LIFETIME = timedelta(hours=26, minutes=5)

# --- wrong-password rate limiting ---
# Room names are guessable (they're usually the guild's name), so without
# this a room password could be brute-forced as fast as the server answers.
# Generous enough that a guildmate's agent heartbeating with a stale password
# (see SyncClient's 403 handling) or a browser retrying can't lock its own
# owner out, while still capping a guesser at a few thousand tries a day.
AUTH_FAILURE_LIMIT = 20
AUTH_FAILURE_WINDOW_SECONDS = 5 * 60

# How long a freshly opened WebSocket has to send its auth message.
WS_AUTH_TIMEOUT_SECONDS = 10

# --- surviving a restart ---
# Where to snapshot rooms on shutdown so a redeploy doesn't wipe every
# group's map. Empty = disabled (rooms die with the process, as before).
# The snapshot is one-shot and short-lived on purpose — rooms are meant to be
# temporary: it's deleted as soon as it's read back, and ignored if it's
# older than SNAPSHOT_MAX_AGE_SECONDS (a server that was down that long has
# no live session worth resuming).
STATE_PATH = os.environ.get("AVALATTE_STATE_PATH", "")
SNAPSHOT_MAX_AGE_SECONDS = 30 * 60

_log = logging.getLogger("uvicorn.error")

# --- usage statistics (admin portal) ---
# Daily counts behind /admin — see server/stats.py for exactly what is and
# isn't recorded. With no path the stats live in memory (live view only).
STATS_PATH = os.environ.get("AVALATTE_STATS_PATH", "")
_stats = Stats(STATS_PATH)

# Header the agent sends with every push (see SyncClient). Older agents
# don't, and show up as "unknown" in the portal's version breakdown.
AGENT_VERSION_HEADER = "x-avalatte-agent-version"


def _is_agent(headers) -> bool:
    # Agents identify themselves; agents from before that header existed
    # send no User-Agent at all, which no browser does.
    return bool(headers.get(AGENT_VERSION_HEADER)) or not headers.get("user-agent")


@asynccontextmanager
async def _lifespan(_app):
    if STATE_PATH:
        restored = _restore_rooms(Path(STATE_PATH))
        if restored:
            _log.info("Restored %d room(s) from %s", restored, STATE_PATH)
    yield
    if STATE_PATH:
        async with _lock:
            saved = _save_rooms(Path(STATE_PATH))
        if saved:
            _log.info("Saved %d room(s) to %s", saved, STATE_PATH)


app = FastAPI(title="Avalatte sync server", lifespan=_lifespan)

_zones_cache: list[dict] | None = None
_static_connections_cache: dict | None = None

# room -> {(zone_a, zone_b) sorted key -> connection dict}. In-memory only —
# rooms are ephemeral, see module docstring.
_rooms: dict[str, dict[tuple[str, str], dict]] = {}
# room -> {player_name -> presence dict}.
_presence: dict[str, dict[str, dict]] = {}
# room -> sha256 hex digest of its password. Whoever's request first
# establishes a room (any room-scoped call, REST or WS) sets this; everyone
# after must match it. Never stored or transmitted in plaintext.
_room_passwords: dict[str, str] = {}
_sockets: dict[str, set[WebSocket]] = {}
# room -> pending "tear this room down" task, armed when its last socket
# disconnects and cancelled if a new one connects before it fires.
_cleanup_tasks: dict[str, asyncio.Task] = {}
# room -> monotonic time of its last successful access (REST or WS join).
_last_activity: dict[str, float] = {}
# client key -> monotonic times of its recent wrong-password attempts.
_auth_failures: dict[str, list[float]] = {}
_lock = asyncio.Lock()


# --- request models ---

ZoneName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_ZONE_NAME)]
PlayerName = Annotated[str, StringConstraints(strip_whitespace=True, max_length=MAX_PLAYER_NAME)]


class ConnectionIn(BaseModel):
    # Unknown fields are dropped rather than stored and rebroadcast verbatim.
    model_config = ConfigDict(extra="ignore")

    zone_a: ZoneName
    zone_b: ZoneName
    # Timezone required: a naive timestamp can't be compared with "now" and
    # used to surface as a 500.
    expires_at: AwareDatetime
    reported_by: PlayerName = ""


class PresenceIn(BaseModel):
    model_config = ConfigDict(extra="ignore")

    player_name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_PLAYER_NAME)]
    zone: ZoneName
    # When the reporter last actually saw this zone. Optional, and never
    # trusted beyond "now" — see post_presence.
    updated_at: AwareDatetime | None = None


# --- request body size cap ---


class _BodySizeLimit:
    """Rejects request bodies over `max_bytes` with 413 — by Content-Length
    up front, and by counting for chunked bodies that don't declare one."""

    def __init__(self, app, max_bytes: int):
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        for name, value in scope.get("headers", []):
            if name == b"content-length":
                try:
                    too_big = int(value) > self.max_bytes
                except ValueError:
                    too_big = True
                if too_big:
                    await PlainTextResponse("request body too large", status_code=413)(scope, receive, send)
                    return

        received = 0

        async def limited_receive():
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self.max_bytes:
                    raise HTTPException(status_code=413, detail="request body too large")
            return message

        await self.app(scope, limited_receive, send)


app.add_middleware(_BodySizeLimit, max_bytes=MAX_BODY_BYTES)


# --- rooms and auth ---


def _check_room(room: str) -> None:
    if not ROOM_RE.match(room):
        raise HTTPException(status_code=400, detail="bad room name")


def _norm_room(room: str) -> str:
    # Room names are case-insensitive — "Afusa" and "afusa" are the same
    # room — so every dict keyed by room name uses this normalized form.
    return room.lower()


def _hash_password(password: str) -> str:
    return hashlib.sha256(password.encode("utf-8")).hexdigest()


def _client_key(headers, client) -> str:
    if CLIENT_IP_HEADER:
        forwarded = headers.get(CLIENT_IP_HEADER, "")
        if forwarded:
            return forwarded.split(",")[0].strip()
    return client.host if client else "unknown"


def _recent_failures(key: str, now: float) -> list[float]:
    cutoff = now - AUTH_FAILURE_WINDOW_SECONDS
    recent = [t for t in _auth_failures.get(key, ()) if t > cutoff]
    if recent:
        _auth_failures[key] = recent
    else:
        _auth_failures.pop(key, None)
    return recent


# Outcomes of _authorize, mapped to HTTP statuses / WebSocket close codes.
AUTH_OK = "ok"
AUTH_MISSING = "missing"
AUTH_WRONG = "wrong"
AUTH_LIMITED = "limited"
AUTH_FULL = "full"
AUTH_BAD = "bad"

_AUTH_HTTP = {
    AUTH_MISSING: (422, "room password required"),
    AUTH_WRONG: (403, "wrong room password"),
    AUTH_LIMITED: (429, "too many wrong passwords — try again in a few minutes"),
    AUTH_FULL: (503, "server has too many open rooms — try again later"),
    AUTH_BAD: (422, "room password too long"),
}
_AUTH_WS_CLOSE = {
    AUTH_MISSING: 4003,
    AUTH_WRONG: 4003,
    AUTH_LIMITED: 4029,
    AUTH_FULL: 4013,
    AUTH_BAD: 4003,
}


def _authorize(room: str, password: str, client_key: str) -> str:
    """Checks `password` against the room's, claiming the room with it if
    nobody has yet, and records the access. Caller must hold `_lock`."""
    now = time.monotonic()
    _sweep_idle_rooms(now)
    if len(password) > MAX_PASSWORD:
        return AUTH_BAD
    if len(_recent_failures(client_key, now)) >= AUTH_FAILURE_LIMIT:
        return AUTH_LIMITED

    stored = _room_passwords.get(room)
    if stored is None:
        if not password:
            return AUTH_MISSING
        if len(_room_passwords) >= MAX_ROOMS:
            return AUTH_FULL
        _room_passwords[room] = _hash_password(password)
        _stats.bump("rooms_created", room)
    elif not hmac.compare_digest(_hash_password(password), stored):
        _auth_failures.setdefault(client_key, []).append(now)
        _stats.bump("auth_failures")
        return AUTH_WRONG
    _last_activity[room] = now
    return AUTH_OK


async def _check_room_access(room: str, password: str, request: Request) -> str:
    """Validates `password` against the room's stored password, setting it
    (creating the room) if this is the first anyone's touched it. Room
    creation happens implicitly on first access rather than through a
    separate endpoint, since both the agent (REST pushes) and the web UI
    (WS) need to be able to be "first". Returns the normalized room name —
    callers must use that (not the raw path param) for any further lookup."""
    _check_room(room)
    room = _norm_room(room)
    key = _client_key(request.headers, request.client)
    async with _lock:
        outcome = _authorize(room, password, key)
    if outcome != AUTH_OK:
        status, detail = _AUTH_HTTP[outcome]
        raise HTTPException(status_code=status, detail=detail)
    return room


def _drop_room(room: str) -> None:
    """Forgets everything about a room. Caller must hold `_lock`."""
    _rooms.pop(room, None)
    _presence.pop(room, None)
    _room_passwords.pop(room, None)
    _sockets.pop(room, None)
    _last_activity.pop(room, None)


def _sweep_idle_rooms(now: float | None = None) -> None:
    """Drops every room with no open WebSocket that hasn't been touched in
    ROOM_IDLE_SECONDS, and forgets stale wrong-password records. Run lazily
    on each room access rather than from a background task — an idle server
    has nothing to reclaim urgently, and a squatted name is always freed
    before anyone else's request can see it. Caller must hold `_lock`."""
    now = time.monotonic() if now is None else now
    cutoff = now - ROOM_IDLE_SECONDS
    for room in [r for r in _room_passwords if not _sockets.get(r)]:
        if _last_activity.get(room, 0.0) < cutoff:
            _drop_room(room)
    for key in list(_auth_failures):
        _recent_failures(key, now)


def _key(conn: dict) -> tuple[str, str]:
    a, b = conn["zone_a"], conn["zone_b"]
    return (a, b) if a.lower() <= b.lower() else (b, a)


def _expired(conn: dict) -> bool:
    return datetime.fromisoformat(conn["expires_at"]) <= datetime.now(timezone.utc)


def _presence_expired(p: dict) -> bool:
    age = datetime.now(timezone.utc) - datetime.fromisoformat(p["updated_at"])
    return age.total_seconds() > PRESENCE_TTL_SECONDS


def _room_conns(room: str) -> dict[tuple[str, str], dict]:
    return _rooms.setdefault(room, {})


def _load_zones() -> list[dict]:
    global _zones_cache
    if _zones_cache is None:
        _zones_cache = json.loads(ZONES_PATH.read_text(encoding="utf-8")) if ZONES_PATH.exists() else []
    return _zones_cache


def _load_static_connections() -> dict:
    global _static_connections_cache
    if _static_connections_cache is None:
        if STATIC_CONNECTIONS_PATH.exists():
            _static_connections_cache = json.loads(STATIC_CONNECTIONS_PATH.read_text(encoding="utf-8"))
        else:
            _static_connections_cache = {"nodes": {}, "anchors": []}
    return _static_connections_cache


def _room_neighbors(conns: dict[tuple[str, str], dict]):
    """Adjacency built from a room's live connections, as a `neighbors(zone)`
    callable plus the set of zones it covers — the same shape layout.py's
    radial_layout/full_layout expect from the client-side MapGraph today."""
    adjacency: dict[str, list[str]] = {}
    for c in conns.values():
        if _expired(c):
            continue
        a, b = c["zone_a"], c["zone_b"]
        adjacency.setdefault(a, []).append(b)
        adjacency.setdefault(b, []).append(a)
    return (lambda zone: adjacency.get(zone, [])), set(adjacency)


async def _broadcast(room: str, event: dict) -> None:
    # Snapshot the socket set before awaiting anything: a viewer joining or
    # leaving mid-broadcast mutates the live set, and iterating it across an
    # await would raise "Set changed size during iteration" — failing the
    # agent's push with a 500 even though the connection was already stored.
    sockets = list(_sockets.get(room, ()))
    if not sockets:
        return
    text = json.dumps(event)
    # Sent concurrently, so one slow viewer can't hold up everyone else's update.
    results = await asyncio.gather(*(ws.send_text(text) for ws in sockets), return_exceptions=True)
    live = _sockets.get(room)
    if live is None:
        return
    for ws, result in zip(sockets, results):
        if isinstance(result, BaseException):
            live.discard(ws)


def _cancel_room_cleanup(room: str) -> None:
    task = _cleanup_tasks.pop(room, None)
    if task is not None:
        task.cancel()


async def _teardown_room_after_grace(room: str) -> None:
    try:
        await asyncio.sleep(ROOM_GRACE_SECONDS)
    except asyncio.CancelledError:
        return
    async with _lock:
        # Only tear down if the room is still empty — a reconnect during the
        # grace window should have cancelled this task, but double-check
        # under the lock in case of a race with a fresh connection.
        if not _sockets.get(room):
            _drop_room(room)
        # Only clear our own entry — a newer teardown armed for the same room
        # after this one was cancelled must stay in place.
        if _cleanup_tasks.get(room) is asyncio.current_task():
            del _cleanup_tasks[room]


# --- restart snapshot ---


def _save_rooms(path: Path) -> int:
    """Writes every room (password hash, live connections, live presence) to
    `path`, returning how many were saved. Caller must hold `_lock`. With no
    rooms, any stale file is removed instead of writing an empty one."""
    rooms = {}
    for room, password_hash in _room_passwords.items():
        rooms[room] = {
            "password_hash": password_hash,
            "connections": [c for c in _rooms.get(room, {}).values() if not _expired(c)],
            "presence": [p for p in _presence.get(room, {}).values() if not _presence_expired(p)],
        }
    if not rooms:
        path.unlink(missing_ok=True)
        return 0

    snapshot = {"version": 1, "saved_at": datetime.now(timezone.utc).isoformat(), "rooms": rooms}
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    # Owner-only: it holds room password hashes. Written aside and moved into
    # place so a kill mid-write can't leave a truncated snapshot behind.
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(snapshot, f)
    os.replace(tmp, path)
    return len(rooms)


def _as_list(value) -> list:
    return value if isinstance(value, list) else []


def _restore_rooms(path: Path) -> int:
    """Loads a snapshot written by _save_rooms, then deletes it whatever
    happens — it's only ever good for the one restart it was made for.
    Everything is re-validated on the way in (the same models as live
    requests), so a hand-edited or corrupt file can't inject bad state.
    Returns how many rooms were restored."""
    try:
        raw = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return 0
    finally:
        path.unlink(missing_ok=True)
    try:
        snapshot = json.loads(raw)
        saved_at = datetime.fromisoformat(snapshot["saved_at"])
        rooms = snapshot["rooms"]
    except (ValueError, KeyError, TypeError):
        _log.warning("Ignoring unreadable room snapshot %s", path)
        return 0
    if saved_at.tzinfo is None or not isinstance(rooms, dict):
        return 0
    age = (datetime.now(timezone.utc) - saved_at).total_seconds()
    if age > SNAPSHOT_MAX_AGE_SECONDS or age < -60:
        _log.info("Ignoring room snapshot from %s (too old to resume)", snapshot["saved_at"])
        return 0

    now = time.monotonic()
    restored = 0
    for room, data in rooms.items():
        if restored >= MAX_ROOMS:
            break
        if not isinstance(room, str) or not ROOM_RE.match(room) or room != _norm_room(room):
            continue
        if not isinstance(data, dict):
            continue
        password_hash = data.get("password_hash")
        if not isinstance(password_hash, str) or not re.fullmatch(r"[0-9a-f]{64}", password_hash):
            continue

        conns: dict[tuple[str, str], dict] = {}
        for item in _as_list(data.get("connections"))[:MAX_CONNECTIONS_PER_ROOM]:
            try:
                c = ConnectionIn.model_validate(item)
            except ValueError:
                continue
            conn = {
                "zone_a": c.zone_a,
                "zone_b": c.zone_b,
                "expires_at": c.expires_at.astimezone(timezone.utc).isoformat(),
                "reported_by": c.reported_by,
            }
            if not _expired(conn):
                conns[_key(conn)] = conn

        players: dict[str, dict] = {}
        for item in _as_list(data.get("presence"))[:MAX_PRESENCE_PER_ROOM]:
            try:
                p = PresenceIn.model_validate(item)
            except ValueError:
                continue
            if p.updated_at is None:
                continue
            presence = {
                "player_name": p.player_name,
                "zone": p.zone,
                "updated_at": p.updated_at.astimezone(timezone.utc).isoformat(),
            }
            if not _presence_expired(presence):
                players[p.player_name] = presence

        _room_passwords[room] = password_hash
        _rooms[room] = conns
        _presence[room] = players
        # Counts as fresh activity: viewers and agents get the usual idle
        # window to reconnect before the room is swept.
        _last_activity[room] = now
        restored += 1
    return restored


# --- routes ---

RoomPassword = Annotated[str, Header(alias="X-Avalatte-Room-Password")]
ZoneQuery = Annotated[str, Query(max_length=MAX_ZONE_NAME)]


# The landing page (Home) is the default at "/", not the map — most visitors
# aren't mapping, they're browsing. The live map lives at its own path so it
# can be linked/bookmarked separately (the agent's "Open shared map" link
# points here too, see agent/Avalatte.Agent/wwwroot/app.js).
#
# Each public page load is counted for the admin portal — a bare per-day
# number per page; nothing about the visitor is recorded.
def _page(name: str, file: str):
    assert name in PAGES

    async def serve():
        _stats.bump(f"page_{name}")
        return FileResponse(STATIC_DIR / file)

    return serve


app.get("/")(_page("home", "home.html"))
app.get("/map")(_page("map", "map.html"))
app.get("/lookup.html")(_page("lookup", "lookup.html"))
app.get("/tutorial.html")(_page("tutorial", "tutorial.html"))


@app.get("/healthz")
async def healthz():
    """Liveness probe for the Docker HEALTHCHECK — cheap, unauthenticated,
    and says nothing about any room."""
    return {"ok": True}


@app.get("/zones")
async def get_zones():
    return {"zones": _load_zones()}


AdminToken = Annotated[str, Header(alias="X-Avalatte-Admin-Token")]


async def _check_admin(token: str, request: Request) -> None:
    """Operator-only endpoints: disabled (404) unless AVALATTE_ADMIN_TOKEN is
    set, then require that token. Wrong tokens count toward the same
    per-client limit as wrong room passwords."""
    if not ADMIN_TOKEN:
        raise HTTPException(status_code=404, detail="not enabled")
    key = _client_key(request.headers, request.client)
    async with _lock:
        now = time.monotonic()
        if len(_recent_failures(key, now)) >= AUTH_FAILURE_LIMIT:
            status, detail = _AUTH_HTTP[AUTH_LIMITED]
            raise HTTPException(status_code=status, detail=detail)
        if not hmac.compare_digest(token.encode("utf-8"), ADMIN_TOKEN.encode("utf-8")):
            _auth_failures.setdefault(key, []).append(now)
            _stats.bump("auth_failures")
            raise HTTPException(status_code=403, detail="bad admin token")


@app.post("/zones/reload")
async def reload_zones(request: Request, x_avalatte_admin_token: AdminToken = ""):
    """Re-reads ZONES_PATH (e.g. after mounting a refreshed zones.json)."""
    await _check_admin(x_avalatte_admin_token, request)
    global _zones_cache
    _zones_cache = None
    return {"ok": True, "count": len(_load_zones())}


@app.get("/static-connections")
async def get_static_connections():
    return _load_static_connections()


@app.get("/rooms/{room}/layout")
async def get_layout(
    room: str,
    request: Request,
    center: ZoneQuery = "",
    show_all: bool = False,
    x_avalatte_room_password: RoomPassword = "",
):
    """Node positions for the room's graph, computed server-side so the web
    frontend stays a pure renderer instead of re-implementing radial_layout/
    full_layout in JS. In `show_all`, zones with only live presence (no
    connections yet) are included too, so a guildmate on a totally
    disconnected chain still gets their own one-node island."""
    room = await _check_room_access(room, x_avalatte_room_password, request)
    async with _lock:
        neighbors, zones = _room_neighbors(_room_conns(room))
        if show_all:
            players = _presence.get(room, {})
            extra = {p["zone"] for p in players.values() if not _presence_expired(p)} - {""}
            positions = full_layout(zones | extra, neighbors, center=center)
        else:
            positions = radial_layout(center, neighbors)
    return {"positions": {zone: list(xy) for zone, xy in positions.items()}}


@app.get("/rooms/{room}/graph")
async def get_graph(room: str, request: Request, x_avalatte_room_password: RoomPassword = ""):
    room = await _check_room_access(room, x_avalatte_room_password, request)
    async with _lock:
        conns = _room_conns(room)
        for k in [k for k, c in conns.items() if _expired(c)]:
            del conns[k]
        players = _presence.setdefault(room, {})
        for name in [n for n, p in players.items() if _presence_expired(p)]:
            del players[name]
        return {"connections": list(conns.values()), "presence": list(players.values())}


@app.post("/rooms/{room}/connections")
async def post_connection(
    room: str, body: ConnectionIn, request: Request, x_avalatte_room_password: RoomPassword = ""
):
    room = await _check_room_access(room, x_avalatte_room_password, request)
    if body.zone_a.lower() == body.zone_b.lower():
        raise HTTPException(status_code=422, detail="a zone can't connect to itself")
    now = datetime.now(timezone.utc)
    if body.expires_at > now + MAX_CONNECTION_LIFETIME:
        raise HTTPException(status_code=422, detail="expires_at is further out than any portal lives")
    if body.expires_at <= now:
        return {"ok": True, "ignored": "expired"}

    conn = {
        "zone_a": body.zone_a,
        "zone_b": body.zone_b,
        "expires_at": body.expires_at.astimezone(timezone.utc).isoformat(),
        "reported_by": body.reported_by,
    }
    async with _lock:
        conns = _room_conns(room)
        key = _key(conn)
        if key not in conns and len(conns) >= MAX_CONNECTIONS_PER_ROOM:
            for k in [k for k, c in conns.items() if _expired(c)]:
                del conns[k]
            if len(conns) >= MAX_CONNECTIONS_PER_ROOM:
                raise HTTPException(status_code=429, detail="room has too many connections")
        conns[key] = conn
    if _is_agent(request.headers):
        _stats.bump("captures_agent", room, "captures")
        _stats.player(room, body.reported_by, request.headers.get(AGENT_VERSION_HEADER, ""))
    else:
        _stats.bump("captures_web", room, "manual")
    await _broadcast(room, {"type": "upsert", "connection": conn})
    return {"ok": True}


@app.delete("/rooms/{room}/connections")
async def delete_connection(
    room: str,
    zone_a: ZoneQuery,
    zone_b: ZoneQuery,
    request: Request,
    x_avalatte_room_password: RoomPassword = "",
):
    room = await _check_room_access(room, x_avalatte_room_password, request)
    key = _key({"zone_a": zone_a, "zone_b": zone_b})
    async with _lock:
        conns = _room_conns(room)
        removed = conns.pop(key, None) is not None
    if removed:
        _stats.bump("deletes", room, "deletes")
        await _broadcast(room, {"type": "remove", "zone_a": zone_a, "zone_b": zone_b})
    return {"ok": True, "removed": removed}


@app.post("/rooms/{room}/presence")
async def post_presence(
    room: str, body: PresenceIn, request: Request, x_avalatte_room_password: RoomPassword = ""
):
    room = await _check_room_access(room, x_avalatte_room_password, request)
    # Stamped by the server, not taken on trust: a reporter's own clock (or a
    # hand-crafted request) could otherwise put updated_at in the future and
    # keep a position "fresh" forever. An older time is honoured, since it
    # only makes the position look staler.
    now = datetime.now(timezone.utc)
    updated_at = min(body.updated_at.astimezone(timezone.utc), now) if body.updated_at else now
    presence = {"player_name": body.player_name, "zone": body.zone, "updated_at": updated_at.isoformat()}
    async with _lock:
        players = _presence.setdefault(room, {})
        if body.player_name not in players and len(players) >= MAX_PRESENCE_PER_ROOM:
            for name in [n for n, p in players.items() if _presence_expired(p)]:
                del players[name]
            if len(players) >= MAX_PRESENCE_PER_ROOM:
                raise HTTPException(status_code=429, detail="room has too many players")
        players[body.player_name] = presence
    # Presence only ever comes from agents (the web map never posts it).
    _stats.bump("presence", room, "presence")
    _stats.player(room, body.player_name, request.headers.get(AGENT_VERSION_HEADER, ""))
    await _broadcast(room, {"type": "presence", "presence": presence})
    return {"ok": True}


@app.websocket("/rooms/{room}/ws")
async def ws_endpoint(ws: WebSocket, room: str):
    """Live update feed for one room. The password is sent as the first
    message — {"type": "auth", "password": "..."} — rather than in the URL,
    where it would land in access logs (uvicorn's and any proxy's)."""
    if not ROOM_RE.match(room):
        await ws.close(code=4001)
        return
    room = _norm_room(room)
    key = _client_key(ws.headers, ws.client)
    await ws.accept()

    try:
        raw = await asyncio.wait_for(ws.receive_text(), timeout=WS_AUTH_TIMEOUT_SECONDS)
        message = json.loads(raw)
        password = message.get("password", "") if isinstance(message, dict) else ""
        if not isinstance(password, str):
            password = ""
    except WebSocketDisconnect:
        return
    except (asyncio.TimeoutError, ValueError):
        await ws.close(code=4003)
        return

    async with _lock:
        outcome = _authorize(room, password, key)
        if outcome == AUTH_OK:
            # Registered under the same lock as the password check, before
            # any await: otherwise a grace-period teardown could fire in the
            # gap, drop the room and its password, and leave this socket
            # attached to a room anyone could re-claim.
            _cancel_room_cleanup(room)
            _sockets.setdefault(room, set()).add(ws)
            _stats.viewers(room, len(_sockets[room]), sum(len(s) for s in _sockets.values()))
    if outcome != AUTH_OK:
        await ws.close(code=_AUTH_WS_CLOSE[outcome])
        return

    try:
        await ws.send_text(json.dumps({"type": "ready"}))
        while True:
            await ws.receive_text()  # clients don't send after auth; this just detects disconnect
    except WebSocketDisconnect:
        pass
    finally:
        async with _lock:
            socks = _sockets.get(room)
            if socks is not None:
                socks.discard(ws)
                if not socks:
                    _cancel_room_cleanup(room)
                    _cleanup_tasks[room] = asyncio.create_task(_teardown_room_after_grace(room))


# --- admin portal ---

# A position counts as "online now" for this long — the same 5 minutes after
# which the map itself shows a player as stale.
ONLINE_WINDOW_SECONDS = 5 * 60


@app.get("/admin")
async def admin_page():
    # The page itself holds no data (it asks for the token, then calls the
    # API below) — hidden entirely while the portal is disabled.
    if not ADMIN_TOKEN:
        raise HTTPException(status_code=404, detail="not enabled")
    return FileResponse(STATIC_DIR / "admin.html", headers={"Cache-Control": "no-store"})


@app.get("/admin/api/stats")
async def admin_stats(
    request: Request,
    days: Annotated[int, Query(ge=1, le=90)] = 30,
    x_avalatte_admin_token: AdminToken = "",
):
    """Usage overview for the admin portal: what's live right now (from room
    state), plus daily history and per-room activity (from server/stats.py).
    Room names are included; player names, zones and passwords never are."""
    await _check_admin(x_avalatte_admin_token, request)
    summary = _stats.summary(days)

    now = datetime.now(timezone.utc)
    async with _lock:
        live_rooms = {}
        for room in _room_passwords:
            players = _presence.get(room, {}).values()
            live_rooms[room] = {
                "viewers": len(_sockets.get(room, ())),
                "players_online": sum(
                    1
                    for p in players
                    if (now - datetime.fromisoformat(p["updated_at"])).total_seconds() <= ONLINE_WINDOW_SECONDS
                ),
                "live_connections": sum(1 for c in _rooms.get(room, {}).values() if not _expired(c)),
            }

    rooms = {r["room"]: r for r in summary["rooms"]}
    for room, live in live_rooms.items():
        rooms.setdefault(
            room,
            {"room": room, "captures": 0, "manual": 0, "deletes": 0, "presence": 0,
             "peak_daily_players": 0, "peak_viewers": 0, "active_days": 0, "last_seen": ""},
        )
    for room, r in rooms.items():
        r["live"] = live_rooms.get(room)

    return {
        "generated_at": now.isoformat(),
        "today": summary["today"],
        "history_kept": bool(STATS_PATH),
        "live": {
            "rooms": len(live_rooms),
            "viewers": sum(r["viewers"] for r in live_rooms.values()),
            "players_online": sum(r["players_online"] for r in live_rooms.values()),
            "live_connections": sum(r["live_connections"] for r in live_rooms.values()),
        },
        "days": summary["days"],
        # Open rooms first, then most recently active.
        "rooms": sorted(
            sorted(rooms.values(), key=lambda r: r["last_seen"], reverse=True),
            key=lambda r: r["live"] is None,
        ),
        "versions": summary["versions"],
    }


# Mounted last, deliberately: FastAPI/Starlette try explicit routes above
# first (including "/" and "/map" above) and only fall through to this for
# anything unmatched — so the static pages and the API can share the same
# origin without the mount shadowing /zones, /rooms, etc.
app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="static")
