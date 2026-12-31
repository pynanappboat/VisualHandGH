/**
 * VisualHandGH — Unified Sign-Speak v1 Real-Time WebRTC Client & Echo-Safe TTS Speaker
 *
 * Implements Sign-Speak v1 WHIP WebRTC contract:
 * - POST /api/realtime/token -> short-lived s8k_cs_... client secret + ice_servers
 * - Data channel named "sign-speak-events" (ordered, reliable)
 * - Strict SDP media section order: Audio FIRST (index 0), Video SECOND (index 1)
 * - POST https://api.sign-speak.com/v1/realtime/calls (Content-Type: application/sdp)
 * - RFC 8840 Trickle ICE via PATCH <Location> (application/trickle-ice-sdpfrag)
 * - DELETE <Location> on End Session & pagehide (credit protection)
 * - Idle auto-disconnect guard (2 minutes, longer for calls and lectures) with 30-second visual warning, once the conversation has started
 * - Lecture starts without a camera: openCamera() and closeCamera() use the video section that is already in the call
 * - Single-device Echo Prevention: mutes outgoing mic + sends `asr.mute` during TTS,
 *   re-enabling after a 400ms acoustic cooldown once playback finishes.
 * - The same mute is used while Khaya listens to another language (setAsrPaused), so English speech recognition rests.
 */

import { backgroundRequest, liveBackgroundFor } from "./avatar_background.js";
import { AvatarCompositor, canRecolorLive } from "./avatar_compositor.js";
import { serverMessage } from "./feedback.js";
import { CanceledError, NO_PROGRESS, runJob } from "./jobs.js";
import { emitGlobalAlert, emitVisualToast, getPrefs } from "./presets.js";

const IDLE_MINUTES = 2; // -> auto-disconnect to protect credits. A mode can allow more (setIdleLimit).
const IDLE_WARNING_SECONDS = 30;
const CAMERA = { width: { ideal: 640 }, height: { ideal: 480 } }; // recommended by Sign-Speak
const CAMERA_LIVE = { ...CAMERA, frameRate: { ideal: 15, max: 30 } };
const MICROPHONE = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
const SHARE_CAMERA =
  "To use the camera in both on Windows 11, open Settings → Bluetooth & devices → Cameras → your camera → Advanced camera options → Edit, and turn on “Allow multiple apps to use camera at the same time”.";
const TTS_ECHO_COOLDOWN_MS = 400;
const HANG_UP_MS = 5000; // longest wait for Sign-Speak to confirm the end of a conversation
export const AVATAR_REST_MS = 5000; // after slg.cancel the avatar may finish movement that was ready, "up to a few seconds"
export const LAST_SENTENCE_MS = 10_000; // a sentence can arrive this long after the user stops or pauses signing

/** Why a device could not be opened, and what to do. @param instead what still works without it */
function deviceProblem(err, device, instead = "") {
  const inUse = err.name === "NotReadableError"; // on Windows mostly because Zoom or Teams has the camera
  const why = inUse
    ? `Another app, such as Zoom, may be using your ${device}.`
    : `The ${device} could not be opened (${err.name}). Check that it is plugged in and not used by another app.`;
  return [why, instead, inUse && SHARE_CAMERA].filter(Boolean).join(" ");
}

export class EchoSafeSpeaker {
  constructor({ rtcClient, demoMode, onAutoMuteChange, onSpeakingChange }) {
    this.rtcClient = rtcClient;
    this.demoMode = demoMode;
    this.onAutoMuteChange = onAutoMuteChange;
    this.onSpeakingChange = onSpeakingChange; // lets the page show when speech starts and ends
    this.speakingCount = 0;
    this.activeCount = 0;
    this.cooldownTimer = null;
    this.currentAudio = null;
    this.currentObjectUrl = null;
    this.finishCurrent = null;
    this.queue = Promise.resolve();
    this.round = 0; // goes up when speech is stopped, so waiting messages are dropped
  }

  _beginSpeaking(shouldEchoGuard) {
    if (this.cooldownTimer) {
      clearTimeout(this.cooldownTimer);
      this.cooldownTimer = null;
    }
    if (!shouldEchoGuard) return;
    this.activeCount += 1;
    if (this.activeCount === 1) {
      this.rtcClient?.setEchoAutoMuted(true);
      this.onAutoMuteChange?.(true);
    }
  }

  _endSpeaking(shouldEchoGuard) {
    if (!shouldEchoGuard) return;
    this.activeCount = Math.max(0, this.activeCount - 1);
    if (this.activeCount === 0) {
      this.cooldownTimer = setTimeout(() => {
        this.cooldownTimer = null;
        if (this.activeCount === 0) {
          this.rtcClient?.setEchoAutoMuted(false);
          this.onAutoMuteChange?.(false);
        }
      }, TTS_ECHO_COOLDOWN_MS);
    }
  }

