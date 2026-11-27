"""Building data/static_connections.json — the Royal/Outlands zone graph the
Lookup "Nearby" panel and the live Map's static-context overlay walk.

Source: a saved copy of a community Albion Online world-map page (a Leaflet
map that embeds a `var config = {"nodes": [...]}` blob with every static
zone's exits, x/y position, and type). There's no stable API for this — to
refresh it, save a fresh copy of that page (Ctrl+S, "Webpage, Complete") and
run `avalatte build-static-map <saved.htm>` again.

Roads of Avalon aren't in this graph and never will be: a tunnel entrance's
far end is a different, randomly generated map every time, so a static dump
has nothing fixed to record there. Only avalatte's own captured room
connections know that — this graph only covers the fixed Royal/Outlands
world around it.

We only keep the "real" world: instanced content (arenas, expeditions,
dungeons, hideouts, the Conquerors' Halls...) is dropped, and so are Roads
tunnel-entrance/STARTAREA/PASSAGE_SAFEAREA markers, which this source
carries with zero exit data of their own — they'd just be disconnected dots.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

_DROP_TYPE = re.compile(
    r"^ARENA_|EXPEDITION|^DUNGEON_|^CORRUPTED_DUNGEON|^HARDCORE_EXPEDITION|"
    r"SHOWROOMISLAND|TUTORIAL|^DEBUG_|^HIDEOUT$|HALL_OF_FAME|"
    r"^TUNNEL_|^STARTAREA$|^PASSAGE_SAFEAREA$"
)

# The named hubs distances are measured against: the 5 royal capitals, plus
# Caerleon and Brecilien, which double as their own regional hubs.
_HUB_NAMES = {"Lymhurst", "Bridgewatch", "Martlock", "Fort Sterling", "Thetford", "Caerleon", "Brecilien"}
_ROYAL_CAPITAL_TYPES = {"PLAYERCITY_SAFEAREA_01", "PLAYERCITY_SAFEAREA_02"}
_OUTLANDS_HUB_TYPES = {"PLAYERCITY_BLACK_ROYAL", "PLAYERCITY_BLACK"}


def _extract_config(html: str) -> dict:
    """Pull the `var config = {...}` worldmap blob out of a saved map page."""
    html = html.lstrip("﻿")
    marker = "var config = "
    idx = html.find(marker)
    if idx < 0:
        raise ValueError("couldn't find 'var config = ' in this page — is it the right export?")
    tail = html[idx + len(marker) :]
    end = tail.index("</script>")
    return json.loads(tail[:end].rstrip().rstrip(";"))


def _category(ztype: str) -> str:
    if ztype == "PLAYERCITY_BLACK_PORTALCITY_NOFURNITURE":
        return "portal"
    if "BLACK" in ztype:
        return "black"
    if ztype in ("OPENPVP_RED", "PASSAGE_RED"):
        return "red"
    if ztype == "OPENPVP_YELLOW":
        return "yellow"
    return "safe"


def _tier(file: str) -> int | None:
    m = re.search(r"_T(\d)_", file or "")
    return int(m.group(1)) if m else None


def _black_quality(ztype: str) -> int | None:
    m = re.match(r"^OPENPVP_BLACK_(\d)$", ztype)
    return int(m.group(1)) if m else None


def build_static_connections(config: dict, dest: Path) -> int:
    """Write data/static_connections.json from a parsed worldmap `config`."""
    nodes = config.get("nodes", [])
    kept = [
        n
        for n in nodes
        if not _DROP_TYPE.search(n["_attr"]["type"]) and "test" not in n["_attr"]["displayname"].lower()
    ]
    kept_ids = {n["_attr"]["id"] for n in kept}

    graph: dict[str, dict] = {}
    for n in kept:
        attr = n["_attr"]
        neighbors: set[str] = set()
        for exit in n.get("exits") or []:
            e = exit["_attr"]
            if e.get("targettype") != "Cluster":
                continue
            target_id = e["targetid"].split("@")[-1]
            if target_id in kept_ids and target_id != attr["id"]:
                neighbors.add(target_id)
        graph[attr["id"]] = {
            "name": attr["displayname"],
            "type": attr["type"],
            "cat": _category(attr["type"]),
            "q": _black_quality(attr["type"]),
            "tier": _tier(attr.get("file", "")),
            "neighbors": neighbors,
        }

    # Exits are recorded one-directional in the source; roads are walkable
    # both ways in game, so make the graph undirected.
    for zid, z in graph.items():
        for nb in list(z["neighbors"]):
            graph[nb]["neighbors"].add(zid)

    for z in graph.values():
        z["neighbors"] = sorted(z["neighbors"])

    # A "<City> Portal" zone is the Outlands-side gateway of that royal
    # city — the same city for hop-distance purposes, not a separate place —
    # so its anchor carries the city's plain name as `city` for display,
    # distinct from `name` (the zone's own, e.g. "Lymhurst Portal").
    anchors = [
        {"id": zid, "name": z["name"], "city": z["name"].removesuffix(" Portal")}
        for zid, z in graph.items()
        if z["cat"] == "portal"
        or (z["name"] in _HUB_NAMES and z["type"] in _ROYAL_CAPITAL_TYPES)
        or (z["name"] in ("Caerleon", "Brecilien") and z["type"] in _OUTLANDS_HUB_TYPES)
    ]

    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps({"nodes": graph, "anchors": anchors}, indent=1), encoding="utf-8")
    total_edges = sum(len(z["neighbors"]) for z in graph.values()) // 2
    print(f"Wrote {len(graph)} zones, {total_edges} connections, {len(anchors)} hubs to {dest}")
    if not anchors:
        print("WARNING: no hub zones found — the source layout may have changed.")
        return 1
    return 0


def build_static_map(html_path: Path, dest: Path) -> int:
    html = html_path.read_text(encoding="utf-8", errors="ignore")
    config = _extract_config(html)
    return build_static_connections(config, dest)
