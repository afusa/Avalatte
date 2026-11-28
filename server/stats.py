"""Usage statistics behind the admin portal (/admin).

What's recorded, and what deliberately isn't:

- Daily counters: captures (split agent vs. manual web adds), deletions,
  presence updates, rooms created, wrong-password attempts, peak concurrent
  map viewers, and visits per public page (Home/Lookup/Map/Tutorial — a
  plain count; no cookies, no IP addresses).
- Per-room daily counters, keyed by room name: the operator can see which
  rooms are active and how busy they are.
- Distinct players per day (overall, per room, per agent version). Player
  names are never stored: only a salted hash, and only for the current UTC
  day so that a player pushing 50 times still counts once. When the day
  rolls over those hashes are collapsed into plain counts and deleted.
- No positions, zones, connections or passwords — those stay in the room
  state in main.py, which is temporary by design.

Daily rows older than RETENTION_DAYS are pruned. Storage is SQLite at
AVALATTE_STATS_PATH; with that unset it lives in memory (live view only, reset
by a restart).
"""

from __future__ import annotations

import hashlib
import secrets
import sqlite3
import threading
from datetime import date, datetime, timedelta, timezone
from typing import Callable

RETENTION_DAYS = 90

# Public pages counted as visits — the value is the metric suffix.
PAGES = ("home", "lookup", "map", "tutorial")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS daily (
    day TEXT NOT NULL, metric TEXT NOT NULL, value INTEGER NOT NULL,
    PRIMARY KEY (day, metric)
);
CREATE TABLE IF NOT EXISTS room_daily (
    day TEXT NOT NULL, room TEXT NOT NULL,
    captures INTEGER NOT NULL DEFAULT 0,
    manual INTEGER NOT NULL DEFAULT 0,
    deletes INTEGER NOT NULL DEFAULT 0,
    presence INTEGER NOT NULL DEFAULT 0,
    players INTEGER NOT NULL DEFAULT 0,
    peak_viewers INTEGER NOT NULL DEFAULT 0,
    last_seen TEXT NOT NULL,
    PRIMARY KEY (day, room)
);
CREATE TABLE IF NOT EXISTS version_daily (
    day TEXT NOT NULL, version TEXT NOT NULL, players INTEGER NOT NULL,
    PRIMARY KEY (day, version)
);
-- Current day only (see module docstring): salted name hashes, so repeat
-- pushes from one player count once. Collapsed into counts at rollover.
CREATE TABLE IF NOT EXISTS day_players (
    day TEXT NOT NULL, room TEXT NOT NULL, player_hash TEXT NOT NULL, version TEXT NOT NULL,
    PRIMARY KEY (day, room, player_hash)
);
"""

_ROOM_COUNTERS = {"captures", "manual", "deletes", "presence"}
MAX_VERSION_LENGTH = 32


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


class Stats:
    def __init__(self, path: str = "", now: Callable[[], datetime] = _utc_now):
        self._now = now
        self._lock = threading.Lock()
        self._db = sqlite3.connect(path or ":memory:", check_same_thread=False, isolation_level=None)
        if path:
            self._db.execute("PRAGMA journal_mode=WAL")
            self._db.execute("PRAGMA synchronous=NORMAL")
        self._db.executescript(_SCHEMA)
        row = self._db.execute("SELECT value FROM meta WHERE key = 'salt'").fetchone()
        if row is None:
            self._salt = secrets.token_hex(16)
            self._db.execute("INSERT INTO meta (key, value) VALUES ('salt', ?)", (self._salt,))
        else:
            self._salt = row[0]
        self._day = ""
        with self._lock:
            self._roll()

    # --- recording ---

    def bump(self, metric: str, room: str | None = None, room_counter: str | None = None, n: int = 1) -> None:
        """Adds `n` to today's global `metric`. With `room`, also marks that
        room active today and, with `room_counter` (one of captures/manual/
        deletes/presence), adds `n` to that room's own counter."""
        if room_counter is not None and room_counter not in _ROOM_COUNTERS:
            raise ValueError(f"unknown room counter {room_counter!r}")
        with self._lock:
            day = self._roll()
            self._db.execute(
                "INSERT INTO daily (day, metric, value) VALUES (?, ?, ?) "
                "ON CONFLICT (day, metric) DO UPDATE SET value = value + excluded.value",
                (day, metric, n),
            )
            if room is not None:
                self._touch_room(day, room, room_counter, n)

    def player(self, room: str, name: str, version: str) -> None:
        """Notes that `name` was active in `room` today on agent `version`."""
        if not name:
            return
        version = (version or "unknown")[:MAX_VERSION_LENGTH]
        player_hash = hashlib.sha256(f"{self._salt}\0{name}".encode("utf-8")).hexdigest()
        with self._lock:
            day = self._roll()
            self._db.execute(
                "INSERT INTO day_players (day, room, player_hash, version) VALUES (?, ?, ?, ?) "
                "ON CONFLICT (day, room, player_hash) DO UPDATE SET version = excluded.version",
                (day, room, player_hash, version),
            )
            self._touch_room(day, room, None, 0)

    def viewers(self, room: str, room_viewers: int, total_viewers: int) -> None:
        """Records current map-viewer counts, keeping today's peaks."""
        with self._lock:
            day = self._roll()
            self._db.execute(
                "INSERT INTO daily (day, metric, value) VALUES (?, 'peak_viewers', ?) "
                "ON CONFLICT (day, metric) DO UPDATE SET value = MAX(value, excluded.value)",
                (day, total_viewers),
            )
            self._touch_room(day, room, None, 0)
            self._db.execute(
                "UPDATE room_daily SET peak_viewers = MAX(peak_viewers, ?) WHERE day = ? AND room = ?",
                (room_viewers, day, room),
            )

    def _touch_room(self, day: str, room: str, column: str | None, n: int) -> None:
        stamp = self._now().isoformat()
        self._db.execute(
            "INSERT INTO room_daily (day, room, last_seen) VALUES (?, ?, ?) "
            "ON CONFLICT (day, room) DO UPDATE SET last_seen = excluded.last_seen",
            (day, room, stamp),
        )
        if column:
            self._db.execute(
                f"UPDATE room_daily SET {column} = {column} + ? WHERE day = ? AND room = ?",
                (n, day, room),
            )

    # --- day rollover ---

    def _roll(self) -> str:
        """Collapses any earlier day's player hashes into plain counts (then
        deletes them) and prunes expired days. Cheap no-op within a day.
        Caller must hold _lock."""
        today = self._now().date().isoformat()
        if today == self._day:
            return today
        old_days = [r[0] for r in self._db.execute("SELECT DISTINCT day FROM day_players WHERE day < ?", (today,))]
        for day in old_days:
            players = self._db.execute(
                "SELECT COUNT(DISTINCT player_hash) FROM day_players WHERE day = ?", (day,)
            ).fetchone()[0]
            self._db.execute(
                "INSERT INTO daily (day, metric, value) VALUES (?, 'players', ?) "
                "ON CONFLICT (day, metric) DO UPDATE SET value = excluded.value",
                (day, players),
            )
            for room, count in self._db.execute(
                "SELECT room, COUNT(*) FROM day_players WHERE day = ? GROUP BY room", (day,)
            ).fetchall():
                self._db.execute(
                    "UPDATE room_daily SET players = ? WHERE day = ? AND room = ?", (count, day, room)
                )
            for version, count in self._db.execute(
                "SELECT version, COUNT(DISTINCT player_hash) FROM day_players WHERE day = ? GROUP BY version",
                (day,),
            ).fetchall():
                self._db.execute(
                    "INSERT OR REPLACE INTO version_daily (day, version, players) VALUES (?, ?, ?)",
                    (day, version, count),
                )
        self._db.execute("DELETE FROM day_players WHERE day < ?", (today,))

        cutoff = (self._now().date() - timedelta(days=RETENTION_DAYS)).isoformat()
        for table in ("daily", "room_daily", "version_daily"):
            self._db.execute(f"DELETE FROM {table} WHERE day < ?", (cutoff,))
        self._day = today
        return today

    # --- reading ---

    def summary(self, days: int) -> dict:
        """Everything the admin page charts, for the last `days` UTC days
        (today included)."""
        days = max(1, min(days, RETENTION_DAYS))
        with self._lock:
            today = self._roll()
            start = (date.fromisoformat(today) - timedelta(days=days - 1)).isoformat()

            metrics: dict[str, dict[str, int]] = {}
            for day, metric, value in self._db.execute(
                "SELECT day, metric, value FROM daily WHERE day >= ?", (start,)
            ):
                metrics.setdefault(day, {})[metric] = value
            # Today's distinct players are still hashes, not a stored count yet.
            metrics.setdefault(today, {})["players"] = self._db.execute(
                "SELECT COUNT(DISTINCT player_hash) FROM day_players WHERE day = ?", (today,)
            ).fetchone()[0]
            rooms_per_day = dict(
                self._db.execute(
                    "SELECT day, COUNT(*) FROM room_daily WHERE day >= ? GROUP BY day", (start,)
                ).fetchall()
            )

            series = []
            for i in range(days):
                day = (date.fromisoformat(start) + timedelta(days=i)).isoformat()
                m = metrics.get(day, {})
                series.append(
                    {
                        "day": day,
                        "players": m.get("players", 0),
                        "rooms": rooms_per_day.get(day, 0),
                        "captures_agent": m.get("captures_agent", 0),
                        "captures_web": m.get("captures_web", 0),
                        "deletes": m.get("deletes", 0),
                        "presence": m.get("presence", 0),
                        "rooms_created": m.get("rooms_created", 0),
                        "auth_failures": m.get("auth_failures", 0),
                        "peak_viewers": m.get("peak_viewers", 0),
                        "pages": {page: m.get(f"page_{page}", 0) for page in PAGES},
                    }
                )

            # Per-room totals over the range. Distinct players across several
            # days can't be recovered from daily counts, so this is the busiest
            # single day's player count.
            today_room_players = dict(
                self._db.execute(
                    "SELECT room, COUNT(*) FROM day_players WHERE day = ? GROUP BY room", (today,)
                ).fetchall()
            )
            rooms = {}
            for room, day, captures, manual, deletes, presence, players, peak_viewers, last_seen in self._db.execute(
                "SELECT room, day, captures, manual, deletes, presence, players, peak_viewers, last_seen "
                "FROM room_daily WHERE day >= ?",
                (start,),
            ):
                if day == today:
                    players = today_room_players.get(room, 0)
                r = rooms.setdefault(
                    room,
                    {"room": room, "captures": 0, "manual": 0, "deletes": 0, "presence": 0,
                     "peak_daily_players": 0, "peak_viewers": 0, "active_days": 0, "last_seen": ""},
                )
                r["captures"] += captures
                r["manual"] += manual
                r["deletes"] += deletes
                r["presence"] += presence
                r["peak_daily_players"] = max(r["peak_daily_players"], players)
                r["peak_viewers"] = max(r["peak_viewers"], peak_viewers)
                r["active_days"] += 1
                r["last_seen"] = max(r["last_seen"], last_seen)

            # Version adoption: today's players by agent version, or the most
            # recent day that has any if nobody has pushed yet today.
            versions = self._db.execute(
                "SELECT version, COUNT(DISTINCT player_hash) FROM day_players WHERE day = ? GROUP BY version",
                (today,),
            ).fetchall()
            versions_day = today
            if not versions:
                row = self._db.execute("SELECT MAX(day) FROM version_daily").fetchone()
                if row and row[0]:
                    versions_day = row[0]
                    versions = self._db.execute(
                        "SELECT version, players FROM version_daily WHERE day = ?", (versions_day,)
                    ).fetchall()

        return {
            "today": today,
            "days": series,
            "rooms": sorted(rooms.values(), key=lambda r: r["last_seen"], reverse=True),
            "versions": {
                "day": versions_day,
                "counts": sorted(
                    ({"version": v, "players": n} for v, n in versions), key=lambda x: -x["players"]
                ),
            },
        }

    def close(self) -> None:
        with self._lock:
            self._db.close()
