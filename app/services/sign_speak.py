"""Sign-Speak v1 REST & WebRTC Client Secret proxy service.

Strictly adheres to Sign-Speak v1 OpenAPI & AsyncAPI contracts:
- Base URL: https://api.sign-speak.com/v1
- Auth: Authorization: Bearer <SIGN_SPEAK_SECRET_KEY>
- Real-time preview header: Sign-Speak-Beta: sign-activity-detection (and slr-continuous, if asked for)
- File uploads: multipart/form-data with `purpose=input` strictly BEFORE `file`
- Synchronous TTS: POST /v1/audio/speech -> audio/mpeg MP3 stream
"""

from __future__ import annotations

import re
import threading
import time
import uuid
from typing import Any, BinaryIO, Sequence
from urllib.parse import quote

import requests

DEFAULT_BASE_URL = "https://api.sign-speak.com/v1"

DEFAULT_AVATARS: list[dict[str, Any]] = [
    {"id": "default-female", "name": "Maya (Default Female)", "custom": False},
    {"id": "default-male", "name": "Marcus (Default Male)", "custom": False},
    {"id": "v2-subject-2", "name": "Maya v2 (Backdrop Ready)", "custom": False},
    {"id": "v2-subject-1", "name": "Marcus v2 (Backdrop Ready)", "custom": False},
    {"id": "v2-subject-3", "name": "Elena v2 (Backdrop Ready)", "custom": False},
]

DEFAULT_MODELS: dict[str, list[dict[str, Any]]] = {
    "slr": [
        {"id": "iris.5.glance", "modality": "slr", "status": "active", "realtime": True},
        {"id": "iris.5.glimpse", "modality": "slr", "status": "active", "realtime": True},
        {"id": "iris.5.view", "modality": "slr", "status": "active", "realtime": True},
        {"id": "iris.5.gaze", "modality": "slr", "status": "active", "realtime": True},
    ],
    "slg": [
        {"id": "slg.3.md", "modality": "slg", "status": "active", "realtime": True, "sizes": ["720p"]},
    ],
    "asr": [
        {"id": "asr.1", "modality": "asr", "status": "active", "realtime": True},
    ],
    "tts": [
        {"id": "tts.1", "modality": "tts", "status": "active", "realtime": False},
    ],
}

DEFAULT_VOICES: list[dict[str, str]] = [
    {"id": "default-female", "name": "English Natural (Female)"},
    {"id": "default-male", "name": "English Natural (Male)"},
]

# Models eligible as final `slr.model` when continuous or sign_activity_detection is enabled
CONTINUOUS_CAPABLE_SLR_MODELS = {"iris.5.glance", "iris.5.view", "iris.5.gaze"}

# Sign-Speak can only replace the backdrop of its v2 avatars. Its real-time guide says which of them
# the two default avatars are, so those are asked for by that id when a backdrop is chosen.
BACKDROP_AVATARS = {
    "default-female": "v2-subject-2",
    "default-male": "v2-subject-1",
    "v2-subject-1": "v2-subject-1",
    "v2-subject-2": "v2-subject-2",
    "v2-subject-3": "v2-subject-3",
}


def _set_backdrop(config: dict[str, Any], background: Any, color: Any) -> None:
    """Add a chosen backdrop to an avatar request. Other avatars keep their own."""
    avatar = BACKDROP_AVATARS.get(config["avatar"])
    if not avatar or background not in ("solid", "transparent"):
        return
    config["avatar"] = avatar
    config["background"] = background
    if background == "solid" and re.fullmatch(r"#[0-9A-Fa-f]{6}", str(color or "")):
        config["background_color"] = color


