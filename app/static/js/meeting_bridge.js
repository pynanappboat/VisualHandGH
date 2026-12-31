/**
 * VisualHandGH — Mode 2: Meeting Bridge Controller (Zoom / Microsoft Teams)
 *
 * Phone call (phone_assist.js) and Lecture (lecture_mode.js) use the same screen and connection. What differs
 * between the three is in MEETING, PHONE and LECTURE: the words, where the sound comes from, and the camera.
 *
 * - Captures remote meeting audio via navigator.mediaDevices.getDisplayMedia({ video: true, audio: true }),
 *   extracting the audio track and immediately stopping unused display video tracks.
 * - Provides virtual audio cable fallback selector (VB-Cable / BlackHole) via enumerateDevices().
 * - Defaults Deaf signer camera-to-voice output to SAFE "ASL Muted" state until user toggles
 *   "Speak my signing to the meeting".
 * - Supports TTS output routing via HTMLMediaElement.setSinkId() (gracefully hidden if unsupported).
 * - Supports Picture-in-Picture (requestPictureInPicture()) on the live signing avatar video.
 */

import { showCaption } from "./captions.js";
import { ENGLISH, copyText, emitGlobalAlert, emitVisualToast, escapeHtml, getPrefs, updatePrefs } from "./presets.js";
import { SignerVoice } from "./signer_voice.js";
import { LAST_SENTENCE_MS } from "./webrtc.js";

const SOUND_STATUS = {
  none: { look: "vh-badge-idle", dot: "bg-secondary" },
  stopped: { look: "vh-badge-idle", dot: "bg-secondary" },
  ready: { look: "vh-badge-warning", dot: "bg-warning", hasSound: true },
  paused: { look: "vh-badge-warning", dot: "bg-warning", hasSound: true },
  connected: { look: "vh-badge-live", dot: "bg-success", hasSound: true },
  demo: { look: "vh-badge-live", dot: "bg-success", hasSound: true },
};

const MEETING = {
  sound: {
    none: "Meeting sound not connected",
    stopped: "Meeting sound stopped",
    ready: "Meeting sound ready",
    connected: "Meeting sound connected",
    demo: "Meeting sound connected (Demo)",
  },
  soundName: "The meeting’s sound",
  howToShare: "pick the Zoom or Teams tab, and tick “Share tab audio”",
  savedInput: "preferredAudioInput",
  usualInput: "Use the shared tab",
  heard: "Meeting (speech)",
  mine: "Your question",
  signing: {
    off: {
      badge: "Your signing is private",
      help: "<strong>Nothing you sign is sent or spoken.</strong> Turn this on when you want to ask or say something.",
      button: "Speak my signing to the meeting",
    },
    on: {
      badge: "The meeting can hear your signing",
      help: "<strong>The meeting can hear you.</strong> What you sign is spoken aloud. Stop when you have finished.",
      button: "Stop speaking my signing",
    },
  },
};

/** For modes where people are heard through the microphone: it opens with the conversation and rests while the app speaks. */
export const ROOM_SOUND = {
  usesMic: true,
  sound: {
    none: "Not listening",
    stopped: "Not listening",
    ready: "Microphone ready",
    paused: "Paused while speaking",
    connected: "Listening",
    demo: "Listening (Demo)",
  },
  soundName: "The shared sound",
  howToShare: "pick the tab or the entire screen, and tick the box to share its audio",
  savedInput: "preferredMicInput",
  usualInput: "The usual microphone",
};

