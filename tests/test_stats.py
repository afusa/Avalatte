import sqlite3
from datetime import datetime, timedelta, timezone

from server.stats import RETENTION_DAYS, Stats


class Clock:
    def __init__(self, start):
        self.now = start

    def __call__(self):
        return self.now


def _clock(day="2026-11-01"):
    return Clock(datetime.fromisoformat(f"{day}T12:00:00+00:00"))


def _day(summary, iso):
    return next(d for d in summary["days"] if d["day"] == iso)


def test_counts_land_on_the_right_day_and_room():
    clock = _clock()
    stats = Stats(now=clock)
    stats.bump("captures_agent", "guild", "captures")
    stats.bump("captures_agent", "guild", "captures")
    stats.bump("captures_web", "guild", "manual")
    stats.bump("page_home")

    s = stats.summary(7)
    today = _day(s, "2026-11-01")
    assert today["captures_agent"] == 2 and today["captures_web"] == 1
    assert today["pages"]["home"] == 1
    assert today["rooms"] == 1
    room = s["rooms"][0]
    assert room["room"] == "guild" and room["captures"] == 2 and room["manual"] == 1


def test_a_player_counts_once_per_day_however_often_they_push():
    stats = Stats(now=_clock())
    for _ in range(5):
        stats.player("guild", "Alice", "0.2.0")
    stats.player("guild", "Bob", "0.2.0")
    stats.player("other", "Alice", "0.2.0")  # same person, second room

    s = stats.summary(1)
    assert s["days"][0]["players"] == 2  # distinct people overall
    rooms = {r["room"]: r for r in s["rooms"]}
    assert rooms["guild"]["peak_daily_players"] == 2
    assert rooms["other"]["peak_daily_players"] == 1


def test_player_names_are_never_stored(tmp_path):
    path = tmp_path / "stats.sqlite3"
    stats = Stats(str(path), now=_clock())
    stats.player("guild", "VerySecretName", "0.2.0")
    stats.close()
    assert b"VerySecretName" not in path.read_bytes()


def test_rollover_collapses_hashes_into_counts():
    clock = _clock("2026-11-01")
    stats = Stats(now=clock)
    stats.player("guild", "Alice", "0.2.0")
    stats.player("guild", "Bob", "unknown")

    clock.now += timedelta(days=1)
    s = stats.summary(2)

    assert _day(s, "2026-11-01")["players"] == 2
    # Yesterday's per-player hashes are gone — only counts remain.
    rows = stats._db.execute("SELECT COUNT(*) FROM day_players").fetchone()[0]
    assert rows == 0
    # Nobody pushed today, so versions fall back to the last day with data.
    assert s["versions"]["day"] == "2026-11-01"
    assert {v["version"]: v["players"] for v in s["versions"]["counts"]} == {"0.2.0": 1, "unknown": 1}


def test_rollover_survives_a_restart(tmp_path):
    path = str(tmp_path / "stats.sqlite3")
    clock = _clock("2026-11-01")
    stats = Stats(path, now=clock)
    stats.player("guild", "Alice", "0.2.0")
    stats.close()

    clock.now += timedelta(days=1)
    reopened = Stats(path, now=clock)
    assert _day(reopened.summary(2), "2026-11-01")["players"] == 1


def test_days_older_than_retention_are_pruned():
    clock = _clock("2026-01-01")
    stats = Stats(now=clock)
    stats.bump("page_home", "guild")
    clock.now += timedelta(days=RETENTION_DAYS + 1)
    stats.bump("page_home")
    days = {row[0] for row in stats._db.execute("SELECT day FROM daily")}
    assert "2026-01-01" not in days
    assert stats._db.execute("SELECT COUNT(*) FROM room_daily").fetchone()[0] == 0


def test_peak_viewers_keeps_the_maximum():
    stats = Stats(now=_clock())
    stats.viewers("guild", 3, 5)
    stats.viewers("guild", 1, 2)
    s = stats.summary(1)
    assert s["days"][0]["peak_viewers"] == 5
    assert s["rooms"][0]["peak_viewers"] == 3


def test_summary_has_one_entry_per_day_including_empty_ones():
    stats = Stats(now=_clock("2026-11-10"))
    s = stats.summary(7)
    assert [d["day"] for d in s["days"]] == [f"2026-11-{n:02d}" for n in range(4, 11)]
    assert all(d["players"] == 0 for d in s["days"])


def test_salt_is_kept_across_restarts(tmp_path):
    path = str(tmp_path / "stats.sqlite3")
    clock = _clock()
    a = Stats(path, now=clock)
    a.player("guild", "Alice", "0.2.0")
    a.close()
    b = Stats(path, now=clock)
    b.player("guild", "Alice", "0.2.0")  # same person after a restart
    assert b.summary(1)["days"][0]["players"] == 1
