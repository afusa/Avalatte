"""Avalatte sync server.

One shared connection map per "room" (e.g. one room per guild). Clients
authenticate with a single shared token (AVALATTE_TOKEN env var). State is
kept in memory and mirrored to JSON files so restarts don't lose the map.

Run:  AVALATTE_TOKEN=secret uvicorn server.main:app --host 0.0.0.0 --port 8420
(or:  avalatte serve --token secret --port 8420)
"""

from __future__ import annotations

import asyncio
import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path

from fastapi import FastAPI, Header, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.staticfiles import StaticFiles

from .layout import full_layout, radial_layout

STATIC_DIR = Path(__file__).resolve().parent / "static"

DATA_DIR = Path(os.environ.get("AVALATTE_SERVER_DATA", "server_data"))
# The zone list (name/type/tier/chests/resources) that fetch-zones/
# import-mapdata produce — served read-only for the web UI's search, zone
# detail panel, and Add Connection pickers. Not room-scoped: the same game
# data applies to every room on this server.
ZONES_PATH = Path(os.environ.get("AVALATTE_ZONES_PATH", "data/zones.json"))
TOKEN = os.environ.get("AVALATTE_TOKEN", "")
ROOM_RE = re.compile(r"^[A-Za-z0-9_-]{1,40}$")

app = FastAPI(title="Avalatte sync server")

_zones_cache: list[dict] | None = None

# room -> {(zone_a, zone_b) sorted key -> connection dict}
_rooms: dict[str, dict[tuple[str, str], dict]] = {}
# room -> {player_name -> presence dict}. In-memory only, not mirrored to
# disk like _rooms is — this is live-session data, not history, and a short
# TTL (see _presence_expired) means a restart just means everyone reappears
# on their next capture.
_presence: dict[str, dict[str, dict]] = {}
PRESENCE_TTL_SECONDS = 20 * 60
_sockets: dict[str, set[WebSocket]] = {}
_lock = asyncio.Lock()


def _check_token(token: str) -> None:
    if not TOKEN or token != TOKEN:
        raise HTTPException(status_code=401, detail="bad token")


def _check_room(room: str) -> None:
    if not ROOM_RE.match(room):
        raise HTTPException(status_code=400, detail="bad room name")


def _key(conn: dict) -> tuple[str, str]:
    a, b = conn["zone_a"], conn["zone_b"]
    return (a, b) if a.lower() <= b.lower() else (b, a)


def _expired(conn: dict) -> bool:
    return datetime.fromisoformat(conn["expires_at"]) <= datetime.now(timezone.utc)


def _presence_expired(p: dict) -> bool:
    age = datetime.now(timezone.utc) - datetime.fromisoformat(p["updated_at"])
    return age.total_seconds() > PRESENCE_TTL_SECONDS


def _room_file(room: str) -> Path:
    return DATA_DIR / f"{room}.json"


def _load_room(room: str) -> dict[tuple[str, str], dict]:
    if room not in _rooms:
        _rooms[room] = {}
        f = _room_file(room)
        if f.exists():
            for conn in json.loads(f.read_text(encoding="utf-8")):
                if not _expired(conn):
                    _rooms[room][_key(conn)] = conn
    return _rooms[room]


def _save_room(room: str) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    live = [c for c in _rooms.get(room, {}).values() if not _expired(c)]
    _room_file(room).write_text(json.dumps(live, indent=2), encoding="utf-8")


def _load_zones() -> list[dict]:
    global _zones_cache
    if _zones_cache is None:
        _zones_cache = json.loads(ZONES_PATH.read_text(encoding="utf-8")) if ZONES_PATH.exists() else []
    return _zones_cache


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


@app.get("/zones")
async def get_zones(x_avalatte_token: str = Header(default="")):
    _check_token(x_avalatte_token)
    return {"zones": _load_zones()}


@app.post("/zones/reload")
async def reload_zones(x_avalatte_token: str = Header(default="")):
    _check_token(x_avalatte_token)
    global _zones_cache
    _zones_cache = None
    return {"ok": True, "count": len(_load_zones())}


