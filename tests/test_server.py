import json
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

import server.main as server_main
from server.main import app

client = TestClient(app)
ROOM_PASSWORD = "pw"
ROOM_HEADERS = {"X-Avalatte-Room-Password": ROOM_PASSWORD}


def _conn(zone_a="A", zone_b="B", minutes=30):
    return {
        "zone_a": zone_a,
        "zone_b": zone_b,
        "expires_at": (datetime.now(timezone.utc) + timedelta(minutes=minutes)).isoformat(),
        "reported_by": "tester",
    }


def test_delete_removes_a_connection():
    room = "test-delete-room"
    client.post(f"/rooms/{room}/connections", json=_conn(), headers=ROOM_HEADERS)
    assert len(client.get(f"/rooms/{room}/graph", headers=ROOM_HEADERS).json()["connections"]) == 1

    resp = client.delete(
        f"/rooms/{room}/connections", params={"zone_a": "A", "zone_b": "B"}, headers=ROOM_HEADERS
    )
    assert resp.status_code == 200 and resp.json()["removed"] is True
    assert client.get(f"/rooms/{room}/graph", headers=ROOM_HEADERS).json()["connections"] == []


def test_delete_ignores_zone_order():
    # The room's storage key sorts case-insensitively, same as the client's
    # MapGraph — deleting with the pair reversed must still find it.
    room = "test-delete-room-order"
    client.post(f"/rooms/{room}/connections", json=_conn("Zeta", "Alpha"), headers=ROOM_HEADERS)
    resp = client.delete(
        f"/rooms/{room}/connections", params={"zone_a": "Alpha", "zone_b": "Zeta"}, headers=ROOM_HEADERS
    )
    assert resp.json()["removed"] is True


def test_delete_nonexistent_connection_reports_not_removed():
    room = "test-delete-room-missing"
    resp = client.delete(
        f"/rooms/{room}/connections", params={"zone_a": "X", "zone_b": "Y"}, headers=ROOM_HEADERS
    )
    assert resp.status_code == 200 and resp.json()["removed"] is False


def _presence(name="Alice", zone="Zonea", minutes_ago=0):
    return {
        "player_name": name,
        "zone": zone,
        "updated_at": (datetime.now(timezone.utc) - timedelta(minutes=minutes_ago)).isoformat(),
    }


def test_presence_appears_in_graph():
    room = "test-presence-room"
    payload = _presence()
    resp = client.post(f"/rooms/{room}/presence", json=payload, headers=ROOM_HEADERS)
    assert resp.status_code == 200
    presence = client.get(f"/rooms/{room}/graph", headers=ROOM_HEADERS).json()["presence"]
    assert presence == [payload]


def test_presence_missing_field_is_rejected():
    room = "test-presence-room-bad"
    resp = client.post(
        f"/rooms/{room}/presence", json={"player_name": "Alice", "zone": "Zonea"}, headers=ROOM_HEADERS
    )
    assert resp.status_code == 422


def test_presence_overwrites_same_player():
    room = "test-presence-room-overwrite"
    client.post(f"/rooms/{room}/presence", json=_presence(zone="Zonea"), headers=ROOM_HEADERS)
    client.post(f"/rooms/{room}/presence", json=_presence(zone="Zoneb"), headers=ROOM_HEADERS)
    presence = client.get(f"/rooms/{room}/graph", headers=ROOM_HEADERS).json()["presence"]
    assert len(presence) == 1 and presence[0]["zone"] == "Zoneb"


def test_presence_expires_out_of_the_graph():
    room = "test-presence-room-expiry"
    client.post(f"/rooms/{room}/presence", json=_presence(minutes_ago=21), headers=ROOM_HEADERS)
    presence = client.get(f"/rooms/{room}/graph", headers=ROOM_HEADERS).json()["presence"]
    assert presence == []


def test_zones_endpoint_serves_the_zone_list(tmp_path, monkeypatch):
    zones_file = tmp_path / "zones.json"
    zones_file.write_text(json.dumps([{"name": "Zonea", "type": "TUNNEL_HIGH"}]), encoding="utf-8")
    monkeypatch.setattr(server_main, "ZONES_PATH", zones_file)
    monkeypatch.setattr(server_main, "_zones_cache", None)

    resp = client.get("/zones")
    assert resp.status_code == 200
    assert resp.json()["zones"] == [{"name": "Zonea", "type": "TUNNEL_HIGH"}]


def test_zones_missing_file_returns_an_empty_list(tmp_path, monkeypatch):
    monkeypatch.setattr(server_main, "ZONES_PATH", tmp_path / "missing.json")
    monkeypatch.setattr(server_main, "_zones_cache", None)
    assert client.get("/zones").json()["zones"] == []


def test_zones_reload_picks_up_a_changed_file(tmp_path, monkeypatch):
    zones_file = tmp_path / "zones.json"
    zones_file.write_text(json.dumps([{"name": "Zonea", "type": "TUNNEL_HIGH"}]), encoding="utf-8")
    monkeypatch.setattr(server_main, "ZONES_PATH", zones_file)
    monkeypatch.setattr(server_main, "_zones_cache", None)
    client.get("/zones")  # warm the cache on the old content

    zones_file.write_text(
        json.dumps([{"name": "Zonea", "type": "TUNNEL_HIGH"}, {"name": "Zoneb", "type": "TUNNEL_HIGH"}]),
        encoding="utf-8",
    )
    resp = client.post("/zones/reload")
    assert resp.json() == {"ok": True, "count": 2}
    assert len(client.get("/zones").json()["zones"]) == 2