export class MeetingBridgeController {
  /**
   * @param talk  messages in Asante Twi, Fante, Ga and Ewe (LocalTalk in khaya.js)
   * @param modes the other modes on this screen: { mode name: settings like MEETING }
   */
  constructor({ rtcClient, speaker, demoMode, talk, onRecordEntry, modes = {} }) {
    this.modes = { "meeting-bridge": MEETING, ...modes };
    this.mode = "meeting-bridge";
    this.tracks = {}; // the sound of each mode
    this.soundStatus = {}; // and what the page says about it
    this.rtcClient = rtcClient;
    this.speaker = speaker;
    this.demoMode = demoMode;
    this.talk = talk;
    this.onRecordEntry = onRecordEntry;

    this.aslLiveToMeeting = false; // Safe default: ASL Muted
    this.sentenceUnread = false; // signed text was seen, but its final text has not come
    this.lastSentenceTimer = null; // runs while a sentence signed just before stopping may still arrive
    this.lastQuestionText = "";
    this.lastQuestionLocal = ""; // the same question in the language of the meeting
    this.lastCaptionsText = "";

    this.els = {
      pane: document.getElementById("livePaneMeetingBridge"),
      cameraUnit: document.getElementById("mbCameraUnit"),
      captureBtn: document.getElementById("mbCaptureAudioBtn"),
      stopAudioBtn: document.getElementById("mbStopAudioBtn"),
      shareSoundBtn: document.getElementById("mbShareSoundBtn"),
      audioStatusBadge: document.getElementById("mbAudioStatusBadge"),
      audioStatusText: document.getElementById("mbAudioStatusText"),
      virtualInputSelect: document.getElementById("mbVirtualInputSelect"),
      autoSignToggle: document.getElementById("mbAutoSignToggle"),
      popoutPipBtn: document.getElementById("mbPopoutPipBtn"),
      avatarVideo: document.getElementById("mbAvatarVideo"),
      avatarEmpty: document.getElementById("mbAvatarEmpty"),
      avatarRenderBadge: document.getElementById("mbAvatarRenderingBadge"),
      captionsInterim: document.getElementById("mbCaptionsInterim"),
      captionsOutput: document.getElementById("mbCaptionsOutput"),
      copyCaptionsBtn: document.getElementById("mbCopyCaptionsBtn"),

      aslGateBadge: document.getElementById("mbAslGateBadge"),
      aslGateBadgeText: document.getElementById("mbAslGateBadgeText"),
      aslGatePanel: document.getElementById("mbAslGatePanel"),
      aslGateHelp: document.getElementById("mbAslGateHelp"),
      toggleAslLiveBtn: document.getElementById("mbToggleAslLiveBtn"),
      toggleAslLiveText: document.getElementById("mbToggleAslLiveText"),
      camStage: document.getElementById("mbCamStage"),
      localCamVideo: document.getElementById("mbLocalCamVideo"),
      camEmpty: document.getElementById("mbCamEmpty"),
      sinkIdGroup: document.getElementById("mbSinkIdGroup"),
      ttsOutputSelect: document.getElementById("mbTtsOutputSelect"),
      outgoingInterim: document.getElementById("mbOutgoingInterim"),
      outgoingOutput: document.getElementById("mbOutgoingOutput"),
      replayQuestionBtn: document.getElementById("mbReplayQuestionTtsBtn"),
      copyToChatBtn: document.getElementById("mbCopyToChatBtn"),
      ttsAudio: document.getElementById("mbTtsAudio"),
    };

    this.voice = new SignerVoice({ prefix: "mb", onSay: (text, { signed }) => this.say(text, signed) });

    this._bindEvents();
    this._syncAslGateUi();
    this._setupPipAvailability();
    this.refreshAudioDevices();
  }

  /** The settings of the mode on screen. */
  get words() {
    return this.modes[this.mode];
  }

  get meetingAudioTrack() {
    return this.tracks[this.mode] || null;
  }

  set meetingAudioTrack(track) {
    this.tracks[this.mode] = track;
  }

