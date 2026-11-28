import asyncio
import json
import sys
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

import server.main as server_main
from server.main import app
from server.stats import Stats

client = TestClient(app)
ROOM_PASSWORD = "pw"
ROOM_HEADERS = {"X-Avalatte-Room-Password": ROOM_PASSWORD}


@pytest.fixture(autouse=True)
def _reset_auth_failures():
    # Every TestClient request comes from the same "client", so wrong-password
    # attempts from one test would otherwise count toward the next one's limit.
    server_main._auth_failures.clear()
    yield
    server_main._auth_failures.clear()


def _ws_join(room, password=ROOM_PASSWORD):
    """Opens the room's WebSocket and authenticates the way the web page does."""
    ws = client.websocket_connect(f"/rooms/{room}/ws")
    session = ws.__enter__()
    session.send_text(json.dumps({"type": "auth", "password": password}))
    return ws, session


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
        f"/rooms/{room}/presence",
        json={"player_name": "Alice", "updated_at": datetime.now(timezone.utc).isoformat()},
        headers=ROOM_HEADERS,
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
    monkeypatch.setattr(server_main, "ADMIN_TOKEN", "secret")
    client.get("/zones")  # warm the cache on the old content

    zones_file.write_text(
        json.dumps([{"name": "Zonea", "type": "TUNNEL_HIGH"}, {"name": "Zoneb", "type": "TUNNEL_HIGH"}]),
        encoding="utf-8",
    )
    resp = client.post("/zones/reload", headers={"X-Avalatte-Admin-Token": "secret"})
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


# --- room lifecycle ---


def test_idle_room_with_no_viewers_is_released():
    # A room only ever touched over REST (no viewer socket, so the grace
    # teardown never arms) must not keep its name and password forever.
    room = "test-room-idle-release"
    client.post(f"/rooms/{room}/connections", json=_conn(), headers=ROOM_HEADERS)
    server_main._last_activity[room] -= server_main.ROOM_IDLE_SECONDS + 1

    resp = client.get(f"/rooms/{room}/graph", headers={"X-Avalatte-Room-Password": "new-owner"})
    assert resp.status_code == 200
    assert resp.json()["connections"] == []


def test_recently_used_room_is_not_released():
    room = "test-room-idle-keep"
    client.post(f"/rooms/{room}/connections", json=_conn(), headers=ROOM_HEADERS)
    resp = client.get(f"/rooms/{room}/graph", headers={"X-Avalatte-Room-Password": "new-owner"})
    assert resp.status_code == 403


def test_room_with_a_viewer_is_never_released_as_idle():
    room = "test-room-idle-viewer"
    ws, session = _ws_join(room)
    try:
        assert json.loads(session.receive_text())["type"] == "ready"
        server_main._last_activity[room] -= server_main.ROOM_IDLE_SECONDS + 1
        resp = client.get(f"/rooms/{room}/graph", headers={"X-Avalatte-Room-Password": "new-owner"})
        assert resp.status_code == 403
    finally:
        ws.__exit__(None, None, None)


def test_websocket_wrong_password_is_refused():
    room = "test-room-ws-wrong"
    client.get(f"/rooms/{room}/graph", headers=ROOM_HEADERS)
    with client.websocket_connect(f"/rooms/{room}/ws") as ws:
        ws.send_text(json.dumps({"type": "auth", "password": "nope"}))
        with pytest.raises(WebSocketDisconnect) as exc:
            ws.receive_text()
    assert exc.value.code == 4003


def test_websocket_receives_broadcast_upserts():
    room = "test-room-ws-broadcast"
    ws, session = _ws_join(room)
    try:
        assert json.loads(session.receive_text())["type"] == "ready"
        client.post(f"/rooms/{room}/connections", json=_conn("A", "B"), headers=ROOM_HEADERS)
        event = json.loads(session.receive_text())
    finally:
        ws.__exit__(None, None, None)
    assert event["type"] == "upsert" and event["connection"]["zone_a"] == "A"


class _FakeSocket:
    def __init__(self, on_send=None, fail=False):
        self.sent = []
        self._on_send = on_send
        self._fail = fail

    async def send_text(self, text):
        await asyncio.sleep(0)  # yield, like a real network send
        if self._on_send:
            self._on_send()
        if self._fail:
            raise RuntimeError("socket gone")
        self.sent.append(text)