  stop() {
    if (this.currentAudio) {
      try {
        this.currentAudio.pause();
        this.currentAudio.currentTime = 0;
      } catch {
        // Ignore
      }
      this.currentAudio = null;
    }
    if (this.currentObjectUrl) {
      URL.revokeObjectURL(this.currentObjectUrl);
      this.currentObjectUrl = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    this.round += 1;
    this.finishCurrent?.();
  }

  /**
   * Speak text aloud. Resolves when the speech has finished: true if it was really played to the end.
   * Messages wait for each other: a signer cannot hear that a sentence was cut off by the next one.
   */
  speak(text, options = {}) {
    const round = this.round;
    this.speakingCount += 1;
    this.onSpeakingChange?.(true);
    const turn = this.queue
      .then(() => (round === this.round ? this._speak(text, options) : false))
      .finally(() => {
        this.speakingCount -= 1;
        if (this.speakingCount === 0) this.onSpeakingChange?.(false);
      });
    this.queue = turn.catch(() => {});
    return turn;
  }

  async _speak(
    text,
    {
      audio = null, // a voice that is already here (Khaya). Otherwise Sign-Speak speaks English.
      audioEl = null,
      voice = null,
      sinkId = "",
      echoGuard = true,
      browserVoice = false, // the browser's own voice: for emergencies, where Sign-Speak may not be used
    } = {},
  ) {
    const clean = String(text || "").trim();
    if (!clean) return false;

    const prefs = getPrefs();
    const chosenVoice = voice || prefs.voice || "default-female";

    // Demo Mode -> browser speechSynthesis wrapped in the exact same echo-guard lifecycle
    if (browserVoice || this.demoMode?.isEnabled()) {
      return new Promise((resolve) => {
        this.demoMode.speakWithBrowserTts(clean, {
          onStart: () => this._beginSpeaking(echoGuard),
          onEnd: (spoken) => {
            this._endSpeaking(echoGuard);
            resolve(spoken);
          },
        });
      });
    }

    const round = this.round;
    try {
      let blob = audio;
      if (!blob) {
        const resp = await fetch("/api/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: clean, voice: chosenVoice }),
        });

        if (!resp.ok) {
          const errData = await resp.json().catch(() => ({}));
          const msg = serverMessage(errData) || `The message could not be spoken (error ${resp.status}).`;
          emitGlobalAlert(msg, {
            variant: resp.status === 402 ? "warning" : "danger",
            suggestDemo: Boolean(errData?.suggest_demo || resp.status === 402),
          });
          return false;
        }

        blob = await resp.blob();
      }
      if (round !== this.round) return false; // stopped while the voice was loading
      const objectUrl = URL.createObjectURL(blob);
      if (this.currentObjectUrl) URL.revokeObjectURL(this.currentObjectUrl);
      this.currentObjectUrl = objectUrl;

      const player = audioEl || new Audio();
      this.currentAudio = player;
      player.src = objectUrl;

      if (sinkId && typeof player.setSinkId === "function") {
        try {
          await player.setSinkId(sinkId);
        } catch {
          // Non-fatal; fallback to default audio output
        }
      }

      return await new Promise((resolve) => {
        const cleanup = (played = false) => {
          if (this.finishCurrent !== cleanup) return;
          this.finishCurrent = null;
          player.onended = null;
          player.onerror = null;
          player.onpause = null;
          this._endSpeaking(echoGuard);
          resolve(played);
        };
        this.finishCurrent = cleanup;
        this._beginSpeaking(echoGuard); // not earlier: while the voice loads, the hearing person is still heard
        player.onended = () => cleanup(true);
        player.onerror = () => cleanup();
        player.onpause = () => player.ended || cleanup(); // by a media key or headphones: the microphone must come back
        player.play().catch(() => cleanup());
      });
    } catch (err) {
      emitGlobalAlert(`The message could not be spoken. ${err.message}`, { variant: "danger" });
      return false;
    }
  }
}

