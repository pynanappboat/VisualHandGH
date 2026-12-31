/**
 * VisualHandGH — Main UI controller
 *
 * Connects the pages, the dashboard, live conversations, settings and Demo Mode.
 * The types of live conversation: live_modes.js.
 * Messages and dialogs: feedback.js. Captions: captions.js. Search: search.js. Device status: device_status.js.
 */

import { backgroundFor, bindBackgroundSettings } from "./avatar_background.js";
import { frameAvatarVideo } from "./avatar_framing.js";
import { clearCaption, showCaption } from "./captions.js";
import { ClinicMode } from "./clinic_mode.js";
import { ConversationLog, downloadTranscript, transcriptItem } from "./conversation.js";
import { DemoModeController } from "./demo_mode.js";
import { describeDeviceError, refreshDeviceStatus, setStatus } from "./device_status.js";
import { DualRoom } from "./dual_room.js";
import { Feedback, askForPhrase, confirmAction } from "./feedback.js";
import { EXAMPLE_ENGLISH, Khaya, LocalTalk } from "./khaya.js";
import { LECTURE, LectureMode } from "./lecture_mode.js";
import { LIVE_MODES, SCREENS, startHint } from "./live_modes.js";
import { MeetingBridgeController } from "./meeting_bridge.js";
import { CALL_REPLIES, PHONE, PhoneAssist } from "./phone_assist.js";
import {
  DEFAULT_PREFS,
  ENGLISH,
  LANGUAGES,
  addPhrase,
  applyThemeAndTypography,
  deletePhrase,
  deleteSession,
  durationSeconds,
  editPhrase,
  emitGlobalAlert,
  emitVisualToast,
  escapeHtml,
  formatWhen,
  getPhrases,
  getPrefs,
  getSessions,
  getVisibleSessions,
  resetPrefs,
  restoreStarterPhrases,
  updatePrefs,
} from "./presets.js";
import { RoleplayMode } from "./roleplay_mode.js";
import { bindSearch } from "./search.js";
import { SignCheck } from "./sign_check.js";
import { SignToAiController } from "./sign_to_ai.js";
import { SignerVoice } from "./signer_voice.js";
import { ToolsController } from "./tools.js";
import { KhayaVad } from "./vad_khaya.js";
import { AVATAR_REST_MS, EchoSafeSpeaker, LAST_SENTENCE_MS, SignSpeakRealtimeClient } from "./webrtc.js";

const VIEWS = {
  dashboard: { path: "/", title: "Dashboard" },
  "live-session": { path: "/live", title: "Live conversation" },
  "asl-to-text": { path: "/asl-to-text", title: "ASL to text" },
  "text-to-avatar": { path: "/text-to-avatar", title: "Text to ASL" },
  "text-to-speech": { path: "/text-to-speech", title: "Text to speech (multilingual)" },
  "speech-to-text": { path: "/speech-to-text", title: "Speech to text (multilingual)" },
};

const SESSIONS_SHOWN = 5;
const MIC_PAUSED = "Mic auto-muted while speaking";
const CHECK_HINT = "Keep your head, elbows and waist in view.";

const byId = (id) => document.getElementById(id);
const setText = (id, text) => {
  const el = byId(id);
  if (el) el.textContent = text;
};
const toggleHidden = (id, hidden) => byId(id)?.classList.toggle("d-none", hidden);

/** Arrow keys, Home and End move within a group. With onSelect, moving also selects (as radio buttons do). */
function bindArrowKeys(container, itemSelector, onSelect) {
  container?.addEventListener("keydown", (e) => {
    const items = [...container.querySelectorAll(itemSelector)];
    const at = items.indexOf(document.activeElement);
    if (at < 0) return;
    const target = {
      ArrowRight: at + 1,
      ArrowDown: at + 1,
      ArrowLeft: at - 1,
      ArrowUp: at - 1,
      Home: 0,
      End: items.length - 1,
    }[e.key];
    if (target === undefined) return;
    e.preventDefault();
    const next = items[(target + items.length) % items.length];
    next.focus();
    onSelect?.(next);
  });
}

function markSelected(items, isSelected, ariaAttr) {
  items.forEach((item) => {
    const on = isSelected(item);
    item.classList.toggle("active", on);
    item.setAttribute(ariaAttr, String(on));
    item.tabIndex = on ? 0 : -1;
  });
  // Nothing selected here (a mode under More is open): the group can still be reached with the keyboard
  if (items.length && ![...items].some(isSelected)) items[0].tabIndex = 0;
}

class VisualHandApp {
  constructor() {
    this.activeView = document.body.dataset.initialView || "dashboard";
    this.selectedLiveMode = "side-by-side";
    this.shownLiveMode = "side-by-side";
    this.drawerOpen = getPrefs().toolsDrawerOpen;
    this.configOptions = null;
    this.configFailed = false;
    this.showAllSessions = false;

    this.preflightStream = null;
    this.preflightAudioCtx = null;
    this.preflightRaf = null;

    this.log = new ConversationLog({ describe: () => this._describeConversation() });
    this.conversationRunning = false;
    this.lastOneOnOneSlrText = "";
    this.manualSigningActive = false;
    this.signsSeen = false; // by Sign-Speak, and something moved in the picture

    this.demoMode = new DemoModeController();
    this.feedback = new Feedback({
      isLiveOpen: () => this.activeView === "live-session",
      isDemoOn: () => this.demoMode.isEnabled(),
      enableDemo: () => this._setDemoMode(true),
    });
    // Asante Twi, Fante, Ga and Ewe. None of these three does anything while the language is English.
    this.khaya = new Khaya({ demoMode: this.demoMode });
    this.talk = new LocalTalk({ khaya: this.khaya, onBusy: () => this._showLocalStatus() });
    this.vad = new KhayaVad({
      onHearing: (speaking) => {
        this.partnerSpeaking = speaking;
        if (speaking) this.rtcClient.touchActivity(); // Sign-Speak does not hear this, so the conversation would end as idle
        this._showLocalStatus();
      },
      onSentence: (recording, language) =>
        this.talk.spoken(recording, { language, show: (message) => this._onLocalMessage(message, "speech") }),
      onProblem: (err) =>
        emitGlobalAlert(`This browser cannot listen to ${LANGUAGES[getPrefs().hearingLanguage].name}. Use Chrome or Edge, or type instead. (${err.message})`, {
          variant: "warning",
        }),
    });
    this.signCheck = new SignCheck({
      lateMs: LAST_SENTENCE_MS,
      onSeen: (seen) => this._onSignActivity(seen ? "signing" : "idle"),
      onText: (text) => this._onSlrDelta(text),
      onMessage: (text, { unsure }) => {
        if (text && !unsure) this.rtcClient.touchActivity();
        this._onSlrDone(text, { unsure });
      },
      onLongSign: () => this.rtcClient.touchActivity(),
    });
    // With ?signtest in the address, the page lists what the check decided and why
    if (new URLSearchParams(window.location.search).has("signtest")) {
      import("./sign_test.js").then(({ showSignTest }) => showSignTest(this.signCheck));
    }
    this.rtcClient = new SignSpeakRealtimeClient({
      demoMode: this.demoMode,
      callbacks: {
        onStateChange: (state, detail) => this._onRtcStateChange(state, detail),
        onLocalStream: (stream) => this._attachLocalCameraEverywhere(stream),
        onAvatarTrack: (stream) => this._attachAvatarEverywhere(stream),
        onSignActivity: (state) => this.signCheck.activity(state),
        onVideoGateChange: () => this._showSigning(),
        onSlrDelta: (text, event) => this.signCheck.delta(text, event),
        onSlrDone: (text, event) => this.signCheck.done(text, event),
        onAsrDelta: (text) => this._onAsrDelta(text),
        onAsrDone: (text) => this._onAsrDone(text),
        onSlgProgress: (active) => this._onSlgProgress(active),
        onAvatarStart: () => this._coverAvatar(false),
        onUsageUpdate: (sec) => this._onUsageUpdate(sec),
        onIdleWarning: (show, seconds) => this._onIdleWarning(show, seconds),
        onDisconnected: () => this._finalizeLiveSessionRecord(),
        onSoundChange: () => this._syncListening(),
      },
    });

    this.speaker = new EchoSafeSpeaker({
      rtcClient: this.rtcClient,
      demoMode: this.demoMode,
      onAutoMuteChange: (muted) => {
        this._syncHearingMicPill();
        this.meetingBridge.syncSound();
        // This line always has its own space, so the page does not move when a voice starts
        const line = this.screen === "meeting-bridge" ? "mbSaidInterim" : "hearingSlrInterim";
        if (muted) setText(line, MIC_PAUSED);
        else if (byId(line)?.textContent === MIC_PAUSED) setText(line, "");
      },
      onSpeakingChange: (speaking) => toggleHidden("liveSpeakingBadge", !speaking),
    });

    this.meetingBridge = new MeetingBridgeController({
      rtcClient: this.rtcClient,
      speaker: this.speaker,
      demoMode: this.demoMode,
      talk: this.talk,
      onRecordEntry: (speaker, text, other) => this._recordLiveEntry(speaker, text, other),
      modes: { "phone-call": PHONE, lecture: LECTURE },
    });

    this.signToAi = new SignToAiController({
      rtcClient: this.rtcClient,
      demoMode: this.demoMode,
      onRecordEntry: (speaker, text) => this._recordLiveEntry(speaker, text),
    });

    this.clinic = new ClinicMode({
      onDeckChange: () => this._renderSayPhrases(),
      sayEmergency: (text) => this._sayEmergency(text),
    });
    this.practice = new RoleplayMode({
      signToAi: this.signToAi,
      rtcClient: this.rtcClient,
      demoMode: this.demoMode,
      startConversation: () => this.startLiveSession(),
      onRecordEntry: (speaker, text) => this._recordLiveEntry(speaker, text),
    });

    this.phone = new PhoneAssist({ say: (text) => this.meetingBridge.say(text) });
    this.lecture = new LectureMode({
      log: this.log,
      signToAi: this.signToAi,
      sign: (text) => this._signOnScreen(text),
      lastQuestion: () => this.meetingBridge.lastQuestionText,
    });

    this.room = new DualRoom({
      isDemo: () => this.demoMode.isEnabled(),
      onMessage: (message) => this._onRoomMessage(message),
      onDoing: (doing) => setText("deafAsrInterim", { speaking: "Your partner is speaking…", writing: "Turning their speech into text…" }[doing] || ""),
    });

    this.sayLive = new SignerVoice({
      prefix: "live",
      onSay: (text, { signed }) => this._sayToPartner(text, signed),
      isVoiceOn: () => getPrefs().autoSpeak,
    });

    this.tools = new ToolsController({ demoMode: this.demoMode, khaya: this.khaya });

    this._init();
  }

