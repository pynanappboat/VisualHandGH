/**
 * VisualHandGH — The partner's page in a room (/room/<code>), on their own phone
 *
 * What the Deaf person says is shown large and spoken by this phone. The partner answers by speaking or typing, and the
 * avatar signs it on the other screen. No account, and nothing is saved on the phone except the key of this room.
 */

import { otherLanguageLine } from "./captions.js";
import { DemoModeController } from "./demo_mode.js";
import { NO_PROGRESS, runFileJob } from "./jobs.js";
import { Khaya } from "./khaya.js";
import { ENGLISH, LANGUAGES } from "./presets.js";
import { RoomLink } from "./room_link.js";
import { RECORDING_FORMATS } from "./vad_khaya.js";
import { toWav } from "./wav.js";
import { EchoSafeSpeaker } from "./webrtc.js";

const LONGEST_RECORDING_S = 60;
const SHORTEST_RECORDING_MS = 500;
const EXAMPLE_SPEECH = "Good morning. How can I help you today?"; // Demo Mode
const SILENCE = "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQQAAACAgICA";

const byId = (id) => document.getElementById(id);

class RoomGuest {
  constructor(code) {
    this.code = code;
    this.keyName = `vh_room_${code}`;
    this.state = null;
    this.soundOn = false;
    this.speakAfter = 0; // messages up to this one are not spoken (again)
    this.recorder = null;

    this.demo = new DemoModeController();
    this.khaya = new Khaya({ demoMode: this.demo });
    this.speaker = new EchoSafeSpeaker({
      demoMode: this.demo,
      onSpeakingChange: (speaking) => byId("roomSpeakingBadge").classList.toggle("d-none", !speaking),
    });

    byId("roomJoinBtn").addEventListener("click", () => this._join());
    byId("roomSoundBtn").addEventListener("click", () => {
      if (!this.soundOn) this._unlockSound();
      this._setSound(!this.soundOn);
    });
    byId("roomTalkBtn").addEventListener("click", () => (this.recorder ? this.recorder.stop() : this._record()));
    byId("roomForm").addEventListener("submit", (e) => {
      e.preventDefault();
      this._sendTyped();
    });
    byId("roomMessages").addEventListener("click", (e) => {
      const again = e.target.closest("[data-say-again]");
      if (again) this._speak(this.again.get(again));
    });
    this.again = new WeakMap(); // button -> message
    for (const type of ["vh:toast", "vh:global-alert"]) window.addEventListener(type, (e) => this._note(e.detail.message));
    window.addEventListener("pagehide", () => this._leave());
    window.addEventListener("pageshow", (e) => e.persisted && this.link?.tell({ left: false }));
  }

  // -------------------------------------------------------------------------
  // Joining
  // -------------------------------------------------------------------------

