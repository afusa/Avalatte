"""Avalatte sync server.

One shared connection map per "room" (e.g. one room per hideout/party).
Rooms aren't publicly readable: whoever opens a room first sets its
password, and everyone after has to know it to read or write that room's
data. Rooms are in-memory only and temporary — a room and everything in it
(connections, presence, password) is dropped once its last live WebSocket
connection closes (after a short grace period so a page refresh doesn't wipe
it), so there's nothing to prune on disk and nothing left to leak after
everyone's gone.

Run:  uvicorn server.main:app --host 0.0.0.0 --port 8420
(or:  avalatte serve --port 8420)
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path

from fastapi import FastAPI, Header, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .layout import full_layout, radial_layout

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

# How long a room is kept alive with zero open WebSockets before it's torn
# down — long enough to survive a page reload/reconnect, short enough that
# "temporary" actually means something.
ROOM_GRACE_SECONDS = 20

app = FastAPI(title="Avalatte sync server")

_zones_cache: list[dict] | None = None
_static_connections_cache: dict | None = None

# room -> {(zone_a, zone_b) sorted key -> connection dict}. In-memory only —
# rooms are ephemeral, see module docstring.
_rooms: dict[str, dict[tuple[str, str], dict]] = {}
# room -> {player_name -> presence dict}.
_presence: dict[str, dict[str, dict]] = {}
PRESENCE_TTL_SECONDS = 20 * 60
# room -> sha256 hex digest of its password. Whoever's request first
# establishes a room (any room-scoped call, REST or WS) sets this; everyone
# after must match it. Never stored or transmitted in plaintext.
_room_passwords: dict[str, str] = {}
_sockets: dict[str, set[WebSocket]] = {}
# room -> pending "tear this room down" task, armed when its last socket
# disconnects and cancelled if a new one connects before it fires.
_cleanup_tasks: dict[str, asyncio.Task] = {}
_lock = asyncio.Lock()


def _check_room(room: str) -> None:
    if not ROOM_RE.match(room):
        raise HTTPException(status_code=400, detail="bad room name")


def _norm_room(room: str) -> str:
    # Room names are case-insensitive — "Afusa" and "afusa" are the same
    # room — so every dict keyed by room name uses this normalized form.
    return room.lower()


def _hash_password(password: str) -> str:
    return hashlib.sha256(password.encode("utf-8")).hexdigest()


async def _check_room_access(room: str, password: str) -> str:
    """Validates `password` against the room's stored password, setting it
    (creating the room) if this is the first anyone's touched it. Room
    creation happens implicitly on first access rather than through a
    separate endpoint, since both the agent (REST pushes) and the web UI
    (WS) need to be able to be "first". Returns the normalized room name —
    callers must use that (not the raw path param) for any further lookup."""
    _check_room(room)
    room = _norm_room(room)
    async with _lock:
        stored = _room_passwords.get(room)
        if stored is None:
            if not password:
                raise HTTPException(status_code=422, detail="room password required")
            _room_passwords[room] = _hash_password(password)
        elif _hash_password(password) != stored:
            raise HTTPException(status_code=403, detail="wrong room password")
    return room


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
    dead = []
    for ws in _sockets.get(room, set()):
        try:
            await ws.send_text(json.dumps(event))
        except Exception:
            dead.append(ws)
    for ws in dead:
        _sockets[room].discard(ws)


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
            _rooms.pop(room, None)
            _presence.pop(room, None)
            _room_passwords.pop(room, None)
            _sockets.pop(room, None)
    _cleanup_tasks.pop(room, None)


# The landing page (Home) is the default at "/", not the map — most visitors
# aren't mapping, they're browsing. The live map lives at its own path so it
# can be linked/bookmarked separately (the agent's "Open shared map" link
# points here too, see agent/Avalatte.Agent/wwwroot/app.js).
@app.get("/")
async def home_page():
    return FileResponse(STATIC_DIR / "home.html")


@app.get("/map")
async def map_page():
    return FileResponse(STATIC_DIR / "map.html")


@app.get("/zones")
async def get_zones():
    return {"zones": _load_zones()}


@app.post("/zones/reload")
async def reload_zones():
    global _zones_cache
    _zones_cache = None
    return {"ok": True, "count": len(_load_zones())}


@app.get("/static-connections")
async def get_static_connections():
    return _load_static_connections()


@app.get("/rooms/{room}/layout")
async def get_layout(
    room: str,
    center: str = "",
    show_all: bool = False,
    x_avalatte_room_password: str = Header(default=""),
):
    """Node positions for the room's graph, computed server-side so the web
    frontend stays a pure renderer instead of re-implementing radial_layout/
    full_layout in JS. In `show_all`, zones with only live presence (no
    connections yet) are included too, so a guildmate on a totally
    disconnected chain still gets their own one-node island."""
    room = await _check_room_access(room, x_avalatte_room_password)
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
async def get_graph(room: str, x_avalatte_room_password: str = Header(default="")):
    room = await _check_room_access(room, x_avalatte_room_password)
    async with _lock:
        conns = _room_conns(room)
        for k in [k for k, c in conns.items() if _expired(c)]:
            del conns[k]
        players = _presence.setdefault(room, {})
        for name in [n for n, p in players.items() if _presence_expired(p)]:
            del players[name]
        return {"connections": list(conns.values()), "presence": list(players.values())}


@app.post("/rooms/{room}/connections")
async def post_connection(room: str, conn: dict, x_avalatte_room_password: str = Header(default="")):
    room = await _check_room_access(room, x_avalatte_room_password)
    for field in ("zone_a", "zone_b", "expires_at"):
        if field not in conn:
            raise HTTPException(status_code=422, detail=f"missing {field}")
    if _expired(conn):
        return {"ok": True, "ignored": "expired"}
    async with _lock:
        _room_conns(room)[_key(conn)] = conn
    await _broadcast(room, {"type": "upsert", "connection": conn})
    return {"ok": True}


@app.delete("/rooms/{room}/connections")
async def delete_connection(
    room: str, zone_a: str, zone_b: str, x_avalatte_room_password: str = Header(default="")
):
    room = await _check_room_access(room, x_avalatte_room_password)
    key = _key({"zone_a": zone_a, "zone_b": zone_b})
    async with _lock:
        conns = _room_conns(room)
        removed = conns.pop(key, None) is not None
    if removed:
        await _broadcast(room, {"type": "remove", "zone_a": zone_a, "zone_b": zone_b})
    return {"ok": True, "removed": removed}


@app.post("/rooms/{room}/presence")
async def post_presence(room: str, presence: dict, x_avalatte_room_password: str = Header(default="")):
    room = await _check_room_access(room, x_avalatte_room_password)
    for field in ("player_name", "zone", "updated_at"):
        if field not in presence:
            raise HTTPException(status_code=422, detail=f"missing {field}")
    async with _lock:
        _presence.setdefault(room, {})[presence["player_name"]] = presence
    await _broadcast(room, {"type": "presence", "presence": presence})
    return {"ok": True}


@app.websocket("/rooms/{room}/ws")
async def ws_endpoint(ws: WebSocket, room: str, password: str = ""):
    if not ROOM_RE.match(room):
        await ws.close(code=4001)
        return
    room = _norm_room(room)
    async with _lock:
        stored = _room_passwords.get(room)
        if stored is None:
            if not password:
                await ws.close(code=4003)
                return
            _room_passwords[room] = _hash_password(password)
        elif _hash_password(password) != stored:
            await ws.close(code=4003)
            return
    await ws.accept()
    _cancel_room_cleanup(room)
    _sockets.setdefault(room, set()).add(ws)
    try:
        while True:
            await ws.receive_text()  # clients don't send; this just detects disconnect
    except WebSocketDisconnect:
        pass
    finally:
        socks = _sockets.get(room)
        if socks is not None:
            socks.discard(ws)
            if not socks:
                _cleanup_tasks[room] = asyncio.create_task(_teardown_room_after_grace(room))


# Mounted last, deliberately: FastAPI/Starlette try explicit routes above
# first (including "/" and "/map" above) and only fall through to this for
# anything unmatched — so the static pages and the API can share the same
# origin without the mount shadowing /zones, /rooms, etc.
app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="static")
