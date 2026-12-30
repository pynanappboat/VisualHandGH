"""Unit tests for VisualHandGH Flask API Proxy Blueprint (/api/...)."""

from __future__ import annotations

import io
from unittest.mock import MagicMock, patch

import pytest


def _mock_json_response(status_code: int, payload: dict, headers: dict | None = None):
    resp = MagicMock()
    resp.status_code = status_code
    resp.headers = headers or {"request-id": "req_test_123"}
    resp.json.return_value = payload
    resp.content = b"{}"
    resp.text = str(payload)
    return resp


def test_config_options_caches_avatars_and_models_and_reports_providers(client):
    avatars_resp = _mock_json_response(
        200,
        {
            "object": "list",
            "has_more": False,
            "data": [
                {"id": "default-female", "object": "avatar", "name": "Maya"},
                {"id": "v2-subject-1", "object": "avatar", "name": "Marcus v2"},
            ],
        },
    )
    models_resp = _mock_json_response(
        200,
        {
            "object": "list",
            "has_more": False,
            "data": [
                {"id": "iris.5.glance", "object": "model", "modality": "slr", "status": "active", "realtime": True},
                {"id": "slg.3.md", "object": "model", "modality": "slg", "status": "active", "realtime": True},
                {"id": "asr.1", "object": "model", "modality": "asr", "status": "active", "realtime": True},
            ],
        },
    )

    with patch("app.services.sign_speak.requests.request", side_effect=[avatars_resp, models_resp]) as mock_req:
        r1 = client.get("/api/config/options")
        r2 = client.get("/api/config/options")

    assert r1.status_code == 200
    assert r2.status_code == 200
    # Cached after first call — upstream called only twice (avatars + models), NOT four times
    assert mock_req.call_count == 2

    data = r1.get_json()
    assert data["api_configured"] is True
    assert data["api_connected"] is True
    assert data["ai_providers"] == {"gemini": True, "openai": True, "claude": True}
    assert any(a["id"] == "default-female" for a in data["avatars"])
    assert data["defaults"]["slg_realtime_model"] == "slg.3.md"
    # Verify no secret leaked in response
    raw_text = r1.get_data(as_text=True)
    assert "s8k_sk_test_secret_never_leak" not in raw_text
    assert "test-gemini-key-secret" not in raw_text


def test_config_options_when_unconfigured_returns_defaults(unconfigured_client):
    resp = unconfigured_client.get("/api/config/options")
    assert resp.status_code == 200
    data = resp.get_json()
    assert data["api_configured"] is False
    assert data["ai_providers"] == {"gemini": False, "openai": False, "claude": False}
    assert len(data["avatars"]) >= 2


def test_realtime_token_sends_beta_header_and_enforces_slr_floor(client):
    upstream = _mock_json_response(
        201,
        {
            "id": "cs_test_1",
            "object": "realtime.client_secret",
            "client_secret": {"value": "s8k_cs_ephemeral_123", "expires_at": 1800000000},
            "session": {"modalities": ["slr", "asr", "slg"]},
            "ice_servers": [{"urls": ["stun:stun.cloudflare.com:3478"]}],
        },
    )

    with patch("app.services.sign_speak.requests.request", return_value=upstream) as mock_req:
        resp = client.post(
            "/api/realtime/token",
            json={
                "avatar": "default-female",
                "slr_model": "iris.5.glimpse",  # Should auto-upgrade final to iris.5.glance when continuous+SAD enabled
                "slg_model": "slg.3.md",
                "continuous": True,
                "sign_activity_detection": True,
                "autotrigger": True,
            },
        )

    assert resp.status_code == 201
    body = resp.get_json()
    assert body["client_secret"]["value"] == "s8k_cs_ephemeral_123"
    assert body["calls_url"] == "https://api.sign-speak.com/v1/realtime/calls"

    _, kwargs = mock_req.call_args
    assert kwargs["headers"]["Authorization"] == "Bearer s8k_sk_test_secret_never_leak"
    assert kwargs["headers"]["Sign-Speak-Beta"] == "slr-continuous, sign-activity-detection"

    sent_session = kwargs["json"]["session"]
    assert set(sent_session["modalities"]) == {"slr", "asr", "slg"}
    assert sent_session["slr"]["model"] == "iris.5.glance"
    assert sent_session["slr"]["interim"]["model"] == "iris.5.glimpse"
    assert sent_session["slr"]["continuous"] is True
    assert sent_session["slr"]["sign_activity_detection"] == {"enabled": True, "autotrigger": True}
    assert sent_session["asr"]["model"] == "asr.1"
    assert sent_session["slg"]["model"] == "slg.3.md"
    assert sent_session["slg"]["discourse_management"] is True