  /** One tap joins and also allows sound: phones only play sound after a tap. */
  async _join() {
    const btn = byId("roomJoinBtn");
    btn.disabled = true;
    this._unlockSound();
    try {
      const resp = await fetch(`/api/rooms/${this.code}/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ guest_key: this._savedKey() }),
      }).catch(() => null);
      const data = (await resp?.json().catch(() => null)) || {};
      if (!resp?.ok) throw new Error(data.error?.message || "No connection. Check your internet, then try again.");
      this._saveKey(data.guest_key);
      this._start(data.guest_key);
    } catch (err) {
      byId("roomJoinProblem").textContent = err.message;
      btn.disabled = false;
    }
  }

  _start(key) {
    byId("roomWelcome").classList.add("d-none");
    byId("roomChat").classList.remove("d-none");
    const canRecord = Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
    this.canRecord = canRecord;
    this._syncTalk();
    this.link = new RoomLink({
      code: this.code,
      key,
      onMessage: (message) => this._onMessage(message),
      onState: (state) => this._onState(state),
      onOnline: (online) => this._showConnection(online ? "connected" : "offline"),
      onClosed: () => this._end(),
    });
    this.link.start();
    this._setSound(true);
    byId("roomInput").focus({ preventScroll: true });
  }

  // The key lets the same phone come back after a reload or a second scan
  _savedKey() {
    try {
      return localStorage.getItem(this.keyName) || "";
    } catch {
      return "";
    }
  }

  _saveKey(key) {
    try {
      if (key) localStorage.setItem(this.keyName, key);
      else localStorage.removeItem(this.keyName);
    } catch {
      // Private mode: the page still works until it is closed
    }
  }

  _leave() {
    this.recorder?.cancel();
    this.link?.sendLast("/state", { method: "POST", body: JSON.stringify({ left: true, doing: "" }) });
  }

  _end() {
    this.link = null;
    this.recorder?.cancel();
    this.speaker.stop();
    this._saveKey("");
    byId("roomChat").classList.add("d-none");
    byId("roomMessages").replaceChildren(); // the conversation is over on both devices
    byId("roomEnded").classList.remove("d-none");
    byId("roomEndedTitle").focus();
  }

  // -------------------------------------------------------------------------
  // Receiving
  // -------------------------------------------------------------------------

  _onState(state) {
    const first = !this.state;
    this.state = state;
    const { language, demo, doing } = state.host;
    if (first) this.speakAfter = state.guest.spoken; // after a reload, only what is new
    if (demo !== this.demo.isEnabled()) this.demo.setEnabled(demo);
    byId("roomDemoNote").classList.toggle("d-none", !demo);
    byId("roomKhayaNote").classList.toggle("d-none", language === ENGLISH || demo);
    const { name, tag } = LANGUAGES[language];
    document.querySelectorAll("[data-room-language]").forEach((el) => (el.textContent = language === ENGLISH ? "" : ` in ${name}`));
    byId("roomInput").lang = tag;
    byId("roomPartnerDoing").textContent = doing === "signing" ? "Your partner is signing…" : "";
    this._showConnection("connected");
    this._syncTalk();
  }

  _onMessage(message) {
    const mine = message.sender === "hearing";
    const { text, local_text: local, language } = message;
    const list = byId("roomMessages");
    byId("roomEmpty").classList.add("d-none");

    const item = document.createElement("li");
    item.className = mine ? "vh-room-mine" : "vh-room-theirs";
    const words = document.createElement("p");
    words.textContent = local || text;
    if (local) {
      words.lang = LANGUAGES[language].tag;
      item.append(words, otherLanguageLine({ language: ENGLISH, text }));
    } else item.append(words);
    if (!mine && this._canSpeak(message)) {
      const again = document.createElement("button");
      again.type = "button";
      again.className = "btn btn-sm btn-outline-secondary";
      again.dataset.sayAgain = "";
      again.innerHTML = '<i class="bi bi-volume-up" aria-hidden="true"></i>Play again';
      this.again.set(again, message);
      item.append(again);
    }
    list.append(item);
    item.scrollIntoView({ block: "end" });
    if (mine) return;

    this.link.tell({ shown: message.id });
    if (this.soundOn && message.id > this.speakAfter && this._canSpeak(message)) this._speak(message);
  }

  // Without a translation there is only English, and that is never read with a Ghanaian voice or the other way round
  _canSpeak({ language, local_text: local, speak }) {
    return speak && (language === ENGLISH || Boolean(local));
  }

  async _speak(message) {
    const { id, text, local_text: local, language } = message;
    const { voice, khaya_voice: speaker } = this.state.host;
    try {
      const audio = language === ENGLISH ? null : await this.khaya.speech(local, language, { speaker });
      const heard = await this.speaker.speak(local || text, { audio, voice, audioEl: byId("roomAudio"), echoGuard: false });
      this.link?.tell(heard ? { spoken: id } : { not_spoken: id });
      if (!heard && this.soundOn && !this.recorder && !this.starting) this._note("This message was not played. Tap Play again.");
    } catch (err) {
      this.link?.tell({ not_spoken: id });
      this._note(err.message);
    }
  }

  // -------------------------------------------------------------------------
  // Sound of this phone
  // -------------------------------------------------------------------------

  _unlockSound() {
    const audio = byId("roomAudio");
    audio.src = SILENCE;
    audio.play().catch(() => {});
    if ("speechSynthesis" in window) window.speechSynthesis.speak(new SpeechSynthesisUtterance("")); // the voice of Demo Mode
  }

  _setSound(on) {
    this.soundOn = on;
    if (!on) this.speaker.stop();
    byId("roomSoundBtn").setAttribute("aria-pressed", String(on));
    byId("roomSoundIcon").className = `bi ${on ? "bi-volume-up-fill" : "bi-volume-mute"}`;
    byId("roomSoundLabel").textContent = on ? "Sound on" : "Sound off";
    this.link?.tell({ sound: on });
  }

  // -------------------------------------------------------------------------
  // Answering
  // -------------------------------------------------------------------------

  async _sendTyped() {
    const input = byId("roomInput");
    const text = input.value.trim();
    if (!text || this.sending) return;
    const { language } = this.state?.host || { language: ENGLISH };
    this.sending = true;
    byId("roomSendBtn").disabled = true;
    try {
      if (language === ENGLISH) await this._send({ text, how: "typed" });
      else {
        this._note("Putting it into English…");
        await this._send({ text: await this.khaya.translate(text, language, ENGLISH), local: text, language, how: "typed" });
      }
      input.value = "";
      this._note("");
    } catch (err) {
      this._note(`Not sent. ${err.message}`);
    }
    this.sending = false;
    byId("roomSendBtn").disabled = false;
    input.focus({ preventScroll: true });
  }

  async _send({ text, local = null, language = ENGLISH, how }) {
    await this.link.send({ sender: "hearing", text, local_text: local, language, how });
  }

  _syncTalk() {
    const demo = Boolean(this.state?.host.demo);
    const possible = this.canRecord || demo;
    byId("roomTalkBtn").classList.toggle("d-none", !possible);
    byId("roomNoMicNote").classList.toggle("d-none", possible);
  }

  async _record() {
    if (this.starting || this.working) return;
    this.speaker.stop(); // or this phone would record its own voice
    if (this.state?.host.demo) {
      await this._understand(null, 0);
      return;
    }
    this.starting = true;
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      this._note(
        err.name === "NotAllowedError"
          ? "The microphone is blocked. Allow it for this page in your browser, or type instead."
          : "The microphone could not be opened. You can type instead.",
      );
      return;
    } finally {
      this.starting = false;
    }

    const mimeType = RECORDING_FORMATS.find((type) => MediaRecorder.isTypeSupported(type));
    const recorder = new MediaRecorder(stream, { ...(mimeType && { mimeType }) });
    const chunks = [];
    const startedAt = Date.now();
    let canceled = false;
    const clock = setInterval(() => {
      const seconds = Math.floor((Date.now() - startedAt) / 1000);
      this._showTalk("recording", seconds);
      if (seconds >= LONGEST_RECORDING_S) recorder.stop();
    }, 500);
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    recorder.onstop = () => {
      clearInterval(clock);
      stream.getTracks().forEach((track) => track.stop());
      this.recorder = null;
      this._showTalk("ready");
      if (canceled) return;
      this._understand(new Blob(chunks, { type: recorder.mimeType }), Date.now() - startedAt);
    };
    this.recorder = {
      stop: () => recorder.state !== "inactive" && recorder.stop(),
      cancel() {
        canceled = true;
        this.stop();
      },
    };
    recorder.start();
    this._showTalk("recording", 0);
    this._note("");
    this.link?.tell({ doing: "speaking" });
  }

  async _understand(recording, ms) {
    if (recording && ms < SHORTEST_RECORDING_MS) {
      this.link?.tell({ doing: "" });
      this._note("Tap once, speak, then tap again to send.");
      return;
    }
    const { language } = this.state.host;
    this.working = true;
    this._showTalk("working");
    this.link?.tell({ doing: "writing" });
    try {
      const heard = await this._toText(recording, language);
      if (!heard?.text) this._note("No speech was heard. Hold the phone closer and try again.");
      else {
        await this._send({ ...heard, language, how: "speech" });
        this._note("");
      }
    } catch (err) {
      this._note(`Not sent. ${err.message} You can type instead.`);
    }
    this.working = false;
    this._showTalk("ready");
    this.link?.tell({ doing: "" });
  }

  async _toText(recording, language) {
    if (language !== ENGLISH) {
      const heard = await this.khaya.transcribe(recording, language);
      if (heard?.problem) throw heard.problem;
      return heard && { text: heard.english, local: heard.local };
    }
    if (this.demo.isEnabled()) {
      await new Promise((resolve) => setTimeout(resolve, 900));
      return { text: EXAMPLE_SPEECH };
    }
    // Sign-Speak keeps uploads until they are deleted, and nobody needs this one afterwards
    const files = new Set();
    try {
      const isWebm = recording.type.includes("webm");
      const sound = isWebm ? recording : await toWav(recording); // iPhones record in another format
      const file = new File([sound], `speech.${isWebm ? "webm" : "wav"}`, { type: isWebm ? "audio/webm" : "audio/wav" });
      const job = await runFileJob({
        submitUrl: "/api/transcribe/audio",
        base: "/api/transcribe",
        file,
        model: "asr.1",
        progress: NO_PROGRESS,
        uploads: { add: (id) => id && files.add(id), forget: (id) => files.delete(id) },
      });
      if (job.file_id) files.add(job.file_id);
      return { text: String(job.text || "").trim() };
    } finally {
      files.forEach((id) => fetch(`/api/files/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => {}));
    }
  }

  // -------------------------------------------------------------------------
  // What the page says
  // -------------------------------------------------------------------------

  _showTalk(name, seconds = 0) {
    const btn = byId("roomTalkBtn");
    btn.dataset.state = name;
    btn.disabled = name === "working";
    byId("roomTalkIcon").className = `bi ${name === "recording" ? "bi-stop-fill" : "bi-mic-fill"}`;
    byId("roomTalkLabel").textContent = { ready: "Speak", recording: "Tap to send", working: "Turning speech into text…" }[name];
    byId("roomTalkTime").textContent = name === "recording" ? `${seconds}s` : "";
  }

  _showConnection(name) {
    byId("roomGuestBadge").className = `vh-state-badge ${name === "connected" ? "vh-badge-live" : "vh-badge-warning"}`;
    byId("roomGuestBadgeText").textContent = name === "connected" ? "Connected" : "Connection problem";
  }

  _note(text) {
    byId("roomNote").textContent = text;
  }
}

const { roomCode } = byId("main-content").dataset;
if (roomCode) window.roomGuest = new RoomGuest(roomCode);
