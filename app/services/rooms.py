"""Rooms for a conversation on two devices: the signer's screen and the partner's phone.

Everything is kept in the memory of this one process, never on disk. So the app must run with one worker (Procfile), and
a restart ends all rooms. A room is wiped when the signer ends it, or when nobody has used it for two hours.
"""

from __future__ import annotations

import secrets
import threading
import time
from collections.abc import Callable, Iterator
from typing import Any

ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"  # without I, L, O, 0 and 1, which look alike
CODE_LENGTH = 6
MAX_ROOMS = 200
MAX_MESSAGES = 500  # in one room; the oldest are dropped
MAX_TEXT_LENGTH = 4000
AWAY_AFTER_SECONDS = 8  # without a stream or a poll, the phone is not there any more

HOST = "deaf"
GUEST = "hearing"

LANGUAGES = ("eng", "twi", "fat", "gaa", "ewe")

# What each side may tell the other, with a check for every value
_STATE_FIELDS: dict[str, dict[str, Callable[[Any], bool]]] = {
    HOST: {
        "language": lambda v: v in LANGUAGES,
        "voice": lambda v: isinstance(v, str) and 0 < len(v) <= 80,
        "khaya_voice": lambda v: v in ("female", "male_low", "male_high"),
        "demo": lambda v: isinstance(v, bool),
        "doing": lambda v: v in ("", "signing"),
    },
    GUEST: {
        "sound": lambda v: isinstance(v, bool),
        "shown": lambda v: type(v) is int and v >= 0,
        "spoken": lambda v: type(v) is int and v >= 0,
        "not_spoken": lambda v: type(v) is int and v >= 0,  # the voice failed or was stopped
        "doing": lambda v: v in ("", "speaking", "writing"),
        "left": lambda v: isinstance(v, bool),
    },
}