def test_realtime_token_leaves_continuous_mode_off_unless_asked(client):
    upstream = _mock_json_response(201, {"client_secret": {"value": "s8k_cs_1", "expires_at": 1800000000}, "ice_servers": []})

    for asked in ({}, {"continuous": False}):
        with patch("app.services.sign_speak.requests.request", return_value=upstream) as mock_req:
            resp = client.post("/api/realtime/token", json={"slr_model": "iris.5.glimpse", **asked})
        assert resp.status_code == 201
        _, kwargs = mock_req.call_args
        assert kwargs["headers"]["Sign-Speak-Beta"] == "sign-activity-detection"

        slr = kwargs["json"]["session"]["slr"]
        assert "continuous" not in slr and "eagerness" not in slr
        assert slr["model"] == "iris.5.glance"  # starting and stopping by itself still needs at least this one
        assert slr["interim"]["model"] == "iris.5.glimpse"
        assert slr["sign_activity_detection"] == {"enabled": True, "autotrigger": True}


def test_realtime_token_handles_402_and_403_beta_required(client):
    err_402 = _mock_json_response(
        402,
        {
            "error": {"type": "permission_error", "code": "insufficient_credits", "message": "No credits left"},
            "request_id": "req_402",
        },
    )
    with patch("app.services.sign_speak.requests.request", return_value=err_402):
        r402 = client.post("/api/realtime/token", json={})
    assert r402.status_code == 402
    data402 = r402.get_json()
    assert data402["error"]["code"] == "insufficient_credits"
    assert data402["suggest_demo"] is True

    err_403 = _mock_json_response(
        403,
        {
            "error": {"type": "permission_error", "code": "beta_required", "message": "Missing Sign-Speak-Beta"},
            "request_id": "req_403",
        },
    )
    with patch("app.services.sign_speak.requests.request", return_value=err_403):
        r403 = client.post("/api/realtime/token", json={})
    assert r403.status_code == 403
    assert r403.get_json()["error"]["code"] == "beta_required"


def test_tts_streams_mp3_audio_mpeg(client):
    fake_mp3 = b"ID3\x04\x00\x00\x00\x00\x00\x00fake-mp3-stream-bytes"
    upstream = MagicMock()
    upstream.status_code = 200
    upstream.headers = {"Content-Type": "audio/mpeg"}
    upstream.iter_content.return_value = [fake_mp3[:10], fake_mp3[10:]]
    upstream.close = MagicMock()

    with patch("app.services.sign_speak.requests.post", return_value=upstream) as mock_post:
        resp = client.post("/api/tts", json={"text": "Hello from VisualHandGH!", "voice": "default-male"})

    assert resp.status_code == 200
    assert resp.mimetype == "audio/mpeg"
    assert resp.data == fake_mp3
    upstream.close.assert_called_once()

    _, kwargs = mock_post.call_args
    assert kwargs["json"]["input"] == "Hello from VisualHandGH!"
    assert kwargs["json"]["voice"] == "default-male"
    assert kwargs["json"]["language"] == "en"
    assert kwargs["stream"] is True


def test_tts_rejects_text_over_4096_chars(client):
    resp = client.post("/api/tts", json={"text": "a" * 4097})
    assert resp.status_code == 413
    assert resp.get_json()["error"]["code"] == "payload_too_large"