  _bindEvents() {
    this.els.captureBtn?.addEventListener("click", () => {
      if (!this.words.usesMic) this.captureMeetingAudio();
      else if (this.rtcClient.isActive()) this.prepareSound();
      else emitVisualToast("Choose Start conversation. Listening starts with it.", "info");
    });
    this.els.shareSoundBtn?.addEventListener("click", () => this.captureMeetingAudio());
    this.els.stopAudioBtn?.addEventListener("click", () => {
      this.stopMeetingAudio();
      if (!this.words.usesMic) this._rememberInput(""); // otherwise the next conversation would open the device again
    });

    this.els.virtualInputSelect?.addEventListener("change", (e) => {
      const deviceId = e.target.value;
      updatePrefs({ [this.words.savedInput]: deviceId });
      if (deviceId || (this.words.usesMic && this.meetingAudioTrack)) this.useVirtualAudioInput(deviceId);
      else if (!this.words.usesMic) this.stopMeetingAudio();
    });
    // The example meeting ends with Demo Mode
    window.addEventListener("vh:demo-mode-changed", () => {
      this.soundStatus = {};
      if (!this.meetingAudioTrack) this._showSound("none");
    });

    this.els.ttsOutputSelect?.addEventListener("change", (e) => {
      updatePrefs({ preferredAudioOutput: e.target.value });
    });

    this.els.toggleAslLiveBtn?.addEventListener("click", async () => {
      const live = !this.aslLiveToMeeting;
      if (live && !(await this._cameraIsOn())) return;
      this.setAslLive(live);
      if (live && this.words.cameraOnDemand) this.els.cameraUnit.scrollIntoView({ block: "nearest" }); // the camera has just appeared
    });

    this.els.popoutPipBtn?.addEventListener("click", () => this.toggleAvatarPiP());

    this.els.copyToChatBtn?.addEventListener("click", () => this.copyLatestQuestionToChat());
    this.els.copyCaptionsBtn?.addEventListener("click", () => {
      if (this.lastCaptionsText) copyText(this.lastCaptionsText, "Caption copied.");
    });

    this.els.replayQuestionBtn?.addEventListener("click", () => {
      if (!this.lastQuestionText) {
        emitVisualToast("Nothing said yet. Sign it, type it or tap a phrase first.", "info");
        return;
      }
      this._speakQuestionToMeeting(this.lastQuestionText);
    });
  }

  _setupPipAvailability() {
    const supported =
      typeof document !== "undefined" &&
      "pictureInPictureEnabled" in document &&
      document.pictureInPictureEnabled &&
      typeof HTMLVideoElement.prototype.requestPictureInPicture === "function";
    if (!supported && this.els.popoutPipBtn) {
      this.els.popoutPipBtn.classList.add("d-none");
    }
  }

  onModeActivated(mode = this.mode) {
    this.mode = mode;
    // Always default to safe ASL Muted state when entering
    this.setAslLive(false);
    this._endLastSentence();
    this.refreshAudioDevices();
    this._showSound(this.soundStatus[mode] || "none");
    this._sendSound();
    if (this.demoMode?.isEnabled()) {
      this.demoMode.avatarRenderer.attachToVideo(this.els.avatarVideo);
      this.els.avatarEmpty?.classList.add("d-none");
    }
  }

  onModeDeactivated() {
    this.setAslLive(false);
    this._endLastSentence();
    this.voice.hold();
    if (this.words.usesMic) this.stopMeetingAudio();
  }

  /** The conversation is over, or it could not start: do not leave the microphone on. */
  onConversationEnd() {
    if (this.words.usesMic) this.stopMeetingAudio();
    if (this.words.cameraOnDemand) {
      this.setAslLive(false);
      this._endLastSentence();
    }
  }

  // In a lecture the camera only runs while the user's hand is up. In a meeting it is off if Zoom or Teams had it at the start.
  async _cameraIsOn() {
    const active = this.rtcClient.isActive();
    if (!this.words.cameraOnDemand && (!active || this.rtcClient.localCamStream)) return true;
    if (!active) {
      emitVisualToast("Start the conversation first, then raise your hand.", "info");
      return false;
    }
    const { mode } = this;
    this.els.toggleAslLiveBtn.disabled = true;
    const on = await this.rtcClient.openCamera();
    this.els.toggleAslLiveBtn.disabled = false;
    return on && mode === this.mode;
  }

