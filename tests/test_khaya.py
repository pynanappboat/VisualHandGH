"""Unit tests for the Khaya AI proxy (/api/khaya/...). Khaya itself is always a mock: no test uses credits."""

from __future__ import annotations

from unittest.mock import MagicMock, patch

import pytest
import requests

LOCAL = ["twi", "fat", "gaa", "ewe"]
KEY = "test-khaya-key-secret"
POST = "app.services.khaya.requests.post"


def _answer(status: int = 200, body=None, headers: dict | None = None):
    resp = MagicMock()
    resp.status_code = status
    resp.headers = headers or {}
    if body is None:
        resp.json.side_effect = ValueError("not JSON")
    else:
        resp.json.return_value = body
    return resp


def _sound(chunks: list[bytes], content_type: str = "audio/mp3"):
    resp = _answer(headers={"Content-Type": content_type})
    resp.iter_content.return_value = chunks
    return resp


def _translate(client, source="eng", target="twi", text="Hello, how are you?"):
    return client.post(
        "/api/khaya/translate", json={"text": text, "source_language": source, "target_language": target}
    )


def _transcribe(client, query="language=twi", data=b"\x1aE\xdf\xa3sound", content_type="audio/webm"):
    return client.post(f"/api/khaya/asr?{query}", data=data, content_type=content_type)


# --------------------------------------------------------------------------- translate
@pytest.mark.parametrize("language", LOCAL)
@pytest.mark.parametrize("to_english", [False, True])
def test_translate_uses_bearer_key_and_v1_address(client, language, to_english):
    source, target = (language, "eng") if to_english else ("eng", language)
    khaya = _answer(body={"text": " done ", "source_language": source, "target_language": target, "warnings": []})
    with patch(POST, return_value=khaya) as post:
        resp = _translate(client, source, target)

    assert resp.status_code == 200
    assert resp.get_json() == {"text": "done", "source_language": source, "target_language": target}
    assert post.call_args.args == ("https://api.khaya.ai/translate/v1/translate",)
    assert post.call_args.kwargs["headers"] == {"Authorization": f"Bearer {KEY}"}
    assert post.call_args.kwargs["json"] == {
        "text": "Hello, how are you?",
        "source_language": source,
        "target_language": target,
    }


def test_translate_keeps_ghanaian_letters_and_joins_accents(client):
    letters = "Ɛ ɛ Ɔ ɔ Ʋ ʋ Ɖ ɖ Ŋ ŋ Ƒ ƒ Ɣ ɣ"
    with patch(POST, return_value=_answer(body={"text": "Woezɔ, aleke nèle?"})) as post:
        resp = _translate(client, "ewe", "eng", f"{letters} ne\u0300le")
    assert post.call_args.kwargs["json"]["text"] == f"{letters} n\u00e8le"
    assert resp.get_json()["text"] == "Woezɔ, aleke nèle?"


def test_translate_also_reads_the_bare_text_of_khayas_older_format(client):
    with patch(POST, return_value=_answer(body="Maakye")):
        assert _translate(client).get_json()["text"] == "Maakye"


@pytest.mark.parametrize(
    ("source", "target"),
    [("eng", "atw"), ("atw", "eng"), ("eng", "yor"), ("en", "twi"), ("eng", None), ("eng", "eng"), ("twi", "ewe")],
)
def test_translate_refuses_other_languages_and_pairs(client, source, target):
    with patch(POST) as post:
        resp = _translate(client, source, target)
    assert resp.status_code == 400
    assert resp.get_json()["error"]["code"] in ("unsupported_language", "unsupported_language_pair")
    post.assert_not_called()


# --------------------------------------------------------------------------- voice
@pytest.mark.parametrize("speaker", ["female", "male_low", "male_high"])
def test_tts_streams_mp3_with_the_type_browsers_know(client, speaker):
    khaya = _sound([b"ID3first", b"", b"second"])
    with patch(POST, return_value=khaya) as post:
        resp = client.post(
            "/api/khaya/tts", json={"text": "Akwaaba, wo ho te sɛn?", "language": "twi", "speaker_id": speaker}
        )

    assert resp.status_code == 200
    assert resp.mimetype == "audio/mpeg"
    assert resp.is_streamed
    assert resp.data == b"ID3firstsecond"
    khaya.close.assert_called_once()
    assert post.call_args.args == ("https://api.khaya.ai/tts/v1/synthesize",)
    assert post.call_args.kwargs["headers"]["Authorization"] == f"Bearer {KEY}"
    assert post.call_args.kwargs["stream"] is True
    assert post.call_args.kwargs["json"] == {
        "text": "Akwaaba, wo ho te sɛn?",
        "language": "twi",
        "speaker_id": speaker,
        "stream": True,
        "format": "mp3",
    }


