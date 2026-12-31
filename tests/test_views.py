"""View & security template rendering tests for VisualHandGH."""

from __future__ import annotations

import re
from pathlib import Path

import pytest


@pytest.mark.parametrize(
    "path",
    ["/", "/live", "/asl-to-text", "/text-to-avatar", "/text-to-speech", "/speech-to-text"],
)
def test_all_six_core_views_render_without_leaking_secrets(client, path):
    resp = client.get(path)
    assert resp.status_code == 200
    html = resp.get_data(as_text=True)

    # Core brand & 3 mode cards present
    assert "VisualHandGH" in html
    assert "Side-by-Side (Shared Device)" in html
    assert "tabletop" not in html.lower()
    assert "Meeting Bridge (Zoom / Teams)" in html
    assert "Sign-to-AI Assistant" in html
    assert "Demo Mode" in html

    # Accessibility & modern web standards
    assert 'aria-live="polite"' in html
    assert 'name="color-scheme"' in html
    assert 'name="text-scale"' in html

    # Strict security check: zero server keys leaked to HTML
    assert "s8k_sk_test_secret_never_leak" not in html
    assert "test-gemini-key-secret" not in html
    assert "test-openai-key-secret" not in html
    assert "test-anthropic-key-secret" not in html


@pytest.mark.parametrize(
    ("path", "view"),
    [
        ("/", "dashboard"),
        ("/live", "live-session"),
        ("/asl-to-text", "asl-to-text"),
        ("/text-to-avatar", "text-to-avatar"),
        ("/text-to-speech", "text-to-speech"),
        ("/speech-to-text", "speech-to-text"),
    ],
)
def test_each_address_opens_its_own_page(client, path, view):
    html = client.get(path).get_data(as_text=True)
    shown = [
        name
        for classes, name in re.findall(r'<section[^>]*class="(vh-view[^"]*)" data-view="([^"]+)"', html)
        if "d-none" not in classes.split()
    ]
    assert shown == [view]
    assert re.findall(r'data-nav-view="([^"]+)"[^>]*aria-current="page"', html) == [view]


def test_pages_have_no_invented_figures(client):
    html = client.get("/").get_data(as_text=True)
    for made_up in ("115 ms", "115ms", "All Systems", "Low latency"):
        assert made_up not in html


def test_video_and_audio_always_have_text_beside_them(client):
    """Nothing may be audio-only: each output that can be seen or heard has a caption area."""
    html = client.get("/live").get_data(as_text=True)
    for caption_id in (
        "deafAsrOutput",
        "hearingSlrOutput",
        "mbCaptionsOutput",
        "mbOutgoingOutput",
        "aiChatLog",
        "toolAslResultText",
        "toolAvatarCaption",
        "toolTtsCaption",
        "toolSttResultText",
        "liveSpeakingBadge",
    ):
        assert f'id="{caption_id}"' in html


def test_signer_can_check_type_and_tap_before_anything_is_spoken(client):
    html = client.get("/live").get_data(as_text=True)
    for screen in ("live", "mb"):  # Side-by-Side and Meeting Bridge
        for part in ("SayForm", "SayInput", "SayBtn", "SayDropBtn", "SayNote", "SpeakCheck"):
            assert html.count(f'id="{screen}{part}"') == 1
    assert html.count("data-say-phrases") == 2
    # The same choice on both screens and in Settings
    choices = re.findall(r'<select[^>]*data-pref-select="speakCheck">(.*?)</select>', html, re.S)
    assert len(choices) == 3
    assert all(re.findall(r'value="(\w+)"', c) == ["wait", "ask", "now"] for c in choices)


def test_every_live_screen_can_stop_and_repeat_the_avatar(client):
    html = client.get("/live").get_data(as_text=True)
    assert html.count('data-avatar-action="stop"') == 3
    assert html.count('data-avatar-action="again"') == 3


def test_turning_the_avatar_off_stops_it(client):
    """The switches once only kept new sentences from being sent, and the avatar went on with the ones that waited."""
    html = client.get("/live").get_data(as_text=True)
    assert len(re.findall(r'class="vh-stage-cover d-none" data-avatar-cover role="status"', html)) == 3
    js = Path(client.application.static_folder, "js")
    code = (js / "ui.js").read_text(encoding="utf-8")
    assert '(key === "autoSign" || key === "autoSignAi") && !e.target.checked) this._avatarSwitchedOff(key)' in code
    switched_off = code[code.index("  _avatarSwitchedOff(key) {") : code.index("  _coverAvatar(on) {")]
    assert "this.rtcClient.cancelAvatar()" in switched_off
    assert 'type: "slg.cancel"' in (js / "webrtc.js").read_text(encoding="utf-8")