  _turnCameraOff() {
    if (!this.words.cameraOnDemand || this.aslLiveToMeeting) return;
    this.rtcClient.closeCamera();
    this._syncAslGateUi();
  }

  attachLocalCamera(stream) {
    if (!this.els.localCamVideo) return;
    this._syncAslGateUi();
    if (stream) {
      this.els.localCamVideo.srcObject = stream;
      this.els.localCamVideo.onloadeddata = () => this.els.camEmpty?.classList.add("d-none");
      this.els.localCamVideo.play().catch(() => {});
    } else {
      this.els.localCamVideo.srcObject = null;
      this.els.camEmpty?.classList.remove("d-none");
    }
  }

  attachAvatarStream(stream) {
    if (!this.els.avatarVideo) return;
    if (stream) {
      this.els.avatarVideo.srcObject = stream;
      this.els.avatarVideo.play().catch(() => {});
      this.els.avatarEmpty?.classList.add("d-none");
    } else {
      if (document.pictureInPictureElement === this.els.avatarVideo) document.exitPictureInPicture().catch(() => {}); // it would stay open, empty
      this.els.avatarVideo.srcObject = null;
      this.els.avatarEmpty?.classList.remove("d-none");
    }
  }

  setAvatarRendering(active) {
    this.els.avatarRenderBadge?.classList.toggle("d-none", !active);
  }

  async refreshAudioDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const prefs = getPrefs();
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter((d) => d.kind === "audioinput");
      const outputs = devices.filter((d) => d.kind === "audiooutput");

      if (this.els.virtualInputSelect) {
        const current = prefs[this.words.savedInput] || "";
        this.els.virtualInputSelect.innerHTML =
          `<option value="">${this.words.usualInput}</option>` +
          inputs
            .map(
              (d, idx) =>
                `<option value="${escapeHtml(d.deviceId)}" ${d.deviceId === current ? "selected" : ""}>${escapeHtml(
                  d.label || `Sound input ${idx + 1}`,
                )}</option>`,
            )
            .join("");
      }

