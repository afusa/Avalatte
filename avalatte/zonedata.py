"""Building data/zones.json — the zone list the OCR matches against.

Two sources, in this order:

1. `fetch_zones()` downloads the community ao-bin-dumps world/cluster dump and
   extracts every zone's display name, type, tier, resource distribution and
   dungeon markers.
2. `import_mapdata()` merges per-map chest and resource markers from a local
   mapdata.json (the marker export AVAMap-style tools use). ao-bin-dumps does
   not carry chests at all, and mapdata's own per-node resource list proved
   unreliable, so both chests and resource_spots come from map markers
   (points of interest) instead. Tier and resource-list values were verified
   identical to the dump's for all 400 Roads maps, so the merge deliberately
   touches markers only.

This lives in the package (not scripts/) so the installed `avalatte` console
script can import it from any working directory.
"""

from __future__ import annotations

import json
import re
import sys
from collections import Counter
from pathlib import Path

CANDIDATE_URLS = [
    "https://raw.githubusercontent.com/ao-data/ao-bin-dumps/master/cluster/world.json",
    "https://raw.githubusercontent.com/ao-data/ao-bin-dumps/master/formatted/world.json",
    "https://raw.githubusercontent.com/broderickhyman/ao-bin-dumps/master/cluster/world.json",
]

# Marker name in mapdata.json -> our chest kind.
CHEST_MARKERS = {
    "Solo Chest": "solo",
    "Big Solo Chest": "solo_big",
    "Group Chest": "group",
    "Big Group Chest": "group_big",
    "Avalonian Chest": "avalonian",
    "Big Avalonian Chest": "avalonian_big",
}

DUNGEON_MARKERS = {
    "Solo Dungeon": "solo",
    "Group Dungeon": "group",
    "Avalonian Dungeon": "avalonian",
}

# Marker name in mapdata.json -> our resource kind. Each instance is a
# physically marked deposit (point of interest); mapdata's per-node resource
# list was found unreliable and isn't used for resource_spots. The marker
# name "Stone" refers to the ROCK resource.
RESOURCE_MARKERS = {
    "Ore": "Ore",
    "Wood": "Wood",
    "Fiber": "Fiber",
    "Hide": "Hide",
    "Stone": "Rock",
}

# --------------------------------------------------------------------------
# 1. ao-bin-dumps world.json
# --------------------------------------------------------------------------


def _as_list(x) -> list:
    if x is None:
        return []
    return x if isinstance(x, list) else [x]


def is_internal_name(name: str) -> bool:
    """True for editor/template identifiers rather than in-game display names.

    These ("0302", "HIDEOUT", "ISLAND-PLAYER-0001a_ISL_DL_T1_NON") never appear
    in the UI and would otherwise be OCR false-positive magnets.
    """
    if name.replace("-", "").isdigit():
        return True
    if "_" in name:
        return True
    if name.upper() == name and name.lower() != name:
        return True
    if re.match(r"^[A-Z]{2,}-", name):
        return True
    return False


def _entry(cluster: dict, keys: dict[str, str]) -> dict | None:
    name = cluster[keys["displayname"]]
    ztype = cluster[keys["type"]]
    if not (isinstance(name, str) and isinstance(ztype, str) and name.strip()):
        return None
    entry: dict = {"name": name.strip(), "type": ztype.strip()}

    # Map tier is encoded in the cluster template filename, e.g.
    # "TNL-001_RDS_RO_AUTO_T4_AVA_AVA.cluster.xml" -> tier 4.
    m = re.search(r"_T(\d)_", str(cluster.get("@file", "")))
    if m:
        entry["tier"] = int(m.group(1))

    dist = cluster.get("distribution")
    resources = []
    if isinstance(dist, dict):
        for r in _as_list(dist.get("resource")):
            try:
                resources.append(
                    {"name": str(r["@name"]).title(), "tier": int(r["@tier"]), "count": int(r["@count"])}
                )
            except (KeyError, TypeError, ValueError):
                continue
    if resources:
        entry["resources"] = resources

    markers = cluster.get("minimapmarkers")
    dungeons: Counter = Counter()
    if isinstance(markers, dict):
        for mk in _as_list(markers.get("marker")):
            mtype = str(mk.get("@type", ""))
            if mtype.startswith("dungeon_"):
                dungeons[mtype.removeprefix("dungeon_")] += 1
    if dungeons:
        entry["dungeons"] = dict(dungeons)
    return entry


def _walk(node, out: list[dict]) -> None:
    if isinstance(node, dict):
        keys = {k.lstrip("@").lower(): k for k in node}
        if "displayname" in keys and "type" in keys:
            entry = _entry(node, keys)
            if entry:
                out.append(entry)
        for v in node.values():
            _walk(v, out)
    elif isinstance(node, list):
        for v in node:
            _walk(v, out)


def build_from_world(raw, dest: Path) -> int:
    """Write zones.json from a parsed world.json structure."""
    found: list[dict] = []
    _walk(raw, found)

    zones: dict[str, dict] = {}
    for z in found:
        name = z["name"].strip()
        if not name or name.startswith("@") or is_internal_name(name):
            continue
        zones.setdefault(name.lower(), z)

    result = sorted(zones.values(), key=lambda z: z["name"].lower())
    roads = sum(1 for z in result if z["type"].upper().startswith("TUNNEL"))
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(result, indent=1), encoding="utf-8")
    print(f"Wrote {len(result)} zones ({roads} Roads zones) to {dest}")
    if roads == 0:
        print("WARNING: no TUNNEL-type zones found - the dump layout may have changed.", file=sys.stderr)
        return 1
    return 0


