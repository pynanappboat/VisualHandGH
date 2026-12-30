"""Conversations on two devices: /api/rooms and the partner's page /room/<code>."""

from __future__ import annotations

import http.client
import json
import threading
import time
from pathlib import Path

import pytest
from werkzeug.serving import make_server

from app import create_app
from app.services import rooms as rooms_module
from app.services.rooms import GUEST, HOST, RoomError, RoomStore


@pytest.fixture()
def app():
    return create_app(
        {
            "TESTING": True,
            "SIGN_SPEAK_SECRET_KEY": "s8k_sk_test_secret_never_leak",
            "KHAYA_API_KEY": "test-khaya-key-secret",
            "GEMINI_API_KEY": "test-gemini-key-secret",
            "OPENAI_API_KEY": "",
            "ANTHROPIC_API_KEY": "",
            "ROOM_STREAM_SECONDS": 0.3,
            "ROOM_PING_SECONDS": 0.1,
            "ROOM_MAX_STREAMS": 2,
        }
    )


@pytest.fixture()
def room(client):
    """A room with both devices in it."""
    created = client.post("/api/rooms").get_json()
    code = created["room_code"]
    joined = client.post(f"/api/rooms/{code}/join").get_json()
    return {"code": code, "host": {"X-Room-Key": created["host_key"]}, "guest": {"X-Room-Key": joined["guest_key"]}}


def _say(client, room, side, text, **more):
    sender = "deaf" if side == "host" else "hearing"
    return client.post(f"/api/rooms/{room['code']}/messages", headers=room[side], json={"sender": sender, "text": text, **more})


def _events(resp):
    blocks = [b for b in resp.get_data(as_text=True).split("\n\n") if b and not b.startswith(":")]
    parsed = [dict(line.split(": ", 1) for line in block.split("\n")) for block in blocks]
    return [(e["event"], json.loads(e["data"])) for e in parsed]


# -- opening and joining ----------------------------------------------------


def test_a_new_room_has_a_short_code_and_a_link(client):
    resp = client.post("/api/rooms", base_url="https://visualhand.example")
    data = resp.get_json()
    assert resp.status_code == 201
    assert len(data["room_code"]) == 6
    assert set(data["room_code"]) <= set(rooms_module.ALPHABET)
    assert data["join_url"] == f"https://visualhand.example/room/{data['room_code']}"
    assert data["phone_can_speak"] is True
    assert data["same_wifi_only"] is False


@pytest.mark.parametrize("address", ["http://localhost:5000", "http://127.0.0.1:5000"])
def test_on_this_computer_the_link_uses_an_address_a_phone_can_open(client, monkeypatch, address):
    monkeypatch.setattr("app.routes.rooms._own_address", lambda: "192.168.1.20")
    data = client.post("/api/rooms", base_url=address).get_json()
    assert data["join_url"] == f"http://192.168.1.20:5000/room/{data['room_code']}"
    assert data["same_wifi_only"] is True
    assert data["phone_can_speak"] is False


def test_a_hosted_app_gives_a_secure_link(client):
    """Render and Railway end https before the app. Without this the phone could not use its microphone."""
    behind_proxy = {"X-Forwarded-Proto": "https", "X-Forwarded-Host": "visualhand.example"}
    data = client.post("/api/rooms", headers=behind_proxy).get_json()
    assert data["join_url"].startswith("https://visualhand.example/room/")
    assert data["phone_can_speak"] is True


def test_only_one_phone_can_join_but_it_may_come_back(client, room):
    second = client.post(f"/api/rooms/{room['code']}/join", json={"guest_key": "guessed"})
    assert second.status_code == 409
    assert second.get_json()["error"]["code"] == "room_taken"
    again = client.post(f"/api/rooms/{room['code']}/join", json={"guest_key": room["guest"]["X-Room-Key"]})
    assert again.status_code == 200