@app.get("/rooms")
async def list_rooms(x_avalatte_token: str = Header(default="")):
    _check_token(x_avalatte_token)
    on_disk = {p.stem for p in DATA_DIR.glob("*.json")} if DATA_DIR.exists() else set()
    async with _lock:
        names = on_disk | set(_rooms) | set(_presence)
    return {"rooms": sorted(names)}


@app.get("/rooms/{room}/layout")
async def get_layout(
    room: str, center: str = "", show_all: bool = False, x_avalatte_token: str = Header(default="")
):
    """Node positions for the room's graph, computed server-side so the web
    frontend stays a pure renderer instead of re-implementing radial_layout/
    full_layout in JS. In `show_all`, zones with only live presence (no
    connections yet) are included too, so a guildmate on a totally
    disconnected chain still gets their own one-node island."""
    _check_token(x_avalatte_token)
    _check_room(room)
    async with _lock:
        neighbors, zones = _room_neighbors(_load_room(room))
        if show_all:
            players = _presence.get(room, {})
            extra = {p["zone"] for p in players.values() if not _presence_expired(p)} - {""}
            positions = full_layout(zones | extra, neighbors, center=center)
        else:
            positions = radial_layout(center, neighbors)
    return {"positions": {zone: list(xy) for zone, xy in positions.items()}}


@app.get("/rooms/{room}/graph")
async def get_graph(room: str, x_avalatte_token: str = Header(default="")):
    _check_token(x_avalatte_token)
    _check_room(room)
    async with _lock:
        conns = _load_room(room)
        for k in [k for k, c in conns.items() if _expired(c)]:
            del conns[k]
        players = _presence.setdefault(room, {})
        for name in [n for n, p in players.items() if _presence_expired(p)]:
            del players[name]
        return {"connections": list(conns.values()), "presence": list(players.values())}


@app.post("/rooms/{room}/connections")
async def post_connection(room: str, conn: dict, x_avalatte_token: str = Header(default="")):
    _check_token(x_avalatte_token)
    _check_room(room)
    for field in ("zone_a", "zone_b", "expires_at"):
        if field not in conn:
            raise HTTPException(status_code=422, detail=f"missing {field}")
    if _expired(conn):
        return {"ok": True, "ignored": "expired"}
    async with _lock:
        _load_room(room)[_key(conn)] = conn
        _save_room(room)
    await _broadcast(room, {"type": "upsert", "connection": conn})
    return {"ok": True}


@app.delete("/rooms/{room}/connections")
async def delete_connection(
    room: str, zone_a: str, zone_b: str, x_avalatte_token: str = Header(default="")
):
    _check_token(x_avalatte_token)
    _check_room(room)
    key = _key({"zone_a": zone_a, "zone_b": zone_b})
    async with _lock:
        conns = _load_room(room)
        removed = conns.pop(key, None) is not None
        if removed:
            _save_room(room)
    if removed:
        await _broadcast(room, {"type": "remove", "zone_a": zone_a, "zone_b": zone_b})
    return {"ok": True, "removed": removed}


@app.post("/rooms/{room}/presence")
async def post_presence(room: str, presence: dict, x_avalatte_token: str = Header(default="")):
    _check_token(x_avalatte_token)
    _check_room(room)
    for field in ("player_name", "zone", "updated_at"):
        if field not in presence:
            raise HTTPException(status_code=422, detail=f"missing {field}")
    async with _lock:
        _presence.setdefault(room, {})[presence["player_name"]] = presence
    await _broadcast(room, {"type": "presence", "presence": presence})
    return {"ok": True}


@app.websocket("/rooms/{room}/ws")
async def ws_endpoint(ws: WebSocket, room: str, token: str = ""):
    if not TOKEN or token != TOKEN or not ROOM_RE.match(room):
        await ws.close(code=4001)
        return
    await ws.accept()
    _sockets.setdefault(room, set()).add(ws)
    try:
        while True:
            await ws.receive_text()  # clients don't send; this just detects disconnect
    except WebSocketDisconnect:
        pass
    finally:
        _sockets[room].discard(ws)


# Mounted last, deliberately: FastAPI/Starlette try explicit routes above
# first and only fall through to this for anything unmatched, so the SPA and
# the API can share the same origin without the mount shadowing /zones,
# /rooms, etc. `html=True` serves static/index.html for `/`.
app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="static")