      // Feature-detect HTMLMediaElement.setSinkId() — gracefully hide if unsupported
      const supportsSinkId = typeof HTMLMediaElement !== "undefined" && typeof HTMLMediaElement.prototype.setSinkId === "function";
      if (supportsSinkId && this.els.sinkIdGroup && this.els.ttsOutputSelect) {
        this.els.sinkIdGroup.classList.remove("d-none");
        const savedOut = prefs.preferredAudioOutput || "";
        this.els.ttsOutputSelect.innerHTML =
          `<option value="">This computer’s speakers</option>` +
          outputs
            .map(
              (d, idx) =>
                `<option value="${escapeHtml(d.deviceId)}" ${d.deviceId === savedOut ? "selected" : ""}>${escapeHtml(
                  d.label || `Speaker ${idx + 1}`,
                )}</option>`,
            )
            .join("");
      } else if (this.els.sinkIdGroup) {
        this.els.sinkIdGroup.classList.add("d-none");
      }
    } catch {
      // Ignore device enumeration errors prior to media permission
    }
  }

  async captureMeetingAudio() {
    if (this.demoMode?.isEnabled()) {
      this._showSound("demo");
      emitVisualToast("Example meeting connected. Choose “Meeting speaker talks” to see captions.", "success");
      return;
    }

    if (!navigator.mediaDevices?.getDisplayMedia) {
      emitGlobalAlert(
        "This browser cannot share a tab’s sound. Use Chrome or Edge, or choose a device in Quick Tools, under “Sound devices and setup help”.",
        { variant: "warning" },
      );
      return;
    }

    try {
      let displayStream;
      try {
        displayStream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
          ...(this.words.usesMic && { systemAudio: "include" }), // a call in another app on this computer
        });
      } catch (err) {
        if (err.name === "NotAllowedError") throw err; // the user said no: do not ask twice
        displayStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      }

      // Immediately stop unused display video tracks — we ONLY need meeting audio
      displayStream.getVideoTracks().forEach((t) => t.stop());

      const audioTrack = displayStream.getAudioTracks()[0];
      if (!audioTrack) {
        emitGlobalAlert(
          `${this.words.soundName} did not come along. Try again, ${this.words.howToShare}.`,
          { variant: "warning" },
        );
        return;
      }

      this._rememberInput("");
      this._attachMeetingAudioTrack(audioTrack, audioTrack.label || "Shared tab", { shared: true });
    } catch (err) {
      if (err.name === "NotAllowedError") {
        emitGlobalAlert(
          `Sharing was cancelled. Try again, ${this.words.howToShare}.`,
          { variant: "warning" },
        );
      } else {
        emitGlobalAlert(`${this.words.soundName} could not be connected. ${err.message}`, { variant: "danger" });
      }
    }
  }

  /** @param deviceId "" is the usual microphone */
  async useVirtualAudioInput(deviceId) {
    if (this.demoMode?.isEnabled()) {
      this._showSound("demo");
      return;
    }
    const { mode } = this;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...(deviceId && { deviceId: { exact: deviceId } }),
          echoCancellation: false, // it would treat a voice from a phone or from far away as noise
          noiseSuppression: false,
          autoGainControl: Boolean(this.words.usesMic),
        },
        video: false,
      });
      const audioTrack = stream.getAudioTracks()[0];
      if (mode !== this.mode) audioTrack?.stop(); // another mode was opened while the browser asked
      else if (audioTrack) this._attachMeetingAudioTrack(audioTrack, audioTrack.label || "Sound device");
    } catch (err) {
      if (mode !== this.mode) return;
      if (!deviceId) {
        emitGlobalAlert(
          err.name === "NotAllowedError"
            ? "Your browser blocked the microphone, so there are no captions. Allow it in the site settings (the icon beside the web address), then choose Listen."
            : `The microphone could not be opened (${err.name}), so there are no captions. Check that it is plugged in, then choose Listen.`,
          { variant: "warning" },
        );
        return;
      }
      this._rememberInput("");
      emitGlobalAlert(`That sound device could not be opened. ${err.message}`, { variant: "warning" });
      if (this.words.usesMic) await this.useVirtualAudioInput("");
    }
  }

  _rememberInput(deviceId) {
    updatePrefs({ [this.words.savedInput]: deviceId });
    if (this.els.virtualInputSelect) this.els.virtualInputSelect.value = deviceId;
  }

  /** Before a conversation starts: open the microphone, or the sound device chosen earlier. True if there is sound. */
  async prepareSound() {
    const { usesMic, savedInput } = this.words;
    const deviceId = getPrefs()[savedInput];
    if (!this.meetingAudioTrack && (usesMic || (deviceId && !this.demoMode?.isEnabled()))) {
      await this.useVirtualAudioInput(deviceId);
    }
    return Boolean(this.meetingAudioTrack);
  }

  _attachMeetingAudioTrack(track, label, { shared = false } = {}) {
    if (this.els.audioStatusBadge) this.els.audioStatusBadge.title = label;
    if (this.meetingAudioTrack && this.meetingAudioTrack !== track) {
      this.meetingAudioTrack.stop();
    }
    this.meetingAudioTrack = track;
    const { mode, words } = this;
    track.onended = () => {
      this.tracks[mode] = null;
      this.soundStatus[mode] = "stopped";
      if (mode === this.mode) this._showSound("stopped");
      emitVisualToast(
        words.usesMic
          ? `${shared ? "The shared sound" : "The microphone"} stopped. Choose Listen to go on with the microphone.`
          : "The meeting’s sound stopped. Captions are paused until you connect it again.",
        "warning",
      );
    };

    this._sendSound();
    if (words.usesMic && !shared) return; // the microphone is expected here, and the page shows "Listening"
    const name = words.usesMic ? "Shared sound" : "Meeting sound";
    emitVisualToast(
      this.rtcClient.state === "connected"
        ? `${name} connected. Captions and signing start when someone speaks.`
        : `${name} is ready. Captions and signing begin when the conversation has started.`,
      "success",
    );
  }

  /** Give the meeting's sound to the conversation, also after a restart or after using another mode. */
  _sendSound() {
    const track = this.meetingAudioTrack;
    if (!track) return;
    this.rtcClient.setUserMicMuted(false);
    if (this.rtcClient.outboundAudioTrack !== track) this.rtcClient.replaceAudioTrack(track);
    this.syncSound();
  }

  /** Say "connected" only while the conversation really gets the sound. */
  syncSound() {
    if (!this.meetingAudioTrack) return;
    const { state, outboundAudioTrack, echoAutoMuted } = this.rtcClient;
    const sent = state === "connected" && outboundAudioTrack === this.meetingAudioTrack;
    this._showSound(!sent ? "ready" : this.words.usesMic && echoAutoMuted ? "paused" : "connected");
  }

  stopMeetingAudio() {
    if (this.meetingAudioTrack) {
      this.meetingAudioTrack.stop();
      this.meetingAudioTrack = null;
    }
    this.rtcClient.replaceAudioTrack(null);
    this._showSound("none");
  }

  _showSound(status) {
    this.soundStatus[this.mode] = status;
    const { look, dot, hasSound = false } = SOUND_STATUS[status];
    if (this.els.audioStatusText) this.els.audioStatusText.textContent = this.words.sound[status];
    if (this.els.audioStatusBadge) {
      this.els.audioStatusBadge.className = `vh-state-badge ${look}`;
      this.els.audioStatusBadge.querySelector(".vh-inline-dot").className = `vh-inline-dot ${dot}`;
    }
    this.els.stopAudioBtn?.classList.toggle("d-none", !hasSound);
    this.els.captureBtn?.classList.toggle("d-none", hasSound);
  }

  setAslLive(live) {
    const justStopped = this.aslLiveToMeeting && !live;
    this._endLastSentence();
    if (justStopped) {
      this.lastSentenceTimer = setTimeout(() => {
        const unread = this.sentenceUnread;
        this._endLastSentence();
        this._turnCameraOff();
        if (unread) emitVisualToast("Your last sentence could not be read. Please sign it again.", "warning");
      }, LAST_SENTENCE_MS);
    }
    this.aslLiveToMeeting = Boolean(live);
    if (this.demoMode?.isEnabled()) this._turnCameraOff(); // no real sentence can still arrive
    this.rtcClient.setLocalVideoGated(!this.aslLiveToMeeting);
    this._syncAslGateUi();
  }

  _endLastSentence() {
    clearTimeout(this.lastSentenceTimer);
    this.lastSentenceTimer = null;
    this.sentenceUnread = false;
    if (this.els.outgoingInterim) this.els.outgoingInterim.textContent = "";
  }

  /**
   * STRICT SAFETY GATE: nothing signed while private is used. The camera picture sent then is black, so text that
   * arrives just after the user stops was signed while the meeting could hear it, and must not get lost.
   */
  _mayUseSigning() {
    return this.aslLiveToMeeting || this.lastSentenceTimer !== null;
  }

  _syncAslGateUi() {
    const live = this.aslLiveToMeeting;
    const { signing, cameraOnDemand } = this.words;
    const { badge, help, button } = signing[live ? "on" : "off"];
    const cameraClosing = cameraOnDemand && !live && Boolean(this.rtcClient.localCamStream);
    if (this.els.pane) this.els.pane.dataset.camera = !cameraOnDemand || live || cameraClosing ? "on" : "off";
    if (this.els.aslGateBadge) {
      this.els.aslGateBadge.classList.toggle("vh-badge-asl-live", live);
      this.els.aslGateBadge.classList.toggle("vh-badge-muted-safe", !live);
    }
    if (this.els.aslGateBadgeText) {
      this.els.aslGateBadgeText.textContent = cameraClosing ? signing.closing : badge;
    }
    if (this.els.aslGatePanel) {
      this.els.aslGatePanel.classList.toggle("vh-gate-live", live);
      this.els.aslGatePanel.classList.toggle("vh-gate-muted", !live);
    }
    if (this.els.aslGateHelp) this.els.aslGateHelp.innerHTML = help;
    if (this.els.toggleAslLiveBtn) {
      this.els.toggleAslLiveBtn.classList.toggle("btn-danger", live);
      this.els.toggleAslLiveBtn.classList.toggle("btn-success", !live);
    }
    if (this.els.toggleAslLiveText) this.els.toggleAslLiveText.textContent = button;
    this.els.camStage?.classList.toggle("is-live-alert", live);
  }

  handleIncomingAsrDelta(text) {
    if (this.els.captionsInterim) {
      this.els.captionsInterim.textContent = text ? `Speaking now: ${text}` : "";
    }
  }

  /** @param caption the language of the text, and the same message in the other language (showCaption) */
  handleIncomingAsrDone(text, { caption = {}, canSign = true } = {}) {
    const clean = String(text || "").trim();
    if (!clean) return;
    this.lastCaptionsText = clean;
    if (this.els.captionsInterim) this.els.captionsInterim.textContent = "";
    showCaption(this.els.captionsOutput, clean, { ...caption, time: this.words.showsTime });

    this.onRecordEntry?.(this.words.heard, clean, caption.other);

    if (canSign && this.els.autoSignToggle?.checked) {
      this.els.avatarEmpty?.classList.add("d-none");
      this.rtcClient.renderAvatar(clean, {
        fallbackVideoEl: this.els.avatarVideo,
        onRenderingChange: (active) => this.setAvatarRendering(active),
      });
    }
  }

  handleOutgoingSlrDelta(text) {
    if (!this._mayUseSigning()) return;
    if (text) this.sentenceUnread = true;
    if (this.els.outgoingInterim) {
      this.els.outgoingInterim.textContent = text ? `Signing now: ${text}` : "";
    }
  }

  /** @param unsure the sentence may not have been signed at all (sign_check.js) */
  handleOutgoingSlrDone(text, { unsure = false } = {}) {
    if (!this._mayUseSigning()) return;
    const clean = String(text || "").trim();
    if (!clean) {
      // After stopping, setAslLive says it could not be read
      if (this.aslLiveToMeeting) {
        this.sentenceUnread = false;
        this.handleOutgoingSlrDelta("");
      }
      return;
    }
    this.sentenceUnread = false;
    if (this.els.outgoingInterim) this.els.outgoingInterim.textContent = "";
    this.voice.offer(clean, { unsure });
    this._turnCameraOff(); // if this was the sentence it was still waiting for
  }

  /** Typing or tapping a phrase works while signing is private too: the user chooses each message. */
  say(text, signed = false) {
    const speaker = `${this.words.mine} (${signed ? "ASL" : "typed"})`;
    this.lastQuestionText = text;
    this.lastQuestionLocal = "";
    const { hearingLanguage: language } = getPrefs();
    if (language !== ENGLISH) {
      this.rtcClient.touchActivity();
      const example = this.demoMode?.isEnabled() ? { example: true } : {};
      this.talk.say(text, {
        language,
        show: (local) => {
          const other = local && { language, text: local, ...example };
          if (text === this.lastQuestionText) this.lastQuestionLocal = local || "";
          showCaption(this.els.outgoingOutput, text, { other });
          this.onRecordEntry?.(speaker, text, other);
        },
        play: (local, audio) => this._playToMeeting(local, audio),
      });
      return;
    }
    showCaption(this.els.outgoingOutput, text);
    this.onRecordEntry?.(speaker, text);
    this.rtcClient.touchActivity();
    this._speakQuestionToMeeting(text);
  }

  async _speakQuestionToMeeting(text) {
    const { hearingLanguage: language } = getPrefs();
    if (language !== ENGLISH) await this.talk.say(text, { language, play: (local, audio) => this._playToMeeting(local, audio) });
    else await this._playToMeeting(text);
  }

  /** @param audio a voice that is already here. Without it, Sign-Speak speaks the text in English. */
  async _playToMeeting(text, audio = null) {
    const sinkId = this.els.ttsOutputSelect?.value || "";
    await this.speaker.speak(text, {
      audio,
      audioEl: this.els.ttsAudio,
      sinkId,
      echoGuard: Boolean(this.words.usesMic), // Remote meeting audio is isolated; keep hearing meeting participants
    });
  }

  async toggleAvatarPiP() {
    const video = this.els.avatarVideo;
    if (!video || typeof video.requestPictureInPicture !== "function") {
      emitVisualToast("This browser cannot pop out the avatar. Try Chrome or Edge.", "warning");
      return;
    }

    try {
      if (document.pictureInPictureElement === video) {
        await document.exitPictureInPicture();
        return;
      }
      if (!video.srcObject && !video.src) {
        if (this.demoMode?.isEnabled()) {
          this.demoMode.avatarRenderer.attachToVideo(video);
          this.els.avatarEmpty?.classList.add("d-none");
        } else {
          emitVisualToast("Start the conversation first, then pop out the avatar.", "info");
          return;
        }
      }
      if (video.readyState < 1) await this._showWaitingPicture(video);
      await video.requestPictureInPicture();
      emitVisualToast("The avatar now stays on top of other windows. Drag it beside your meeting.", "success");
    } catch (err) {
      emitVisualToast(`The avatar could not be popped out. ${err.message}`, "warning");
    }
  }

  /**
   * The browser only floats a video that has a picture, and before the avatar signs for the first time there may be none.
   * So the window opens with a short text, and the avatar takes its place as soon as it comes.
   */
  _showWaitingPicture(video) {
    const avatar = video.srcObject;
    const canvas = Object.assign(document.createElement("canvas"), { width: 640, height: 480 });
    const waiting = canvas.captureStream();
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = getComputedStyle(video.parentElement).backgroundColor;
    ctx.fillRect(0, 0, 640, 480);
    ctx.fillStyle = getComputedStyle(this.els.avatarEmpty).color;
    ctx.font = "600 36px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(this.els.avatarEmpty.textContent.trim(), 320, 250, 600);

    this.lookout = Object.assign(document.createElement("video"), { muted: true, srcObject: avatar }); // sees the first picture
    this.lookout.addEventListener(
      "loadeddata",
      () => {
        this.lookout = null;
        if (video.srcObject !== waiting) return; // the conversation ended, or a new one started
        video.srcObject = avatar;
        video.play().catch(() => {});
      },
      { once: true },
    );
    this.lookout.play().catch(() => {});

    const ready = new Promise((resolve) => video.addEventListener("loadedmetadata", resolve, { once: true }));
    video.srcObject = waiting;
    video.play().catch(() => {});
    return ready;
  }

  copyLatestQuestionToChat() {
    if (!this.lastQuestionText) {
      emitVisualToast("No question to copy yet.", "info");
      return;
    }
    const text = [this.lastQuestionText, this.lastQuestionLocal].filter(Boolean).join("\n");
    copyText(text, "Question copied. Paste it into the meeting chat.");
  }
}
