import json

import pytest

from avalatte.static_map import _extract_config, build_static_connections


def _node(id_, displayname, ztype, exits=(), file=""):
    return {
        "_attr": {"id": id_, "displayname": displayname, "type": ztype, "file": file},
        "exits": [
            {"_attr": {"targettype": "Cluster", "targetid": f"guid@{target}"}} for target in exits
        ],
    }


def test_drops_instanced_and_roads_content(tmp_path):
    config = {
        "nodes": [
            _node("1", "Martlock", "PLAYERCITY_SAFEAREA_01", exits=["2"]),
            _node("2", "Some Field", "OPENPVP_YELLOW", exits=["1"]),
            _node("3", "A Dungeon", "DUNGEON_BLACK_2"),
            _node("4", "An Arena", "ARENA_STANDARD"),
            _node("5", "An Expedition", "T4_EXPEDITION_STANDARD"),
            _node("6", "A Tunnel Entrance", "TUNNEL_BLACK_LOW"),
            _node("7", "A Start Area", "STARTAREA"),
            _node("8", "VegAnimTest", "SAFEAREA"),
        ]
    }
    dest = tmp_path / "static_connections.json"
    rc = build_static_connections(config, dest)
    assert rc == 0
    data = json.loads(dest.read_text(encoding="utf-8"))
    assert set(data["nodes"]) == {"1", "2"}


def test_exits_become_undirected(tmp_path):
    # Source data records an exit one-directional; roads are walkable both
    # ways in game, so the built graph must be symmetric.
    config = {
        "nodes": [
            _node("1", "Martlock", "PLAYERCITY_SAFEAREA_01", exits=["2"]),
            _node("2", "Some Field", "OPENPVP_YELLOW"),  # no exit back to 1
        ]
    }
    dest = tmp_path / "static_connections.json"
    build_static_connections(config, dest)
    data = json.loads(dest.read_text(encoding="utf-8"))
    assert data["nodes"]["1"]["neighbors"] == ["2"]
    assert data["nodes"]["2"]["neighbors"] == ["1"]


def test_duplicate_names_keep_distinct_ids(tmp_path):
    # Several real zones share a display name (e.g. "Smuggler's Den") — they
    # must stay distinguishable by id rather than collapsing into one.
    config = {
        "nodes": [
            _node("1", "Martlock", "PLAYERCITY_SAFEAREA_01", exits=["2", "3"]),
            _node("2", "Smuggler's Den", "PLAYERCITY_BLACK_SMUGGLERSDEN"),
            _node("3", "Smuggler's Den", "PLAYERCITY_BLACK_SMUGGLERSDEN"),
        ]
    }
    dest = tmp_path / "static_connections.json"
    build_static_connections(config, dest)
    data = json.loads(dest.read_text(encoding="utf-8"))
    assert data["nodes"]["2"]["name"] == "Smuggler's Den"
    assert data["nodes"]["3"]["name"] == "Smuggler's Den"
    assert data["nodes"]["2"] is not data["nodes"]["3"]


def test_anchors_are_the_named_hubs(tmp_path):
    config = {
        "nodes": [
            _node("1", "Martlock", "PLAYERCITY_SAFEAREA_01"),
            _node("2", "Caerleon", "PLAYERCITY_BLACK_ROYAL"),
            _node("3", "Brecilien", "PLAYERCITY_BLACK"),
            _node("4", "Martlock Portal", "PLAYERCITY_BLACK_PORTALCITY_NOFURNITURE"),
            _node("5", "Some Field", "OPENPVP_YELLOW"),
        ]
    }
    dest = tmp_path / "static_connections.json"
    build_static_connections(config, dest)
    data = json.loads(dest.read_text(encoding="utf-8"))
    anchor_names = {a["name"] for a in data["anchors"]}
    assert anchor_names == {"Martlock", "Caerleon", "Brecilien", "Martlock Portal"}


def test_portal_anchor_city_is_the_plain_city_name(tmp_path):
    # "Martlock Portal" is the Outlands-side gateway of Martlock — the same
    # city for hop-distance display purposes, not a separate place.
    config = {
        "nodes": [
            _node("1", "Martlock", "PLAYERCITY_SAFEAREA_01"),
            _node("2", "Martlock Portal", "PLAYERCITY_BLACK_PORTALCITY_NOFURNITURE"),
        ]
    }
    dest = tmp_path / "static_connections.json"
    build_static_connections(config, dest)
    data = json.loads(dest.read_text(encoding="utf-8"))
    by_id = {a["id"]: a for a in data["anchors"]}
    assert by_id["1"]["city"] == "Martlock"
    assert by_id["2"]["name"] == "Martlock Portal"
    assert by_id["2"]["city"] == "Martlock"


def test_extract_config_pulls_the_embedded_json():
    payload = {"nodes": [], "mapBounds": [[0, 0], [1, 1]]}
    html = f"<html><body><script>var config = {json.dumps(payload)}</script></body></html>"
    assert _extract_config(html) == payload


def test_extract_config_missing_marker_raises():
    with pytest.raises(ValueError):
        _extract_config("<html><body>nothing here</body></html>")
