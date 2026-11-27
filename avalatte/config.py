"""Config for the remaining maintenance CLI (fetch-zones/import-mapdata/
build-static-map/serve).

Capture/sync live entirely in the C# agent (agent/) now — this Config class
only exists for the zone-data build tooling, which still runs from Python.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, asdict
from pathlib import Path


def _app_root() -> Path:
    return Path(__file__).resolve().parent.parent


CONFIG_PATH = _app_root() / "avalatte.json"
DATA_DIR = _app_root() / "data"


@dataclass
class Config:
    zones_path: str = str(DATA_DIR / "zones.json")
    # Per-map chest markers, bundled at data/mapdata.json so chests work out
    # of the box — no `avalatte import-mapdata` needed. Re-applied after
    # every `fetch-zones`. Only override this to use a different export.
    mapdata_path: str = str(DATA_DIR / "mapdata.json")
    # Royal/Outlands zone connection graph, built by `avalatte build-static-map`.
    static_connections_path: str = str(DATA_DIR / "static_connections.json")

    @classmethod
    def load(cls, path: Path = CONFIG_PATH) -> "Config":
        if path.exists():
            raw = json.loads(path.read_text(encoding="utf-8"))
            known = {f for f in cls.__dataclass_fields__}
            return cls(**{k: v for k, v in raw.items() if k in known})
        return cls()

    def save(self, path: Path = CONFIG_PATH) -> None:
        path.write_text(json.dumps(asdict(self), indent=2), encoding="utf-8")