class SignSpeakAPIError(Exception):
    """Structured error raised from Sign-Speak v1 API responses or validation."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        *,
        error_type: str = "api_error",
        param: str | None = None,
        request_id: str | None = None,
        retry_after: int | None = None,
        suggest_demo: bool = False,
        extra: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.error_type = error_type
        self.param = param
        self.request_id = request_id
        self.retry_after = retry_after
        self.suggest_demo = suggest_demo
        self.extra = extra or {}

    def to_response_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "error": {
                "type": self.error_type,
                "code": self.code,
                "message": self.message,
                "param": self.param,
            },
            "request_id": self.request_id,
        }
        if self.retry_after is not None:
            payload["retry_after"] = self.retry_after
        if self.suggest_demo:
            payload["suggest_demo"] = True
        if self.extra:
            payload.update(self.extra)
        return payload


_cache_lock = threading.Lock()
_options_cache: dict[str, tuple[float, dict[str, Any]]] = {}


def clear_options_cache() -> None:
    """Clear the cached Sign-Speak avatars/models catalog (useful in tests)."""
    with _cache_lock:
        _options_cache.clear()


def _friendly_error_message(status_code: int, code: str, raw_message: str, param: str | None) -> str:
    if code == "account_suspended":
        # Also a 402, but buying credits does not help. Sign-Speak's own message gives the reason.
        return (
            f"Your Sign-Speak account is suspended, so nothing new can start. {raw_message} "
            "Contact Sign-Speak at contact-us@sign-speak.com. Demo Mode still works."
        )
    if code in ("insufficient_credits", "http_402"):
        return (
            "Your Sign-Speak account has insufficient credits for this request. "
            "Turn on Demo Mode for a zero-credit preview, or top up credits in your Sign-Speak dashboard."
        )
    if code == "beta_required":
        return (
            "Sign-Speak rejected a preview feature because the Sign-Speak-Beta header was missing or unsupported "
            f"({raw_message})."
        )
    if code == "file_not_ready":
        return "Your uploaded media is still being inspected by Sign-Speak. Please wait a moment and retry."
    if code == "rate_limited":
        return "Sign-Speak rate limit reached. Waiting briefly before retrying."
    if code == "quota_exceeded":
        if param == "key_credits":
            return (
                "This Sign-Speak API key has reached its credit limit. Enable Demo Mode to keep previewing, "
                "or raise the key's credit allocation."
            )
        return (
            "Your Sign-Speak input-seconds quota has been reached. Enable Demo Mode to continue exploring."
        )
    if code == "unsupported_media":
        return "Unsupported media format or duration (> 4 hours). Please upload a standard MP4/WebM video or MP3/WAV/WebM audio clip."
    if status_code == 503 or code == "overloaded":
        return "Sign-Speak is temporarily at capacity. Please retry in a few seconds."
    return raw_message or f"Sign-Speak API returned HTTP {status_code}."


class SignSpeakClient:
    """Thin, strict client for the Sign-Speak v1 REST API."""

    def __init__(
        self,
        api_key: str,
        *,
        base_url: str = DEFAULT_BASE_URL,
        cache_ttl: int = 300,
        file_poll_delays: Sequence[float] = (0.5, 1.0, 1.5, 2.0, 2.0, 2.0),
        timeout: float = 45.0,
    ) -> None:
        self.api_key = (api_key or "").strip()
        self.base_url = (base_url or DEFAULT_BASE_URL).rstrip("/")
        self.cache_ttl = cache_ttl
        self.file_poll_delays = tuple(file_poll_delays)
        self.timeout = timeout

    @property
    def is_configured(self) -> bool:
        return bool(self.api_key)

    def _require_key(self) -> None:
        if not self.is_configured:
            raise SignSpeakAPIError(
                503,
                "missing_api_key",
                "SIGN_SPEAK_SECRET_KEY is not configured on the server. Turn on Demo Mode for a full zero-credit preview.",
                error_type="authentication_error",
                suggest_demo=True,
            )

    def _auth_headers(self, extra: dict[str, str] | None = None) -> dict[str, str]:
        self._require_key()
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Accept": "application/json",
        }
        if extra:
            headers.update(extra)
        return headers

    def _raise_for_upstream(self, resp: requests.Response) -> None:
        if 200 <= resp.status_code < 300:
            return

        request_id = resp.headers.get("request-id")
        retry_after_raw = resp.headers.get("Retry-After")
        retry_after: int | None = None
        if retry_after_raw and retry_after_raw.isdigit():
            retry_after = int(retry_after_raw)

        err_obj: dict[str, Any] = {}
        try:
            body = resp.json()
            if isinstance(body, dict):
                request_id = body.get("request_id") or request_id
                if isinstance(body.get("error"), dict):
                    err_obj = body["error"]
        except ValueError:
            pass

        code = str(err_obj.get("code") or f"http_{resp.status_code}")
        err_type = str(err_obj.get("type") or "api_error")
        param = err_obj.get("param")
        raw_message = str(err_obj.get("message") or resp.text[:300] or f"HTTP {resp.status_code}")
        friendly = _friendly_error_message(resp.status_code, code, raw_message, param)

        suggest_demo = resp.status_code in (401, 402) or code in (
            "insufficient_credits",
            "account_suspended",
            "quota_exceeded",
            "missing_api_key",
            "invalid_api_key",
        )

        raise SignSpeakAPIError(
            resp.status_code,
            code,
            friendly,
            error_type=err_type,
            param=param,
            request_id=request_id,
            retry_after=retry_after,
            suggest_demo=suggest_demo,
        )

    def _request_json(
        self,
        method: str,
        path: str,
        *,
        headers: dict[str, str] | None = None,
        json_body: dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
        files: Any = None,
        timeout: float | None = None,
    ) -> tuple[int, dict[str, Any], dict[str, str]]:
        url = f"{self.base_url}{path}"
        req_headers = self._auth_headers(headers)
        try:
            resp = requests.request(
                method,
                url,
                headers=req_headers,
                json=json_body,
                params=params,
                files=files,
                timeout=timeout or self.timeout,
            )
        except requests.Timeout as exc:
            raise SignSpeakAPIError(
                504,
                "upstream_timeout",
                "Sign-Speak API took too long to respond. Please retry shortly.",
                error_type="overloaded_error",
            ) from exc
        except requests.RequestException as exc:
            raise SignSpeakAPIError(
                502,
                "upstream_connection_error",
                f"Could not reach Sign-Speak API: {exc}",
                error_type="api_error",
            ) from exc

        self._raise_for_upstream(resp)
        try:
            data = resp.json() if resp.content else {}
        except ValueError:
            data = {}
        return resp.status_code, data, dict(resp.headers)

    # ------------------------------------------------------------------
    # 1. Config / Catalog (GET /v1/avatars & GET /v1/models)
    # ------------------------------------------------------------------
    def get_catalog_options(self, *, force_refresh: bool = False) -> dict[str, Any]:
        """Fetch and briefly cache avatars and models from Sign-Speak v1."""
        if not self.is_configured:
            return {
                "api_configured": False,
                "api_connected": False,
                "avatars": list(DEFAULT_AVATARS),
                "models": {k: list(v) for k, v in DEFAULT_MODELS.items()},
                "voices": list(DEFAULT_VOICES),
                "defaults": self._build_defaults(DEFAULT_AVATARS, DEFAULT_MODELS),
                "sign_speak_base_url": self.base_url,
            }

        cache_key = f"{self.base_url}:{hash(self.api_key)}"
        now = time.monotonic()
        if not force_refresh:
            with _cache_lock:
                cached = _options_cache.get(cache_key)
                if cached and (now - cached[0]) < self.cache_ttl:
                    return cached[1]

        catalog_warning: str | None = None
        avatars = list(DEFAULT_AVATARS)
        models_by_modality: dict[str, list[dict[str, Any]]] = {
            k: list(v) for k, v in DEFAULT_MODELS.items()
        }
        api_connected = False

        try:
            _, avatars_raw, _ = self._request_json("GET", "/avatars", params={"limit": 100}, timeout=15.0)
            _, models_raw, _ = self._request_json("GET", "/models", timeout=15.0)
            api_connected = True

            raw_avatar_list = avatars_raw.get("data", []) if isinstance(avatars_raw, dict) else []
            if raw_avatar_list:
                avatars = [
                    {
                        "id": item.get("id"),
                        "name": item.get("name") or item.get("id"),
                        "preview_url": item.get("preview_url"),
                        "custom": bool(item.get("custom", False)),
                    }
                    for item in raw_avatar_list
                    if isinstance(item, dict) and item.get("id")
                ]

            raw_model_list = models_raw.get("data", []) if isinstance(models_raw, dict) else []
            if raw_model_list:
                grouped: dict[str, list[dict[str, Any]]] = {"slr": [], "slg": [], "asr": [], "tts": []}
                for item in raw_model_list:
                    if not isinstance(item, dict):
                        continue
                    mod = item.get("modality")
                    status = item.get("status", "active")
                    if mod in grouped and status != "retired":
                        grouped[mod].append(
                            {
                                "id": item.get("id"),
                                "modality": mod,
                                "status": status,
                                "realtime": bool(item.get("realtime", False)),
                                "snapshot": item.get("snapshot"),
                                "sizes": item.get("sizes", []),
                            }
                        )
                for mod in ("slr", "slg", "asr", "tts"):
                    if grouped[mod]:
                        models_by_modality[mod] = grouped[mod]
        except SignSpeakAPIError as exc:
            catalog_warning = exc.message

        result = {
            "api_configured": True,
            "api_connected": api_connected,
            "avatars": avatars,
            "models": models_by_modality,
            "voices": list(DEFAULT_VOICES),
            "defaults": self._build_defaults(avatars, models_by_modality),
            "sign_speak_base_url": self.base_url,
        }
        if catalog_warning:
            result["catalog_warning"] = catalog_warning

        if api_connected:
            with _cache_lock:
                _options_cache[cache_key] = (now, result)

        return result

    @staticmethod
    def _build_defaults(
        avatars: list[dict[str, Any]],
        models_by_modality: dict[str, list[dict[str, Any]]],
    ) -> dict[str, str]:
        avatar_ids = [a["id"] for a in avatars if a.get("id")]
        default_avatar = "default-female" if "default-female" in avatar_ids else (avatar_ids[0] if avatar_ids else "default-female")

        slg_models = models_by_modality.get("slg", [])
        slg_rt = next(
            (m["id"] for m in slg_models if m.get("realtime") and str(m.get("id", "")).startswith("slg.3")),
            None,
        ) or next(
            (m["id"] for m in slg_models if str(m.get("id", "")).startswith("slg.3")),
            "slg.3.md",
        )

        return {
            "avatar": default_avatar,
            "slr_model": "iris.5.glance",
            "slr_interim_model": "iris.5.glimpse",
            "slg_realtime_model": slg_rt,
            "slg_async_model": slg_rt,
            "asr_model": "asr.1",
            "voice": "default-female",
        }

    # ------------------------------------------------------------------
    # 2. Real-time WebRTC Client Secret (POST /v1/realtime/client_secrets)
    # ------------------------------------------------------------------
    def create_realtime_secret(self, options: dict[str, Any] | None = None) -> dict[str, Any]:
        """Mint a short-lived s8k_cs_... client secret with verified v1 beta flags."""
        opts = options or {}

        requested_modalities = opts.get("modalities") or ["slr", "asr", "slg"]
        modalities = [m for m in requested_modalities if m in ("slr", "asr", "slg")]
        if not modalities:
            modalities = ["slr", "asr", "slg"]

        continuous = bool(opts.get("continuous", False))
        use_sad = bool(opts.get("sign_activity_detection", True))
        autotrigger = bool(opts.get("autotrigger", True))

        slr_model = str(opts.get("slr_model") or "iris.5.glance").strip()
        interim_model = opts.get("slr_interim_model", "iris.5.glimpse")

        # Continuous recognition & Sign Activity Detection require iris.5.glance or higher
        if (continuous or use_sad) and slr_model == "iris.5.glimpse":
            slr_model = "iris.5.glance"
            interim_model = "iris.5.glimpse"

        beta_flags: list[str] = []
        session_cfg: dict[str, Any] = {"modalities": modalities}

        if "slr" in modalities:
            slr_cfg: dict[str, Any] = {
                "model": slr_model,
                "fps": 30 if opts.get("fps") == 30 else 15,
            }
            if interim_model:
                slr_cfg["interim"] = {
                    "model": str(interim_model).strip(),
                    "rate_hz": float(opts.get("interim_rate_hz", 3)),
                }
            if continuous:
                slr_cfg["continuous"] = True
                eagerness = str(opts.get("eagerness") or "balanced")
                if eagerness in ("eager", "balanced", "patient"):
                    slr_cfg["eagerness"] = eagerness
                beta_flags.append("slr-continuous")
            if use_sad:
                slr_cfg["sign_activity_detection"] = {
                    "enabled": True,
                    "autotrigger": autotrigger,
                }
                beta_flags.append("sign-activity-detection")
            session_cfg["slr"] = slr_cfg

        if "asr" in modalities:
            asr_cfg: dict[str, Any] = {"model": str(opts.get("asr_model") or "asr.1")}
            if opts.get("asr_hint"):
                asr_cfg["hint"] = str(opts["asr_hint"])[:500]
            session_cfg["asr"] = asr_cfg

        if "slg" in modalities:
            slg_model = str(opts.get("slg_model") or "slg.3.md").strip()
            if slg_model.startswith("slg.2"):
                slg_model = "slg.3.md"
            slg_cfg: dict[str, Any] = {
                "model": slg_model,
                "avatar": str(opts.get("avatar") or "default-female").strip(),
                "discourse_management": bool(opts.get("discourse_management", True)),
                "fps": min(29, max(1, int(opts.get("slg_fps", 20)))),
            }
            quality = str(opts.get("slg_quality") or "fast")
            if quality in ("standard", "fast", "veryfast", "superfast", "ultrafast"):
                slg_cfg["quality"] = quality
            _set_backdrop(slg_cfg, opts.get("background"), opts.get("background_color"))
            size = opts.get("slg_size")
            if size in ("480p", "720p"):
                slg_cfg["size"] = size
            session_cfg["slg"] = slg_cfg

        headers: dict[str, str] = {"Content-Type": "application/json"}
        if beta_flags:
            headers["Sign-Speak-Beta"] = ", ".join(beta_flags)

        expires_after = min(600, max(10, int(opts.get("expires_after_seconds", 120))))
        body = {
            "expires_after_seconds": expires_after,
            "session": session_cfg,
        }

        _, data, _ = self._request_json(
            "POST",
            "/realtime/client_secrets",
            headers=headers,
            json_body=body,
            timeout=25.0,
        )
        data["calls_url"] = f"{self.base_url}/realtime/calls"
        return data

    # ------------------------------------------------------------------
    # 3. Synchronous TTS (POST /v1/audio/speech -> audio/mpeg)
    # ------------------------------------------------------------------
    def synthesize_speech(
        self,
        text: str,
        *,
        voice: str = "default-female",
        language: str = "en",
        model: str = "tts.1",
    ) -> requests.Response:
        """Synchronously synthesize natural English speech and return streaming MP3 response."""
        clean_text = (text or "").strip()
        if not clean_text:
            raise SignSpeakAPIError(
                400,
                "invalid_parameter",
                "Text input cannot be empty.",
                error_type="invalid_request_error",
                param="input",
            )
        if len(clean_text) > 4096:
            raise SignSpeakAPIError(
                413,
                "payload_too_large",
                "Text-to-speech input exceeds Sign-Speak's 4,096 character limit.",
                error_type="invalid_request_error",
                param="input",
            )

        selected_voice = voice if voice in ("default-female", "default-male") else "default-female"
        url = f"{self.base_url}/audio/speech"
        headers = self._auth_headers({"Content-Type": "application/json", "Accept": "audio/mpeg"})
        payload = {
            "model": model or "tts.1",
            "input": clean_text,
            "voice": selected_voice,
            "language": language or "en",
        }

        try:
            resp = requests.post(url, headers=headers, json=payload, stream=True, timeout=65.0)
        except requests.Timeout as exc:
            raise SignSpeakAPIError(
                503,
                "overloaded",
                "Text-to-speech timed out (>60s). Please retry with a shorter phrase.",
                error_type="overloaded_error",
            ) from exc
        except requests.RequestException as exc:
            raise SignSpeakAPIError(
                502,
                "upstream_connection_error",
                f"Could not reach Sign-Speak TTS service: {exc}",
            ) from exc

        if not (200 <= resp.status_code < 300):
            try:
                self._raise_for_upstream(resp)
            finally:
                resp.close()

        return resp

    # ------------------------------------------------------------------
    # 4. Async Avatar Generation (POST & GET /v1/sign/generations)
    # ------------------------------------------------------------------
    def create_sign_generation(
        self,
        text: str,
        *,
        avatar: str = "default-female",
        model: str = "slg.3.md",
        background: str = "original",
        background_color: str | None = None,
    ) -> dict[str, Any]:
        clean_text = (text or "").strip()
        if not clean_text:
            raise SignSpeakAPIError(
                400,
                "invalid_parameter",
                "Please enter English text to convert into ASL.",
                error_type="invalid_request_error",
                param="input.text",
            )
        if len(clean_text) > 10000:
            raise SignSpeakAPIError(
                413,
                "payload_too_large",
                "Avatar generation text exceeds Sign-Speak's 10,000 character limit.",
                error_type="invalid_request_error",
                param="input.text",
            )

        payload: dict[str, Any] = {
            "model": (model or "slg.3.md").strip(),
            "input": {"text": clean_text},
            "avatar": (avatar or "default-female").strip(),
            "size": "720p",
        }
        _set_backdrop(payload, background, background_color)

        headers = {
            "Content-Type": "application/json",
            "Idempotency-Key": str(uuid.uuid4()),
        }
        _, data, _ = self._request_json("POST", "/sign/generations", headers=headers, json_body=payload)
        return self._normalize_generation(data)

    def _cancel_job(self, collection: str, job_id: str) -> dict[str, Any]:
        """Cancel a background job. One that has already ended answers 409 `not_cancelable`."""
        _, data, _ = self._request_json("POST", f"{collection}/{quote(job_id, safe='')}/cancel")
        return data

    def cancel_sign_generation(self, job_id: str) -> dict[str, Any]:
        return self._cancel_job("/sign/generations", job_id)

    def cancel_sign_translation(self, job_id: str) -> dict[str, Any]:
        return self._cancel_job("/sign/translations", job_id)

    def cancel_audio_transcription(self, job_id: str) -> dict[str, Any]:
        return self._cancel_job("/audio/transcriptions", job_id)

    def get_sign_generation(self, job_id: str) -> dict[str, Any]:
        _, data, _ = self._request_json("GET", f"/sign/generations/{job_id}")
        return self._normalize_generation(data)

    @staticmethod
    def _normalize_generation(data: dict[str, Any]) -> dict[str, Any]:
        output = data.get("output") if isinstance(data, dict) else None
        video_url = output.get("url") if isinstance(output, dict) else None
        normalized = dict(data) if isinstance(data, dict) else {}
        normalized["video_url"] = video_url
        return normalized

    # ------------------------------------------------------------------
    # 5 & 6 & 7. Files (POST/GET/DELETE /v1/files) + Translations + Transcriptions
    # ------------------------------------------------------------------
    def upload_file(
        self,
        filename: str,
        stream: BinaryIO | bytes,
        content_type: str = "application/octet-stream",
        *,
        purpose: str = "input",
    ) -> dict[str, Any]:
        """Upload media to POST /v1/files with `purpose` strictly BEFORE `file`."""
        safe_name = filename or "upload.bin"
        # Ordered tuple list guarantees multipart `purpose` part precedes `file` part.
        multipart_parts = [
            ("purpose", (None, purpose)),
            ("file", (safe_name, stream, content_type or "application/octet-stream")),
        ]
        _, data, _ = self._request_json(
            "POST",
            "/files",
            files=multipart_parts,
            timeout=120.0,
        )
        return data

    def get_file(self, file_id: str) -> dict[str, Any]:
        _, data, _ = self._request_json("GET", f"/files/{file_id}")
        return data

    def delete_file(self, file_id: str) -> dict[str, Any]:
        _, data, _ = self._request_json("DELETE", f"/files/{file_id}")
        return data

    def wait_for_file_ready(self, file_id: str, initial_file: dict[str, Any] | None = None) -> dict[str, Any]:
        """Poll GET /v1/files/{id} with bounded backoff until `ready` or `rejected`."""
        meta = initial_file or self.get_file(file_id)
        status = meta.get("status")
        if status == "ready":
            return meta
        if status == "rejected":
            err = meta.get("error") or {}
            raise SignSpeakAPIError(
                422,
                str(err.get("code") or "unsupported_media"),
                str(err.get("message") or "Sign-Speak rejected the uploaded media file."),
                error_type="invalid_request_error",
                extra={"file_id": file_id},
            )

        for delay in self.file_poll_delays:
            if delay > 0:
                time.sleep(delay)
            meta = self.get_file(file_id)
            status = meta.get("status")
            if status == "ready":
                return meta
            if status == "rejected":
                err = meta.get("error") or {}
                raise SignSpeakAPIError(
                    422,
                    str(err.get("code") or "unsupported_media"),
                    str(err.get("message") or "Sign-Speak rejected the uploaded media file."),
                    error_type="invalid_request_error",
                    extra={"file_id": file_id},
                )

        # Still processing after bounded wait window — return gracefully so worker never blocks
        return meta

    def create_sign_translation(
        self,
        file_id: str,
        *,
        model: str = "iris.5.glance",
        hint: str | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "model": (model or "iris.5.glance").strip(),
            "input": {"file_id": file_id},
            "response_format": "json",
        }
        if hint:
            payload["hint"] = hint.strip()[:500]

        headers = {
            "Content-Type": "application/json",
            "Idempotency-Key": str(uuid.uuid4()),
        }
        _, data, _ = self._request_json("POST", "/sign/translations", headers=headers, json_body=payload)
        data["file_id"] = file_id
        return data

    def get_sign_translation(self, job_id: str) -> dict[str, Any]:
        _, data, _ = self._request_json("GET", f"/sign/translations/{job_id}")
        return data

    def create_audio_transcription(
        self,
        file_id: str,
        *,
        model: str = "asr.1",
        language: str = "en",
        hint: str | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "model": (model or "asr.1").strip(),
            "input": {"file_id": file_id},
            "language": language or "en",
            "response_format": "json",
        }
        if hint:
            payload["hint"] = hint.strip()[:500]

        headers = {
            "Content-Type": "application/json",
            "Idempotency-Key": str(uuid.uuid4()),
        }
        _, data, _ = self._request_json("POST", "/audio/transcriptions", headers=headers, json_body=payload)
        data["file_id"] = file_id
        return data

    def get_audio_transcription(self, job_id: str) -> dict[str, Any]:
        _, data, _ = self._request_json("GET", f"/audio/transcriptions/{job_id}")
        return data