def test_broadcast_survives_sockets_joining_mid_send():
    # A viewer joining while a broadcast is awaiting sends used to raise
    # "Set changed size during iteration" and fail the agent's push.
    room = "test-room-broadcast-mutation"
    late = _FakeSocket()
    first = _FakeSocket(on_send=lambda: server_main._sockets[room].add(late))
    dead = _FakeSocket(fail=True)
    server_main._sockets[room] = {first, dead}
    try:
        asyncio.run(server_main._broadcast(room, {"type": "ping"}))
        assert first.sent == ['{"type": "ping"}']
        assert dead not in server_main._sockets[room]
        assert late in server_main._sockets[room]  # joined mid-send, kept
    finally:
        server_main._sockets.pop(room, None)


def test_websocket_password_is_not_taken_from_the_url():
    # A ?password= query (which would land in access logs) is ignored: the
    # socket still has to authenticate with its first message.
    room = "test-room-ws-query-ignored"
    client.get(f"/rooms/{room}/graph", headers=ROOM_HEADERS)
    with client.websocket_connect(f"/rooms/{room}/ws?password={ROOM_PASSWORD}") as ws:
        ws.send_text(json.dumps({"type": "auth", "password": ""}))
        with pytest.raises(WebSocketDisconnect) as exc:
            ws.receive_text()
    assert exc.value.code == 4003


def test_websocket_without_an_auth_message_times_out(monkeypatch):
    monkeypatch.setattr(server_main, "WS_AUTH_TIMEOUT_SECONDS", 0.05)
    with client.websocket_connect("/rooms/test-room-ws-timeout/ws") as ws:
        with pytest.raises(WebSocketDisconnect) as exc:
            ws.receive_text()
    assert exc.value.code == 4003


# --- input validation ---


def test_connection_with_a_naive_timestamp_is_rejected_not_a_500():
    conn = _conn()
    conn["expires_at"] = datetime.now().replace(tzinfo=None).isoformat()
    resp = client.post("/rooms/test-valid-naive/connections", json=conn, headers=ROOM_HEADERS)
    assert resp.status_code == 422


def test_connection_with_a_garbage_timestamp_is_rejected():
    conn = _conn()
    conn["expires_at"] = "soon"
    resp = client.post("/rooms/test-valid-garbage/connections", json=conn, headers=ROOM_HEADERS)
    assert resp.status_code == 422


def test_connection_lasting_longer_than_any_portal_is_rejected():
    resp = client.post(
        "/rooms/test-valid-too-long/connections", json=_conn(minutes=27 * 60), headers=ROOM_HEADERS
    )
    assert resp.status_code == 422


def test_connection_from_a_zone_to_itself_is_rejected():
    resp = client.post("/rooms/test-valid-self/connections", json=_conn("A", "a"), headers=ROOM_HEADERS)
    assert resp.status_code == 422


def test_overlong_zone_name_is_rejected():
    resp = client.post(
        "/rooms/test-valid-long-name/connections", json=_conn("A" * 200, "B"), headers=ROOM_HEADERS
    )
    assert resp.status_code == 422


def test_unknown_connection_fields_are_not_stored():
    room = "test-valid-extra-fields"
    conn = _conn()
    conn["junk"] = "x" * 100
    client.post(f"/rooms/{room}/connections", json=conn, headers=ROOM_HEADERS)
    stored = client.get(f"/rooms/{room}/graph", headers=ROOM_HEADERS).json()["connections"][0]
    assert set(stored) == {"zone_a", "zone_b", "expires_at", "reported_by"}


def test_oversized_request_body_is_rejected():
    resp = client.post(
        "/rooms/test-valid-huge/connections",
        content=b"{" + b" " * (server_main.MAX_BODY_BYTES + 1) + b"}",
        headers={**ROOM_HEADERS, "Content-Type": "application/json"},
    )
    assert resp.status_code == 413


def test_presence_from_the_future_is_clamped_to_now():
    room = "test-valid-presence-future"
    payload = _presence(minutes_ago=-600)  # claims to be 10h in the future
    client.post(f"/rooms/{room}/presence", json=payload, headers=ROOM_HEADERS)
    stored = client.get(f"/rooms/{room}/graph", headers=ROOM_HEADERS).json()["presence"][0]
    assert datetime.fromisoformat(stored["updated_at"]) <= datetime.now(timezone.utc)