def test_one_conversation_list_is_shared_by_the_live_screens(client):
    html = client.get("/live").get_data(as_text=True)
    for part in ("liveLogList", "liveLogEmpty", "liveLogCopyBtn", "liveLogDownloadBtn"):
        assert html.count(f'id="{part}"') == 1


def test_ids_are_unique(client):
    ids = re.findall(r'\sid="([^"]+)"', client.get("/live").get_data(as_text=True))
    assert sorted(i for i in set(ids) if ids.count(i) > 1) == []


def test_long_jobs_show_the_time_and_can_be_canceled(client):
    html = client.get("/").get_data(as_text=True)
    for tool in ("toolAsl", "toolAvatar", "toolStt"):
        assert f'id="{tool}CancelBtn"' in html
        assert f'id="{tool}ProgressTime"' in html


def test_style_library_is_served_by_the_app(client):
    html = client.get("/").get_data(as_text=True)
    assert "cdn.jsdelivr.net" not in html
    files = re.findall(r'(?:href|src)="(/static/[^"]+)"', html)
    assert any("bootstrap.min.css" in f for f in files)
    assert any("bootstrap.bundle.min.js" in f for f in files)
    for path in files:
        assert client.get(path).status_code == 200, path


def test_health_endpoint(client):
    resp = client.get("/api/health")
    assert resp.status_code == 200
    data = resp.get_json()
    assert data["status"] == "ok"
    assert data["service"] == "VisualHandGH"


def test_text_and_captions_have_their_own_size_with_the_same_choices(client):
    html = client.get("/").get_data(as_text=True)
    for label, pref in (("Text size", "fontSize"), ("Caption size", "captionSize")):
        select_id = re.search(rf'<label for="(\w+)">{label}</label>', html)[1]
        choices = re.search(rf'<select id="{select_id}"[^>]*data-pref-select="{pref}">(.*?)</select>', html, re.S)[1]
        assert re.findall(r'value="(\w+)"', choices) == ["small", "normal", "large", "xlarge"]


def test_background_settings_offer_presets_picker_and_reset(client):
    html = client.get("/").get_data(as_text=True)
    assert "Background settings" in html
    presets = re.findall(r'name="avatarBackground" value="([^"]*)"', html)
    assert presets[0] == "" and len(presets) == 8
    assert all(re.fullmatch(r"#[0-9a-f]{6}", colour) for colour in presets[1:])
    assert 'type="color" id="prefBackgroundPicker"' in html
    assert 'data-pref="clearBackground"' in html
    assert 'id="prefBackgroundResetBtn"' in html


LANGUAGES = ["eng", "twi", "fat", "gaa", "ewe"]


def test_every_language_list_has_the_same_choices_and_starts_in_english(client):
    html = client.get("/live").get_data(as_text=True)
    lists = re.findall(r'<select id="(\w+)"[^>]*data-pref-select="hearingLanguage">(.*?)</select>', html, re.S)
    assert {name for name, _ in lists} == {
        "liveLanguageSelect",
        "prefLanguageSelect",
        "toolAslLanguageSelect",
        "toolAvatarLanguageSelect",
        "toolTtsLanguageSelect",
        "toolSttLanguageSelect",
    }
    assert all(re.findall(r'value="(\w+)"', choices) == LANGUAGES for _, choices in lists)
    voices = re.findall(r'data-pref-select="khayaVoice">(.*?)</select>', html, re.S)
    assert len(voices) == 3
    assert all(re.findall(r'value="(\w+)"', v) == ["female", "male_low", "male_high"] for v in voices)
    # Until the page has read the saved choice, only the English parts show
    assert all("d-none" in tag for tag in re.findall(r'<[^>]*data-only-for="khaya"[^>]*>', html))
    assert not any("d-none" in tag for tag in re.findall(r'<[^>]*data-only-for="english"[^>]*>', html))


def test_sign_to_ai_has_no_language_choice(client):
    html = client.get("/live").get_data(as_text=True)
    pane = html[html.index('id="livePaneSignToAi"') : html.index('id="liveLogTitle"')]
    assert "hearingLanguage" not in pane and "khaya" not in pane.lower()


def test_the_two_speech_tools_are_called_multilingual(client):
    html = client.get("/").get_data(as_text=True)
    for name in ("Text to speech (multilingual)", "Speech to text (multilingual)"):
        assert f'<span class="vh-nav-title">{name}</span>' in html
    assert "<title>Speech to text (multilingual) | VisualHandGH</title>" in client.get("/speech-to-text").get_data(as_text=True)


