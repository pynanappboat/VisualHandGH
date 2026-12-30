"""Secure Flask API Proxy Blueprint (/api/...)."""

from __future__ import annotations

from contextlib import contextmanager
from typing import Any

from flask import Blueprint, Response, current_app, jsonify, request, stream_with_context

from app.services.ai_providers import AIProviderError, chat_with_provider, get_configured_providers
from app.services.khaya import khaya_options
from app.services.sign_speak import SignSpeakAPIError, SignSpeakClient

api_bp = Blueprint("api", __name__)


def _get_sign_speak_client() -> SignSpeakClient:
    return SignSpeakClient(
        api_key=current_app.config.get("SIGN_SPEAK_SECRET_KEY", ""),
        base_url=current_app.config.get("SIGN_SPEAK_BASE_URL", "https://api.sign-speak.com/v1"),
        cache_ttl=int(current_app.config.get("SIGN_SPEAK_OPTIONS_CACHE_TTL", 300)),
        file_poll_delays=current_app.config.get("SIGN_SPEAK_FILE_POLL_DELAYS", (0.5, 1.0, 1.5, 2.0)),
    )


def _error_response(exc: SignSpeakAPIError) -> tuple[Response, int]:
    resp = jsonify(exc.to_response_dict())
    if exc.retry_after is not None:
        resp.headers["Retry-After"] = str(exc.retry_after)
    return resp, exc.status_code


@api_bp.get("/health")
def health_check():
    client = _get_sign_speak_client()
    return (
        jsonify(
            {
                "status": "ok",
                "service": "VisualHandGH",
                "api_configured": client.is_configured,
                "ai_providers": get_configured_providers(current_app.config),
            }
        ),
        200,
    )


@api_bp.get("/config/options")
def get_config_options():
    """Fetch and briefly cache Sign-Speak avatars/models plus AI provider and language availability."""
    client = _get_sign_speak_client()
    force = request.args.get("refresh") in ("1", "true")
    options = client.get_catalog_options(force_refresh=force)
    options["ai_providers"] = get_configured_providers(current_app.config)
    options.update(khaya_options(current_app.config))
    return jsonify(options), 200


@api_bp.post("/realtime/token")
def create_realtime_token():
    """Mint a short-lived Sign-Speak WebRTC client secret (s8k_cs_...)."""
    client = _get_sign_speak_client()
    payload = request.get_json(silent=True) or {}
    try:
        token_data = client.create_realtime_secret(payload)
        return jsonify(token_data), 201
    except SignSpeakAPIError as exc:
        return _error_response(exc)


@api_bp.post("/tts")
def text_to_speech():
    """Proxy POST /v1/audio/speech synchronously and stream MP3 audio."""
    client = _get_sign_speak_client()
    payload = request.get_json(silent=True) or {}
    text = str(payload.get("text") or payload.get("input") or "")
    voice = str(payload.get("voice") or "default-female")
    language = str(payload.get("language") or "en")

    try:
        upstream = client.synthesize_speech(text, voice=voice, language=language)
    except SignSpeakAPIError as exc:
        return _error_response(exc)

    def generate():
        try:
            for chunk in upstream.iter_content(chunk_size=16384):
                if chunk:
                    yield chunk
        finally:
            upstream.close()

    return Response(
        stream_with_context(generate()),
        status=200,
        mimetype="audio/mpeg",
        headers={
            "Cache-Control": "no-store",
            "Content-Disposition": 'inline; filename="VisualHandGH-speech.mp3"',
        },
    )


@api_bp.post("/avatar/generate")
def generate_avatar():
    """Queue async POST /v1/sign/generations (202 queued)."""
    client = _get_sign_speak_client()
    payload = request.get_json(silent=True) or {}
    try:
        job = client.create_sign_generation(
            text=str(payload.get("text") or ""),
            avatar=str(payload.get("avatar") or "default-female"),
            model=str(payload.get("model") or "slg.3.md"),
            background=str(payload.get("background") or "original"),
            background_color=payload.get("background_color"),
        )
        return jsonify(job), 202
    except SignSpeakAPIError as exc:
        return _error_response(exc)


