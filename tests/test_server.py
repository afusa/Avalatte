import json
import os
from datetime import datetime, timedelta, timezone

os.environ.setdefault("AVALATTE_TOKEN", "test-token")

from fastapi.testclient import TestClient

import server.main as server_main
from server.main import TOKEN, app

client = TestClient(app)
HEADERS = {"X-Avalatte-Token": TOKEN}


def _conn(zone_a="A", zone_b="B", minutes=30):
    return {
        "zone_a": zone_a,
        "zone_b": zone_b,
        "expires_at": (datetime.now(timezone.utc) + timedelta(minutes=minutes)).isoformat(),
        "reported_by": "tester",
    }


def test_delete_removes_a_connection():
    room = "test-delete-room"
    client.post(f"/rooms/{room}/connections", json=_conn(), headers=HEADERS)
    assert len(client.get(f"/rooms/{room}/graph", headers=HEADERS).json()["connections"]) == 1

    resp = client.delete(
        f"/rooms/{room}/connections", params={"zone_a": "A", "zone_b": "B"}, headers=HEADERS
    )
    assert resp.status_code == 200 and resp.json()["removed"] is True
    assert client.get(f"/rooms/{room}/graph", headers=HEADERS).json()["connections"] == []


def test_delete_ignores_zone_order():
    # The room's storage key sorts case-insensitively, same as the client's
    # MapGraph — deleting with the pair reversed must still find it.
    room = "test-delete-room-order"
    client.post(f"/rooms/{room}/connections", json=_conn("Zeta", "Alpha"), headers=HEADERS)
    resp = client.delete(
        f"/rooms/{room}/connections", params={"zone_a": "Alpha", "zone_b": "Zeta"}, headers=HEADERS
    )
    assert resp.json()["removed"] is True


def test_delete_nonexistent_connection_reports_not_removed():
    room = "test-delete-room-missing"
    resp = client.delete(
        f"/rooms/{room}/connections", params={"zone_a": "X", "zone_b": "Y"}, headers=HEADERS
    )
    assert resp.status_code == 200 and resp.json()["removed"] is False


def test_delete_requires_a_valid_token():
    room = "test-delete-room-auth"
    resp = client.delete(
        f"/rooms/{room}/connections",
        params={"zone_a": "X", "zone_b": "Y"},
        headers={"X-Avalatte-Token": "wrong"},
    )
    assert resp.status_code == 401


def _presence(name="Alice", zone="Zonea", minutes_ago=0):
    return {
        "player_name": name,
        "zone": zone,
        "updated_at": (datetime.now(timezone.utc) - timedelta(minutes=minutes_ago)).isoformat(),
    }


def test_presence_appears_in_graph():
    room = "test-presence-room"
    payload = _presence()
    resp = client.post(f"/rooms/{room}/presence", json=payload, headers=HEADERS)
    assert resp.status_code == 200
    presence = client.get(f"/rooms/{room}/graph", headers=HEADERS).json()["presence"]
    assert presence == [payload]


def test_presence_requires_a_valid_token():
    room = "test-presence-room-auth"
    resp = client.post(
        f"/rooms/{room}/presence", json=_presence(), headers={"X-Avalatte-Token": "wrong"}
    )
    assert resp.status_code == 401


def test_presence_missing_field_is_rejected():
    room = "test-presence-room-bad"
    resp = client.post(
        f"/rooms/{room}/presence", json={"player_name": "Alice", "zone": "Zonea"}, headers=HEADERS
    )
    assert resp.status_code == 422


def test_presence_overwrites_same_player():
    room = "test-presence-room-overwrite"
    client.post(f"/rooms/{room}/presence", json=_presence(zone="Zonea"), headers=HEADERS)
    client.post(f"/rooms/{room}/presence", json=_presence(zone="Zoneb"), headers=HEADERS)
    presence = client.get(f"/rooms/{room}/graph", headers=HEADERS).json()["presence"]
    assert len(presence) == 1 and presence[0]["zone"] == "Zoneb"


def test_presence_expires_out_of_the_graph():
    room = "test-presence-room-expiry"
    client.post(f"/rooms/{room}/presence", json=_presence(minutes_ago=21), headers=HEADERS)
    presence = client.get(f"/rooms/{room}/graph", headers=HEADERS).json()["presence"]
    assert presence == []