MORE_MODES = ["two-screens", "services", "practice", "phone-call", "lecture"]


def test_the_five_extra_modes_are_under_more_and_not_in_the_sidebar(client):
    html = client.get("/live").get_data(as_text=True)
    assert sorted(re.findall(r'data-more-mode="([^"]+)"', html)) == sorted(MORE_MODES)
    assert re.findall(r'role="tab"[^>]*data-live-mode="([^"]+)"', html) == ["side-by-side", "meeting-bridge", "sign-to-ai"]
    sidebar = html[html.index('class="vh-sidebar-nav"') : html.index("</aside>")]
    pages = ["dashboard", "live-session", "asl-to-text", "text-to-avatar", "text-to-speech", "speech-to-text"]
    assert re.findall(r'data-nav-view="([^"]+)"', sidebar) == pages
    dashboard = client.get("/").get_data(as_text=True)
    assert "data-open-more" in dashboard


def test_parts_of_the_extra_modes_wait_until_they_are_chosen(client):
    html = client.get("/live").get_data(as_text=True)
    parts = re.findall(r'<[^>]*data-only-mode="[^"]+"[^>]*>', html)
    used = {mode for tag in parts for mode in re.search(r'data-only-mode="([^"]+)"', tag).group(1).split()}
    assert set(MORE_MODES) <= used
    first_screens = {"side-by-side", "meeting-bridge", "sign-to-ai"}
    # The meeting's sound is in the status line of all screens, so it also waits: the page starts with Side-by-Side
    [meeting_sound] = [tag for tag in parts if 'aria-label="The sound you follow"' in tag]
    assert "d-none" in meeting_sound
    for tag in parts:
        modes = set(re.search(r'data-only-mode="([^"]+)"', tag).group(1).split())
        if tag != meeting_sound:
            assert ("d-none" in tag) != bool(modes & first_screens), tag


def test_each_live_screen_still_has_one_camera_and_one_avatar(client):
    html = client.get("/live").get_data(as_text=True)
    live = html[html.index('data-view="live-session"') : html.index('data-view="asl-to-text"')]
    videos = re.findall(r'<video id="(\w+)"', live)
    assert sorted(videos) == sorted(set(videos))
    assert len(videos) == 6


def test_side_by_side_is_read_in_the_order_it_is_seen(client):
    """Camera, avatar, the words of each person under their own video, then the ways to write."""
    html = client.get("/live").get_data(as_text=True)
    parts = ("deafCamStage", "deafAvatarStage", "hearingSlrOutput", "deafAsrOutput", "liveSayInput", "hearingReplyInput")
    places = [html.index(f'id="{part}"') for part in parts]
    assert places == sorted(places)


def test_quick_tools_and_replies_are_in_a_drawer_with_one_button(client):
    html = client.get("/live").get_data(as_text=True)
    button = re.search(r'<button[^>]*id="liveDrawerBtn"[^>]*>', html).group(0)
    assert 'aria-controls="liveToolsDrawer"' in button
    assert 'aria-expanded="true"' in button  # it starts open
    # Two screens shows the partner's code in the drawer, so it cannot be closed there
    modes = re.search(r'data-only-mode="([^"]+)"', button).group(1).split()
    assert sorted(modes) == sorted({"side-by-side", "meeting-bridge", "sign-to-ai", *MORE_MODES} - {"two-screens"})
    drawer = html[html.index('id="liveToolsDrawer"') : html.index("</aside>", html.index('id="liveToolsDrawer"'))]
    for part in ("liveSayForm", "roomCard", "hearingReplyForm", "liveQuickPhrasesBar"):
        assert f'id="{part}"' in drawer
    # What people sign and say stays on the stage
    for part in ("deafCamStage", "deafAvatarStage", "hearingSlrOutput", "deafAsrOutput"):
        assert f'id="{part}"' not in drawer