def test_avatar_generate_and_status_polling(client):
    queued = _mock_json_response(
        202,
        {
            "id": "slggen_999",
            "object": "sign.generation",
            "status": "queued",
            "model": "slg.3.md",
            "avatar": "default-female",
            "created_at": 1796000000,
        },
    )
    completed = _mock_json_response(
        200,
        {
            "id": "slggen_999",
            "object": "sign.generation",
            "status": "completed",
            "model": "slg.3.md",
            "output": {
                "file_id": "file_out_1",
                "url": "https://cdn.sign-speak.com/signed-video.mp4",
                "expires_at": 1796003600,
                "mime_type": "video/mp4",
            },
        },
    )

    with patch("app.services.sign_speak.requests.request", side_effect=[queued, completed]) as mock_req:
        r_gen = client.post("/api/avatar/generate", json={"text": "Good morning!", "avatar": "default-female"})
        r_stat = client.get("/api/avatar/status/slggen_999")

    assert r_gen.status_code == 202
    assert r_gen.get_json()["id"] == "slggen_999"
    assert r_stat.status_code == 200
    assert r_stat.get_json()["status"] == "completed"
    assert r_stat.get_json()["video_url"] == "https://cdn.sign-speak.com/signed-video.mp4"

    # Ensure Idempotency-Key and slg.3.md model were sent
    first_call_kwargs = mock_req.call_args_list[0].kwargs
    assert "Idempotency-Key" in first_call_kwargs["headers"]
    assert first_call_kwargs["json"]["model"] == "slg.3.md"
    assert first_call_kwargs["json"]["input"] == {"text": "Good morning!"}


@pytest.mark.parametrize(
    ("avatar", "background", "color", "expected"),
    [
        ("default-female", "solid", "#bfdcff", ("v2-subject-2", "solid", "#bfdcff")),
        ("default-male", "solid", "#bfdcff", ("v2-subject-1", "solid", "#bfdcff")),
        ("v2-subject-3", "transparent", None, ("v2-subject-3", "transparent", None)),
        # Without a choice the request is the same as before
        ("default-female", None, None, ("default-female", None, None)),
        ("default-female", "original", "#bfdcff", ("default-female", None, None)),
        # Other avatars cannot change their backdrop, and only real colours are passed on
        ("partner-avatar", "solid", "#bfdcff", ("partner-avatar", None, None)),
        ("v2-subject-3", "solid", "red; drop", ("v2-subject-3", "solid", None)),
    ],
)
def test_avatar_background_in_videos_and_live_conversations(client, avatar, background, color, expected):
    body = {"text": "Hi", "avatar": avatar, "background": background, "background_color": color}

    def sent(route):
        answer = _mock_json_response(200, {"id": "x", "status": "queued"})
        with patch("app.services.sign_speak.requests.request", return_value=answer) as mock_req:
            assert client.post(route, json=body).status_code < 300
        return mock_req.call_args.kwargs["json"]

    for config in (sent("/api/avatar/generate"), sent("/api/realtime/token")["session"]["slg"]):
        assert (config["avatar"], config.get("background"), config.get("background_color")) == expected


def test_translate_video_enforces_purpose_before_file_multipart_order(client):
    upload_resp = _mock_json_response(201, {"id": "file_vid_1", "object": "file", "status": "processing"})
    poll_ready_resp = _mock_json_response(200, {"id": "file_vid_1", "object": "file", "status": "ready"})
    tx_resp = _mock_json_response(202, {"id": "slrtx_100", "object": "sign.translation", "status": "queued"})

    with patch("app.services.sign_speak.requests.request", side_effect=[upload_resp, poll_ready_resp, tx_resp]) as mock_req:
        resp = client.post(
            "/api/translate/video",
            data={"file": (io.BytesIO(b"fake-mp4-bytes"), "clip.mp4"), "model": "iris.5.glance"},
            content_type="multipart/form-data",
        )

    assert resp.status_code == 202
    data = resp.get_json()
    assert data["id"] == "slrtx_100"
    assert data["file_id"] == "file_vid_1"

    # Strictly verify `purpose` part precedes `file` part in multipart list!
    upload_call = mock_req.call_args_list[0]
    assert upload_call.args[0] == "POST"
    assert upload_call.args[1].endswith("/files")
    multipart_parts = upload_call.kwargs["files"]
    assert isinstance(multipart_parts, list)
    assert multipart_parts[0][0] == "purpose"
    assert multipart_parts[0][1] == (None, "input")
    assert multipart_parts[1][0] == "file"

    # Verify translation payload references file_id & iris.5.glance
    tx_call = mock_req.call_args_list[2]
    assert tx_call.kwargs["json"]["model"] == "iris.5.glance"
    assert tx_call.kwargs["json"]["input"] == {"file_id": "file_vid_1"}