@api_bp.get("/avatar/status/<job_id>")
def avatar_status(job_id: str):
    """Poll GET /v1/sign/generations/{job_id}."""
    client = _get_sign_speak_client()
    try:
        job = client.get_sign_generation(job_id)
        return jsonify(job), 200
    except SignSpeakAPIError as exc:
        return _error_response(exc)


@api_bp.post("/avatar/cancel/<job_id>")
def avatar_cancel(job_id: str):
    """Proxy POST /v1/sign/generations/{job_id}/cancel."""
    client = _get_sign_speak_client()
    try:
        return jsonify(client.cancel_sign_generation(job_id)), 200
    except SignSpeakAPIError as exc:
        return _error_response(exc)


@contextmanager
def _report_stored_file(file_id: str):
    """If a step after the upload fails, tell the page which file is still stored, so the user can delete it."""
    try:
        yield
    except SignSpeakAPIError as exc:
        # `file_id` is only set for a rejected file, and Sign-Speak deletes those itself
        if "file_id" not in exc.extra:
            exc.extra["stored_file_id"] = file_id
        raise


def _upload_and_prepare_file(client: SignSpeakClient) -> tuple[str, dict[str, Any] | None]:
    """Upload multipart `file` (purpose before file) or accept existing `file_id`, then wait for ready."""
    if request.is_json:
        body = request.get_json(silent=True) or {}
        existing_file_id = str(body.get("file_id") or "").strip()
        if not existing_file_id:
            raise SignSpeakAPIError(
                400,
                "invalid_parameter",
                "Provide either a media file upload or an existing file_id.",
                error_type="invalid_request_error",
                param="file",
            )
        with _report_stored_file(existing_file_id):
            meta = client.wait_for_file_ready(existing_file_id)
        if meta.get("status") != "ready":
            return existing_file_id, meta
        return existing_file_id, None

    upload = request.files.get("file")
    if not upload or not upload.filename:
        raise SignSpeakAPIError(
            400,
            "invalid_parameter",
            "No media file was uploaded. Record a clip or choose a file first.",
            error_type="invalid_request_error",
            param="file",
        )

    uploaded = client.upload_file(
        filename=upload.filename,
        stream=upload.stream,
        content_type=upload.mimetype or "application/octet-stream",
        purpose="input",
    )
    file_id = str(uploaded.get("id") or "")
    if not file_id:
        raise SignSpeakAPIError(502, "invalid_file_response", "Sign-Speak did not return a file_id.")

    with _report_stored_file(file_id):
        meta = client.wait_for_file_ready(file_id, initial_file=uploaded)
    if meta.get("status") != "ready":
        return file_id, meta
    return file_id, None


@api_bp.post("/translate/video")
def translate_video():
    """Upload ASL video (purpose before file), poll until ready, then submit POST /v1/sign/translations."""
    client = _get_sign_speak_client()
    model = (
        (request.get_json(silent=True) or {}).get("model")
        if request.is_json
        else request.form.get("model")
    ) or "iris.5.glance"
    hint = (
        (request.get_json(silent=True) or {}).get("hint")
        if request.is_json
        else request.form.get("hint")
    )

    try:
        file_id, pending_meta = _upload_and_prepare_file(client)
        if pending_meta is not None:
            return (
                jsonify(
                    {
                        "phase": "file_processing",
                        "status": pending_meta.get("status", "processing"),
                        "file_id": file_id,
                        "model": model,
                    }
                ),
                202,
            )
        with _report_stored_file(file_id):
            job = client.create_sign_translation(file_id=file_id, model=str(model), hint=hint)
        return jsonify(job), 202
    except SignSpeakAPIError as exc:
        return _error_response(exc)