def test_unknown_codes_are_404_everywhere(client):
    key = {"X-Room-Key": "x"}
    for method, path in [
        ("post", "/api/rooms/ZZZZZZ/join"),
        ("post", "/api/rooms/ZZZZZZ/messages"),
        ("get", "/api/rooms/ZZZZZZ/messages"),
        ("get", "/api/rooms/ZZZZZZ/events"),
        ("post", "/api/rooms/ZZZZZZ/state"),
        ("delete", "/api/rooms/ZZZZZZ"),
    ]:
        resp = getattr(client, method)(path, headers=key)
        assert resp.status_code == 404, path
        assert resp.get_json()["error"]["code"] == "room_not_found"
    assert client.get("/room/ZZZZZZ").status_code == 404


def test_a_room_is_closed_to_everyone_without_its_key(client, room):
    path = f"/api/rooms/{room['code']}"
    for headers in ({}, {"X-Room-Key": "wrong"}, {"X-Room-Key": "ɛɔ".encode().decode("latin-1")}):
        assert client.get(f"{path}/messages", headers=headers).status_code == 403
        assert client.get(f"{path}/events", headers=headers).status_code == 403
        assert client.post(f"{path}/messages", headers=headers, json={"sender": "deaf", "text": "Hi"}).status_code == 403
        assert client.delete(path, headers=headers).status_code == 403


# -- messages ---------------------------------------------------------------


def test_messages_reach_the_other_side_in_order(client, room):
    first = _say(client, room, "host", " Hello ", timestamp=1767000000000)
    assert first.status_code == 201
    assert first.get_json() == {
        "id": 1,
        "sender": "deaf",
        "text": "Hello",
        "local_text": None,
        "language": "eng",
        "how": "typed",
        "speak": True,
        "timestamp": 1767000000000,
    }
    _say(client, room, "guest", "How are you?", local_text="Wo ho te sɛn?", language="twi", how="speech")

    data = client.get(f"/api/rooms/{room['code']}/messages?since=0", headers=room["guest"]).get_json()
    assert [m["text"] for m in data["messages"]] == ["Hello", "How are you?"]
    assert data["messages"][1]["local_text"] == "Wo ho te sɛn?"
    newer = client.get(f"/api/rooms/{room['code']}/messages?since=1", headers=room["host"]).get_json()
    assert [m["id"] for m in newer["messages"]] == [2]
    assert newer["last_id"] == 2


@pytest.mark.parametrize(
    ("body", "status"),
    [
        ({"sender": "hearing", "text": "Pretending"}, 403),
        ({"sender": "deaf", "text": "  "}, 400),
        ({"sender": "deaf"}, 400),
        ({"sender": "deaf", "text": 5}, 400),
        ({"sender": "deaf", "text": "x" * 4001}, 400),
        ({"sender": "deaf", "text": "Hi", "local_text": ["x"]}, 400),
        ({"sender": "deaf", "text": "Hi", "language": "atw"}, 400),
    ],
)
def test_messages_that_are_refused(client, room, body, status):
    resp = client.post(f"/api/rooms/{room['code']}/messages", headers=room["host"], json=body)
    assert resp.status_code == status
    assert resp.get_json()["error"]["message"]
    assert client.get(f"/api/rooms/{room['code']}/messages", headers=room["host"]).get_json()["messages"] == []


def test_both_sides_see_what_the_other_is_doing(client, room):
    path = f"/api/rooms/{room['code']}"
    assert client.post(f"{path}/state", headers=room["guest"], json={"doing": "speaking", "shown": 3, "sound": True}).status_code == 204
    assert client.post(f"{path}/state", headers=room["host"], json={"language": "gaa", "demo": True}).status_code == 204
    state = client.get(f"{path}/messages", headers=room["host"]).get_json()["state"]
    assert state["partner"] == "connected"
    assert state["guest"] == {"sound": True, "shown": 3, "spoken": 0, "not_spoken": 0, "doing": "speaking"}
    assert state["host"]["language"] == "gaa"
    for headers, body in [(room["guest"], {"language": "twi"}), (room["host"], {"voice": "x" * 81}), (room["guest"], {"shown": True}), (room["host"], {})]:
        assert client.post(f"{path}/state", headers=headers, json=body).status_code == 400


