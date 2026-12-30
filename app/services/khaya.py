"""Khaya AI v1: translation, voice and speech-to-text for Asante Twi, Fante, Ga and Ewe.

English speech and voice never come here: Sign-Speak does those (sign_speak.py).
- Base URL: https://api.khaya.ai, with Authorization: Bearer <KHAYA_API_KEY>
- POST /translate/v1/translate, /tts/v1/synthesize and /asr/v1/transcribe
- Speech is charged by the size of the recording, so the page sends compressed sound and no long silences.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Any, Mapping

import requests

from app.services.sign_speak import SignSpeakAPIError

DEFAULT_BASE_URL = "https://api.khaya.ai"

ENGLISH = "eng"
LOCAL_LANGUAGES = {"twi": "Asante Twi", "fat": "Fante", "gaa": "Ga", "ewe": "Ewe"}
SPEAKERS = ("female", "male_low", "male_high")

MAX_TRANSLATE_CHARS = 10_000  # as much as the avatar can sign
MAX_SPEECH_CHARS = 4_096  # as for English speech
MAX_AUDIO_BYTES = 25 * 1024 * 1024  # Khaya's own limit
LONG_RECORDING_TIMEOUT = 100.0  # shorter than the 120 seconds the web server gives a request


class KhayaAPIError(SignSpeakAPIError):
    """The page gets the same error format for both services."""


def khaya_options(config: Mapping[str, Any]) -> dict[str, Any]:
    """What the page needs to know about languages. Never the key."""
    return {
        "khaya_configured": bool(config.get("KHAYA_API_KEY")),
        "khaya_speakers": list(SPEAKERS),
        "supported_languages": [
            {"code": ENGLISH, "name": "English", "provider": "sign-speak"},
            *({"code": code, "name": name, "provider": "khaya"} for code, name in LOCAL_LANGUAGES.items()),
        ],
    }


def _bad_request(message: str, param: str, code: str = "invalid_parameter", status: int = 400) -> KhayaAPIError:
    return KhayaAPIError(status, code, message, error_type="invalid_request_error", param=param)


def _wait_in_words(seconds: int) -> str:
    if seconds < 90:
        return f"{seconds} seconds"
    minutes = round(seconds / 60)
    if minutes < 90:
        return f"about {minutes} minutes"
    hours = round(minutes / 60)
    return f"about {hours} hours" if hours < 48 else f"about {round(hours / 24)} days"


def _friendly_message(status: int, code: str, raw: str, retry_after: int | None) -> str:
    if status == 401:
        return "Khaya did not accept the key. Check KHAYA_API_KEY in the .env file, then restart the server."
    if status == 402:
        return "Your Khaya credits are used up. English still works, and Demo Mode uses no credits."
    if code == "subscription_payment_required":
        return "A payment for your Khaya plan is overdue, so Khaya has paused your key. Check your plan at app.khaya.ai."
    if status == 403:
        return "Khaya does not allow this for your key. Check your plan at app.khaya.ai."
    if status == 413:
        return "This recording is too large for Khaya. The most it takes is 25 MB."
    if status == 415 or code == "invalid_audio_format":
        return "Khaya cannot read this sound file. Use WebM, OGG, WAV, MP3, M4A or FLAC."
    if code == "text_too_long":
        return "This text is too long for Khaya. Please use a shorter one."
    if status == 429:
        when = f"in {_wait_in_words(retry_after)}" if retry_after else "in a moment"
        return f"The limit of your Khaya plan is reached. It works again {when}."
    if status >= 500:
        return "Khaya is not working right now. Please try again in a moment."
    return f"Khaya did not accept this. {raw}".strip()


class KhayaClient:
    """Thin client for the three Khaya v1 services. English speech and voice are refused before any request."""

    def __init__(self, api_key: str, *, base_url: str = DEFAULT_BASE_URL, timeout: float = 45.0) -> None:
        self.api_key = (api_key or "").strip()
        self.base_url = (base_url or DEFAULT_BASE_URL).rstrip("/")
        self.timeout = timeout

    # ------------------------------------------------------------------
    # The three services
    # ------------------------------------------------------------------
    def translate(self, text: Any, source: Any, target: Any) -> dict[str, str]:
        """Between English and one local language, in either direction."""
        for param, code in (("source_language", source), ("target_language", target)):
            if code != ENGLISH and code not in LOCAL_LANGUAGES:
                raise _bad_request("Choose English, Asante Twi, Fante, Ga or Ewe.", param, "unsupported_language")
        if (source == ENGLISH) == (target == ENGLISH):
            raise _bad_request(
                "Translation is between English and one other language.", "target_language", "unsupported_language_pair"
            )
        clean = self._clean_text(text, MAX_TRANSLATE_CHARS)
        resp = self._post(
            "/translate/v1/translate",
            json={"text": clean, "source_language": source, "target_language": target},
        )
        return {
            "text": self._read_text(resp),
            "source_language": source,
            "target_language": target,
        }

    def synthesize(self, text: Any, language: Any, speaker_id: Any = "female") -> requests.Response:
        """MP3 sound, still arriving. The caller must close it."""
        self._check_local(language, "Sign-Speak speaks English. Khaya is for Asante Twi, Fante, Ga and Ewe.")
        if speaker_id not in SPEAKERS:
            raise _bad_request(f"Choose one of these voices: {', '.join(SPEAKERS)}.", "speaker_id")
        clean = self._clean_text(text, MAX_SPEECH_CHARS)
        resp = self._post(
            "/tts/v1/synthesize",
            json={"text": clean, "language": language, "speaker_id": speaker_id, "stream": True, "format": "mp3"},
            stream=True,
        )
        if not str(resp.headers.get("Content-Type", "")).startswith("audio/"):
            resp.close()
            raise KhayaAPIError(502, "upstream_error", "Khaya did not send a voice. Please try again.")
        return resp

    def transcribe(self, audio: bytes, content_type: str, language: Any) -> str:
        """What was said, in the language it was said in. Empty if nobody spoke."""
        self._check_local(language, "Sign-Speak listens to English. Khaya is for Asante Twi, Fante, Ga and Ewe.")
        if not re.match(r"(audio|video)/", content_type or ""):
            raise _bad_request("Send the recording as a sound file.", "Content-Type", "unsupported_media_type", 415)
        if not audio:
            raise _bad_request("The recording is empty.", "body", "empty_audio")
        if len(audio) > MAX_AUDIO_BYTES:
            raise recording_too_large()
        resp = self._post(
            "/asr/v1/transcribe",
            params={"language": language},
            data=audio,
            headers={"Content-Type": content_type},
            timeout=LONG_RECORDING_TIMEOUT,
        )
        return self._read_text(resp)

    # ------------------------------------------------------------------
    # Shared
    # ------------------------------------------------------------------
    @staticmethod
    def _check_local(language: Any, message: str) -> None:
        if language not in LOCAL_LANGUAGES:
            raise _bad_request(message, "language", "unsupported_language")

    @staticmethod
    def _clean_text(text: Any, limit: int) -> str:
        # One code point per letter with its accent: Khaya charges by code point
        clean = unicodedata.normalize("NFC", str(text or "")).strip()
        if not clean:
            raise _bad_request("There is no text.", "text")
        if len(clean) > limit:
            raise _bad_request(f"This text is too long. The most is {limit:,} characters.", "text", "text_too_long", 413)
        return clean

    @staticmethod
    def _read_text(resp: requests.Response) -> str:
        """Khaya answers with {"text": ...}. Its older request format gives the bare text, so both are read."""
        try:
            data = resp.json()
        except ValueError:
            data = None
        text = data.get("text") if isinstance(data, dict) else data
        if not isinstance(text, str):
            raise KhayaAPIError(502, "upstream_error", "Khaya sent an answer the app cannot read. Please try again.")
        return text.strip()

    def _post(
        self, path: str, *, headers: dict[str, str] | None = None, timeout: float | None = None, **kwargs: Any
    ) -> requests.Response:
        if not self.api_key:
            raise KhayaAPIError(
                503,
                "khaya_not_configured",
                "KHAYA_API_KEY is not configured on the server. Turn on Demo Mode for a zero-credit preview.",
                error_type="authentication_error",
                suggest_demo=True,
            )
        try:
            resp = requests.post(
                f"{self.base_url}{path}",
                headers={"Authorization": f"Bearer {self.api_key}", **(headers or {})},
                timeout=timeout or self.timeout,
                **kwargs,
            )
        except requests.Timeout as exc:
            raise KhayaAPIError(504, "upstream_timeout", "Khaya took too long to answer. Please try again.") from exc
        except requests.RequestException as exc:
            raise KhayaAPIError(502, "upstream_connection_error", "Khaya could not be reached. Please try again.") from exc

        if not 200 <= resp.status_code < 300:
            try:
                raise self._error_from(resp)
            finally:
                resp.close()
        return resp

    @staticmethod
    def _error_from(resp: requests.Response) -> KhayaAPIError:
        """`detail` is an object, sometimes only a word such as "NOT_AUTHENTICATED", and a 405 is not JSON at all."""
        try:
            body = resp.json()
        except ValueError:
            body = None
        detail = body.get("detail") if isinstance(body, dict) else None
        if not isinstance(detail, dict):
            word = detail if isinstance(detail, str) else ""
            detail = {"error": word} if re.fullmatch(r"[A-Z0-9_]+", word) else {"message": word}

        code = str(detail.get("error") or f"http_{resp.status_code}").lower()
        reasons = [d for d in detail.get("details") or [] if isinstance(d, dict)]
        if code == "validation_failed" and reasons and reasons[0].get("code"):
            code = str(reasons[0]["code"]).lower()

        wait = str(resp.headers.get("Retry-After") or detail.get("retry_after_seconds") or "")
        retry_after = int(wait) if wait.isdigit() else None
        raw = str(detail.get("message") or "")[:300]
        return KhayaAPIError(
            resp.status_code,
            code,
            _friendly_message(resp.status_code, code, raw, retry_after),
            param=reasons[0].get("target") if reasons else None,
            request_id=resp.headers.get("X-Correlation-ID"),
            retry_after=retry_after,
            suggest_demo=resp.status_code == 402,
        )


def recording_too_large() -> KhayaAPIError:
    return _bad_request(_friendly_message(413, "", "", None), "body", "payload_too_large", 413)