def test_transcribe_audio_enforces_purpose_before_file_and_handles_409_and_429(client):
    upload_resp = _mock_json_response(201, {"id": "file_aud_1", "object": "file", "status": "ready"})
    asr_resp = _mock_json_response(202, {"id": "asrtx_200", "object": "audio.transcription", "status": "queued"})

    with patch("app.services.sign_speak.requests.request", side_effect=[upload_resp, asr_resp]) as mock_req:
        resp = client.post(
            "/api/transcribe/audio",
            data={"file": (io.BytesIO(b"fake-wav-bytes"), "voice.wav")},
            content_type="multipart/form-data",
        )

    assert resp.status_code == 202
    assert resp.get_json()["id"] == "asrtx_200"
    assert resp.get_json()["file_id"] == "file_aud_1"
    parts = mock_req.call_args_list[0].kwargs["files"]
    assert [p[0] for p in parts] == ["purpose", "file"]

    # 409 file_not_ready handling
    err_409 = _mock_json_response(
        409,
        {"error": {"type": "invalid_request_error", "code": "file_not_ready", "message": "Still processing"}},
    )
    with patch("app.services.sign_speak.requests.request", side_effect=[upload_resp, err_409]):
        r409 = client.post("/api/transcribe/audio", json={"file_id": "file_aud_1"})
    assert r409.status_code == 409
    assert r409.get_json()["error"]["code"] == "file_not_ready"

    # 429 rate_limited with Retry-After header preserved
    err_429 = _mock_json_response(
        429,
        {"error": {"type": "rate_limit_error", "code": "rate_limited", "message": "Slow down"}},
        headers={"Retry-After": "7", "request-id": "req_429"},
    )
    with patch("app.services.sign_speak.requests.request", return_value=err_429):
        r429 = client.get("/api/transcribe/status/asrtx_200")
    assert r429.status_code == 429
    assert r429.headers.get("Retry-After") == "7"
    assert r429.get_json()["error"]["code"] == "rate_limited"


@pytest.mark.parametrize(
    ("tool", "upstream_path"),
    [
        ("translate", "/sign/translations/job_1/cancel"),
        ("avatar", "/sign/generations/job_1/cancel"),
        ("transcribe", "/audio/transcriptions/job_1/cancel"),
    ],
)
def test_running_jobs_can_be_canceled(client, tool, upstream_path):
    canceled = _mock_json_response(200, {"id": "job_1", "status": "canceled"})
    with patch("app.services.sign_speak.requests.request", return_value=canceled) as mock_req:
        resp = client.post(f"/api/{tool}/cancel/job_1")
    assert resp.status_code == 200
    assert resp.get_json()["status"] == "canceled"
    assert mock_req.call_args.args[0] == "POST"
    assert mock_req.call_args.args[1] == f"https://api.sign-speak.com/v1{upstream_path}"

    ended = _mock_json_response(409, {"error": {"type": "invalid_request_error", "code": "not_cancelable", "message": "Done"}})
    with patch("app.services.sign_speak.requests.request", return_value=ended):
        resp = client.post(f"/api/{tool}/cancel/job_1")
    assert resp.status_code == 409
    assert resp.get_json()["error"]["code"] == "not_cancelable"


def test_suspended_account_is_not_described_as_out_of_credits(client):
    def message_for(code):
        err = _mock_json_response(402, {"error": {"type": "permission_error", "code": code, "message": "Payment dispute."}})
        with patch("app.services.sign_speak.requests.request", return_value=err):
            data = client.post("/api/realtime/token", json={}).get_json()
        assert data["error"]["code"] == code
        assert data["suggest_demo"] is True
        return data["error"]["message"]

    suspended = message_for("account_suspended")
    assert "suspended" in suspended
    assert "Payment dispute." in suspended  # Sign-Speak's own reason
    assert "credits" not in suspended
    assert "insufficient credits" in message_for("insufficient_credits")