def test_tts_uses_the_female_voice_when_none_is_chosen(client):
    with patch(POST, return_value=_sound([b"x"])) as post:
        client.post("/api/khaya/tts", json={"text": "Woezɔ", "language": "ewe"})
    assert post.call_args.kwargs["json"]["speaker_id"] == "female"


def test_tts_does_not_pass_on_something_that_is_not_sound(client):
    with patch(POST, return_value=_sound([b"<html>"], "text/html")):
        resp = client.post("/api/khaya/tts", json={"text": "Woezɔ", "language": "ewe"})
    assert resp.status_code == 502
    assert resp.get_json()["error"]["code"] == "upstream_error"


# --------------------------------------------------------------------------- speech to text
def test_asr_forwards_the_same_bytes_and_a_plain_content_type(client):
    sound = bytes(range(256)) * 40
    with patch(POST, return_value=_answer(body={"text": "Me din de Kofi."})) as post:
        resp = _transcribe(client, data=sound, content_type="audio/webm;codecs=opus")

    assert resp.status_code == 200
    assert resp.get_json() == {
        "local_text": "Me din de Kofi.",
        "english_text": None,
        "language": "twi",
        "no_speech": False,
    }
    assert post.call_count == 1  # translating is only done when it is asked for
    assert post.call_args.args == ("https://api.khaya.ai/asr/v1/transcribe",)
    assert post.call_args.kwargs["params"] == {"language": "twi"}
    assert post.call_args.kwargs["data"] == sound
    assert post.call_args.kwargs["headers"] == {"Authorization": f"Bearer {KEY}", "Content-Type": "audio/webm"}


@pytest.mark.parametrize("language", LOCAL)
def test_asr_can_translate_to_english_in_the_same_request(client, language):
    answers = [_answer(body={"text": "Te oyɔɔ tɛŋŋ?"}), _answer(body={"text": "How are you?"})]
    with patch(POST, side_effect=answers) as post:
        resp = _transcribe(client, f"language={language}&translate_to_english=true")
    assert resp.get_json() == {
        "local_text": "Te oyɔɔ tɛŋŋ?",
        "english_text": "How are you?",
        "language": language,
        "no_speech": False,
    }
    assert post.call_args.kwargs["json"] == {
        "text": "Te oyɔɔ tɛŋŋ?",
        "source_language": language,
        "target_language": "eng",
    }


def test_asr_without_speech_buys_no_translation(client):
    with patch(POST, return_value=_answer(body={"text": "  "})) as post:
        resp = _transcribe(client, "language=gaa&translate_to_english=true")
    assert resp.status_code == 200
    assert resp.get_json()["no_speech"] is True
    assert post.call_count == 1


def test_asr_keeps_the_paid_text_when_only_the_translation_fails(client):
    limit = _answer(429, {"detail": {"error": "RATE_LIMIT_EXCEEDED", "retry_after_seconds": 42}})
    with patch(POST, side_effect=[_answer(body={"text": "Medaase"}), limit]):
        resp = _transcribe(client, "language=twi&translate_to_english=true")
    data = resp.get_json()
    assert resp.status_code == 200
    assert data["local_text"] == "Medaase"
    assert data["english_text"] is None
    assert data["translation_error"]["error"]["code"] == "rate_limit_exceeded"
    assert data["translation_error"]["retry_after"] == 42


def test_asr_refuses_wrong_type_empty_and_too_large(client):
    with patch(POST) as post, patch("app.services.khaya.MAX_AUDIO_BYTES", 10), patch("app.routes.khaya.MAX_AUDIO_BYTES", 10):
        assert _transcribe(client, content_type="application/json", data=b"{}").status_code == 415
        assert _transcribe(client, data=b"").status_code == 400
        too_large = _transcribe(client, data=b"x" * 11)
    assert too_large.status_code == 413
    assert "25 MB" in too_large.get_json()["error"]["message"]
    post.assert_not_called()


# --------------------------------------------------------------------------- English stays with Sign-Speak
@pytest.mark.parametrize("language", ["eng", "en", "atw", "", None])
def test_english_and_unsupported_languages_never_reach_khaya(client, language):
    with patch(POST) as post:
        voice = client.post("/api/khaya/tts", json={"text": "Hello", "language": language})
        speech = _transcribe(client, f"language={language}" if language is not None else "")
    assert voice.status_code == speech.status_code == 400
    assert voice.get_json()["error"]["code"] == speech.get_json()["error"]["code"] == "unsupported_language"
    post.assert_not_called()


def test_english_routes_never_use_khaya(client):
    """/api/tts keeps its own service, its own key and its own request."""
    sound = _sound([b"ID3"], "audio/mpeg")
    with patch("app.services.sign_speak.requests.post", return_value=sound) as post:
        assert client.post("/api/tts", json={"text": "Hello"}).status_code == 200
    assert post.call_args.args == ("https://api.sign-speak.com/v1/audio/speech",)
    assert KEY not in str(post.call_args)