def test_the_partner_is_away_when_the_page_is_closed(client, room):
    path = f"/api/rooms/{room['code']}"
    client.post(f"{path}/state", headers=room["guest"], json={"left": True})
    assert client.get(f"{path}/messages", headers=room["host"]).get_json()["state"]["partner"] == "away"
    client.post(f"{path}/join", json={"guest_key": room["guest"]["X-Room-Key"]})
    assert client.get(f"{path}/messages", headers=room["host"]).get_json()["state"]["partner"] == "connected"


# -- the live stream --------------------------------------------------------


def test_the_stream_sends_the_state_and_only_new_messages(client, room):
    _say(client, room, "host", "One")
    _say(client, room, "host", "Two")
    resp = client.get(f"/api/rooms/{room['code']}/events?since=1", headers=room["guest"])
    assert resp.mimetype == "text/event-stream"
    assert resp.headers["Cache-Control"] == "no-store"
    assert resp.headers["X-Accel-Buffering"] == "no"
    events = _events(resp)
    assert events[0][0] == "state"
    assert [data["text"] for kind, data in events if kind == "message"] == ["Two"]


def test_a_message_arrives_while_the_stream_is_open(app, room):
    app.config["ROOM_STREAM_SECONDS"] = 5
    host, guest = app.test_client(), app.test_client()
    resp = guest.get(f"/api/rooms/{room['code']}/events", headers=room["guest"], buffered=False)
    stream = iter(resp.response)
    assert b"event: state" in next(stream)
    timer = threading.Timer(0.1, lambda: _say(host, room, "host", "Good morning"))
    started = time.monotonic()
    timer.start()
    while b"Good morning" not in (chunk := next(stream)):
        assert chunk.startswith((b":", b"event: state"))
    assert time.monotonic() - started < 4  # before the stream ends by itself
    resp.close()


def test_streams_are_limited_and_given_back(client, room):
    path = f"/api/rooms/{room['code']}/events"
    open_streams = [client.get(path, headers=room[side], buffered=False) for side in ("host", "guest")]
    refused = client.get(path, headers=room["guest"])
    assert refused.status_code == 503
    assert refused.get_json()["error"]["code"] == "too_many_streams"
    # The other way still works, and a phone that leaves makes room again
    assert client.get(f"/api/rooms/{room['code']}/messages", headers=room["guest"]).status_code == 200
    for resp in open_streams:
        resp.close()
    assert client.get(path, headers=room["guest"]).status_code == 200