def fetch_zones(dest: Path) -> int:
    """Download the world dump and build zones.json from it."""
    import httpx

    raw = None
    for url in CANDIDATE_URLS:
        try:
            print(f"Trying {url} …")
            resp = httpx.get(url, timeout=30.0, follow_redirects=True)
            if resp.status_code == 200:
                raw = resp.json()
                print("  ok")
                break
            print(f"  {resp.status_code}")
        except Exception as exc:
            print(f"  failed: {exc}")
    if raw is None:
        print(
            "\nCould not download zone data. Download a world/cluster JSON dump from\n"
            "https://github.com/ao-data/ao-bin-dumps manually, then run:\n"
            "  avalatte fetch-zones --from-file <downloaded.json>",
            file=sys.stderr,
        )
        return 1
    return build_from_world(raw, dest)


# --------------------------------------------------------------------------
# 2. mapdata.json chest markers
# --------------------------------------------------------------------------


def merge_mapdata(zones: list[dict], mapdata: list[dict]) -> tuple[list[dict], Counter]:
    """Merge chest/dungeon/resource markers into `zones`, matching on name.

    Returns (zones, stats). Only marker-derived fields are written; tier and
    resource-list data from the world dump are left untouched.

    Resource spots come from the map's resource markers (points of interest
    the game itself flags), not mapdata's per-node resource list — that list
    was found to be unreliable, so a marker instance is the unit of truth: one
    marker is one physically marked deposit, and a zone can have several for
    the same resource.

    Roads templates (mapdata `_id` like "TNL-001") additionally get
    `map_template` (which background tile image to show) and `map_markers`
    (per-instance kind + position, for placing icons on that image) — other
    zone kinds don't have a template image, so those fields are left off.
    """
    by_name = {z["name"].lower(): z for z in mapdata}
    stats: Counter = Counter()
    unknown: Counter = Counter()

    for zone in zones:
        source = by_name.get(zone["name"].lower())
        if source is None:
            stats["not_in_mapdata"] += 1
            continue
        markers = (source.get("zoneInfo") or {}).get("markers") or []

        chests: Counter = Counter()
        dungeons: Counter = Counter()
        resource_spots: Counter = Counter()
        map_markers: list[dict] = []
        template_id = source.get("_id", "")
        is_road_template = bool(re.match(r"^TNL-\d+$", template_id))
        for marker in markers:
            name = marker.get("name", "")
            kind = None
            if name in CHEST_MARKERS:
                chests[CHEST_MARKERS[name]] += 1
                kind = f"chest_{CHEST_MARKERS[name]}"
            elif name in DUNGEON_MARKERS:
                dungeons[DUNGEON_MARKERS[name]] += 1
                kind = f"dungeon_{DUNGEON_MARKERS[name]}"
            elif name in RESOURCE_MARKERS:
                resource_spots[RESOURCE_MARKERS[name]] += 1
                kind = f"resource_{RESOURCE_MARKERS[name].lower()}"
            elif "Chest" in name or "Dungeon" in name:
                unknown[name] += 1
            if kind and is_road_template:
                map_markers.append({"kind": kind, "x": marker.get("posX", 0.0), "y": marker.get("posY", 0.0)})

        if is_road_template:
            zone["map_template"] = template_id
            zone["map_markers"] = map_markers
        else:
            zone.pop("map_template", None)
            zone.pop("map_markers", None)

        if resource_spots:
            zone["resource_spots"] = [
                {"name": name, "count": count} for name, count in resource_spots.most_common()
            ]
        else:
            zone.pop("resource_spots", None)

        if chests:
            zone["chests"] = dict(chests)
            stats["with_chests"] += 1
        else:
            # Re-importing must clear chests that are no longer in the source.
            zone.pop("chests", None)
        if dungeons:
            zone["dungeons"] = dict(dungeons)
        stats["matched"] += 1

    if unknown:
        print(f"NOTE: unrecognised chest/dungeon markers: {dict(unknown)}", file=sys.stderr)
    return zones, stats


def import_mapdata(mapdata_path: Path, zones_path: Path) -> int:
    if not mapdata_path.exists():
        print(f"mapdata file not found: {mapdata_path}", file=sys.stderr)
        return 1
    if not zones_path.exists():
        print(f"{zones_path} not found - run `avalatte fetch-zones` first.", file=sys.stderr)
        return 1

    zones = json.loads(zones_path.read_text(encoding="utf-8"))
    mapdata = json.loads(mapdata_path.read_text(encoding="utf-8"))
    zones, stats = merge_mapdata(zones, mapdata)
    zones_path.write_text(json.dumps(zones, indent=1), encoding="utf-8")

    totals: Counter = Counter()
    for z in zones:
        for kind, n in (z.get("chests") or {}).items():
            totals[kind] += n
    print(f"Matched {stats['matched']} zones ({stats['not_in_mapdata']} not in mapdata).")
    print(f"{stats['with_chests']} zones have chests. Totals: {dict(totals)}")
    print(f"Wrote {zones_path}")
    return 0