# --------------------------------------------------------------------------- errors
def _all_three(client):
    yield _translate(client)
    yield client.post("/api/khaya/tts", json={"text": "Akwaaba", "language": "twi"})
    yield _transcribe(client)


@pytest.mark.parametrize(
    ("status", "body", "code", "words"),
    [
        (402, {"detail": {"error": "INSUFFICIENT_CREDITS", "balance": 0, "estimated_cost": 12}}, "insufficient_credits", "credits are used up"),
        (403, {"detail": {"error": "SUBSCRIPTION_PAYMENT_REQUIRED"}}, "subscription_payment_required", "overdue"),
        (401, {"detail": "NOT_AUTHENTICATED"}, "not_authenticated", "did not accept the key"),
        (413, {"detail": "REQUEST_BODY_TOO_LARGE"}, "request_body_too_large", "too large"),
        (415, {"detail": {"error": "UNSUPPORTED_MEDIA_TYPE"}}, "unsupported_media_type", "cannot read this sound"),
        (422, {"detail": {"error": "VALIDATION_FAILED", "details": [{"code": "TEXT_TOO_LONG", "target": "text"}]}}, "text_too_long", "too long"),
        (400, {"detail": {"error": "VALIDATION_FAILED", "message": "Bad.", "details": [{"code": "INVALID_AUDIO_FORMAT"}]}}, "invalid_audio_format", "cannot read this sound"),
        (422, {"detail": "The field is wrong."}, "http_422", "The field is wrong."),
        (405, None, "http_405", "did not accept this"),
        (503, {"detail": {"error": "SERVICE_UNAVAILABLE"}}, "service_unavailable", "not working right now"),
    ],
)
def test_every_kind_of_khaya_error_becomes_the_apps_own_format(client, status, body, code, words):
    with patch(POST, side_effect=lambda *a, **k: _answer(status, body, {"X-Correlation-ID": "abc"})):
        for resp in _all_three(client):
            data = resp.get_json()
            assert resp.status_code == status
            assert data["error"]["code"] == code
            assert words in data["error"]["message"]
            assert data["request_id"] == "abc"
            assert data.get("suggest_demo", False) is (status == 402)


@pytest.mark.parametrize(
    ("headers", "wait", "words"), [({"Retry-After": "7"}, 7, "in 7 seconds"), ({}, 1500, "in about 25 minutes")]
)
def test_the_limit_says_when_khaya_works_again(client, headers, wait, words):
    body = {"detail": {"error": "RATE_LIMIT_EXCEEDED", "violated_limit": "rate_limit_per_minute", "retry_after_seconds": 1500}}
    with patch(POST, side_effect=lambda *a, **k: _answer(429, body, headers)):
        for resp in _all_three(client):
            assert resp.status_code == 429
            assert resp.headers["Retry-After"] == str(wait)
            assert resp.get_json()["retry_after"] == wait
            assert words in resp.get_json()["error"]["message"]


def test_khaya_not_reached_gives_a_plain_message_without_details(client):
    for problem, status in ((requests.Timeout(), 504), (requests.ConnectionError("https://secret.internal"), 502)):
        with patch(POST, side_effect=problem):
            for resp in _all_three(client):
                assert resp.status_code == status
                assert "secret.internal" not in resp.get_data(as_text=True)


def test_without_a_key_nothing_is_sent_and_demo_mode_is_offered(unconfigured_client):
    with patch(POST) as post:
        for resp in _all_three(unconfigured_client):
            assert resp.status_code == 503
            assert resp.get_json()["error"]["code"] == "khaya_not_configured"
            assert resp.get_json()["suggest_demo"] is True
    post.assert_not_called()


# --------------------------------------------------------------------------- options for the page
def test_options_list_the_languages_and_never_the_key(client, unconfigured_client):
    with patch("app.services.sign_speak.requests.request", side_effect=requests.ConnectionError()):
        resp = client.get("/api/config/options")
    data = resp.get_json()
    assert data["khaya_configured"] is True
    assert data["khaya_speakers"] == ["female", "male_low", "male_high"]
    assert [(lang["code"], lang["provider"]) for lang in data["supported_languages"]] == [
        ("eng", "sign-speak"),
        *((code, "khaya") for code in LOCAL),
    ]
    assert {"ai_providers", "avatars", "models", "defaults", "api_configured"} <= data.keys()
    assert KEY not in resp.get_data(as_text=True)
    assert unconfigured_client.get("/api/config/options").get_json()["khaya_configured"] is False


def test_the_key_is_in_no_page(client):
    for path in ("/", "/live", "/text-to-speech", "/speech-to-text"):
        assert KEY not in client.get(path).get_data(as_text=True)