export class SignSpeakRealtimeClient {
  constructor({ demoMode, callbacks = {} }) {
    this.demoMode = demoMode;
    this.callbacks = callbacks;

    this.pc = null;
    this.dc = null;
    this.callUrl = null;
    this.clientSecret = null;
    this.state = "disconnected"; // disconnected | connecting | waiting | connected | demo

    this.audioSender = null;
    this.videoSender = null;
    this.localCamStream = null;
    this.localMicStream = null;
    this.outboundAudioTrack = null;
    this.outboundVideoTrack = null;
    this.remoteAvatarStream = null;
    this.avatarIsSeeThrough = false; // then its background can change during the conversation
    this.compositor = null;
    this.avatarBusy = false; // getting ready or signing
    this.avatarBusyAt = -Infinity; // when that last changed
    this.wantedRenders = new Set(); // the slg.render requests that no slg.cancel has dropped
    this.lastAvatarText = ""; // for "Sign again"
    this.avatarVideo = null; // { text, el } of the last avatar video made outside a conversation
    this.avatarJobs = new Set();

    this.userMicMuted = false;
    this.echoAutoMuted = false;
    this.asrPaused = false; // Khaya listens instead, because the hearing person does not speak English
    this.videoGated = false;

    this.pendingCandidates = [];
    this.idleMinutes = IDLE_MINUTES;
    this.idleWarnTimer = null;
    this.idleDisconnectTimer = null;
    this.idleCountdownInterval = null;

    this._onPageHide = () => this.hangupKeepalive();
    window.addEventListener("pagehide", this._onPageHide);
    window.addEventListener("vh:prefs-changed", (e) => this.compositor?.setColor(liveBackgroundFor(e.detail)));
  }

  isActive() {
    return this.state === "connected" || this.state === "waiting" || this.state === "demo";
  }

  _setState(nextState, detail = "") {
    this.state = nextState;
    this.callbacks.onStateChange?.(nextState, detail);
  }

  touchActivity() {
    // Not while waiting to join: nobody can sign or speak yet, and Sign-Speak ends the wait itself after 10 minutes
    if (this.state !== "connected" && this.state !== "demo") return;
    this._clearIdleTimers();
    this.callbacks.onIdleWarning?.(false, 30);

    this.idleWarnTimer = setTimeout(() => {
      let remaining = IDLE_WARNING_SECONDS;
      this.callbacks.onIdleWarning?.(true, remaining);
      this.idleCountdownInterval = setInterval(() => {
        remaining = Math.max(0, remaining - 1);
        this.callbacks.onIdleWarning?.(true, remaining);
      }, 1000);
    }, this.idleMinutes * 60_000 - IDLE_WARNING_SECONDS * 1000);

    this.idleDisconnectTimer = setTimeout(() => {
      emitVisualToast(`The conversation ended because nothing was signed or said for ${this.idleMinutes} minutes. This saves your credits.`, "warning");
      this.disconnect();
    }, this.idleMinutes * 60_000);
  }

  setIdleLimit(minutes = IDLE_MINUTES) {
    if (minutes === this.idleMinutes) return;
    this.idleMinutes = minutes;
    this.touchActivity();
  }

  _clearIdleTimers() {
    if (this.idleWarnTimer) clearTimeout(this.idleWarnTimer);
    if (this.idleDisconnectTimer) clearTimeout(this.idleDisconnectTimer);
    if (this.idleCountdownInterval) clearInterval(this.idleCountdownInterval);
    this.idleWarnTimer = null;
    this.idleDisconnectTimer = null;
    this.idleCountdownInterval = null;
  }

  _newEventId() {
    return typeof crypto?.randomUUID === "function" ? crypto.randomUUID() : `evt_${Date.now()}_${Math.random()}`;
  }

  sendEvent(eventObj) {
    if (!this.dc || this.dc.readyState !== "open") return false;
    const payload = { event_id: this._newEventId(), ...eventObj };
    this.dc.send(JSON.stringify(payload));
    return true;
  }

