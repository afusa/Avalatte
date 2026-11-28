"""Fills a stats database with ~45 days of made-up activity, for working on
the admin portal locally without real traffic.

    python -m server.dev_seed_stats .dev/admin-stats.sqlite3

Then run the "avalatte-server-admin-dev" entry in .claude/launch.json and
open /admin with the token "dev-admin-token". Never point this at a real
server's stats file — it adds fake numbers to whatever is there.
"""

from __future__ import annotations

import random
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

from .stats import Stats

ROOMS = ["les-avaloniens", "night-crew", "blue-guild", "solo-runs", "afusa"]
VERSIONS = ["0.2.0", "0.1.1", "unknown"]


def main(path: str) -> None:
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    rng = random.Random(7)
    today = datetime.now(timezone.utc).replace(hour=12, minute=0, second=0, microsecond=0)
    clock = {"now": today - timedelta(days=45)}
    stats = Stats(path, now=lambda: clock["now"])

    for offset in range(45, -1, -1):
        clock["now"] = today - timedelta(days=offset)
        growth = 1 + (45 - offset) / 30  # usage picks up over the period
        weekend = clock["now"].weekday() >= 5
        for room in ROOMS:
            if rng.random() < 0.25:
                continue
            players = max(1, int(rng.randint(1, 6) * growth * (1.4 if weekend else 1)))
            for p in range(players):
                version = VERSIONS[0] if offset < 10 and rng.random() < 0.7 else rng.choice(VERSIONS)
                stats.player(room, f"{room}-player-{p}", version)
            for _ in range(int(players * rng.randint(2, 9))):
                stats.bump("captures_agent", room, "captures")
            for _ in range(rng.randint(0, 3)):
                stats.bump("captures_web", room, "manual")
            for _ in range(rng.randint(0, 2)):
                stats.bump("deletes", room, "deletes")
            stats.bump("presence", room, "presence", n=players * rng.randint(20, 90))
            stats.viewers(room, rng.randint(1, 4), rng.randint(2, 9))
        if rng.random() < 0.15:
            stats.bump("rooms_created", rng.choice(ROOMS))
        if rng.random() < 0.2:
            stats.bump("auth_failures", n=rng.randint(1, 4))
        for page, base in (("home", 40), ("lookup", 25), ("map", 30), ("tutorial", 8)):
            stats.bump(f"page_{page}", n=int(base * growth * rng.uniform(0.6, 1.4)))
    stats.close()
    print(f"Seeded {path}")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else ".dev/admin-stats.sqlite3")