@api_bp.get("/translate/status/<job_id>")
def translate_status(job_id: str):
    """Poll GET /v1/sign/translations/{job_id}."""
    client = _get_sign_speak_client()
    try:
        job = client.get_sign_translation(job_id)
        return jsonify(job), 200
    except SignSpeakAPIError as exc:
        return _error_response(exc)


@api_bp.post("/translate/cancel/<job_id>")
def translate_cancel(job_id: str):
    """Proxy POST /v1/sign/translations/{job_id}/cancel."""
    client = _get_sign_speak_client()
    try:
        return jsonify(client.cancel_sign_translation(job_id)), 200
    except SignSpeakAPIError as exc:
        return _error_response(exc)


@api_bp.post("/transcribe/audio")
def transcribe_audio():
    """Upload spoken audio (purpose before file), poll until ready, then submit POST /v1/audio/transcriptions."""
    client = _get_sign_speak_client()
    model = (
        (request.get_json(silent=True) or {}).get("model")
        if request.is_json
        else request.form.get("model")
    ) or "asr.1"
    language = (
        (request.get_json(silent=True) or {}).get("language")
        if request.is_json
        else request.form.get("language")
    ) or "en"
    hint = (
        (request.get_json(silent=True) or {}).get("hint")
        if request.is_json
        else request.form.get("hint")
    )

    try:
        file_id, pending_meta = _upload_and_prepare_file(client)
        if pending_meta is not None:
            return (
                jsonify(
                    {
                        "phase": "file_processing",
                        "status": pending_meta.get("status", "processing"),
                        "file_id": file_id,
                        "model": model,
                    }
                ),
                202,
            )
        with _report_stored_file(file_id):
            job = client.create_audio_transcription(
                file_id=file_id,
                model=str(model),
                language=str(language),
                hint=hint,
            )
        return jsonify(job), 202
    except SignSpeakAPIError as exc:
        return _error_response(exc)


@api_bp.get("/transcribe/status/<job_id>")
def transcribe_status(job_id: str):
    """Poll GET /v1/audio/transcriptions/{job_id}."""
    client = _get_sign_speak_client()
    try:
        job = client.get_audio_transcription(job_id)
        return jsonify(job), 200
    except SignSpeakAPIError as exc:
        return _error_response(exc)


@api_bp.post("/transcribe/cancel/<job_id>")
def transcribe_cancel(job_id: str):
    """Proxy POST /v1/audio/transcriptions/{job_id}/cancel."""
    client = _get_sign_speak_client()
    try:
        return jsonify(client.cancel_audio_transcription(job_id)), 200
    except SignSpeakAPIError as exc:
        return _error_response(exc)


@api_bp.get("/files/<file_id>")
def get_uploaded_file(file_id: str):
    """Proxy GET /v1/files/{file_id} for client-side readiness checks on very large files."""
    client = _get_sign_speak_client()
    try:
        meta = client.get_file(file_id)
        return jsonify(meta), 200
    except SignSpeakAPIError as exc:
        return _error_response(exc)


@api_bp.delete("/files/<file_id>")
def delete_uploaded_file(file_id: str):
    """Proxy DELETE /v1/files/{file_id} for one-click privacy cleanup."""
    client = _get_sign_speak_client()
    try:
        result = client.delete_file(file_id)
        return jsonify(result), 200
    except SignSpeakAPIError as exc:
        return _error_response(exc)


@api_bp.post("/ai/chat")
def ai_chat():
    """Unified server-side AI proxy for Gemini, ChatGPT, and Claude."""
    payload = request.get_json(silent=True) or {}
    provider = str(payload.get("provider") or "gemini")
    prompt = str(payload.get("prompt") or "")
    history = payload.get("history")

    try:
        result = chat_with_provider(current_app.config, provider=provider, prompt=prompt, history=history)
        return jsonify(result), 200
    except AIProviderError as exc:
        return jsonify(exc.to_response_dict()), exc.status_code