class RoomError(Exception):
    """A request that a room cannot accept, with the answer for the page."""

    def __init__(self, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message

    def to_response_dict(self) -> dict[str, Any]:
        return {"error": {"type": "room_error", "code": self.code, "message": self.message}}


def room_not_found() -> RoomError:
    return RoomError(404, "room_not_found", "This room has ended, or the code is not right.")


def normalize_code(code: str) -> str:
    """People type codes in small letters, with spaces or a dash."""
    return "".join(ch for ch in str(code).upper() if ch.isalnum())


class Room:
    """One conversation. Every method is safe to call from several threads."""

    def __init__(self, code: str, clock: Callable[[], float]) -> None:
        self.code = code
        self.host_key = secrets.token_urlsafe(24)
        self._guest_key: str | None = None
        self._clock = clock
        self._changed = threading.Condition()
        self._messages: list[dict[str, Any]] = []
        self._last_id = 0
        self._state: dict[str, dict[str, Any]] = {
            HOST: {"language": "eng", "voice": "default-female", "khaya_voice": "female", "demo": False, "doing": ""},
            GUEST: {"sound": False, "shown": 0, "spoken": 0, "not_spoken": 0, "doing": "", "left": False},
        }
        self._guest_streams = 0
        self._guest_seen = 0.0
        self._last_used = clock()
        self._closed = False

    # -- who is asking ------------------------------------------------------

    def join(self, guest_key: str | None = None) -> str:
        """The first phone gets the room. The same phone may come back with its key."""
        with self._changed:
            self._check_open()
            if self._guest_key is None:
                self._guest_key = secrets.token_urlsafe(24)
            elif not guest_key or not secrets.compare_digest(guest_key.encode(), self._guest_key.encode()):
                raise RoomError(409, "room_taken", "Another phone already uses this code. Ask for a new code.")
            self._state[GUEST]["left"] = False
            self._guest_seen = self._last_used = self._clock()
            self._changed.notify_all()
            return self._guest_key

    def role(self, key: str | None) -> str:
        for role, own_key in ((HOST, self.host_key), (GUEST, self._guest_key)):
            if key and own_key and secrets.compare_digest(key.encode(), own_key.encode()):
                return role
        raise RoomError(403, "wrong_room_key", "This device has not joined the room.")

    # -- what is said -------------------------------------------------------

    def post(self, role: str, message: dict[str, Any]) -> dict[str, Any]:
        text = message.get("text")
        local_text = message.get("local_text") or ""
        language = message.get("language") or "eng"
        if message.get("sender") != role:
            raise RoomError(403, "wrong_sender", "A device can only send its own messages.")
        if not isinstance(text, str) or not text.strip():
            raise RoomError(400, "missing_text", "The message is empty.")
        if not isinstance(local_text, str) or max(len(text), len(local_text)) > MAX_TEXT_LENGTH:
            raise RoomError(400, "text_too_long", f"A message can have up to {MAX_TEXT_LENGTH} characters.")
        if language not in LANGUAGES:
            raise RoomError(400, "unknown_language", "This language is not supported.")

        with self._changed:
            self._check_open()
            self._last_id += 1
            entry = {
                "id": self._last_id,
                "sender": role,
                "text": text.strip(),
                "local_text": local_text.strip() or None,
                "language": language,
                "how": "speech" if message.get("how") == "speech" else "typed",
                "speak": message.get("speak") is not False,
                "timestamp": message.get("timestamp") if isinstance(message.get("timestamp"), int) else int(time.time() * 1000),
            }
            self._messages.append(entry)
            del self._messages[:-MAX_MESSAGES]
            self._last_used = self._clock()
            self._changed.notify_all()
            return entry

    def update_state(self, role: str, patch: dict[str, Any]) -> None:
        checks = _STATE_FIELDS[role]
        if not patch or any(name not in checks or not checks[name](value) for name, value in patch.items()):
            raise RoomError(400, "invalid_state", "The room does not know this setting.")
        with self._changed:
            self._check_open()
            self._state[role].update(patch)
            self._changed.notify_all()

    # -- what the other side receives ---------------------------------------

    def read(self, role: str, since: int) -> dict[str, Any]:
        """Everything after message `since`, for a device that asks again and again."""
        with self._changed:
            self._check_open()
            if role == GUEST:
                self._guest_seen = self._clock()
                self._changed.notify_all()
            return {"messages": self._after(since), "state": self._snapshot(), "last_id": self._last_id}

    def follow(self, role: str, since: int, *, seconds: float, ping: float) -> Iterator[tuple[str, Any]]:
        """Messages and changes as they happen: ("state" | "message" | "ping" | "closed", data). Ends after `seconds`."""
        ends_at = time.monotonic() + seconds
        known_state: dict[str, Any] | None = None
        self._count_stream(role, 1)
        try:
            while True:
                with self._changed:
                    self._changed.wait_for(
                        lambda: self._closed or self._last_id > since or self._snapshot() != known_state,
                        timeout=max(0.0, min(ping, ends_at - time.monotonic())),
                    )
                    closed, messages, state = self._closed, self._after(since), self._snapshot()
                # Sent without the lock, so a slow phone never holds up the other side
                if closed:
                    yield "closed", {}
                    return
                nothing_new = not messages and state == known_state
                if state != known_state:
                    known_state = state
                    yield "state", state
                for message in messages:
                    since = message["id"]
                    yield "message", message
                if time.monotonic() >= ends_at:
                    return
                if nothing_new:
                    yield "ping", None
        finally:
            self._count_stream(role, -1)

    # -- the end ------------------------------------------------------------

    def close(self) -> None:
        with self._changed:
            self._closed = True
            self._messages.clear()
            self._changed.notify_all()

    def idle_seconds(self) -> float:
        with self._changed:
            return self._clock() - self._last_used

    # -- only with the lock held --------------------------------------------

    def _check_open(self) -> None:
        if self._closed:
            raise room_not_found()

    def _after(self, since: int) -> list[dict[str, Any]]:
        return [message for message in self._messages if message["id"] > since]

    def _snapshot(self) -> dict[str, Any]:
        guest = {name: value for name, value in self._state[GUEST].items() if name != "left"}
        return {"partner": self._partner(), "host": dict(self._state[HOST]), "guest": guest}

    def _partner(self) -> str:
        if self._guest_key is None:
            return "waiting"
        here = self._guest_streams > 0 or self._clock() - self._guest_seen < AWAY_AFTER_SECONDS
        return "connected" if here and not self._state[GUEST]["left"] else "away"

    def _count_stream(self, role: str, step: int) -> None:
        if role != GUEST:
            return
        with self._changed:
            self._guest_streams += step
            self._guest_seen = self._clock()
            self._changed.notify_all()


class RoomStore:
    """All rooms of this process, and how many live streams may be open at once."""

    def __init__(self, *, idle_seconds: float, max_streams: int, clock: Callable[[], float] = time.monotonic) -> None:
        self._idle_seconds = idle_seconds
        self._clock = clock
        self._lock = threading.Lock()
        self._rooms: dict[str, Room] = {}
        # Each stream keeps one server thread busy, so some always stay free for everything else
        self.streams = threading.BoundedSemaphore(max_streams)

    def create(self) -> Room:
        with self._lock:
            if len(self._rooms) >= MAX_ROOMS:
                raise RoomError(503, "too_many_rooms", "There are too many rooms open right now. Please try again later.")
            while True:
                code = "".join(secrets.choice(ALPHABET) for _ in range(CODE_LENGTH))
                if code not in self._rooms:
                    break
            room = self._rooms[code] = Room(code, self._clock)
            return room

    def get(self, code: str) -> Room:
        with self._lock:
            room = self._rooms.get(normalize_code(code))
        if room is None:
            raise room_not_found()
        return room

    def delete(self, code: str) -> None:
        with self._lock:
            room = self._rooms.pop(normalize_code(code), None)
        if room is not None:
            room.close()

    def remove_idle(self) -> None:
        with self._lock:
            idle = [code for code, room in self._rooms.items() if room.idle_seconds() > self._idle_seconds]
        for code in idle:
            self.delete(code)