def test_meeting_bridge_and_sign_to_ai_have_the_same_drawer(client):
    html = client.get("/live").get_data(as_text=True)
    screens = {
        "mbToolsDrawer": (("mbSayForm", "mbCopyToChatBtn", "mbSetupTip"), ("mbCamStage", "mbAvatarStage", "mbPopoutPipBtn", "mbOutgoingOutput", "mbCaptionsOutput")),
        "aiToolsDrawer": (("aiProviderSelect", "practiceStartBtn"), ("aiCamStage", "aiAvatarStage", "aiPromptBuffer", "aiChatLog", "aiSendBuiltInBtn")),
    }
    for drawer_id, (tools, on_stage) in screens.items():
        start = html.index(f'id="{drawer_id}"')
        drawer = html[start : html.index("</aside>", start)]
        assert all(f'id="{part}"' in drawer for part in tools)
        assert not any(f'id="{part}"' in drawer for part in on_stage)
    # The user must always see whether the meeting can hear their signing, and be able to stop it
    start = html.index('id="mbToolsDrawer"')
    drawer = html[start : html.index("</aside>", start)]
    for part in ("mbAslGateBadge", "mbToggleAslLiveBtn", "mbCaptureAudioBtn", "mbStopAudioBtn"):
        assert html.count(f'id="{part}"') == 1 and f'id="{part}"' not in drawer


def test_a_meeting_works_while_zoom_has_the_camera(client):
    """On Windows one app gets the camera. Captions, the avatar and its small window must still work here."""
    js = Path(client.application.static_folder, "js")
    start = (js / "ui.js").read_text(encoding="utf-8").split("async startLiveSession()")[1].split("async endLiveSession()")[0]
    assert "cameraOptional: isMeeting" in start
    connect = (js / "webrtc.js").read_text(encoding="utf-8").split("async connect(")[1].split("async openCamera()")[0]
    assert 'cameraOptional && err.name !== "NotAllowedError"' in connect
    bridge = (js / "meeting_bridge.js").read_text(encoding="utf-8").split("async toggleAvatarPiP()")[1]
    assert bridge.index("_showWaitingPicture(video)") < bridge.index("video.requestPictureInPicture()")


def test_ready_questions_for_the_ai_are_added_and_never_sent_by_themselves(client):
    html = client.get("/live").get_data(as_text=True)
    start = html.index('id="aiToolsDrawer"')
    questions = re.findall(r'<button type="button"[^>]*data-ai-question="([^"]+)">([^<]+)</button>', html[start : html.index("</aside>", start)])
    assert len(questions) == 6 and all(value == shown for value, shown in questions)
    code = Path(client.application.static_folder, "js", "sign_to_ai.js").read_text(encoding="utf-8")
    handler = code[code.index('getElementById("aiReadyQuestions")') : code.index("this.els.providerSelect?.addEventListener")]
    assert "_addToPrompt(question)" in handler and "send" not in handler.lower()


def test_a_waiting_message_can_be_seen_with_the_drawer_closed(client):
    """A signer cannot hear a wrong sentence, so the check before speaking must never be hidden."""
    static = Path(client.application.static_folder)
    code = (static / "js" / "ui.js").read_text(encoding="utf-8")
    assert "byId(message.stageLine).after(form)" in code  # the box moves out of the closed drawer
    modes = (static / "js" / "live_modes.js").read_text(encoding="utf-8")
    for form, line in (("liveSayForm", "hearingSlrInterim"), ("mbSayForm", "mbOutgoingInterim")):
        assert f'form: "{form}"' in modes and f'stageLine: "{line}"' in modes
    css = (static / "css" / "app.css").read_text(encoding="utf-8")
    assert ".vh-caption-body > .vh-say:not(.is-waiting)" in css  # there it is hidden only while nothing waits


def test_only_the_sign_now_button_can_start_reading_signs(client):
    # Otherwise Sign-Speak itself decides when the user signs. The app once started it whenever something moved in the
    # picture, and spoke sentences that nobody had signed.
    scripts = {p.name: p.read_text(encoding="utf-8") for p in Path(client.application.static_folder, "js").glob("*.js")}
    assert [name for name, code in scripts.items() for _ in re.findall(r'"slr\.start"', code)] == ["webrtc.js"]
    assert [name for name, code in scripts.items() for _ in re.findall(r"\.startManualSlr\(", code)] == ["ui.js"]
    turned_on = [value for value in re.findall(r"\._setManualSigning\(([^)]*)\)", scripts["ui.js"]) if value != "false"]
    assert turned_on == ["!this.manualSigningActive"]  # the button


def test_the_partners_phone_card_explains_itself_in_writing(client):
    html = client.get("/live").get_data(as_text=True)
    card = html[html.index('id="roomCard"') : html.index('id="hearingZoneCard"')]
    assert "same Wi-Fi" in card
    assert "secure (https) address" in card
    assert 'role="img" aria-label="QR code' in card
    assert 'id="roomSaidStatus" class="vh-hint" role="status"' in card