def test_presence_without_a_timestamp_is_stamped_by_the_server():
    room = "test-valid-presence-no-time"
    resp = client.post(
        f"/rooms/{room}/presence", json={"player_name": "Alice", "zone": "Zonea"}, headers=ROOM_HEADERS
    )
    assert resp.status_code == 200
    stored = client.get(f"/rooms/{room}/graph", headers=ROOM_HEADERS).json()["presence"][0]
    age = datetime.now(timezone.utc) - datetime.fromisoformat(stored["updated_at"])
    assert age.total_seconds() < 5


# --- wrong-password rate limiting ---


def test_repeated_wrong_passwords_get_rate_limited():
    room = "test-rate-limit"
    client.get(f"/rooms/{room}/graph", headers=ROOM_HEADERS)
    wrong = {"X-Avalatte-Room-Password": "guess"}
    for _ in range(server_main.AUTH_FAILURE_LIMIT):
        assert client.get(f"/rooms/{room}/graph", headers=wrong).status_code == 403
    # Once limited, even the right password is refused for a while: the
    # limit is on the client, not on wrong answers.
    assert client.get(f"/rooms/{room}/graph", headers=ROOM_HEADERS).status_code == 429


def test_rate_limit_is_per_client_behind_a_proxy(monkeypatch):
    monkeypatch.setattr(server_main, "CLIENT_IP_HEADER", "cf-connecting-ip")
    room = "test-rate-limit-proxy"
    client.get(f"/rooms/{room}/graph", headers=ROOM_HEADERS)
    wrong = {"X-Avalatte-Room-Password": "guess", "CF-Connecting-IP": "1.1.1.1"}
    for _ in range(server_main.AUTH_FAILURE_LIMIT):
        client.get(f"/rooms/{room}/graph", headers=wrong)
    limited = client.get(f"/rooms/{room}/graph", headers={**ROOM_HEADERS, "CF-Connecting-IP": "1.1.1.1"})
    other = client.get(f"/rooms/{room}/graph", headers={**ROOM_HEADERS, "CF-Connecting-IP": "2.2.2.2"})
    assert limited.status_code == 429
    assert other.status_code == 200


# --- admin endpoints ---


def test_zones_reload_is_disabled_without_an_admin_token(monkeypatch):
    monkeypatch.setattr(server_main, "ADMIN_TOKEN", "")
    assert client.post("/zones/reload").status_code == 404


def test_zones_reload_rejects_a_wrong_admin_token(monkeypatch):
    monkeypatch.setattr(server_main, "ADMIN_TOKEN", "secret")
    assert client.post("/zones/reload", headers={"X-Avalatte-Admin-Token": "nope"}).status_code == 403


def test_healthz_reports_ok_without_auth():
    resp = client.get("/healthz")
    assert resp.status_code == 200 and resp.json() == {"ok": True}


# --- restart snapshot ---


@pytest.fixture
def isolated_rooms(monkeypatch):
    """Empty room state for snapshot tests, so other tests' rooms don't leak
    into (or out of) the snapshot."""
    for name in ("_rooms", "_presence", "_room_passwords", "_sockets", "_last_activity"):
        monkeypatch.setattr(server_main, name, {})


def test_rooms_survive_a_save_and_restore(tmp_path, isolated_rooms):
    path = tmp_path / "rooms.json"
    client.post("/rooms/snap-room/connections", json=_conn("A", "B"), headers=ROOM_HEADERS)
    client.post("/rooms/snap-room/presence", json=_presence(name="Alice", zone="A"), headers=ROOM_HEADERS)
    assert server_main._save_rooms(path) == 1

    # Simulate the restart: everything in memory is gone.
    for name in ("_rooms", "_presence", "_room_passwords", "_last_activity"):
        getattr(server_main, name).clear()

    assert server_main._restore_rooms(path) == 1
    assert not path.exists()  # one-shot: deleted once read
    graph = client.get("/rooms/snap-room/graph", headers=ROOM_HEADERS).json()
    assert [(c["zone_a"], c["zone_b"]) for c in graph["connections"]] == [("A", "B")]
    assert graph["presence"][0]["player_name"] == "Alice"
    # The password came back too, so the room can't be re-claimed.
    assert client.get("/rooms/snap-room/graph", headers={"X-Avalatte-Room-Password": "other"}).status_code == 403