def test_layout_centers_on_the_requested_zone():
    room = "test-layout-room"
    client.post(f"/rooms/{room}/connections", json=_conn("A", "B"), headers=ROOM_HEADERS)
    resp = client.get(f"/rooms/{room}/layout", params={"center": "A"}, headers=ROOM_HEADERS)
    positions = resp.json()["positions"]
    assert positions["A"] == [0.0, 0.0]
    assert "B" in positions


def test_layout_show_all_includes_presence_only_islands():
    room = "test-layout-show-all-room"
    client.post(f"/rooms/{room}/connections", json=_conn("A", "B"), headers=ROOM_HEADERS)
    client.post(f"/rooms/{room}/presence", json=_presence(name="Solo", zone="C"), headers=ROOM_HEADERS)
    resp = client.get(
        f"/rooms/{room}/layout", params={"center": "A", "show_all": True}, headers=ROOM_HEADERS
    )
    assert "C" in resp.json()["positions"]


def test_layout_without_show_all_ignores_unconnected_presence():
    room = "test-layout-no-show-all-room"
    client.post(f"/rooms/{room}/connections", json=_conn("A", "B"), headers=ROOM_HEADERS)
    client.post(f"/rooms/{room}/presence", json=_presence(name="Solo", zone="C"), headers=ROOM_HEADERS)
    resp = client.get(f"/rooms/{room}/layout", params={"center": "A"}, headers=ROOM_HEADERS)
    assert "C" not in resp.json()["positions"]


# --- room passwords ---


def test_first_access_creates_the_room_with_the_given_password():
    room = "test-room-pw-create"
    resp = client.get(f"/rooms/{room}/graph", headers=ROOM_HEADERS)
    assert resp.status_code == 200


def test_first_access_without_a_password_is_rejected():
    room = "test-room-pw-missing"
    resp = client.get(f"/rooms/{room}/graph")
    assert resp.status_code == 422


def test_wrong_password_is_rejected_once_a_room_exists():
    room = "test-room-pw-wrong"
    client.post(f"/rooms/{room}/connections", json=_conn(), headers=ROOM_HEADERS)
    resp = client.get(f"/rooms/{room}/graph", headers={"X-Avalatte-Room-Password": "nope"})
    assert resp.status_code == 403


def test_correct_password_still_works_after_room_exists():
    room = "test-room-pw-correct"
    client.post(f"/rooms/{room}/connections", json=_conn(), headers=ROOM_HEADERS)
    resp = client.get(f"/rooms/{room}/graph", headers=ROOM_HEADERS)
    assert resp.status_code == 200


def test_a_room_is_not_readable_with_the_wrong_password():
    # Each room only gives its data up to whoever knows that room's own
    # password — there's no server-wide secret that unlocks every room.
    room = "test-room-pw-isolated"
    client.post(f"/rooms/{room}/connections", json=_conn(), headers=ROOM_HEADERS)
    resp = client.get(f"/rooms/{room}/graph", headers={"X-Avalatte-Room-Password": "some-other-password"})
    assert resp.status_code == 403


def test_room_names_are_case_insensitive():
    # "Afusa" and "afusa" must resolve to the same room, both for storage
    # and for password checks.
    client.post("/rooms/Afusa/connections", json=_conn(), headers=ROOM_HEADERS)
    resp = client.get("/rooms/afusa/graph", headers=ROOM_HEADERS)
    assert resp.status_code == 200
    assert len(resp.json()["connections"]) == 1

    # A differently-cased request with the wrong password is still rejected.
    resp = client.get("/rooms/AFUSA/graph", headers={"X-Avalatte-Room-Password": "nope"})
    assert resp.status_code == 403


def test_rooms_endpoint_no_longer_exists():
    # Room names must not be publicly enumerable — the old /rooms listing
    # endpoint is gone.
    resp = client.get("/rooms")
    assert resp.status_code == 404


def _static_graph():
    return {
        "nodes": {
            "1": {"name": "Martlock", "type": "PLAYERCITY_SAFEAREA_01", "cat": "safe", "q": None, "tier": 1, "neighbors": ["2"]},
            "2": {"name": "Some Field", "type": "OPENPVP_YELLOW", "cat": "yellow", "q": None, "tier": 5, "neighbors": ["1"]},
        },
        "anchors": [{"id": "1", "name": "Martlock"}],
    }


def test_static_connections_endpoint_serves_the_graph(tmp_path, monkeypatch):
    path = tmp_path / "static_connections.json"
    path.write_text(json.dumps(_static_graph()), encoding="utf-8")
    monkeypatch.setattr(server_main, "STATIC_CONNECTIONS_PATH", path)
    monkeypatch.setattr(server_main, "_static_connections_cache", None)

    resp = client.get("/static-connections")
    assert resp.status_code == 200
    assert resp.json() == _static_graph()


def test_static_connections_missing_file_returns_empty_graph(tmp_path, monkeypatch):
    monkeypatch.setattr(server_main, "STATIC_CONNECTIONS_PATH", tmp_path / "missing.json")
    monkeypatch.setattr(server_main, "_static_connections_cache", None)
    assert client.get("/static-connections").json() == {"nodes": {}, "anchors": []}