def test_a_phone_that_loses_the_connection_gives_its_stream_back(app, room):
    """On a real connection: Flask's own server does not close the response then."""
    streams = app.extensions["rooms"].streams
    app.config["ROOM_STREAM_SECONDS"] = 30
    server = make_server("127.0.0.1", 0, app, threaded=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        for _ in range(5):  # more often than there are places
            phone = http.client.HTTPConnection("127.0.0.1", server.port, timeout=5)
            phone.request("GET", f"/api/rooms/{room['code']}/events", headers=room["guest"])
            resp = phone.getresponse()
            assert resp.status == 200
            resp.fp.readline()
            resp.close()
            phone.close()
            ends_at = time.monotonic() + 5
            while streams._value < 2 and time.monotonic() < ends_at:
                time.sleep(0.05)
            assert streams._value == 2
    finally:
        server.shutdown()
        server.server_close()


# -- the end ----------------------------------------------------------------


def test_ending_a_room_wipes_it_and_tells_the_phone(app, client, room):
    app.config["ROOM_STREAM_SECONDS"] = 5
    _say(client, room, "host", "Private words")
    kept = app.extensions["rooms"].get(room["code"])
    resp = client.get(f"/api/rooms/{room['code']}/events?since=1", headers=room["guest"], buffered=False)
    stream = iter(resp.response)
    next(stream)

    path = f"/api/rooms/{room['code']}"
    assert client.delete(path, headers=room["guest"]).status_code == 403
    assert client.delete(path, headers=room["host"]).status_code == 204
    assert any(b"event: closed" in chunk for chunk in stream)
    resp.close()
    assert kept._messages == []
    assert client.get(f"{path}/messages", headers=room["host"]).status_code == 404
    assert client.get(f"/room/{room['code']}").status_code == 404


def test_rooms_nobody_uses_are_removed_after_two_hours():
    now = [0.0]
    store = RoomStore(idle_seconds=7200, max_streams=4, clock=lambda: now[0])
    old, used = store.create(), store.create()
    now[0] = 7000
    used.post(HOST, {"sender": HOST, "text": "Still here"})
    store.remove_idle()
    assert store.get(old.code) is old
    now[0] = 7300
    store.remove_idle()
    with pytest.raises(RoomError):
        store.get(old.code)
    with pytest.raises(RoomError):
        old.join()  # also for a phone that still holds it
    assert store.get(used.code) is used


def test_idle_rooms_go_away_with_any_request(app, client, room):
    app.extensions["rooms"]._idle_seconds = -1
    client.get("/api/health")
    assert app.extensions["rooms"]._rooms == {}


def test_there_is_a_limit_on_rooms_and_messages(client, room, monkeypatch):
    monkeypatch.setattr(rooms_module, "MAX_MESSAGES", 2)
    for text in ("One", "Two", "Three"):
        _say(client, room, "host", text)
    data = client.get(f"/api/rooms/{room['code']}/messages", headers=room["guest"]).get_json()
    assert [m["text"] for m in data["messages"]] == ["Two", "Three"]
    monkeypatch.setattr(rooms_module, "MAX_ROOMS", 1)
    assert client.post("/api/rooms").status_code == 503


def test_many_threads_never_lose_or_repeat_a_message():
    room = RoomStore(idle_seconds=60, max_streams=4).create()
    room.join()
    received: list[int] = []

    def listen():
        for kind, data in room.follow(GUEST, 0, seconds=20, ping=0.05):
            if kind == "message":
                received.append(data["id"])
                if len(received) == 300:
                    return

    listener = threading.Thread(target=listen)
    writers = [threading.Thread(target=lambda: [room.post(HOST, {"sender": HOST, "text": "x"}) for _ in range(50)]) for _ in range(6)]
    for thread in (listener, *writers):
        thread.start()
    for thread in (listener, *writers):
        thread.join(timeout=30)
    assert received == list(range(1, 301))


# -- the partner's page and the hosting settings ----------------------------


def test_the_partners_page(client, room):
    resp = client.get(f"/room/{room['code'].lower()}")
    html = resp.get_data(as_text=True)
    assert resp.status_code == 200
    assert resp.headers["Cache-Control"] == "no-store"
    assert f'data-room-code="{room["code"]}"' in html
    assert 'name="viewport"' in html
    assert "room_guest.js" in html
    assert "legal/privacy" in html
    for secret in ("s8k_sk_test_secret_never_leak", "test-khaya-key-secret", "test-gemini-key-secret", *room["host"].values(), *room["guest"].values()):
        assert secret not in html


def test_partners_can_type_the_code(client, room):
    code = room["code"]
    assert client.get("/room").status_code == 200
    typed = client.get("/room", query_string={"code": f" {code[:3].lower()} {code[3:]} "})
    assert typed.status_code == 302
    assert typed.headers["Location"] == f"/room/{code}"
    assert "6 letters" in client.get("/room?code=AB").get_data(as_text=True)
    assert "<script>x" not in client.get("/room?code=<script>x").get_data(as_text=True)


def test_rooms_work_without_any_key(unconfigured_client):
    created = unconfigured_client.post("/api/rooms", json={"demo": True}).get_json()
    code = created["room_code"]
    guest = unconfigured_client.post(f"/api/rooms/{code}/join").get_json()
    data = unconfigured_client.get(f"/api/rooms/{code}/messages", headers={"X-Room-Key": guest["guest_key"]}).get_json()
    assert data["state"]["host"]["demo"] is True
    assert unconfigured_client.post("/api/rooms", json={"demo": "yes"}).status_code == 400


@pytest.mark.parametrize("name", ["Procfile", "render.yaml"])
def test_the_server_runs_as_one_worker_because_rooms_are_in_its_memory(name):
    settings = (Path(__file__).parent.parent / name).read_text(encoding="utf-8")
    command = next(line for line in settings.splitlines() if "gunicorn" in line)
    assert "--workers 1 " in command
    assert "--worker-class gthread" in command
    assert "--threads 8" in command