def test_snapshot_file_is_owner_only(tmp_path, isolated_rooms):
    if sys.platform == "win32":
        pytest.skip("POSIX file modes only")
    path = tmp_path / "rooms.json"
    client.post("/rooms/snap-mode/connections", json=_conn(), headers=ROOM_HEADERS)
    server_main._save_rooms(path)
    assert path.stat().st_mode & 0o077 == 0


def test_no_rooms_means_no_snapshot(tmp_path, isolated_rooms):
    path = tmp_path / "rooms.json"
    path.write_text("stale", encoding="utf-8")
    assert server_main._save_rooms(path) == 0
    assert not path.exists()


def test_stale_snapshot_is_ignored_and_deleted(tmp_path, isolated_rooms):
    path = tmp_path / "rooms.json"
    client.post("/rooms/snap-old/connections", json=_conn(), headers=ROOM_HEADERS)
    server_main._save_rooms(path)
    data = json.loads(path.read_text(encoding="utf-8"))
    data["saved_at"] = (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat()
    path.write_text(json.dumps(data), encoding="utf-8")
    server_main._room_passwords.clear()

    assert server_main._restore_rooms(path) == 0
    assert not path.exists()
    assert "snap-old" not in server_main._room_passwords


def test_corrupt_snapshot_is_ignored_and_deleted(tmp_path, isolated_rooms):
    path = tmp_path / "rooms.json"
    path.write_text("{not json", encoding="utf-8")
    assert server_main._restore_rooms(path) == 0
    assert not path.exists()


def test_snapshot_entries_are_revalidated(tmp_path, isolated_rooms):
    path = tmp_path / "rooms.json"
    now = datetime.now(timezone.utc)
    good = {"zone_a": "A", "zone_b": "B", "expires_at": (now + timedelta(hours=1)).isoformat(), "reported_by": ""}
    snapshot = {
        "version": 1,
        "saved_at": now.isoformat(),
        "rooms": {
            "ok-room": {
                "password_hash": "0" * 64,
                "connections": [good, {"zone_a": "A" * 500, "zone_b": "B", "expires_at": "soon"}, "junk"],
                "presence": {"not": "a list"},
            },
            "Bad Room!": {"password_hash": "0" * 64},
            "no-hash": {"password_hash": "short"},
        },
    }
    path.write_text(json.dumps(snapshot), encoding="utf-8")

    assert server_main._restore_rooms(path) == 1
    assert set(server_main._room_passwords) == {"ok-room"}
    assert len(server_main._rooms["ok-room"]) == 1
    assert server_main._presence["ok-room"] == {}


def test_lifespan_saves_on_shutdown_and_restores_on_start(tmp_path, monkeypatch, isolated_rooms):
    path = tmp_path / "rooms.json"
    monkeypatch.setattr(server_main, "STATE_PATH", str(path))
    with TestClient(app) as running:
        running.post("/rooms/snap-life/connections", json=_conn("A", "B"), headers=ROOM_HEADERS)
    assert path.exists()  # written on shutdown

    for name in ("_rooms", "_presence", "_room_passwords", "_last_activity"):
        getattr(server_main, name).clear()
    with TestClient(app) as running:
        graph = running.get("/rooms/snap-life/graph", headers=ROOM_HEADERS).json()
        assert len(graph["connections"]) == 1



# --- admin portal ---

ADMIN = {"X-Avalatte-Admin-Token": "admin-secret"}
AGENT = {**ROOM_HEADERS, "X-Avalatte-Agent-Version": "0.2.0"}


@pytest.fixture
def admin(monkeypatch):
    """Portal enabled, with fresh in-memory stats."""
    monkeypatch.setattr(server_main, "ADMIN_TOKEN", "admin-secret")
    monkeypatch.setattr(server_main, "_stats", Stats())


def test_admin_portal_is_hidden_when_disabled(monkeypatch):
    monkeypatch.setattr(server_main, "ADMIN_TOKEN", "")
    assert client.get("/admin").status_code == 404
    assert client.get("/admin/api/stats").status_code == 404


def test_admin_stats_require_the_token(admin):
    assert client.get("/admin/api/stats", headers={"X-Avalatte-Admin-Token": "nope"}).status_code == 403
    assert client.get("/admin/api/stats").status_code == 403
    assert client.get("/admin").status_code == 200  # the page itself holds no data


def test_wrong_admin_tokens_are_rate_limited(admin):
    for _ in range(server_main.AUTH_FAILURE_LIMIT):
        client.get("/admin/api/stats", headers={"X-Avalatte-Admin-Token": "guess"})
    assert client.get("/admin/api/stats", headers=ADMIN).status_code == 429


def test_admin_stats_count_activity_by_source(admin):
    room = "test-admin-activity"
    client.post(f"/rooms/{room}/connections", json=_conn("A", "B"), headers=AGENT)
    client.post(f"/rooms/{room}/connections", json=_conn("C", "D"), headers=ROOM_HEADERS)  # browser
    client.post(f"/rooms/{room}/presence", json=_presence(name="Alice", zone="A"), headers=AGENT)
    client.delete(f"/rooms/{room}/connections", params={"zone_a": "C", "zone_b": "D"}, headers=ROOM_HEADERS)

    data = client.get("/admin/api/stats", params={"days": 7}, headers=ADMIN).json()
    today = data["days"][-1]
    assert today["captures_agent"] == 1
    assert today["captures_web"] == 1
    assert today["deletes"] == 1
    assert today["presence"] == 1
    # "tester" (reporter of the agent capture) and Alice (presence); the
    # browser's manual add doesn't count as a player.
    assert today["players"] == 2
    rooms = {r["room"]: r for r in data["rooms"]}
    assert rooms[room]["captures"] == 1 and rooms[room]["manual"] == 1
    assert rooms[room]["live"]["live_connections"] == 1
    assert rooms[room]["live"]["players_online"] == 1
    assert data["versions"]["counts"] == [{"version": "0.2.0", "players": 2}]


def test_admin_stats_never_expose_player_names_or_zones(admin, isolated_rooms):
    room = "test-admin-privacy"
    password = "Secret-Room-Password"
    headers = {"X-Avalatte-Room-Password": password, "X-Avalatte-Agent-Version": "0.2.0"}
    client.post(f"/rooms/{room}/presence", json=_presence(name="SecretAlice", zone="SecretZone"), headers=headers)
    conn = {**_conn("SecretZoneA", "SecretZoneB"), "reported_by": "SecretReporter"}
    client.post(f"/rooms/{room}/connections", json=conn, headers=headers)
    body = client.get("/admin/api/stats", headers=ADMIN).text
    for secret in ("SecretAlice", "SecretZone", "SecretReporter", password):
        assert secret not in body
    assert room in body  # room names are shown, by design


def test_old_agents_without_a_version_header_count_as_agents(admin):
    room = "test-admin-old-agent"
    # Pre-header agents send no User-Agent at all.
    headers = {**ROOM_HEADERS, "User-Agent": ""}
    client.post(f"/rooms/{room}/connections", json=_conn(), headers=headers)
    data = client.get("/admin/api/stats", headers=ADMIN).json()
    assert data["days"][-1]["captures_agent"] == 1
    assert data["versions"]["counts"] == [{"version": "unknown", "players": 1}]


def test_page_visits_are_counted(admin):
    for path in ("/", "/", "/map", "/lookup.html", "/tutorial.html"):
        assert client.get(path).status_code == 200
    pages = client.get("/admin/api/stats", headers=ADMIN).json()["days"][-1]["pages"]
    assert pages == {"home": 2, "lookup": 1, "map": 1, "tutorial": 1}


def test_room_creation_and_wrong_passwords_are_counted(admin):
    room = "test-admin-created"
    client.get(f"/rooms/{room}/graph", headers=ROOM_HEADERS)
    client.get(f"/rooms/{room}/graph", headers={"X-Avalatte-Room-Password": "wrong"})
    today = client.get("/admin/api/stats", headers=ADMIN).json()["days"][-1]
    assert today["rooms_created"] == 1
    assert today["auth_failures"] == 1


def test_zones_reload_shares_the_admin_check(admin):
    assert client.post("/zones/reload", headers={"X-Avalatte-Admin-Token": "nope"}).status_code == 403
