"""Command-line entry point for the zone-data maintenance tools.

  avalatte fetch-zones        - download the Albion zone list (ao-bin-dumps)
  avalatte import-mapdata X   - merge per-map chest markers from a mapdata.json
  avalatte build-static-map X - build the Royal/Outlands connection graph
  avalatte serve              - run the guild sync server

Capture/sync are handled entirely by the C# agent now (agent/) — this CLI is
just what maintains data/zones.json and runs the server.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from .config import Config, CONFIG_PATH


def cmd_fetch_zones(cfg: Config, args) -> int:
    import json

    from .zonedata import build_from_world, fetch_zones

    from_file = getattr(args, "from_file", None)
    if from_file:
        raw = json.loads(Path(from_file).read_text(encoding="utf-8"))
        rc = build_from_world(raw, Path(cfg.zones_path))
    else:
        rc = fetch_zones(Path(cfg.zones_path))

    if rc == 0 and cfg.mapdata_path:
        print(f"\nMerging chest data from {cfg.mapdata_path} …")
        return cmd_import_mapdata(cfg, argparse.Namespace(path=cfg.mapdata_path))
    return rc


def cmd_import_mapdata(cfg: Config, args) -> int:
    """Merge chest/dungeon markers from a mapdata.json into the zone list."""
    from .zonedata import import_mapdata

    raw = getattr(args, "path", None) or cfg.mapdata_path
    if not raw:
        sys.exit(
            "No mapdata.json given. Pass a path:\n"
            "  avalatte import-mapdata D:\\path\\to\\mapdata.json"
        )
    # Resolve against the project folder, not the current directory — the
    # stored path has to work no matter where the command is run from.
    path = Path(raw).expanduser()
    if not path.is_absolute():
        path = (CONFIG_PATH.parent / path).resolve()

    rc = import_mapdata(path, Path(cfg.zones_path))
    if rc == 0 and cfg.mapdata_path != str(path):
        # Remember it so `fetch-zones` re-applies chests automatically.
        cfg.mapdata_path = str(path)
        cfg.save()
        print(f"Saved mapdata_path to {CONFIG_PATH}")
    return rc


def cmd_build_static_map(cfg: Config, args) -> int:
    """Build data/static_connections.json from a saved worldmap page."""
    from .static_map import build_static_map

    path = Path(args.path).expanduser()
    if not path.is_absolute():
        path = (CONFIG_PATH.parent / path).resolve()
    if not path.exists():
        sys.exit(f"No such file: {path}")
    return build_static_map(path, Path(cfg.static_connections_path))


def cmd_serve(cfg: Config, args) -> int:
    import uvicorn

    uvicorn.run("server.main:app", host=args.host, port=args.port)
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="avalatte", description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("fetch-zones")
    p.add_argument("--from-file", help="build from an already-downloaded world.json")
    p = sub.add_parser("import-mapdata")
    p.add_argument("path", nargs="?", help="path to mapdata.json (remembered after first use)")
    p = sub.add_parser("build-static-map")
    p.add_argument("path", help="path to a saved worldmap .htm export")
    p = sub.add_parser("serve")
    p.add_argument("--host", default="0.0.0.0")
    p.add_argument("--port", type=int, default=8420)

    args = parser.parse_args(argv)
    cfg = Config.load()
    handler = {
        "fetch-zones": cmd_fetch_zones,
        "import-mapdata": cmd_import_mapdata,
        "build-static-map": cmd_build_static_map,
        "serve": cmd_serve,
    }[args.command]
    return handler(cfg, args)


if __name__ == "__main__":
    sys.exit(main())
