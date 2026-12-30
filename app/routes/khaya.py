"""Khaya AI proxy (/api/khaya/...): Asante Twi, Fante, Ga and Ewe. English stays with Sign-Speak in api.py."""

from __future__ import annotations

from flask import Blueprint, Response, current_app, jsonify, request, stream_with_context

from app.services.khaya import ENGLISH, MAX_AUDIO_BYTES, KhayaAPIError, KhayaClient, recording_too_large

khaya_bp = Blueprint("khaya", __name__)


def _client() -> KhayaClient:
    return KhayaClient(current_app.config["KHAYA_API_KEY"], base_url=current_app.config["KHAYA_BASE_URL"])


@khaya_bp.errorhandler(KhayaAPIError)
def _error_response(exc: KhayaAPIError) -> tuple[Response, int]:
    resp = jsonify(exc.to_response_dict())
    if exc.retry_after is not None:
        resp.headers["Retry-After"] = str(exc.retry_after)
    return resp, exc.status_code


def _json_body() -> dict:
    payload = request.get_json(silent=True)
    return payload if isinstance(payload, dict) else {}


@khaya_bp.post("/translate")
def translate():
    """{text, source_language, target_language}: one of the two languages is English."""
    payload = _json_body()
    return jsonify(
        _client().translate(payload.get("text"), payload.get("source_language"), payload.get("target_language"))
    )


@khaya_bp.post("/tts")
def text_to_speech():
    """{text, language, speaker_id}: streams MP3. English is refused."""
    payload = _json_body()
    upstream = _client().synthesize(payload.get("text"), payload.get("language"), payload.get("speaker_id") or "female")

    def generate():
        try:
            for chunk in upstream.iter_content(chunk_size=16384):
                if chunk:
                    yield chunk
        finally:
            upstream.close()

    return Response(
        stream_with_context(generate()),
        mimetype="audio/mpeg",  # Khaya calls it audio/mp3, which not every browser knows
        headers={
            "Cache-Control": "no-store",
            "Content-Disposition": 'inline; filename="visualhandgh-speech.mp3"',
        },
    )


@khaya_bp.post("/asr")
def speech_to_text():
    """The recording itself is the body, so the choices are in the address: ?language=twi&translate_to_english=true"""
    if (request.content_length or 0) > MAX_AUDIO_BYTES:
        raise recording_too_large()
    language = request.args.get("language")
    client = _client()
    # Without parameters such as ";codecs=opus", which Khaya does not document
    local_text = client.transcribe(request.get_data(cache=False), request.mimetype, language)

    result = {"local_text": local_text, "english_text": None, "language": language, "no_speech": not local_text}
    if local_text and request.args.get("translate_to_english") in ("1", "true"):
        try:
            result["english_text"] = client.translate(local_text, language, ENGLISH)["text"]
        except KhayaAPIError as exc:
            # The speech is already paid for, so its text is not thrown away. The page can ask for the English again.
            result["translation_error"] = exc.to_response_dict()
    return jsonify(result)