@pytest.mark.parametrize("route", ["/api/translate/video", "/api/transcribe/audio"])
def test_failure_after_upload_reports_the_file_that_is_still_stored(client, route):
    def send(*responses):
        with patch("app.services.sign_speak.requests.request", side_effect=responses):
            return client.post(route, data={"file": (io.BytesIO(b"bytes"), "clip.webm")}, content_type="multipart/form-data")

    ready = _mock_json_response(201, {"id": "file_1", "status": "ready"})
    no_credits = _mock_json_response(402, {"error": {"code": "insufficient_credits", "message": "None left"}})
    resp = send(ready, no_credits)
    assert resp.status_code == 402
    assert resp.get_json()["stored_file_id"] == "file_1"

    processing = _mock_json_response(201, {"id": "file_2", "status": "processing"})
    unavailable = _mock_json_response(503, {"error": {"code": "overloaded", "message": "Busy"}})
    assert send(processing, unavailable).get_json()["stored_file_id"] == "file_2"

    # Sign-Speak deletes rejected files itself, and a failed upload leaves nothing behind
    rejected = _mock_json_response(201, {"id": "file_3", "status": "rejected", "error": {"code": "unsupported_media"}})
    assert "stored_file_id" not in send(rejected).get_json()
    assert "stored_file_id" not in send(unavailable).get_json()


def test_delete_file_proxies_privacy_cleanup(client):
    deleted = _mock_json_response(200, {"id": "file_vid_1", "object": "file", "deleted": True})
    with patch("app.services.sign_speak.requests.request", return_value=deleted) as mock_req:
        resp = client.delete("/api/files/file_vid_1")

    assert resp.status_code == 200
    assert resp.get_json()["deleted"] is True
    assert mock_req.call_args.args[0] == "DELETE"
    assert mock_req.call_args.args[1].endswith("/files/file_vid_1")


@pytest.mark.parametrize(
    ("provider", "upstream_json", "expected_url_fragment", "expected_reply"),
    [
        (
            "gemini",
            {"steps": [{"type": "model_output", "content": [{"type": "text", "text": "Clear Gemini ASL reply."}]}]},
            "generativelanguage.googleapis.com/v1beta/interactions",
            "Clear Gemini ASL reply.",
        ),
        (
            "openai",
            {"choices": [{"message": {"content": "Clear OpenAI ASL reply."}}]},
            "api.openai.com/v1/chat/completions",
            "Clear OpenAI ASL reply.",
        ),
        (
            "claude",
            {"content": [{"type": "text", "text": "Clear Claude ASL reply."}]},
            "api.anthropic.com/v1/messages",
            "Clear Claude ASL reply.",
        ),
    ],
)
def test_ai_chat_routes_to_all_three_providers(client, provider, upstream_json, expected_url_fragment, expected_reply):
    mock_resp = _mock_json_response(200, upstream_json)
    with patch("app.services.ai_providers.requests.post", return_value=mock_resp) as mock_post:
        resp = client.post(
            "/api/ai/chat",
            json={
                "provider": provider,
                "prompt": "How do I prepare for a job interview?",
                "history": [{"role": "user", "content": "Hello"}, {"role": "assistant", "content": "Hi there!"}],
            },
        )

    assert resp.status_code == 200
    data = resp.get_json()
    assert data["provider"] == provider
    assert data["reply"] == expected_reply
    assert expected_url_fragment in mock_post.call_args.args[0]


def test_ai_chat_missing_key_returns_clean_400_with_demo_and_external_guidance(unconfigured_client):
    resp = unconfigured_client.post(
        "/api/ai/chat",
        json={"provider": "claude", "prompt": "Explain photosynthesis simply."},
    )
    assert resp.status_code == 400
    data = resp.get_json()
    assert data["error"]["code"] == "ai_provider_not_configured"
    assert "ANTHROPIC_API_KEY" in data["error"]["message"]
    assert data["suggest_demo"] is True
    assert data["suggest_external"] is True