  /**
   * @param getMeetingTrack () => the meeting's sound if it is already connected: it may change while this waits
   * @param cameraLater     start without the camera; openCamera() turns it on when it is needed
   * @param cameraOptional  go on without the camera if it cannot be opened, for example because Zoom has it
   */
  async connect({ wantsMic = true, cameraLater = false, cameraOptional = false, videoGated = false, micMutedByDefault = false, getMeetingTrack = () => null } = {}) {
    await this.disconnect({ silent: true });

    const prefs = getPrefs();
    this.lastAvatarText = "";
    this.userMicMuted = micMutedByDefault;
    this.echoAutoMuted = false;
    this.videoGated = videoGated;

    // Demo Mode: zero API calls, instant simulated WebRTC session with Canvas avatar stream
    if (this.demoMode?.isEnabled()) {
      if (!cameraLater) await this._tryAcquireLocalCameraOnly();
      const avatarStream = this.demoMode.avatarRenderer.ensureStream();
      this.remoteAvatarStream = avatarStream;
      this.callbacks.onLocalStream?.(this.localCamStream);
      this.callbacks.onAvatarTrack?.(avatarStream);
      this._setState("demo", "Demo conversation");
      this.touchActivity();
      return { ok: true, demo: true };
    }

    this._setState("connecting", "Connecting…");
    await this.hangingUp; // the last conversation ends at Sign-Speak before a new one starts
    const background = backgroundRequest(prefs, { seeThrough: canRecolorLive() });
    this.avatarIsSeeThrough = background.background === "transparent";

    // 1. Mint short-lived Sign-Speak client secret on our Flask backend
    let tokenData;
    try {
      const tokenResp = await fetch("/api/realtime/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          modalities: ["slr", "asr", "slg"],
          slr_model: prefs.slrModel || "iris.5.glance",
          slr_interim_model: "iris.5.glimpse",
          continuous: false, // it locks phrases early, which costs accuracy (4.1% with glance), and nothing here uses them
          sign_activity_detection: true,
          autotrigger: true,
          slg_model: prefs.slgModel || "slg.3.md",
          avatar: prefs.avatar || "default-female",
          ...background,
          discourse_management: true,
          asr_model: "asr.1",
          fps: 15,
        }),
      });
      tokenData = await tokenResp.json().catch(() => ({}));
      if (!tokenResp.ok) {
        const msg = serverMessage(tokenData) || `The conversation could not start (error ${tokenResp.status}).`;
        emitGlobalAlert(msg, {
          variant: tokenResp.status === 402 ? "warning" : "danger",
          suggestDemo: Boolean(tokenData?.suggest_demo || tokenResp.status === 402 || tokenResp.status === 503),
        });
        this._setState("disconnected");
        return { ok: false, error: msg };
      }
    } catch (err) {
      emitGlobalAlert(`The conversation could not start. Check your internet connection. (${err.message})`, {
        variant: "danger",
        suggestDemo: true,
      });
      this._setState("disconnected");
      return { ok: false, error: err.message };
    }

    this.clientSecret = tokenData?.client_secret?.value;
    const iceServers = Array.isArray(tokenData?.ice_servers) ? tokenData.ice_servers : [];
    const callsUrl = tokenData?.calls_url || "https://api.sign-speak.com/v1/realtime/calls";

    if (!this.clientSecret) {
      emitGlobalAlert("Sign-Speak did not accept the connection. Please try again.", { variant: "danger" });
      this._setState("disconnected");
      return { ok: false };
    }

    // 2. Capture local camera & mic
    try {
      const constraints = { video: CAMERA_LIVE, audio: wantsMic ? MICROPHONE : false };
      const opening = cameraLater ? Promise.resolve(new MediaStream()) : navigator.mediaDevices.getUserMedia(constraints);
      const stream = await opening.catch((err) => {
        if (cameraOptional && err.name !== "NotAllowedError") {
          emitGlobalAlert(deviceProblem(err, "camera", "Captions and the avatar still work here, and you can type."), { variant: "warning" });
          return new MediaStream();
        }
        // No microphone: signing and typing still work, so carry on with the camera alone
        if (!wantsMic || err.name !== "NotFoundError") throw err;
        return navigator.mediaDevices.getUserMedia({ ...constraints, audio: false }).then((cameraOnly) => {
          emitVisualToast("No microphone found, so speech cannot be captioned. Your partner can type instead.", "warning");
          return cameraOnly;
        });
      });
      this.localCamStream = stream.getVideoTracks().length ? new MediaStream(stream.getVideoTracks()) : null;
      // Sign-Speak gets a copy, so stopping what is sent leaves the user's own picture on
      this.outboundVideoTrack = stream.getVideoTracks()[0]?.clone() || null;
      if (wantsMic && stream.getAudioTracks().length > 0) {
        this.localMicStream = new MediaStream(stream.getAudioTracks());
        this.outboundAudioTrack = stream.getAudioTracks()[0];
      }
      this.callbacks.onLocalStream?.(this.localCamStream);
    } catch (err) {
      emitGlobalAlert(
        err.name === "NotAllowedError"
          ? "Your browser blocked the camera or microphone. Allow them in the site settings (the icon beside the web address), then start again."
          : deviceProblem(err, "camera or microphone"),
        { variant: "warning", suggestDemo: true },
      );
      this._setState("disconnected");
      return { ok: false, error: err.message };
    }

    // 3. Create RTCPeerConnection + "sign-speak-events" data channel
    try {
      this._setState("connecting", "Connecting…");
      const pc = new RTCPeerConnection({ iceServers });
      this.pc = pc;
      this.pendingCandidates = [];

      const dc = pc.createDataChannel("sign-speak-events", { ordered: true });
      this.dc = dc;
      dc.onmessage = (event) => this._handleDataChannelMessage(event.data);
      dc.onopen = () => {
        if (this._soundMuted) {
          this.sendEvent({ type: "asr.mute" });
        }
      };

      // Incoming SLG Avatar video track
      pc.ontrack = (event) => {
        if (event.track.kind === "video") {
          if (this.avatarIsSeeThrough) this.compositor = new AvatarCompositor(event.track, liveBackgroundFor(getPrefs()));
          const stream = this.compositor?.stream || event.streams?.[0] || new MediaStream([event.track]);
          this.remoteAvatarStream = stream;
          this.callbacks.onAvatarTrack?.(stream);
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed" && this.pc === pc) {
          emitVisualToast("The connection was lost. Check your internet, then choose Start conversation again.", "warning");
          this.disconnect({ silent: true }); // also turns the camera off
        } else if (pc.connectionState === "closed") {
          if (this.state !== "disconnected") {
            this._setState("disconnected", "Connection closed");
          }
        }
      };

      pc.onicecandidate = ({ candidate }) => {
        this.pendingCandidates.push(candidate);
        if (this.callUrl) this._trickleCandidates();
      };

      // STRICT SDP ORDER: Audio section FIRST, then Video section SECOND!
      this.outboundAudioTrack ||= getMeetingTrack();
      if (this.outboundAudioTrack) {
        this.outboundAudioTrack.enabled = !this._soundMuted;
        this.audioSender = pc.addTrack(this.outboundAudioTrack, this.localMicStream || new MediaStream([this.outboundAudioTrack]));
      } else {
        const audioTransceiver = pc.addTransceiver("audio", { direction: "sendrecv" });
        this.audioSender = audioTransceiver.sender;
      }

      if (this.outboundVideoTrack) {
        this.outboundVideoTrack.enabled = !this.videoGated;
        this.videoSender = pc.addTrack(this.outboundVideoTrack, this.localCamStream);
      } else {
        const videoTransceiver = pc.addTransceiver("video", { direction: "sendrecv" });
        this.videoSender = videoTransceiver.sender;
      }

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      const callResp = await fetch(callsUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.clientSecret}`,
          "Content-Type": "application/sdp",
        },
        body: pc.localDescription.sdp,
      });

      if (callResp.status !== 201) {
        const errJson = await callResp.json().catch(() => ({}));
        const msg = serverMessage(errJson) || `Sign-Speak refused the connection (error ${callResp.status}).`;
        emitGlobalAlert(msg, {
          variant: callResp.status === 402 ? "warning" : "danger",
          suggestDemo: callResp.status === 402 || callResp.status === 429,
        });
        await this.disconnect({ silent: true });
        return { ok: false, error: msg };
      }

      const loc = callResp.headers.get("Location");
      if (loc) {
        this.callUrl = new URL(loc, "https://api.sign-speak.com").toString();
      }
      const answerSdp = await callResp.text();
      await pc.setRemoteDescription({ type: "answer", sdp: answerSdp });
      this._trickleCandidates();

      this._setState("waiting", "Waiting to join…");
      return { ok: true };
    } catch (err) {
      emitGlobalAlert(`The connection failed. Please try again. (${err.message})`, { variant: "danger", suggestDemo: true });
      await this.disconnect({ silent: true });
      return { ok: false, error: err.message };
    }
  }

  _trickleCandidates() {
    if (!this.callUrl || !this.clientSecret || !this.pendingCandidates.length || !this.pc) return;
    const byMid = new Map();
    let done = false;
    for (const c of this.pendingCandidates.splice(0)) {
      if (!c || !c.candidate) {
        done = true;
        continue;
      }
      if (!byMid.has(c.sdpMid)) byMid.set(c.sdpMid, []);
      byMid.get(c.sdpMid).push(`a=${c.candidate}`);
    }
    const lines = [];
    for (const [mid, candidates] of byMid) {
      const kind = this.pc.getTransceivers().find((t) => t.mid === mid)?.receiver?.track?.kind ?? "audio";
      lines.push(`m=${kind} 9 UDP/TLS/RTP/SAVPF 0`, `a=mid:${mid}`, ...candidates);
    }
    if (done) lines.push("a=end-of-candidates");
    if (!lines.length) return;

    fetch(this.callUrl, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${this.clientSecret}`,
        "Content-Type": "application/trickle-ice-sdpfrag",
      },
      body: lines.join("\r\n") + "\r\n",
    }).catch(() => {});
  }

  async _tryAcquireLocalCameraOnly() {
    if (!navigator.mediaDevices?.getUserMedia) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: CAMERA, audio: false });
      this.localCamStream = stream; // only for the user's own picture: nothing is sent in Demo Mode
    } catch {
      // Headless or camera-less environment in Demo Mode is totally fine!
      this.localCamStream = null;
    }
  }

  /** Turn the camera on in a conversation that runs without it. True if the user can sign now. */
  async openCamera() {
    if (this.localCamStream) return true;
    if (this.state === "demo") {
      await this._tryAcquireLocalCameraOnly();
      this.callbacks.onLocalStream?.(this.localCamStream);
      return true;
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: CAMERA_LIVE, audio: false });
    } catch (err) {
      emitGlobalAlert(
        err.name === "NotAllowedError"
          ? "Your browser blocked the camera. Allow it in the site settings (the icon beside the web address), then try again. You can also type."
          : deviceProblem(err, "camera", "You can also type."),
        { variant: "warning" },
      );
      return false;
    }
    if (!this.isActive() || this.localCamStream) {
      stream.getTracks().forEach((t) => t.stop()); // the conversation ended, or it was opened twice, while the browser asked
      return this.isActive();
    }
    this.localCamStream = stream;
    this.outboundVideoTrack = stream.getVideoTracks()[0].clone(); // as in connect()
    this.outboundVideoTrack.enabled = !this.videoGated;
    this.videoSender?.replaceTrack(this.outboundVideoTrack).catch(() => {});
    this.callbacks.onLocalStream?.(stream);
    return true;
  }

  closeCamera() {
    if (!this.localCamStream) return;
    this.localCamStream.getTracks().forEach((t) => t.stop());
    this.outboundVideoTrack?.stop();
    this.videoSender?.replaceTrack(null).catch(() => {});
    this.localCamStream = null;
    this.outboundVideoTrack = null;
    this.callbacks.onLocalStream?.(null);
  }

  /**
   * Listen to the room again after a mode with another sound, or in a conversation that started without a microphone.
   * @param stillWanted () => false if another mode was opened while the browser asked for the microphone
   */
  async useMic(stillWanted = () => true) {
    if (this.state === "demo") return;
    if (!this.localMicStream) {
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: MICROPHONE, video: false });
      } catch {
        emitVisualToast("The microphone could not be opened, so speech cannot be captioned. Your partner can type instead.", "warning");
        return;
      }
      if (!this.isActive() || this.localMicStream) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.localMicStream = stream;
    }
    const [mic] = this.localMicStream.getAudioTracks();
    if (stillWanted() && this.outboundAudioTrack !== mic) await this.replaceAudioTrack(mic);
  }

  async replaceAudioTrack(newTrack) {
    this.outboundAudioTrack = newTrack || null;
    if (newTrack) {
      newTrack.enabled = !this._soundMuted;
    }
    if (this.audioSender && typeof this.audioSender.replaceTrack === "function") {
      try {
        await this.audioSender.replaceTrack(newTrack || null);
      } catch {
        // Ignore if peer connection already closed
      }
    }
    if (newTrack && !this._soundMuted) {
      this.sendEvent({ type: "asr.unmute" });
    }
    this.callbacks.onSoundChange?.();
  }

  get _soundMuted() {
    return this.userMicMuted || this.echoAutoMuted || this.asrPaused;
  }

  setUserMicMuted(muted) {
    this.userMicMuted = Boolean(muted);
    this._applyEffectiveAudioMute();
  }

  setEchoAutoMuted(muted) {
    this.echoAutoMuted = Boolean(muted);
    this._applyEffectiveAudioMute();
  }

  setAsrPaused(paused) {
    if (paused === this.asrPaused) return;
    this.asrPaused = paused;
    this._applyEffectiveAudioMute();
  }

  _applyEffectiveAudioMute() {
    const shouldMute = this._soundMuted;
    if (this.outboundAudioTrack) {
      this.outboundAudioTrack.enabled = !shouldMute;
    }
    if (this.state === "connected") {
      this.sendEvent({ type: shouldMute ? "asr.mute" : "asr.unmute" });
    }
    this.callbacks.onSoundChange?.();
  }

  setLocalVideoGated(gated) {
    this.videoGated = Boolean(gated);
    if (this.outboundVideoTrack) {
      this.outboundVideoTrack.enabled = !this.videoGated;
    }
    if (this.videoGated && this.state === "connected") {
      this.sendEvent({ type: "slr.stop" });
    }
    this.callbacks.onVideoGateChange?.();
  }

  /**
   * Only for the "Sign now" button. Otherwise Sign-Speak itself sees when the user signs (autotrigger). Never start
   * this because something moves in the picture: Sign-Speak would then translate movement that is not signing.
   */
  startManualSlr() {
    if (this.state === "connected") {
      this.touchActivity();
      return this.sendEvent({ type: "slr.start" });
    }
    return false;
  }

  stopManualSlr() {
    if (this.state === "connected") {
      this.touchActivity();
      return this.sendEvent({ type: "slr.stop" });
    }
    return false;
  }

  async renderAvatar(text, { fallbackVideoEl = null, onRenderingChange = null } = {}) {
    const clean = String(text || "").trim();
    if (!clean) return;
    const showBusy = (busy) => {
      this.avatarBusy = busy;
      onRenderingChange?.(busy);
    };
    this.touchActivity();
    this.lastAvatarText = clean;

    // 1. Live WebRTC slg.render event over sign-speak-events data channel
    if (this.state === "connected" && this.dc?.readyState === "open") {
      showBusy(true);
      const id = this._newEventId();
      this.wantedRenders.add(id);
      this.sendEvent({ event_id: id, type: "slg.render", text: clean.slice(0, 10000) });
      return;
    }

    // 2. Demo Mode Canvas Avatar Stream
    if (this.demoMode?.isEnabled()) {
      if (fallbackVideoEl) {
        this.demoMode.avatarRenderer.attachToVideo(fallbackVideoEl);
      }
      this.demoMode.avatarRenderer.signText(clean, {
        onStart: () => {
          showBusy(true);
          this.callbacks.onAvatarStart?.();
        },
        onDone: () => showBusy(false),
      });
      return;
    }

    // 3. Async /api/avatar/generate fallback when WebRTC is disconnected
    showBusy(true);
    const progress = {
      ...NO_PROGRESS,
      allowCancel() {
        this.cancelRequested = false;
      },
    };
    this.avatarJobs.add(progress);
    try {
      const prefs = getPrefs();
      const { video_url: videoUrl } = await runJob({
        submitUrl: "/api/avatar/generate",
        base: "/api/avatar",
        body: {
          text: clean.slice(0, 10000),
          avatar: prefs.avatar || "default-female",
          model: prefs.slgModel || "slg.3.md",
          ...backgroundRequest(prefs),
        },
        progress,
      });
      if (!videoUrl) throw new Error("Sign-Speak did not return a video.");
      // Once a conversation has started, this space belongs to the live avatar
      if (fallbackVideoEl && this.state !== "connected") {
        fallbackVideoEl.srcObject = null;
        fallbackVideoEl.src = videoUrl;
        fallbackVideoEl.play().catch(() => {});
        this.avatarVideo = { text: clean, el: fallbackVideoEl };
      }
    } catch (err) {
      if (err instanceof CanceledError) return;
      emitGlobalAlert(`The avatar could not sign this message. ${err.message}`, {
        variant: err.status === 402 ? "warning" : "danger",
        suggestDemo: err.suggestDemo,
      });
    } finally {
      this.avatarJobs.delete(progress);
      showBusy(false);
    }
  }

  /** Stop the avatar: the sentence it is signing, and everything still waiting to be signed. */
  cancelAvatar() {
    this.touchActivity();
    if (this.demoMode?.isEnabled()) this.demoMode.avatarRenderer.stopSigning();
    if (this.state === "connected") this.sendEvent({ type: "slg.cancel" });
    this.wantedRenders.clear();
    for (const job of this.avatarJobs) job.cancelRequested = true;
    if (this.avatarVideo && !this.avatarVideo.el.srcObject) this.avatarVideo.el.pause();
    this._onAvatarBusy(false);
  }

  /** Whether movement can still be seen. Between two sentences avatarBusy is false for a moment. */
  get avatarMayMove() {
    return this.isActive() && (this.avatarBusy || performance.now() - this.avatarBusyAt < AVATAR_REST_MS);
  }

  _onAvatarBusy(busy, evt) {
    this.avatarBusy = busy;
    this.avatarBusyAt = performance.now();
    this.callbacks.onSlgProgress?.(busy, evt);
  }

  /** Sign the last message once more. False if nothing has been signed yet. */
  signAgain({ fallbackVideoEl, onRenderingChange }) {
    if (!this.lastAvatarText) return false;
    const made = this.avatarVideo;
    if (!this.isActive() && made?.el === fallbackVideoEl && made.text === this.lastAvatarText && !made.el.srcObject) {
      made.el.currentTime = 0; // a video that is already here costs nothing to play again
      made.el.play().catch(() => {});
    } else {
      this.renderAvatar(this.lastAvatarText, { fallbackVideoEl, onRenderingChange });
    }
    return true;
  }

  _onAdmitted() {
    this._setState("connected", "Connected");
    this.touchActivity();
    this._applyEffectiveAudioMute();
    // A message typed while waiting may have been shown as a video in the avatar's place
    if (this.remoteAvatarStream) this.callbacks.onAvatarTrack?.(this.remoteAvatarStream);
  }

  _handleDataChannelMessage(raw) {
    let evt;
    try {
      evt = JSON.parse(raw);
    } catch {
      return;
    }

    switch (evt.type) {
      case "session.created":
        if (evt.session?.status === "active") {
          this._onAdmitted();
        } else {
          this._setState("waiting", "Waiting to join…");
        }
        break;
      case "session.waiting": {
        const pos = evt.queue_position ? `Waiting to join (number ${evt.queue_position} in line)` : "Waiting to join…";
        this._setState("waiting", pos);
        break;
      }
      case "session.admitted":
        this._onAdmitted();
        break;
      case "session.ended":
        emitVisualToast(
          `Sign-Speak ended the conversation${evt.reason ? ` (${String(evt.reason).replaceAll("_", " ")})` : ""}.`,
          "warning",
        );
        this.disconnect({ silent: true });
        break;
      case "sign_activity_detection.activity":
      case "hotsign.activity":
        // Signs do not restart the idle timer here: Sign-Speak can be wrong. sign_check.js decides, and then the page does it.
        this.callbacks.onSignActivity?.(evt.state);
        break;
      case "slr.started":
        this.callbacks.onSignActivity?.("signing");
        break;
      case "slr.stopped":
        this.callbacks.onSignActivity?.("idle");
        break;
      case "slr.transcript.delta":
        this.callbacks.onSlrDelta?.(evt.text || "", evt);
        break;
      case "slr.transcript.done":
        this.callbacks.onSlrDone?.(evt.text || "", evt);
        break;
      case "asr.transcript.delta":
        this.touchActivity();
        this.callbacks.onAsrDelta?.(evt.text || "", evt);
        break;
      case "asr.transcript.done":
        this.touchActivity();
        this.callbacks.onAsrDone?.(evt.text || "", evt);
        break;
      case "slg.render.started":
        this._onAvatarBusy(true, evt);
        // Just after a stop, this can still be a sentence that was stopped
        if (this.wantedRenders.has(evt.client_event_id)) this.callbacks.onAvatarStart?.();
        break;
      case "slg.render.done":
      case "slg.canceled":
        this._onAvatarBusy(false, evt);
        break;
      case "usage.update":
        this.callbacks.onUsageUpdate?.(evt.usage?.input_seconds ?? 0);
        break;
      case "error": {
        const msg = evt.error?.message || "Something went wrong in the conversation.";
        const code = evt.error?.code || "";
        emitGlobalAlert(msg, {
          variant: evt.fatal ? "danger" : "warning",
          suggestDemo: code === "insufficient_credits" || code === "quota_exceeded",
        });
        if (evt.fatal) {
          this.disconnect({ silent: true });
        }
        break;
      }
      default:
        break;
    }
  }

  hangupKeepalive() {
    if (this.callUrl && this.clientSecret) {
      try {
        fetch(this.callUrl, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${this.clientSecret}` },
          keepalive: true,
        }).catch(() => {});
      } catch {
        // Ignore on unload
      }
    }
  }

  async disconnect({ silent = false } = {}) {
    this._clearIdleTimers();
    this.callbacks.onIdleWarning?.(false, 30);

    if (this.callUrl && this.clientSecret) {
      this.hangingUp = fetch(this.callUrl, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${this.clientSecret}` },
        keepalive: true,
        signal: AbortSignal.timeout(HANG_UP_MS),
      }).catch(() => {}); // closing the connection below ends the call too
    }
    this.callUrl = null;
    this.clientSecret = null;

    // Does not wait for Sign-Speak's answer, so the camera goes off at once and nothing that arrives late is spoken
    if (this.dc) {
      this.dc.onmessage = null;
      try {
        this.dc.close();
      } catch {
        // Ignore
      }
      this.dc = null;
    }

    if (this.pc) {
      try {
        this.pc.close();
      } catch {
        // Ignore
      }
      this.pc = null;
    }

    for (const stream of [this.localCamStream, this.localMicStream]) {
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
    }
    this.outboundVideoTrack?.stop(); // a separate copy, so the camera stays on until it is stopped too
    this.localCamStream = null;
    this.localMicStream = null;
    this.outboundAudioTrack = null;
    this.outboundVideoTrack = null;
    this.audioSender = null;
    this.videoSender = null;
    this.remoteAvatarStream = null;
    this.compositor?.stop();
    this.compositor = null;
    this.wantedRenders.clear();
    this._onAvatarBusy(false);

    this._setState("disconnected", "Disconnected");
    if (!silent) {
      this.callbacks.onDisconnected?.();
    }
  }
}