  async _init() {
    const prefs = getPrefs();
    applyThemeAndTypography(prefs);
    document.querySelectorAll(".vh-avatar-stage .vh-video-feed").forEach(frameAvatarVideo);

    this._showBackground = bindBackgroundSettings({
      waitsForNextConversation: () => ["connecting", "waiting", "connected"].includes(this.rtcClient.state) && !this.rtcClient.avatarIsSeeThrough,
    });
    this._bindGlobalEvents();
    this._bindNavigation();
    this._bindDashboard();
    this._bindLiveSessionControls();
    this._bindSettings();
    this._bindDemoModeControls();

    if (prefs.demoMode) this._setDemoMode(true, { silent: true });
    this._setSidebarCollapsed(Boolean(prefs.sidebarCollapsed), { persist: false });
    this._syncDrawer();

    this.renderQuickPhrases();
    this.renderRecentSessions();
    this._syncAllPreferenceControls(prefs);
    this._syncLiveHint();
    this._openFromUrl({ focus: false });
    refreshDeviceStatus();

    await this.loadConfigOptions();
  }

  _bindGlobalEvents() {
    window.addEventListener("vh:prefs-changed", (e) => this._syncAllPreferenceControls(e.detail || getPrefs()));
    window.addEventListener("vh:phrases-changed", () => this.renderQuickPhrases());
    window.addEventListener("vh:sessions-changed", () => this.renderRecentSessions());

    bindSearch({
      pages: Object.entries(VIEWS).map(([view, { title }]) => ({ view, title })),
      onPage: (view) => this.navigateTo(view),
      onSession: (session) => this._openTranscriptModal(session),
      onPhrase: (text) => this._speakPhrase(text),
    });

    byId("vhQuickThemeToggle")?.addEventListener("click", () => {
      updatePrefs({ theme: document.documentElement.getAttribute("data-bs-theme") === "dark" ? "light" : "dark" });
    });

    // Follow the device when it switches between light and dark
    window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", () => {
      if (getPrefs().theme === "system") updatePrefs({});
    });

    // Settings changed in another tab
    window.addEventListener("storage", (e) => {
      if (e.key !== "vh_prefs_v1") return;
      applyThemeAndTypography(getPrefs());
      this._syncAllPreferenceControls(getPrefs());
    });
  }

  // =========================================================================
  // Service status and catalogue (/api/config/options)
  // =========================================================================
  async loadConfigOptions() {
    try {
      const resp = await fetch("/api/config/options");
      const data = await resp.json();
      this.configOptions = data;
      this.khaya.configured = Boolean(data.khaya_configured);
      this._syncLanguage();

      this._populateSelectsFromOptions(data);
      this.signToAi.setProviderAvailability(data.ai_providers || {});
      this._updateStatusBadges();

      if (!data.api_configured && !this.demoMode.isEnabled()) {
        emitGlobalAlert("Live signing is not set up yet. In Demo Mode you can try everything with example data, using no credits.", {
          variant: "info",
          suggestDemo: true,
        });
      } else if (data.catalog_warning) {
        emitGlobalAlert(`Sign-Speak could not be reached. ${data.catalog_warning}`, { variant: "warning", suggestDemo: true });
      }
    } catch {
      this.configFailed = true;
      this._updateStatusBadges();
      emitGlobalAlert("The app could not load. Check that the server is running, then refresh this page.", { variant: "danger" });
    }
  }

  _populateSelectsFromOptions(data) {
    const slgModels = this._usableSigningModels(data);
    const prefs = getPrefs();
    const voices = data.voices || [
      { id: "default-female", name: "English Natural (Female)" },
      { id: "default-male", name: "English Natural (Male)" },
    ];

    const fillSelects = (ids, items, selectedVal) => {
      const options = items
        .map(({ id, name }) => `<option value="${escapeHtml(id)}" ${id === selectedVal ? "selected" : ""}>${escapeHtml(name || id)}</option>`)
        .join("");
      for (const id of ids) {
        const el = byId(id);
        if (el) el.innerHTML = options;
      }
    };
    fillSelects(["dashAvatarSelect", "prefAvatarSelect", "toolAvatarSelect"], data.avatars || [], prefs.avatar);
    fillSelects(["prefSlgModelSelect", "toolAvatarModelSelect"], slgModels.map(({ id }) => ({ id })), prefs.slgModel);
    fillSelects(["dashVoiceSelect", "prefVoiceSelect", "toolTtsVoiceSelect"], voices, prefs.voice);
    this._syncAvatarPreview(prefs);
  }

  // Preview models are refused in live conversations and old ones are being phased out, so neither is offered
  _usableSigningModels(data) {
    const usable = (data.models?.slg || []).filter((m) => m.status === "active" && m.realtime);
    const models = usable.length ? usable : [{ id: DEFAULT_PREFS.slgModel }];

    // A model chosen before may no longer be usable. Only the real list from Sign-Speak can tell.
    const { slgModel } = getPrefs();
    if (data.api_connected && usable.length && !usable.some(({ id }) => id === slgModel)) {
      const next = (usable.find(({ id }) => id === DEFAULT_PREFS.slgModel) || usable[0]).id;
      updatePrefs({ slgModel: next });
      emitVisualToast(`The signing model is now ${next}. Your earlier choice, ${slgModel}, does not work in live conversations.`, "info");
    }
    return models;
  }

  _syncAvatarPreview(prefs) {
    const avatars = this.configOptions?.avatars || [];
    const name = (avatars.find((a) => a.id === prefs.avatar) || avatars[0])?.name || prefs.avatar;
    this.demoMode.avatarRenderer.background = backgroundFor(prefs);
    this.demoMode.avatarRenderer.setAvatarLabel(name);
    this.demoMode.avatarRenderer.drawDashboardThumb(byId("dashAvatarPreviewCanvas"), name);
  }

  _updateStatusBadges() {
    const configured = Boolean(this.configOptions?.api_configured);
    const connected = Boolean(this.configOptions?.api_connected);
    const status = this.demoMode.isEnabled()
      ? { pill: "vh-pill-demo", short: "Demo Mode", row: ["ok", "Demo Mode"], cost: "Demo Mode: no credits used.", service: "Demo Mode, 0 credits used", link: "Simulated" }
      : this.configFailed
        ? { pill: "vh-pill-demo", short: "Not working", row: ["bad", "Server not reached"], cost: "", service: "Server not reached", link: "Unknown" }
        : !this.configOptions
          ? { pill: "vh-pill-neutral", short: "Checking…", row: ["idle", "Checking…"], cost: "", service: "Checking…", link: "Checking…" }
          : connected
            ? { pill: "vh-pill-connected", short: "Connected", row: ["ok", "Ready"], cost: "Uses Sign-Speak credits while connected.", service: "Connected, uses live credits", link: "Available" }
            : configured
              ? { pill: "vh-pill-demo", short: "Connection problem", row: ["bad", "Sign-Speak not reached"], cost: "Uses Sign-Speak credits while connected.", service: "Key set, not reached", link: "Unknown" }
              : { pill: "vh-pill-neutral", short: "Not set up", row: ["warn", "Not set up. Use Demo Mode"], cost: "Turn on Demo Mode to try it now.", service: "No API key", link: "Demo Mode only" };

    const badge = byId("vhApiStatusBadge");
    badge?.classList.remove("vh-pill-connected", "vh-pill-demo", "vh-pill-neutral");
    badge?.classList.add(status.pill);
    const khaya = this.demoMode.isEnabled()
      ? "Demo Mode, 0 credits used"
      : { true: "Key set, uses Khaya credits", false: "No API key" }[this.khaya.configured] || "Checking…";
    badge?.setAttribute("title", `Sign-Speak: ${status.service}. Khaya AI: ${khaya}.`);
    setText("vhKhayaValue", khaya);
    setText("vhApiStatusText", status.short);
    setText("vhCreditsValue", status.service);
    setText("vhWebRtcBadgeText", status.link);
    const { hearingLanguage } = getPrefs();
    const alsoKhaya = !this.demoMode.isEnabled() && hearingLanguage !== ENGLISH;
    setText("dashCostHint", status.cost + (alsoKhaya ? ` ${LANGUAGES[hearingLanguage].name} also uses Khaya credits.` : ""));
    toggleHidden("vhSetupHint", !this.configOptions || configured);
    setStatus("Service", ...status.row);

    const ai = this.configOptions?.ai_providers || {};
    const aiNames = [ai.gemini && "Gemini", ai.openai && "ChatGPT", ai.claude && "Claude"].filter(Boolean);
    if (this.demoMode.isEnabled()) setStatus("Ai", "ok", "Example answers");
    else if (aiNames.length) setStatus("Ai", "ok", `${aiNames.join(", ")} ready`);
    else setStatus("Ai", "idle", this.configOptions ? "Opens in a new tab" : "Checking…");
  }

  // =========================================================================
  // Demo Mode
  // =========================================================================
  _bindDemoModeControls() {
    byId("vhDemoModeToggle")?.addEventListener("change", (e) => this._setDemoMode(e.target.checked));
    byId("liveDemoActionBtns")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-demo-action]");
      if (btn) this._triggerDemoSimulation(btn.dataset.demoAction);
    });
  }

  _setDemoMode(enabled, { silent = false } = {}) {
    if (this.rtcClient.state === "demo") this._finalizeLiveSessionRecord(); // while it is still known as an example
    this.demoMode.setEnabled(enabled);
    this.talk.stop();
    this.speaker.stop(); // an example that is still waiting must not be spoken by the real service
    this.practice.reset();
    const toggle = byId("vhDemoModeToggle");
    if (toggle) toggle.checked = enabled;
    updatePrefs({ demoMode: enabled });

    toggleHidden("liveDemoSimBar", !enabled);
    this._updateStatusBadges();
    this.signToAi.setProviderAvailability(this.configOptions?.ai_providers);
    this.renderRecentSessions();

    if (enabled) {
      this._syncDemoActionButtons();
      this.feedback.clearAlert();
      if (!silent) emitVisualToast("Demo Mode is on. You see example data and no credits are used.", "info");
    } else if (!silent) {
      if (this.rtcClient.state === "demo") this.rtcClient.disconnect({ silent: true });
      emitVisualToast(
        this.configOptions?.api_configured
          ? "Demo Mode is off. Signing features now use Sign-Speak credits."
          : "Demo Mode is off. Live signing is not set up yet.",
        "info",
      );
    }
    if (!this.rtcClient.isActive()) {
      // Examples and real messages never share a list, and an example is never signed with real credits
      this.log.clear();
      this.rtcClient.lastAvatarText = "";
    }
    this._syncLiveHint();
  }

  _syncDemoActionButtons() {
    const actions = LIVE_MODES[this.shownLiveMode].demoActions;
    byId("liveDemoActionBtns")
      ?.querySelectorAll("[data-demo-action]")
      .forEach((btn) => btn.classList.toggle("d-none", !actions.includes(btn.dataset.demoAction)));
  }

  async _triggerDemoSimulation(action) {
    if (!this.rtcClient.isActive() && action !== "simulate-practice-answer") await this.startLiveSession();

    const signing = {
      onActivity: (s) => this._onSignActivity(s),
      onDelta: (t) => this._onSlrDelta(t),
      onDone: (t) => this._onSlrDone(t),
    };
    const speech = { onDelta: (t) => this._onAsrDelta(t), onDone: (t) => this._onAsrDone(t) };

    // In another language the example is one greeting, so that the two languages really say the same
    const language = this._talkLanguage();
    const heard = { "simulate-caller": "caller", "simulate-lecture": "lecture" }[action];
    if (language !== ENGLISH && (heard || ["simulate-speech", "simulate-meeting-speaker"].includes(action))) {
      this.talk.spoken(null, { language, show: (message) => this._onLocalMessage(message, "speech") });
    } else if (language !== ENGLISH && action === "simulate-asl") this.demoMode.simulateSentence(EXAMPLE_ENGLISH, signing);
    else if (action === "simulate-asl") this.demoMode.simulateAslUtterance(signing);
    else if (action === "simulate-speech") this.demoMode.simulateHearingSpeech(speech);
    else if (action === "simulate-meeting-speaker") this.demoMode.simulateMeetingSpeaker(speech);
    else if (heard) this.demoMode.simulateExample(heard, speech);
    else if (action === "simulate-ai-sign") this.demoMode.simulateAiSignedSentence(signing);
    else if (action === "simulate-practice-answer") {
      const answer = this.practice.demoAnswer();
      if (answer) this.demoMode.simulateSentence(answer, signing);
      else emitVisualToast("Choose Start practice first.", "info");
    } else if (action === "simulate-meeting-question" || action === "simulate-call-answer") {
      const { aslLiveToMeeting, words } = this.meetingBridge;
      if (!aslLiveToMeeting) {
        emitVisualToast(`${words.signing.off.badge} right now. First choose “${words.signing.off.button}”.`, "info");
        return;
      }
      if (language !== ENGLISH) this.demoMode.simulateSentence(EXAMPLE_ENGLISH, signing);
      else if (this.shownLiveMode === "meeting-bridge") this.demoMode.simulateMeetingDeafQuestion(signing);
      else this.demoMode.simulateExample(action === "simulate-call-answer" ? "callAnswer" : "lectureQuestion", signing);
    }
  }

  // =========================================================================
  // Pages
  // =========================================================================
  _bindNavigation() {
    const closePhoneMenu = () => window.bootstrap?.Offcanvas.getInstance(byId("vhSidebarNav"))?.hide();
    document.addEventListener("click", (e) => {
      const link = e.target.closest?.("[data-nav-view]");
      // Leave "open in a new tab" clicks to the browser
      if (!link || e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      this.navigateTo(link.dataset.navView);
      closePhoneMenu();
      // After this click has ended, or it would close the menu again
      if (link.hasAttribute("data-open-more")) setTimeout(() => window.bootstrap?.Dropdown.getOrCreateInstance(byId("liveMoreBtn")).show());
    });
    byId("vhPersonalizationDrawer")?.addEventListener("show.bs.offcanvas", closePhoneMenu);
    byId("vhPersonalizationDrawer")?.addEventListener("shown.bs.offcanvas", (e) => {
      const section = byId(e.relatedTarget?.dataset.settingsSection);
      section?.scrollIntoView({ block: "start" });
      section?.focus({ preventScroll: true });
    });
    window.addEventListener("popstate", () => this._openFromUrl());

    byId("vhSidebarCollapseBtn")?.addEventListener("click", () => {
      this._setSidebarCollapsed(document.documentElement.dataset.vhSidebar !== "collapsed");
    });
  }

  _setSidebarCollapsed(collapsed, { persist = true } = {}) {
    document.documentElement.dataset.vhSidebar = collapsed ? "collapsed" : "open";
    const btn = byId("vhSidebarCollapseBtn");
    btn?.setAttribute("aria-expanded", String(!collapsed));
    btn?.setAttribute("aria-label", collapsed ? "Expand menu" : "Collapse menu");
    btn?.setAttribute("title", collapsed ? "Expand menu" : "Collapse menu");
    if (persist) updatePrefs({ sidebarCollapsed: collapsed });
  }

  _urlFor(view) {
    const mode = view === "live-session" && this.selectedLiveMode !== "side-by-side" ? `?mode=${this.selectedLiveMode}` : "";
    return `${VIEWS[view].path}${mode}`;
  }

  // First load, and the browser's Back and Forward buttons
  _openFromUrl({ focus = true } = {}) {
    const view = Object.keys(VIEWS).find((v) => VIEWS[v].path === window.location.pathname) || this.activeView;
    if (view === "live-session") {
      this._selectLiveMode(new URLSearchParams(window.location.search).get("mode"));
    }
    this.navigateTo(view, { updateUrl: false, focus });
  }

  navigateTo(viewName, { updateUrl = true, focus = true } = {}) {
    const view = VIEWS[viewName] ? viewName : "dashboard";
    const changed = view !== this.activeView;
    this.activeView = view;

    if (view === "dashboard") refreshDeviceStatus();
    else this._stopPreflightCheck();
    if (view === "live-session" && this.shownLiveMode !== this.selectedLiveMode) this.switchLiveMode(this.selectedLiveMode);

    document.querySelectorAll(".vh-view").forEach((sec) => sec.classList.toggle("d-none", sec.dataset.view !== view));
    document.querySelectorAll(".vh-nav-item").forEach((link) => {
      const active = link.dataset.navView === view;
      link.classList.toggle("active", active);
      if (active) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
    document.title = `${VIEWS[view].title} | VisualHandGH`;
    this._syncLiveReturnButton();

    if (updateUrl && this._urlFor(view) !== window.location.pathname + window.location.search) {
      window.history.pushState(null, "", this._urlFor(view));
    }
    if (focus && changed) {
      window.scrollTo(0, 0);
      document.querySelector(`.vh-view[data-view="${view}"] h1`)?.focus({ preventScroll: true });
    }
  }

  // A running conversation uses credits, so it stays visible from every page
  _syncLiveReturnButton() {
    toggleHidden("vhLiveReturnBtn", !this.rtcClient.isActive() || this.activeView === "live-session");
  }

  // =========================================================================
  // Dashboard
  // =========================================================================
  _bindDashboard() {
    const modeCards = byId("dashModeGrid");
    modeCards?.addEventListener("click", (e) => {
      const card = e.target.closest("[data-select-mode]");
      if (card) this._selectLiveMode(card.dataset.selectMode);
    });
    bindArrowKeys(modeCards, "[data-select-mode]", (card) => this._selectLiveMode(card.dataset.selectMode));

    byId("dashLaunchLiveBtn")?.addEventListener("click", async () => {
      this.navigateTo("live-session");
      await this.startLiveSession();
    });

    byId("dashPreflightToggleBtn")?.addEventListener("click", () => {
      if (this.preflightStream) this._stopPreflightCheck();
      else this._startPreflightCheck();
    });

    byId("dashAvatarSelect")?.addEventListener("change", (e) => updatePrefs({ avatar: e.target.value }));
    byId("dashVoiceSelect")?.addEventListener("change", (e) => updatePrefs({ voice: e.target.value }));
    byId("dashOpenTestSigningBtn")?.addEventListener("click", () => {
      this.navigateTo("text-to-avatar");
      const input = byId("toolAvatarTextInput");
      if (input && !input.value.trim()) input.value = "Hi! Nice to meet you!";
    });

    byId("dashAddPresetBtn")?.addEventListener("click", async () => {
      const text = await askForPhrase({ title: "Add a phrase" });
      if (text) this._addPhrase(text);
    });
    byId("dashQuickPhrasesList")?.addEventListener("click", async (e) => {
      const editBtn = e.target.closest("[data-edit-phrase-idx]");
      if (editBtn) {
        const idx = Number(editBtn.dataset.editPhraseIdx);
        const text = await askForPhrase({ title: "Edit phrase", value: getPhrases()[idx] || "" });
        if (!text) return;
        editPhrase(idx, text);
        emitVisualToast("Phrase changed.", "success");
        return;
      }
      const speakBtn = e.target.closest("[data-tap-phrase]");
      if (speakBtn) this._speakPhrase(speakBtn.dataset.tapPhrase, speakBtn);
    });

    byId("dashRecentSessionsBody")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-view-session], [data-download-session]");
      const id = btn?.dataset.viewSession || btn?.dataset.downloadSession;
      const session = id && getVisibleSessions().find((s) => s.id === id);
      if (!session) return;
      if (btn.dataset.viewSession) this._openTranscriptModal(session);
      else downloadTranscript(session);
    });
    byId("dashShowAllBtn")?.addEventListener("click", () => {
      this.showAllSessions = !this.showAllSessions;
      this.renderRecentSessions();
    });
    byId("vhTranscriptModalDownloadBtn")?.addEventListener("click", () => this.openSession && downloadTranscript(this.openSession));
    byId("vhTranscriptModalDeleteBtn")?.addEventListener("click", () => this._deleteOpenTranscript());
  }

  _addPhrase(text) {
    addPhrase(text);
    emitVisualToast("Phrase added.", "success");
  }

  // Shows the words while they are spoken, and when it is finished
  async _speakPhrase(text, btn = null) {
    btn?.classList.add("is-speaking");
    const { hearingLanguage: language } = getPrefs();
    if (language !== ENGLISH) {
      let spoken = null;
      await this.talk.say(text, {
        language,
        show: (local) => local && emitVisualToast(`Speaking aloud in ${LANGUAGES[language].name}: “${local}” (${text})`, "info"),
        play: (local, audio) => (spoken = this.speaker.speak(local, { audio, echoGuard: false })),
      });
      await spoken;
    } else {
      emitVisualToast(`Speaking aloud: “${text}”`, "info");
      await this.speaker.speak(text, { echoGuard: false });
    }
    btn?.classList.remove("is-speaking");
  }

  async _startPreflightCheck() {
    if (!navigator.mediaDevices?.getUserMedia) {
      refreshDeviceStatus();
      setText("dashPreflightStatusText", "This browser only allows the camera on a secure (https) address, or on the computer running the app.");
      return;
    }
    const video = { width: { ideal: 640 }, height: { ideal: 480 } };
    const open = (constraints) => navigator.mediaDevices.getUserMedia(constraints).catch((err) => err);

    // Ask for both at once. If one is missing, still check the other: not everyone has a microphone.
    const both = await open({ video, audio: true });
    let results = { Video: both, Mic: both };
    if (both instanceof Error && both.name !== "NotAllowedError") {
      results = { Video: await open({ video }), Mic: await open({ audio: true }) };
    }
    for (const [name, result] of Object.entries(results)) {
      if (result instanceof Error) setStatus(name, "bad", describeDeviceError(result));
      else setStatus(name, "ok", "Working");
    }

    const tracks = [...new Set(Object.values(results))].filter((r) => r instanceof MediaStream).flatMap((s) => s.getTracks());
    if (!tracks.length) {
      setText("dashPreflightStatusText", "The camera could not be opened. See the reason below. Demo Mode works without a camera.");
      return;
    }
    this.preflightStream = new MediaStream(tracks);
    setText("dashPreflightBtnText", "Stop check");

    if (this.preflightStream.getVideoTracks().length) {
      const preview = byId("dashPreflightVideo");
      preview.srcObject = this.preflightStream;
      preview.classList.remove("d-none");
      toggleHidden("dashPreflightPlaceholder", true);
      preview.play().catch(() => {});
      setText("dashPreflightStatusText", `Your camera is on. ${CHECK_HINT}`);
    }
    if (this.preflightStream.getAudioTracks().length) this._startMicMeter(this.preflightStream);
  }

  // Sound level as moving bars, and in words
  _startMicMeter(stream) {
    const canvas = byId("dashMicMeterCanvas");
    if (!canvas || !window.AudioContext) return;
    toggleHidden("dashMicMeter", false);
    const ctx = canvas.getContext("2d");
    const audioCtx = new AudioContext();
    this.preflightAudioCtx = audioCtx;
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 64;
    audioCtx.createMediaStreamSource(stream).connect(analyser);
    const bins = new Uint8Array(analyser.frequencyBinCount);
    const styles = getComputedStyle(document.documentElement);
    const loudColour = styles.getPropertyValue("--vh-accent-text");
    const quietColour = styles.getPropertyValue("--vh-line-strong");
    let lastHeard = 0;
    setText("dashMicMeterText", "No sound yet");

    const draw = (now) => {
      if (!this.preflightStream) return;
      analyser.getByteFrequencyData(bins);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const barCount = 36;
      const barW = canvas.width / barCount;
      for (let i = 0; i < barCount; i += 1) {
        const val = bins[i % bins.length] / 255;
        const h = Math.max(3, val * canvas.height);
        ctx.fillStyle = val > 0.35 ? loudColour : quietColour;
        ctx.fillRect(i * barW + 1, (canvas.height - h) / 2, Math.max(2, barW - 3), h);
      }
      if (Math.max(...bins) > 90) lastHeard = now;
      const words = !lastHeard ? "No sound yet" : now - lastHeard < 1200 ? "Hearing sound" : "Quiet now";
      if (byId("dashMicMeterText").textContent !== words) setText("dashMicMeterText", words);
      this.preflightRaf = requestAnimationFrame(draw);
    };
    this.preflightRaf = requestAnimationFrame(draw);
  }

  _stopPreflightCheck() {
    if (!this.preflightStream) return;
    cancelAnimationFrame(this.preflightRaf);
    this.preflightAudioCtx?.close().catch(() => {});
    this.preflightAudioCtx = null;
    this.preflightStream.getTracks().forEach((t) => t.stop());
    this.preflightStream = null;
    byId("dashPreflightVideo").srcObject = null;
    toggleHidden("dashPreflightVideo", true);
    toggleHidden("dashPreflightPlaceholder", false);
    toggleHidden("dashMicMeter", true);
    setText("dashPreflightBtnText", "Check camera and microphone");
    setText("dashPreflightStatusText", CHECK_HINT);
    refreshDeviceStatus();
  }

  renderQuickPhrases() {
    const phrases = getPhrases();
    setText("kpiPresetsCount", phrases.length ? `(${phrases.length})` : "");
    const none = '<li class="vh-hint">No phrases yet. Add one you use often.</li>';

    const dashList = byId("dashQuickPhrasesList");
    if (dashList) {
      dashList.innerHTML =
        phrases
          .map(
            (phrase, idx) => `
              <li class="vh-phrase-row">
                <button type="button" class="vh-phrase-trigger" data-tap-phrase="${escapeHtml(phrase)}">
                  <i class="bi bi-volume-up" aria-hidden="true"></i><span>${escapeHtml(phrase)}</span>
                </button>
                <button type="button" class="btn vh-icon-btn" data-edit-phrase-idx="${idx}" aria-label="Edit: ${escapeHtml(phrase)}" title="Edit">
                  <i class="bi bi-pencil" aria-hidden="true"></i>
                </button>
              </li>`,
          )
          .join("") || none;
    }

    const liveBar = byId("liveQuickPhrasesBar");
    if (liveBar) {
      liveBar.innerHTML =
        phrases
          .slice(0, 6)
          .map((p) => `<button type="button" class="btn btn-sm btn-outline-secondary" data-live-quick-phrase="${escapeHtml(p)}">${escapeHtml(p)}</button>`)
          .join("") || '<span class="vh-hint">Add quick phrases in Settings.</span>';
    }

    this._renderSayPhrases();

    const prefList = byId("prefPhrasesList");
    if (prefList) {
      prefList.innerHTML =
        phrases
          .map(
            (p, idx) => `
              <li class="vh-phrase-row">
                <span>${escapeHtml(p)}</span>
                <button type="button" class="btn vh-icon-btn vh-btn-danger-quiet" data-delete-phrase-idx="${idx}" aria-label="Delete: ${escapeHtml(p)}" title="Delete">
                  <i class="bi bi-trash3" aria-hidden="true"></i>
                </button>
              </li>`,
          )
          .join("") || none;
    }
  }

  // Under the signer's message box: ready phrases for this mode, or the user's own
  _renderSayPhrases() {
    const forMode = { services: this.clinic.phrases, "phone-call": CALL_REPLIES };
    const phrases = forMode[this.shownLiveMode] || getPhrases().slice(0, 6);
    document.querySelectorAll("[data-say-phrases]").forEach((bar) => {
      bar.innerHTML = phrases
        .map((p) => `<button type="button" class="btn btn-sm btn-outline-secondary" data-say-phrase="${escapeHtml(p)}">${escapeHtml(p)}</button>`)
        .join("");
    });
  }

  renderRecentSessions() {
    const real = getSessions();
    const minutes = Math.round(real.reduce((sum, s) => sum + durationSeconds(s), 0) / 60);
    setText("kpiSessionsCount", String(real.length));
    setText("kpiTalkTime", minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`);
    setText("kpiMessagesCount", real.reduce((sum, s) => sum + s.aslCount + s.speechCount, 0).toLocaleString());
    setText("kpiLastSession", real.length ? formatWhen(real[0]).split(",")[0] : "None yet");

    const sessions = getVisibleSessions();
    const tbody = byId("dashRecentSessionsBody");
    if (!tbody) return;
    toggleHidden("dashSessionsTable", !sessions.length);
    toggleHidden("dashSessionsEmpty", Boolean(sessions.length));

    const shown = this.showAllSessions ? sessions : sessions.slice(0, SESSIONS_SHOWN);
    tbody.innerHTML = shown
      .map((s) => {
        const name = escapeHtml(s.conversation);
        return `
          <tr>
            <td class="vh-session-name">${name}${s.example ? '<span class="vh-tag">Example</span>' : ""}</td>
            <td>${escapeHtml(formatWhen(s))}</td>
            <td>${escapeHtml(s.duration)}</td>
            <td class="vh-session-messages">${s.aslCount + s.speechCount}</td>
            <td class="vh-session-actions">
              <button type="button" class="btn btn-sm btn-outline-secondary" data-view-session="${escapeHtml(s.id)}" aria-label="Read: ${name}">Read</button>
              <button type="button" class="btn vh-icon-btn" data-download-session="${escapeHtml(s.id)}" aria-label="Download as text: ${name}" title="Download as text"><i class="bi bi-download" aria-hidden="true"></i></button>
            </td>
          </tr>`;
      })
      .join("");

    const moreBtn = byId("dashShowAllBtn");
    moreBtn?.classList.toggle("d-none", sessions.length <= SESSIONS_SHOWN);
    moreBtn?.setAttribute("aria-expanded", String(this.showAllSessions));
    if (moreBtn) moreBtn.textContent = this.showAllSessions ? "Show fewer" : `Show all ${sessions.length}`;
  }

  _openTranscriptModal(session) {
    this.openSession = session;
    setText("vhTranscriptModalTitle", session.conversation);
    setText(
      "vhTranscriptModalMeta",
      `${formatWhen(session)}, ${session.duration}. ${session.aslCount} signed, ${session.speechCount} spoken or typed.`,
    );
    const entries = session.entries || [];
    const body = byId("vhTranscriptModalBody");
    if (body) {
      body.innerHTML = entries.length
        ? `<ol class="vh-transcript">${entries.map(transcriptItem).join("")}</ol>`
        : "<p>No messages were saved in this conversation.</p>";
    }
    toggleHidden("vhTranscriptModalDeleteBtn", Boolean(session.example));
    window.bootstrap?.Modal.getOrCreateInstance(byId("vhTranscriptModal")).show();
  }

  async _deleteOpenTranscript() {
    const session = this.openSession;
    const agreed = await confirmAction({
      title: "Delete this conversation?",
      text: `“${session.conversation}” (${formatWhen(session)}) will be removed from this browser. You can’t undo this.`,
    });
    if (!agreed) return;
    const modalEl = byId("vhTranscriptModal");
    // The button that opened it is gone, so continue from the section title
    modalEl.addEventListener("hidden.bs.modal", () => byId("dashRecentTitle")?.focus(), { once: true });
    window.bootstrap?.Modal.getInstance(modalEl)?.hide();
    if (session.id === this.log.id) this.log.clear(); // otherwise the next message would save it again
    deleteSession(session.id);
    emitVisualToast("Conversation deleted.", "success");
  }

  // =========================================================================
  // Live conversation (live_modes.js)
  // =========================================================================
  _bindLiveSessionControls() {
    this._showModeParts(this.shownLiveMode);
    const tabs = document.querySelector("#view-live-session [role=tablist]");
    tabs?.addEventListener("click", (e) => {
      const tab = e.target.closest("[data-live-mode]");
      if (!tab) return;
      this.switchLiveMode(tab.dataset.liveMode);
      window.history.replaceState(null, "", this._urlFor("live-session"));
    });
    // Arrows only move focus here: switching mode can mute the camera or microphone, so it takes Enter
    bindArrowKeys(tabs, "[data-live-mode]");
    byId("liveMoreMenu")?.addEventListener("click", (e) => {
      const item = e.target.closest("[data-more-mode]");
      if (!item) return;
      this.switchLiveMode(item.dataset.moreMode);
      window.history.replaceState(null, "", this._urlFor("live-session"));
    });

    byId("liveConnectBtn")?.addEventListener("click", () => this.startLiveSession());
    byId("liveEndSessionBtn")?.addEventListener("click", () => this.endLiveSession());
    byId("liveIdleEndNowBtn")?.addEventListener("click", () => this.endLiveSession());
    byId("liveStayConnectedBtn")?.addEventListener("click", () => {
      this.rtcClient.touchActivity();
      emitVisualToast("The conversation keeps going.", "success");
    });

    byId("liveDrawerBtn")?.addEventListener("click", () => this._toggleDrawer());

    byId("liveMirrorCamBtn")?.addEventListener("click", (e) => {
      const mirrored = byId("liveLocalCamVideo")?.classList.toggle("mirrored");
      e.currentTarget.setAttribute("aria-pressed", String(Boolean(mirrored)));
    });

    byId("liveManualSignBtn")?.addEventListener("click", () => {
      if (this.demoMode.isEnabled()) {
        this._triggerDemoSimulation("simulate-asl");
        return;
      }
      const { state } = this.rtcClient;
      if (state !== "connected") {
        emitVisualToast(state === "disconnected" ? "Start the conversation first, then sign." : "Not connected yet. Sign when it says Connected.", "info");
        return;
      }
      this._setManualSigning(!this.manualSigningActive);
    });

    byId("hearingMicToggleBtn")?.addEventListener("click", () => {
      this.rtcClient.setUserMicMuted(!this.rtcClient.userMicMuted);
      this._syncHearingMicPill();
    });

    byId("hearingReplyForm")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const input = byId("hearingReplyInput");
      const text = input.value.trim();
      if (!text) return;
      input.value = "";
      this._handleHearingTypedReply(text);
    });

    byId("hearingSpeakLastBtn")?.addEventListener("click", () => {
      if (!this.lastOneOnOneSlrText) {
        emitVisualToast("Nothing has been signed yet.", "info");
        return;
      }
      if (this.lastWasEmergency) this.speaker.speak(this.lastOneOnOneSlrText, { echoGuard: true, browserVoice: true });
      else this._speakSigned(this.lastOneOnOneSlrText);
    });

    byId("liveQuickPhrasesBar")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-live-quick-phrase]");
      if (btn) this._showIncoming("Partner (typed)", btn.dataset.liveQuickPhrase, true); // these are in English
    });

    // The same two buttons are above the avatar on every screen
    byId("view-live-session")?.addEventListener("click", (e) => {
      const action = e.target.closest("[data-avatar-action]")?.dataset.avatarAction;
      if (action === "stop") this._stopAvatar();
      else if (action === "again") this._signAgain();
    });
  }

  _toggleDrawer() {
    this.drawerOpen = !this.drawerOpen;
    if (this._remembersDrawer()) updatePrefs({ toolsDrawerOpen: this.drawerOpen });
    this._syncDrawer();
    // On a small screen the drawer opens below the videos
    const card = byId(SCREENS[this.screen].drawer).querySelector(".vh-card:not(.d-none)");
    if (this.drawerOpen && card.getBoundingClientRect().top > window.innerHeight - 100) card.scrollIntoView({ block: "start" });
  }

  // The modes under More start with the drawer open: their phrases, the partner's code or the settings are in it
  _remembersDrawer() {
    return !LIVE_MODES[this.shownLiveMode].name;
  }

  /** Quick Tools and Replies, beside the videos. Closed, the videos and the captions have the full width. */
  _syncDrawer() {
    const open = this.drawerOpen;
    document.documentElement.dataset.vhDrawer = open ? "open" : "closed";
    const btn = byId("liveDrawerBtn");
    btn.setAttribute("aria-expanded", String(open));
    const { drawer, message } = SCREENS[this.screen];
    btn.setAttribute("aria-controls", drawer);
    btn.title = `${open ? "Hide" : "Show"} ${byId(drawer).querySelector(".vh-drawer-title").textContent}`;

    // A signed message that waits to be spoken must be seen with a closed drawer too, so its box moves under the camera
    if (!message) return;
    const form = byId(message.form);
    const inDrawer = form.parentElement.id === message.card;
    if (open && !inDrawer) byId(message.card).prepend(form);
    else if (!open && inDrawer) byId(message.stageLine).after(form);
  }

  _stopAvatar() {
    this.rtcClient.cancelAvatar();
    emitVisualToast("The avatar stops. It may finish a movement it had already started, which can take a few seconds.", "info");
  }

  /** "Avatar signs speech" or "Sign answers in ASL" was turned off. New sentences are not sent then, so stop the ones that were. */
  _avatarSwitchedOff(key) {
    if ((key === "autoSignAi") !== (this.screen === "sign-to-ai")) return; // the switch of another screen
    const mayMove = this.rtcClient.avatarMayMove;
    this.rtcClient.cancelAvatar();
    if (mayMove) this._coverAvatar(true);
  }

  /** Sign-Speak cannot stop at once, so the picture does: paused (also when it is popped out) and covered for a few seconds. */
  _coverAvatar(on) {
    clearTimeout(this.avatarCoverTimer);
    if (on) this.avatarCoverTimer = setTimeout(() => this._coverAvatar(false), AVATAR_REST_MS);
    if (on === Boolean(this.avatarCovered)) return;
    this.avatarCovered = on;
    document.querySelectorAll("[data-avatar-cover]").forEach((cover) => cover.classList.toggle("d-none", !on));
    for (const { avatarVideo } of Object.values(SCREENS)) {
      const video = byId(avatarVideo);
      if (!video?.srcObject) continue; // a finished video file stays stopped
      if (on) video.pause();
      else video.play().catch(() => {});
    }
  }

  _signAgain() {
    if (this.rtcClient.avatarBusy) {
      emitVisualToast("The avatar is still signing. Wait until it has finished, or choose Stop first.", "info");
      return;
    }
    const signed = this.rtcClient.signAgain({
      fallbackVideoEl: byId(SCREENS[this.screen].avatarVideo),
      onRenderingChange: (active) => this._onSlgProgress(active),
    });
    if (!signed) emitVisualToast("The avatar has not signed anything yet.", "info");
  }

  // Choose a mode without opening it (dashboard cards, page address)
  _selectLiveMode(mode) {
    this.selectedLiveMode = LIVE_MODES[mode] ? mode : "side-by-side";
    markSelected(
      document.querySelectorAll("[data-select-mode]"),
      (card) => card.dataset.selectMode === this.selectedLiveMode,
      "aria-checked",
    );
    const { name } = LIVE_MODES[this.selectedLiveMode];
    setText("dashMoreLabel", name ? `Chosen: ${name}. Change` : "More modes");
  }

  /** The screen on the live page: several modes can use the same one. */
  get screen() {
    return LIVE_MODES[this.shownLiveMode].screen;
  }

  /** Show the parts and the words that belong to a mode. */
  _showModeParts(mode) {
    const { screen, name, labels = {} } = LIVE_MODES[mode];
    document.querySelectorAll("[data-only-mode]").forEach((el) => {
      el.classList.toggle("d-none", !el.dataset.onlyMode.split(" ").includes(mode));
    });
    for (const selector of new Set(Object.values(LIVE_MODES).flatMap((m) => Object.keys(m.labels || {})))) {
      const el = document.querySelector(selector);
      el.dataset.usualText ??= el.textContent;
      const words = labels[selector] || el.dataset.usualText;
      if (el.dataset.hint && !el.hasAttribute("data-placeholder")) el.dataset.hint = words; // a caption is shown there now
      else el.textContent = words;
    }
    const pane = byId(SCREENS[screen].pane);
    pane.dataset.mode = mode;
    pane.setAttribute("aria-labelledby", name ? "liveMoreLabel" : `liveTab-${mode}`);

    setText("liveMoreLabel", name || "More");
    byId("liveMoreBtn").classList.toggle("active", Boolean(name));
    document.querySelectorAll("[data-more-mode]").forEach((item) => {
      if (item.dataset.moreMode === mode) item.setAttribute("aria-current", "true");
      else item.removeAttribute("aria-current");
    });
  }

  switchLiveMode(mode) {
    const prev = this.shownLiveMode;
    const prevScreen = this.screen;
    this._selectLiveMode(mode);
    mode = this.selectedLiveMode;
    this.shownLiveMode = mode;
    const { screen } = this;
    if (prev !== mode) this.feedback.clearLiveNotice(); // messages about the other mode

    markSelected(document.querySelectorAll("[data-live-mode]"), (tab) => tab.dataset.liveMode === mode, "aria-selected");
    for (const [name, { pane }] of Object.entries(SCREENS)) toggleHidden(pane, name !== screen);
    this._showModeParts(mode);
    this._renderSayPhrases();
    if (prev !== mode) this.drawerOpen = this._remembersDrawer() ? getPrefs().toolsDrawerOpen : true;
    this._syncDrawer();

    if (prevScreen === "meeting-bridge" && prev !== mode) this.meetingBridge.onModeDeactivated();
    if (prevScreen === "side-by-side" && prev !== mode) this.sayLive.hold();
    if (screen !== "side-by-side") this._setManualSigning(false); // the button to finish is only there
    if (screen === "sign-to-ai") this.signToAi.openThread(mode, mode === "practice" ? this.practice.role : null);
    byId("liveLogDetails").open = screen !== "sign-to-ai"; // there the questions and answers are already listed above

    this._activateScreen();
    this._openDevicesFor(mode);
    this._syncRoom();
    this._syncDemoActionButtons();
    this._syncLanguage();
  }

  _activateScreen() {
    if (this.screen === "meeting-bridge") {
      this.meetingBridge.onModeActivated(this.shownLiveMode);
    } else if (this.screen === "sign-to-ai") {
      this.signToAi.onModeActivated();
    } else {
      // Side-by-Side: camera and microphone both on (unless the user muted)
      this.rtcClient.setLocalVideoGated(false);
      this.rtcClient.setUserMicMuted(Boolean(LIVE_MODES[this.shownLiveMode].noMic));
      this._syncHearingMicPill();
      if (this.demoMode.isEnabled()) {
        this.demoMode.avatarRenderer.attachToVideo(byId("liveAvatarVideo"));
        toggleHidden("liveAvatarEmpty", true);
      }
    }
  }

  /** A mode that is opened during a conversation gets the camera and the microphone it needs. */
  _openDevicesFor(mode) {
    this.rtcClient.setIdleLimit(LIVE_MODES[mode].idleMinutes);
    if (!this.rtcClient.isActive()) return;
    if (LIVE_MODES[mode].cameraLater) this.rtcClient.closeCamera();
    else this.rtcClient.openCamera();
    const needsMic = () => this.screen === "side-by-side" && !LIVE_MODES[this.shownLiveMode].noMic;
    if (needsMic()) this.rtcClient.useMic(needsMic);
    else if (this.screen === "meeting-bridge" && this.meetingBridge.words.usesMic) this.meetingBridge.prepareSound();
  }

  // The partner's phone (dual_room.js) is part of the conversation: the code comes and goes with it
  _syncRoom() {
    if (this.rtcClient.isActive() && this.shownLiveMode === "two-screens") this.room.open();
    else this.room.close();
  }

  _onRoomMessage({ text, local_text: local, language, how }) {
    const caption = local ? { other: { language, text: local, ...this._exampleMark() } } : {};
    this._showIncoming(`Partner (${how})`, text, how === "typed" || getPrefs().autoSign, caption);
  }

  async startLiveSession() {
    byId("liveConnectBtn").disabled = true; // until the connection says how it went, so a double click starts it once
    this.feedback.clearLiveNotice();
    this._finalizeLiveSessionRecord(); // one that is still going on
    this.liveIsDemo = this.demoMode.isEnabled();
    this.log.start();
    this.lastOneOnOneSlrText = "";
    this.talk.stop();
    this.sayLive.clear({ keepTyped: true });
    this.meetingBridge.voice.clear({ keepTyped: true });
    this.lecture.clear();
    for (const id of ["deafAsrOutput", "hearingSlrOutput", "mbCaptionsOutput", "mbOutgoingOutput"]) clearCaption(byId(id));

    const mode = this.shownLiveMode;
    const isMeeting = this.screen === "meeting-bridge";
    const isAi = this.screen === "sign-to-ai";
    const { noMic = false, cameraLater } = LIVE_MODES[mode];
    const hasMeetingSound = isMeeting && (await this.meetingBridge.prepareSound());

    const { ok } = await this.rtcClient.connect({
      wantsMic: !isMeeting && !isAi && !noMic,
      cameraLater,
      cameraOptional: isMeeting, // Zoom or Teams may have it
      videoGated: isMeeting, // Safe default: signing stays private in a meeting
      micMutedByDefault: isAi || noMic || (isMeeting && !hasMeetingSound),
      getMeetingTrack: () => (isMeeting ? this.meetingBridge.meetingAudioTrack : null),
    });

    if (!ok) this.meetingBridge.onConversationEnd();
    else if (mode !== this.shownLiveMode) this.switchLiveMode(this.shownLiveMode); // another mode was opened while it connected
    else if (isMeeting || isAi) this._activateScreen();
    this._syncHearingMicPill();
  }

  async endLiveSession() {
    this.talk.stop();
    this.speaker.stop();
    this.meetingBridge.stopMeetingAudio();
    await this.rtcClient.disconnect();
  }

  _recordLiveEntry(speaker, text, other) {
    this.log.add(speaker, text, other);
  }

  _describeConversation() {
    const provider = { openai: "ChatGPT", claude: "Claude" }[getPrefs().aiProvider] || "Gemini";
    const more = { "sign-to-ai": ` (${provider})`, practice: `: ${this.practice.name}` }[this.shownLiveMode] || "";
    const name = LIVE_MODES[this.shownLiveMode].record + more;
    const demo = this.log.id ? this.liveIsDemo : this.demoMode.isEnabled();
    return { conversation: `${name}${demo ? " (Demo)" : ""}`, mode: this.shownLiveMode };
  }

  // Runs however a conversation ends
  _finalizeLiveSessionRecord() {
    if (!this.conversationRunning) return;
    this.conversationRunning = false;
    this.sayLive.hold();
    this.meetingBridge.voice.hold();
    this.meetingBridge.onConversationEnd();
    if (this.log.end()) emitVisualToast("Conversation saved. You can read it again on the Dashboard.", "success");
  }

  _onRtcStateChange(state, detail) {
    const look = {
      connected: { badge: "vh-badge-live", text: detail || "Connected" },
      connecting: { badge: "vh-badge-warning", text: detail || "Connecting…" },
      waiting: { badge: "vh-badge-warning", text: detail || "Waiting to join…" },
      demo: { badge: "vh-badge-demo", text: "Demo conversation" },
    }[state] || { badge: "vh-badge-idle", text: "Not connected" };
    const badge = byId("liveConnBadge");
    badge?.classList.remove("vh-badge-idle", "vh-badge-live", "vh-badge-warning", "vh-badge-demo");
    badge?.classList.add(look.badge);
    setText("liveConnBadgeText", look.text);

    const active = this.rtcClient.isActive();
    const connectBtn = byId("liveConnectBtn");
    if (connectBtn) connectBtn.disabled = state === "connecting";
    toggleHidden("liveConnectBtn", active);
    toggleHidden("liveEndSessionBtn", !active);
    toggleHidden("liveSadBadge", !active);
    toggleHidden("liveUsageBadge", state !== "connected");
    if (active) this.conversationRunning = true;

    if (state === "disconnected") {
      this._attachLocalCameraEverywhere(null);
      if (!this.demoMode.isEnabled()) this._attachAvatarEverywhere(null);
      this._setManualSigning(false);
      this.signCheck.reset();
      this._coverAvatar(false);
      this._onSignActivity("idle");
      this._finalizeLiveSessionRecord();
      this.talk.stop();
    }
    this._syncListening();
    this._syncRoom();
    this.meetingBridge.syncSound();
    this._syncHearingMicPill();
    this._syncLiveReturnButton();
    this._syncLiveHint();
    this._showBackground(getPrefs());
  }

  // One line telling the user what to do next
  _syncLiveHint() {
    const { state } = this.rtcClient;
    const hint =
      {
        connecting: "Connecting. This can take a few seconds.",
        waiting: "Waiting for Sign-Speak. The conversation starts by itself. This can take up to 10 minutes.",
        connected: this._talkLanguage() === ENGLISH ? LIVE_MODES[this.shownLiveMode].hint : this._localHint(),
        demo: "Choose an example below to see how it works.",
      }[state] || startHint(this.shownLiveMode);
    this.feedback.setLiveHint(hint);
  }

  _attachLocalCameraEverywhere(stream) {
    const liveVid = byId("liveLocalCamVideo");
    if (liveVid) {
      liveVid.srcObject = stream || null;
      if (stream) {
        liveVid.onloadeddata = () => toggleHidden("liveCamEmpty", true);
        liveVid.play().catch(() => {});
      } else {
        toggleHidden("liveCamEmpty", false);
      }
    }
    this.meetingBridge.attachLocalCamera(stream);
    this.signToAi.attachLocalCamera(stream);
    this.signCheck.watch(this.demoMode.isEnabled() ? null : stream);
    this._showSigning();
  }

  _attachAvatarEverywhere(stream) {
    const liveAv = byId("liveAvatarVideo");
    if (liveAv) {
      liveAv.srcObject = stream || null;
      if (stream) liveAv.play().catch(() => {});
      toggleHidden("liveAvatarEmpty", Boolean(stream));
    }
    this.meetingBridge.attachAvatarStream(stream);
    this.signToAi.attachAvatarStream(stream);
  }

  _setManualSigning(on) {
    if (on === this.manualSigningActive) return;
    this.manualSigningActive = on;
    setText("liveManualSignLabel", on ? "Finish signing" : "Sign now");
    this.signCheck.setManual(on);
    if (on) this.rtcClient.startManualSlr();
    else this.rtcClient.stopManualSlr();
  }

  _onSignActivity(state) {
    this.signsSeen = state === "signing";
    this._showSigning();
  }

  // The camera frame is green only while Sign-Speak sees or reads signing. Movement alone does not count (sign_check.js).
  _showSigning() {
    const seen = this.signsSeen;
    const waitsForCamera = LIVE_MODES[this.shownLiveMode].cameraLater && !this.meetingBridge.aslLiveToMeeting;
    const cameraOff = waitsForCamera || (!this.demoMode.isEnabled() && !this.rtcClient.localCamStream);
    byId("liveSadBadge")?.classList.toggle("vh-badge-live", seen);
    byId("liveSadBadge")?.classList.toggle("vh-badge-idle", !seen);
    setText("liveSadBadgeText", seen ? "Seeing your signs" : cameraOff ? "Camera off" : "Ready to sign");
    for (const id of ["deafCamStage", "mbCamStage", "aiCamStage"]) byId(id)?.classList.toggle("is-signing", seen);
    if (this.screen === "sign-to-ai") this.signToAi.handleSignActivity(seen ? "signing" : "idle");
    this.room.setSigning(seen);
  }

  _onSlrDelta(text) {
    if (this.screen === "meeting-bridge") this.meetingBridge.handleOutgoingSlrDelta(text);
    else if (this.screen === "sign-to-ai") this.signToAi.handleSlrDelta(text);
    else if (text || byId("hearingSlrInterim")?.textContent !== MIC_PAUSED) setText("hearingSlrInterim", text ? `Signing now: ${text}` : "");
  }

  _onSlrDone(text, { unsure = false } = {}) {
    if (this.screen === "meeting-bridge") {
      this.meetingBridge.handleOutgoingSlrDone(text, { unsure });
      return;
    }
    if (this.screen === "sign-to-ai") {
      // Only added to the question box: never sent or spoken by itself
      this.signToAi.handleSlrDone(text, { unsure });
      return;
    }
    setText("hearingSlrInterim", ""); // also when Sign-Speak found nothing in the end
    const clean = String(text || "").trim();
    if (clean) this.sayLive.offer(clean, { unsure });
  }

  /** The signer's message, signed (and checked, if they chose that), typed or tapped. */
  _sayToPartner(text, signed) {
    if (this.shownLiveMode === "services" && !signed && this.clinic.handleEmergency(text)) return;
    this.lastWasEmergency = false;
    this.lastOneOnOneSlrText = text;
    const language = this._talkLanguage();
    const onPhone = this.shownLiveMode === "two-screens"; // there it is shown and spoken by the partner's phone
    const { autoSpeak } = getPrefs();
    if (language !== ENGLISH) {
      this.rtcClient.touchActivity();
      this.talk.say(text, {
        language,
        show: (local) => {
          if (onPhone) this.room.send({ text, localText: local, language, how: signed ? "speech" : "typed", speak: autoSpeak });
          const other = local && { language, text: local, ...this._exampleMark() };
          if (local) showCaption(byId("hearingSlrOutput"), local, { language, other: { language: ENGLISH, text, ...this._exampleMark() } });
          else showCaption(byId("hearingSlrOutput"), text);
          this._recordLiveEntry(signed ? "Signer (ASL)" : "Signer (typed)", text, other);
        },
        play: autoSpeak && !onPhone ? (local, audio) => this._playLocal(local, audio) : null,
      });
      return;
    }
    showCaption(byId("hearingSlrOutput"), text);
    this._recordLiveEntry(signed ? "Signer (ASL)" : "Signer (typed)", text);
    this.rtcClient.touchActivity();
    if (onPhone) this.room.send({ text, how: signed ? "speech" : "typed", speak: autoSpeak });
    else if (autoSpeak) this._speakSigned(text);
  }

  /** Emergency phrases never use Sign-Speak (its terms). The browser speaks them, and they need no credits. */
  _sayEmergency(text) {
    this.lastOneOnOneSlrText = text;
    this.lastWasEmergency = true;
    showCaption(byId("hearingSlrOutput"), text);
    this._recordLiveEntry("Signer (typed)", text);
    this.rtcClient.touchActivity();
    return this.speaker.speak(text, { echoGuard: true, browserVoice: true });
  }

  _speakSigned(text) {
    const language = this._talkLanguage();
    if (language !== ENGLISH) return this.talk.say(text, { language, play: (local, audio) => this._playLocal(local, audio) });
    return this.speaker.speak(text, { audioEl: byId("liveTtsAudio"), echoGuard: true });
  }

  _playLocal(local, audio) {
    this.speaker.speak(local, { audio, audioEl: byId("liveTtsAudio"), echoGuard: true });
  }

  _onAsrDelta(text) {
    if (this.screen === "meeting-bridge") this.meetingBridge.handleIncomingAsrDelta(text);
    else if (this.screen === "side-by-side") setText("deafAsrInterim", text ? `Speaking now: ${text}` : "");
  }

  _onAsrDone(text) {
    if (this.screen === "meeting-bridge") {
      this.meetingBridge.handleIncomingAsrDone(text);
      return;
    }
    if (this.screen === "sign-to-ai") return;
    const clean = String(text || "").trim();
    if (!clean) return;
    setText("deafAsrInterim", "");
    this._showIncoming("Partner (speech)", clean, getPrefs().autoSign);
  }

  _handleHearingTypedReply(text) {
    const language = this._talkLanguage();
    if (language !== ENGLISH) this.talk.typed(text, { language, show: (message) => this._onLocalMessage(message, "typed") });
    else this._showIncoming("Partner (typed)", text, true);
  }

  _showIncoming(speaker, text, signIt, caption = {}) {
    showCaption(byId("deafAsrOutput"), text, caption);
    this._recordLiveEntry(speaker, text, caption.other);
    if (signIt) this._signOnScreen(text);
  }

  /** The avatar on the live screen that is open signs the text. */
  _signOnScreen(text) {
    const video = byId(SCREENS[this.screen].avatarVideo);
    video.closest(".vh-media-stage").querySelector(".vh-stage-empty").classList.add("d-none");
    this.rtcClient.renderAvatar(text, {
      fallbackVideoEl: video,
      onRenderingChange: (active) => this._onSlgProgress(active),
    });
  }

  // =========================================================================
  // Asante Twi, Fante, Ga and Ewe (khaya.js, vad_khaya.js)
  // =========================================================================

  /** What the hearing person speaks in this conversation. Sign-to-AI and Practice are always in English. */
  _talkLanguage() {
    return this.screen === "sign-to-ai" ? ENGLISH : getPrefs().hearingLanguage;
  }

  _exampleMark() {
    return this.demoMode.isEnabled() ? { example: true } : {};
  }

  _localHint() {
    const { name } = LANGUAGES[this._talkLanguage()];
    return `Your partner can speak ${name}. The English comes about 4 to 7 seconds later. Khaya AI turns the speech into text and keeps it for up to 30 days.`;
  }

  /** A message from the hearing person: English for the signer and the avatar, with the original under it. */
  _onLocalMessage({ language, local, english }, how) {
    // Without the English the original is still shown, but the avatar can only sign English
    const caption = english ? { other: { language, text: local, ...this._exampleMark() } } : { language };
    if (this.screen === "meeting-bridge") {
      this.meetingBridge.handleIncomingAsrDone(english || local, { caption, canSign: Boolean(english) });
      return;
    }
    const isOpen = this.screen === "side-by-side"; // or another screen was opened in the meantime
    const signIt = Boolean(english) && isOpen && (how === "typed" || getPrefs().autoSign);
    this._showIncoming(`Partner (${how})`, english || local, signIt, caption);
  }

  // Khaya sends no words while someone speaks, so say what is happening
  _showLocalStatus() {
    const language = this._talkLanguage();
    if (language !== ENGLISH) this.localName = LANGUAGES[language].name; // a last message may arrive after a change to English
    const name = this.localName;
    const incoming = this.partnerSpeaking ? "Speaking now…" : this.talk.busy.in ? `Putting ${name} into English…` : "";
    const outgoing = this.talk.busy.out ? `Putting your message into ${name}…` : this.rtcClient.echoAutoMuted ? MIC_PAUSED : "";
    const meeting = this.screen === "meeting-bridge";
    setText("deafAsrInterim", meeting ? "" : incoming);
    setText("mbCaptionsInterim", meeting ? incoming : "");
    setText("hearingSlrInterim", meeting ? "" : outgoing);
    setText("mbSaidInterim", meeting ? outgoing : "");
  }

  // One service listens at a time: Sign-Speak to English, Khaya to the other languages. The one that stops goes first.
  _syncListening() {
    const language = this._talkLanguage();
    const { state, outboundAudioTrack, userMicMuted, echoAutoMuted } = this.rtcClient;
    if (language === ENGLISH) {
      this.vad.stop({ discard: state !== "connected" });
      this.rtcClient.setAsrPaused(false);
      return;
    }
    this.rtcClient.setAsrPaused(true);
    this.vad.setPaused(userMicMuted || echoAutoMuted);
    if (state === "connected" && outboundAudioTrack) this.vad.start(outboundAudioTrack, language);
    else this.vad.stop({ discard: true });
  }

  /** After the language, the mode or Demo Mode changed. */
  _syncLanguage() {
    const { hearingLanguage: language } = getPrefs();
    if (language !== ENGLISH && !this.khaya.isReady) {
      updatePrefs({ hearingLanguage: ENGLISH }); // comes back here
      emitGlobalAlert(`${LANGUAGES[language].name} needs Khaya AI, which is not set up yet, so the language is English. In Demo Mode you can try it with example data.`, {
        variant: "info",
        suggestDemo: true,
      });
      return;
    }
    document.querySelectorAll("[data-only-for]").forEach((el) => {
      el.classList.toggle("d-none", (el.dataset.onlyFor === "english") !== (language === ENGLISH));
    });
    document.querySelectorAll("[data-language-name]").forEach((el) => {
      el.textContent = LANGUAGES[language].name;
    });
    toggleHidden("liveLanguageChoice", this.screen === "sign-to-ai");
    this.tools.syncLanguage(language);
    this._syncListening();
    this._syncLiveHint();
  }

  _onSlgProgress(active) {
    toggleHidden("liveAvatarRenderingBadge", !active);
    this.meetingBridge.setAvatarRendering(active);
    this.signToAi.setAvatarRendering(active);
  }

  _onUsageUpdate(seconds) {
    setText("liveUsageSeconds", `${Number(seconds || 0).toFixed(1)}s`);
  }

  _onIdleWarning(show, seconds) {
    toggleHidden("liveIdleWarningBanner", !show);
    setText("liveIdleCountdown", String(seconds));
  }

  _syncHearingMicPill() {
    const muted = this.rtcClient.userMicMuted;
    const [look, text] = this.rtcClient.echoAutoMuted
      ? ["vh-badge-warning", "Mic paused"]
      : muted
        ? ["vh-badge-idle", "Mic muted"]
        : this.rtcClient.isActive()
          ? ["vh-badge-live", "Mic on"]
          : ["vh-badge-idle", "Mic off"];
    const pill = byId("hearingMicPill");
    pill?.classList.remove("vh-badge-live", "vh-badge-warning", "vh-badge-idle");
    pill?.classList.add(look);
    setText("hearingMicPillText", text);

    const btn = byId("hearingMicToggleBtn");
    if (!btn) return;
    btn.innerHTML = muted
      ? '<i class="bi bi-mic" aria-hidden="true"></i>Unmute mic'
      : '<i class="bi bi-mic-mute" aria-hidden="true"></i>Mute mic';
  }

  // =========================================================================
  // Settings
  // =========================================================================
  _bindSettings() {
    const selects = {
      prefThemeSelect: "theme",
      prefAvatarSelect: "avatar",
      prefSlgModelSelect: "slgModel",
      prefVoiceSelect: "voice",
      prefAiProviderSelect: "aiProvider",
    };
    for (const [id, key] of Object.entries(selects)) {
      byId(id)?.addEventListener("change", (e) => updatePrefs({ [key]: e.target.value }));
    }

    // Every switch marked data-pref and every list marked data-pref-select, wherever it is on the page
    document.addEventListener("change", (e) => {
      if (e.target.dataset?.prefSelect) updatePrefs({ [e.target.dataset.prefSelect]: e.target.value });
      const key = e.target.dataset?.pref;
      if (!key) return;
      const next = { ...getPrefs(), [key]: e.target.checked };
      if (!next.showCaptions && !next.autoSign) {
        e.target.checked = true;
        emitVisualToast("Captions or the signing avatar must stay on, so you can follow what people say.", "warning");
        return;
      }
      updatePrefs({ [key]: e.target.checked });
      if ((key === "autoSign" || key === "autoSignAi") && !e.target.checked) this._avatarSwitchedOff(key);
    });

    byId("prefAddPhraseForm")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const input = byId("prefNewPhraseInput");
      const text = input.value.trim();
      if (!text) return;
      input.value = "";
      this._addPhrase(text);
    });
    byId("prefPhrasesList")?.addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-delete-phrase-idx]");
      if (!btn) return;
      const idx = Number(btn.dataset.deletePhraseIdx);
      if (!(await confirmAction({ title: "Delete this phrase?", text: `“${getPhrases()[idx]}”` }))) return;
      deletePhrase(idx);
      emitVisualToast("Phrase deleted.", "success");
    });
    byId("prefRestorePhrasesBtn")?.addEventListener("click", () => {
      restoreStarterPhrases();
      emitVisualToast("The starter phrases are back. Your own phrases are unchanged.", "success");
    });

    byId("prefResetDefaultsBtn")?.addEventListener("click", async () => {
      const agreed = await confirmAction({
        title: "Reset settings?",
        text: "Text and caption size, colours, avatar and its background, voice and how you communicate go back to how they started. Your phrases and conversations are kept.",
        okLabel: "Reset",
      });
      if (!agreed) return;
      resetPrefs();
      emitVisualToast("Settings are back to how they started.", "success");
    });
  }

  _syncAllPreferenceControls(prefs) {
    const values = {
      prefThemeSelect: prefs.theme,
      prefAvatarSelect: prefs.avatar,
      prefSlgModelSelect: prefs.slgModel,
      prefVoiceSelect: prefs.voice,
      prefAiProviderSelect: prefs.aiProvider,
      dashAvatarSelect: prefs.avatar,
      dashVoiceSelect: prefs.voice,
    };
    for (const [id, value] of Object.entries(values)) {
      const el = byId(id);
      if (el && [...el.options].some((o) => o.value === value)) el.value = value;
    }
    document.querySelectorAll("[data-pref]").forEach((el) => {
      el.checked = Boolean(prefs[el.dataset.pref]);
    });
    document.querySelectorAll("[data-pref-select]").forEach((el) => {
      el.value = prefs[el.dataset.prefSelect];
    });

    const dark = document.documentElement.getAttribute("data-bs-theme") === "dark";
    setText("vhQuickThemeState", dark ? "Light" : "Dark");
    byId("vhQuickThemeToggle")?.setAttribute("aria-label", dark ? "Switch to light colours" : "Switch to dark colours");
    if (byId("vhQuickThemeIcon")) byId("vhQuickThemeIcon").className = `bi ${dark ? "bi-sun" : "bi-moon"}`;
    setText("kpiPipelineValue", [prefs.slrModel, prefs.slgModel, "asr.1"].filter(Boolean).join(", "));
    this._syncAvatarPreview(prefs);
    this._showBackground(prefs);
    this._syncLanguage();
    this._updateStatusBadges();
  }
}

document.addEventListener("DOMContentLoaded", () => {
  window.visualHandApp = new VisualHandApp();
});