def test_zones_endpoint_serves_the_zone_list(tmp_path, monkeypatch):
    zones_file = tmp_path / "zones.json"
    zones_file.write_text(json.dumps([{"name": "Zonea", "type": "TUNNEL_HIGH"}]), encoding="utf-8")
    monkeypatch.setattr(server_main, "ZONES_PATH", zones_file)
    monkeypatch.setattr(server_main, "_zones_cache", None)

    resp = client.get("/zones", headers=HEADERS)
    assert resp.status_code == 200
    assert resp.json()["zones"] == [{"name": "Zonea", "type": "TUNNEL_HIGH"}]


def test_zones_missing_file_returns_an_empty_list(tmp_path, monkeypatch):
    monkeypatch.setattr(server_main, "ZONES_PATH", tmp_path / "missing.json")
    monkeypatch.setattr(server_main, "_zones_cache", None)
    assert client.get("/zones", headers=HEADERS).json()["zones"] == []


def test_zones_requires_a_valid_token():
    resp = client.get("/zones", headers={"X-Avalatte-Token": "wrong"})
    assert resp.status_code == 401


def test_zones_reload_picks_up_a_changed_file(tmp_path, monkeypatch):
    zones_file = tmp_path / "zones.json"
    zones_file.write_text(json.dumps([{"name": "Zonea", "type": "TUNNEL_HIGH"}]), encoding="utf-8")
    monkeypatch.setattr(server_main, "ZONES_PATH", zones_file)
    monkeypatch.setattr(server_main, "_zones_cache", None)
    client.get("/zones", headers=HEADERS)  # warm the cache on the old content

    zones_file.write_text(
        json.dumps([{"name": "Zonea", "type": "TUNNEL_HIGH"}, {"name": "Zoneb", "type": "TUNNEL_HIGH"}]),
        encoding="utf-8",
    )
    resp = client.post("/zones/reload", headers=HEADERS)
    assert resp.json() == {"ok": True, "count": 2}
    assert len(client.get("/zones", headers=HEADERS).json()["zones"]) == 2


def test_list_rooms_includes_rooms_with_connections():
    room = "test-list-rooms-conn"
    client.post(f"/rooms/{room}/connections", json=_conn(), headers=HEADERS)
    assert room in client.get("/rooms", headers=HEADERS).json()["rooms"]


def test_list_rooms_includes_presence_only_rooms():
    room = "test-list-rooms-presence"
    client.post(f"/rooms/{room}/presence", json=_presence(), headers=HEADERS)
    assert room in client.get("/rooms", headers=HEADERS).json()["rooms"]


def test_list_rooms_requires_a_valid_token():
    resp = client.get("/rooms", headers={"X-Avalatte-Token": "wrong"})
    assert resp.status_code == 401


def test_layout_centers_on_the_requested_zone():
    room = "test-layout-room"
    client.post(f"/rooms/{room}/connections", json=_conn("A", "B"), headers=HEADERS)
    resp = client.get(f"/rooms/{room}/layout", params={"center": "A"}, headers=HEADERS)
    positions = resp.json()["positions"]
    assert positions["A"] == [0.0, 0.0]
    assert "B" in positions


def test_layout_show_all_includes_presence_only_islands():
    room = "test-layout-show-all-room"
    client.post(f"/rooms/{room}/connections", json=_conn("A", "B"), headers=HEADERS)
    client.post(f"/rooms/{room}/presence", json=_presence(name="Solo", zone="C"), headers=HEADERS)
    resp = client.get(
        f"/rooms/{room}/layout", params={"center": "A", "show_all": True}, headers=HEADERS
    )
    assert "C" in resp.json()["positions"]


def test_layout_without_show_all_ignores_unconnected_presence():
    room = "test-layout-no-show-all-room"
    client.post(f"/rooms/{room}/connections", json=_conn("A", "B"), headers=HEADERS)
    client.post(f"/rooms/{room}/presence", json=_presence(name="Solo", zone="C"), headers=HEADERS)
    resp = client.get(f"/rooms/{room}/layout", params={"center": "A"}, headers=HEADERS)
    assert "C" not in resp.json()["positions"]


def test_layout_requires_a_valid_token():
    resp = client.get("/rooms/test-layout-auth/layout", headers={"X-Avalatte-Token": "wrong"})
    assert resp.status_code == 401
