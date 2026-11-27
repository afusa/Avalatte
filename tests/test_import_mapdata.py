from avalatte.zonedata import merge_mapdata as merge


def _mapdata_zone(name, markers, resources=None):
    return {
        "_id": "TNL-999",
        "name": name,
        "tier": 4,
        "type": "TUNNEL_ROYAL",
        "zoneInfo": {
            "markers": [{"name": m, "posX": 0.0, "posY": 0.0} for m in markers],
            "resources": resources or [],
        },
    }


def test_merges_chest_counts_by_name():
    zones = [{"name": "Coues-Exakrom", "type": "TUNNEL_ROYAL"}]
    mapdata = [
        _mapdata_zone(
            "Coues-Exakrom",
            ["Solo Chest", "Solo Chest", "Big Solo Chest", "Big Group Chest", "Group Dungeon"],
        )
    ]
    merged, stats = merge(zones, mapdata)
    assert merged[0]["chests"] == {"solo": 2, "solo_big": 1, "group_big": 1}
    assert merged[0]["dungeons"] == {"group": 1}
    assert stats["matched"] == 1


def test_matching_is_case_insensitive():
    zones = [{"name": "Coues-Exakrom", "type": "TUNNEL_ROYAL"}]
    merged, _ = merge(zones, [_mapdata_zone("coues-exakrom", ["Avalonian Chest"])])
    assert merged[0]["chests"] == {"avalonian": 1}


def test_zone_absent_from_mapdata_is_left_alone():
    zones = [{"name": "Somewhere Else", "type": "OPENPVP_BLACK_4", "tier": 6}]
    merged, stats = merge(zones, [_mapdata_zone("Coues-Exakrom", ["Solo Chest"])])
    assert "chests" not in merged[0]
    assert merged[0]["tier"] == 6      # untouched
    assert stats["not_in_mapdata"] == 1


def test_reimport_clears_stale_chests():
    zones = [{"name": "Coues-Exakrom", "type": "TUNNEL_ROYAL", "chests": {"solo": 9}}]
    merged, _ = merge(zones, [_mapdata_zone("Coues-Exakrom", [])])
    assert "chests" not in merged[0]


def test_resource_spots_come_from_markers_not_the_node_list():
    # mapdata's per-node resource list was found unreliable; resource spots
    # must be built from the map's resource markers (points of interest)
    # instead, ignoring the node list entirely.
    zones = [{"name": "Z", "type": "TUNNEL_ROYAL"}]
    mapdata = [
        _mapdata_zone(
            "Z",
            ["Ore", "Ore", "Wood"],
            [
                {"name": "ORE", "tier": 4, "count": 3},
                {"name": "FIBER", "tier": 4, "count": 999},  # not marked, must be ignored
            ],
        )
    ]
    merged, _ = merge(zones, mapdata)
    spots = {s["name"]: s for s in merged[0]["resource_spots"]}
    assert spots["Ore"]["count"] == 2   # two separate Ore markers
    assert spots["Wood"]["count"] == 1
    assert "Fiber" not in spots


def test_stone_marker_maps_to_the_rock_resource():
    zones = [{"name": "Z", "type": "TUNNEL_ROYAL"}]
    mapdata = [_mapdata_zone("Z", ["Stone"], [{"name": "ROCK", "tier": 5, "count": 12}])]
    merged, _ = merge(zones, mapdata)
    assert merged[0]["resource_spots"] == [{"name": "Rock", "count": 1}]


def test_spots_are_ordered_by_marker_count():
    zones = [{"name": "Z", "type": "TUNNEL_ROYAL"}]
    mapdata = [_mapdata_zone("Z", ["Wood", "Wood", "Hide", "Ore"])]
    merged, _ = merge(zones, mapdata)
    assert [s["name"] for s in merged[0]["resource_spots"]] == ["Wood", "Hide", "Ore"]


def test_road_template_gets_map_template_and_positioned_markers():
    zones = [{"name": "Coues-Exakrom", "type": "TUNNEL_ROYAL"}]
    mapdata = [_mapdata_zone("Coues-Exakrom", ["Solo Chest", "Ore"])]
    merged, _ = merge(zones, mapdata)
    assert merged[0]["map_template"] == "TNL-999"
    assert merged[0]["map_markers"] == [
        {"kind": "chest_solo", "x": 0.0, "y": 0.0},
        {"kind": "resource_ore", "x": 0.0, "y": 0.0},
    ]


def test_non_road_zone_gets_no_map_fields():
    zones = [{"name": "Thetford", "type": "PLAYERCITY_SAFEAREA_01"}]
    mapdata = [{
        "_id": "0000",
        "name": "Thetford",
        "zoneInfo": {"markers": [{"name": "Solo Chest", "posX": 1.0, "posY": 2.0}], "resources": []},
    }]
    merged, _ = merge(zones, mapdata)
    assert "map_template" not in merged[0]
    assert "map_markers" not in merged[0]


def test_resources_are_not_overwritten():
    # Resource data was verified identical between sources, so the merge must
    # only touch markers and leave everything else untouched.
    zones = [{"name": "Coues-Exakrom", "type": "TUNNEL_ROYAL",
              "resources": [{"name": "Ore", "tier": 4, "count": 3}]}]
    merged, _ = merge(zones, [_mapdata_zone("Coues-Exakrom", ["Solo Chest"])])
    assert merged[0]["resources"] == [{"name": "Ore", "tier": 4, "count": 3}]
