"""Rooms for a conversation on two devices (/api/rooms/...), and the partner's page (/room/<code>)."""

from __future__ import annotations

import ipaddress
import json
import socket
import weakref

from flask import Blueprint, Response, current_app, jsonify, redirect, render_template, request, url_for

from app.services.rooms import CODE_LENGTH, GUEST, HOST, Room, RoomError, RoomStore, normalize_code

rooms_bp = Blueprint("rooms", __name__)

MAX_REQUEST_BYTES = 64 * 1024


def _store() -> RoomStore:
    return current_app.extensions["rooms"]


@rooms_bp.before_app_request
def _remove_idle_rooms() -> None:
    _store().remove_idle()


@rooms_bp.before_request
def _limit_size() -> None:
    request.max_content_length = MAX_REQUEST_BYTES


@rooms_bp.errorhandler(RoomError)
def _error_response(exc: RoomError):
    return jsonify(exc.to_response_dict()), exc.status_code


@rooms_bp.after_request
def _do_not_store(resp: Response) -> Response:
    resp.headers["Cache-Control"] = "no-store"
    return resp


def _json_body() -> dict:
    payload = request.get_json(silent=True)
    return payload if isinstance(payload, dict) else {}


def _enter(room_code: str) -> tuple[Room, str]:
    """The room, and whether the signer or the partner is asking. The key is in a header, so it is never in an address."""
    room = _store().get(room_code)
    return room, room.role(request.headers.get("X-Room-Key"))


def _since() -> int:
    return max(0, request.args.get("since", 0, type=int) or 0)


# -- the partner's address --------------------------------------------------


def _own_address() -> str | None:
    """The address of this computer in the local network. Nothing is sent to find it."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        try:
            probe.connect(("192.0.2.1", 9))  # reserved for documentation, so it never exists
            return probe.getsockname()[0]
        except OSError:
            return None


def _is_only_local(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    return address.is_private or address.is_loopback


def _join_link(code: str) -> dict:
    """A phone cannot open "localhost", so it gets the address of this computer instead."""
    path = url_for("rooms.guest_page", room_code=code)
    base = request.host_url.rstrip("/")
    host, _, port = request.host.partition(":")
    local = _is_only_local(host)
    if local and (host == "localhost" or ipaddress.ip_address(host).is_loopback):
        address = _own_address()
        if address:
            base = f"{request.scheme}://{address}{':' + port if port else ''}"
    # Browsers give a page the microphone only on https
    return {"join_url": base + path, "same_wifi_only": local, "phone_can_speak": request.is_secure}


# -- rooms ------------------------------------------------------------------


@rooms_bp.post("/api/rooms")
def create_room():
    """Opens a room. Optional: what the partner's phone needs to know (language, voice, khaya_voice, demo)."""
    room = _store().create()
    settings = _json_body()
    if settings:
        try:
            room.update_state(HOST, settings)
        except RoomError:
            _store().delete(room.code)
            raise
    return jsonify({"room_code": room.code, "host_key": room.host_key, **_join_link(room.code)}), 201


@rooms_bp.post("/api/rooms/<room_code>/join")
def join_room(room_code: str):
    room = _store().get(room_code)
    guest_key = room.join(str(_json_body().get("guest_key") or ""))
    return jsonify({"room_code": room.code, "guest_key": guest_key})


@rooms_bp.post("/api/rooms/<room_code>/messages")
def post_message(room_code: str):
    """{sender: "deaf" | "hearing", text, local_text, language, how: "speech" | "typed", speak, timestamp}"""
    room, role = _enter(room_code)
    return jsonify(room.post(role, _json_body())), 201


@rooms_bp.get("/api/rooms/<room_code>/messages")
def list_messages(room_code: str):
    """The same as the events, for browsers and networks that cannot keep a stream open."""
    room, role = _enter(room_code)
    return jsonify(room.read(role, _since()))


@rooms_bp.post("/api/rooms/<room_code>/state")
def update_state(room_code: str):
    room, role = _enter(room_code)
    room.update_state(role, _json_body())
    return "", 204


@rooms_bp.get("/api/rooms/<room_code>/events")
def stream_events(room_code: str):
    """Server-Sent Events. The stream ends by itself after a while and the page opens the next one."""
    room, role = _enter(room_code)
    since = _since()
    store = _store()
    if not store.streams.acquire(blocking=False):
        raise RoomError(503, "too_many_streams", "Too many live streams are open. Use the messages address instead.")
    config = current_app.config
    events = room.follow(role, since, seconds=config["ROOM_STREAM_SECONDS"], ping=config["ROOM_PING_SECONDS"])

    def generate():
        for kind, data in events:
            if kind == "ping":
                yield ": still here\n\n"
                continue
            number = f"id: {data['id']}\n" if kind == "message" else ""
            yield f"{number}event: {kind}\ndata: {json.dumps(data)}\n\n"

    resp = Response(generate(), mimetype="text/event-stream", headers={"X-Accel-Buffering": "no"})

    # Flask's own server does not close a response whose phone dropped the connection. The place is then given back
    # when the events are thrown away. This happens once, whichever comes first.
    release = weakref.finalize(events, store.streams.release)

    @resp.call_on_close
    def done() -> None:
        events.close()
        release()

    return resp


@rooms_bp.delete("/api/rooms/<room_code>")
def delete_room(room_code: str):
    """Ends the conversation on both devices and wipes it."""
    room, role = _enter(room_code)
    if role == GUEST:
        raise RoomError(403, "host_only", "Only the person who opened the room can end it.")
    _store().delete(room.code)
    return "", 204


# -- the partner's page -----------------------------------------------------


@rooms_bp.get("/room")
def enter_code():
    """For partners who type the code instead of scanning it."""
    code = normalize_code(request.args.get("code", ""))
    if len(code) == CODE_LENGTH:
        return redirect(url_for("rooms.guest_page", room_code=code))
    return render_template("room.html", room_code=None, problem="A code has 6 letters or numbers." if code else None)


@rooms_bp.get("/room/<room_code>")
def guest_page(room_code: str):
    try:
        room = _store().get(room_code)
    except RoomError as exc:
        return render_template("room.html", room_code=None, problem=exc.message), exc.status_code
    return render_template("room.html", room_code=room.code, problem=None)
