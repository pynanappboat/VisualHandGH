/**
 * VisualHandGH — Standalone Communication Tools (Views 3, 4, 5, 6)
 *
 * - Tool 3: ASL to Text / Speech (webcam clip or file -> /api/translate/video -> /api/tts + /api/files/<id> delete)
 * - Tool 4: Text to ASL Avatar (text / quick phrase -> /api/avatar/generate -> polling bar -> video player)
 * - Tool 5: Text to Speech (text / quick phrase -> /api/tts -> MP3 stream + replay/download)
 * - Tool 6: Speech to Text (mic clip or upload -> /api/transcribe/audio + optional live mic stream)
 *
 * This is the way for English. Asante Twi, Fante, Ga and Ewe go through khaya.js.
 */

import { backgroundRequest } from "./avatar_background.js";
import { otherLanguageLine, showCaption } from "./captions.js";
import { serverMessage } from "./feedback.js";
import { CanceledError, createProgress, createUploads, runFileJob, runJob, runWithProgress } from "./jobs.js";
import { showKhayaProblem } from "./khaya.js";
import {
  ENGLISH,
  LANGUAGES,
  downloadTextFile,
  emitGlobalAlert,
  emitVisualToast,
  escapeHtml,
  getPhrases,
  getPrefs,
} from "./presets.js";

const showResult = (el, text, options = {}) => showCaption(el, text, { keepEarlier: false, ...options });
const hearingLanguage = () => getPrefs().hearingLanguage;

export class ToolsController {
  constructor({ demoMode, khaya }) {
    this.demoMode = demoMode;
    this.khaya = khaya;

    // Tool 3 state
    this.aslFile = null;
    this.aslResultText = "";
    this.aslOther = null; // the result in the hearing person's language: { language, text }
    this.aslRecorder = null;
    this.aslStream = null;
    this.aslRecTimer = null;

    // Tool 5 state
    this.ttsObjectUrl = null;

    // Tool 6 state
    this.sttFile = null;
    this.sttResultText = "";
    this.sttRecorder = null;
    this.sttStream = null;
    this.sttRecTimer = null;
    this.speechRecognition = null;
    this.liveSttActive = false;

    this._initToolAsl();
    this._initToolAvatar();
    this._initToolTts();
    this._initToolStt();
    this.renderToolPresets();

    window.addEventListener("vh:phrases-changed", () => this.renderToolPresets());
    window.addEventListener("vh:prefs-changed", () => this._syncPrefSelectors());
  }

  _syncPrefSelectors() {
    const prefs = getPrefs();
    const avSel = document.getElementById("toolAvatarSelect");
    const modSel = document.getElementById("toolAvatarModelSelect");
    const vSel = document.getElementById("toolTtsVoiceSelect");
    if (avSel && prefs.avatar && [...avSel.options].some((o) => o.value === prefs.avatar)) {
      avSel.value = prefs.avatar;
    }
    if (modSel && prefs.slgModel && [...modSel.options].some((o) => o.value === prefs.slgModel)) {
      modSel.value = prefs.slgModel;
    }
    if (vSel && prefs.voice) {
      vSel.value = prefs.voice;
    }
  }

  /** The parts of the tools that depend on the hearing person's language and are not marked in the page. */
  syncLanguage(language) {
    const english = language === ENGLISH;
    const fromEnglish = english || document.getElementById("toolTtsTranslateToggle").checked;
    document.getElementById("toolTtsInputLanguage").textContent = LANGUAGES[fromEnglish ? ENGLISH : language].name;
    for (const [id, inEnglish] of [["toolTtsInput", fromEnglish], ["toolAvatarTextInput", english]]) {
      const box = document.getElementById(id);
      box.dataset.example ||= box.placeholder;
      box.placeholder = inEnglish ? box.dataset.example : ""; // the examples are in English
    }
    // Khaya answers one request within seconds, so there is no running job to cancel
    document.getElementById("toolSttCancelBtn").classList.toggle("d-none", !english);
    if (!english && this.liveSttActive) document.getElementById("toolSttLiveToggleBtn").click(); // these captions are English only
  }

  _exampleMark() {
    return this.demoMode.isEnabled() ? { example: true } : {};
  }

  renderToolPresets() {
    const phrases = getPhrases();
    const avatarBar = document.getElementById("toolAvatarPresetsBar");
    const ttsBar = document.getElementById("toolTtsPresetsBar");

    const buildChips = (targetEl, attr) => {
      if (!targetEl) return;
      targetEl.innerHTML = phrases
        .slice(0, 8)
        .map(
          (p) =>
            `<button type="button" class="btn btn-sm btn-outline-secondary" ${attr}="${escapeHtml(p)}">${escapeHtml(p)}</button>`,
        )
        .join("");
    };

    buildChips(avatarBar, "data-avatar-phrase");
    buildChips(ttsBar, "data-tts-phrase");
  }

  async _runExample(type, inputLabel, progress) {
    const result = await this.demoMode.simulateAsyncJob(type, inputLabel, progress.set);
    if (progress.cancelRequested) throw new CanceledError("Cancelled.");
    return result;
  }

  // =========================================================================
  // TOOL 3: ASL to Text / Speech
  // =========================================================================
  _initToolAsl() {
    const recordBtn = document.getElementById("toolAslRecordBtn");
    const stopBtn = document.getElementById("toolAslStopRecordBtn");
    const recTimerEl = document.getElementById("toolAslRecTimer");
    const fileInput = document.getElementById("toolAslFileInput");
    const translateBtn = document.getElementById("toolAslTranslateBtn");
    const previewVideo = document.getElementById("toolAslPreviewVideo");
    const camEmpty = document.getElementById("toolAslCamEmpty");
    const fileInfo = document.getElementById("toolAslFileInfo");
    const modelSelect = document.getElementById("toolAslModelSelect");
    const progress = createProgress("toolAsl");
    const uploads = createUploads("toolAslDeleteFileBtn", "video");
    const resultTextEl = document.getElementById("toolAslResultText");
    const speakBtn = document.getElementById("toolAslSpeakBtn");
    const copyBtn = document.getElementById("toolAslCopyBtn");
    const languageSelect = document.getElementById("toolAslLanguageSelect");
    const ttsAudio = document.getElementById("toolAslTtsAudio");

    const selectVideoFile = (file) => {
      this.aslFile = file;
      if (translateBtn) translateBtn.disabled = !file;
      if (fileInfo && file) {
        const mb = (file.size / (1024 * 1024)).toFixed(2);
        fileInfo.textContent = `Ready to translate: ${file.name} (${mb} MB)`;
      }
      if (previewVideo && file) {
        previewVideo.srcObject = null;
        previewVideo.src = URL.createObjectURL(file);
        previewVideo.muted = true;
        previewVideo.controls = true;
        previewVideo.classList.remove("mirrored");
        camEmpty?.classList.add("d-none");
      }
    };

    fileInput?.addEventListener("change", (e) => {
      const f = e.target.files?.[0];
      if (f) selectVideoFile(f);
    });

    recordBtn?.addEventListener("click", async () => {
      if (this.demoMode.isEnabled() && !navigator.mediaDevices?.getUserMedia) {
        const fakeBlob = new Blob(["demo-asl-video"], { type: "video/webm" });
        selectVideoFile(new File([fakeBlob], "demo-asl-clip.webm", { type: "video/webm" }));
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 480 } },
          audio: false,
        });
        this.aslStream = stream;
        if (previewVideo) {
          previewVideo.src = "";
          previewVideo.srcObject = stream;
          previewVideo.controls = false;
          previewVideo.classList.add("mirrored");
          previewVideo.play().catch(() => {});
          camEmpty?.classList.add("d-none");
        }

        const chunks = [];
        const mimeType = MediaRecorder.isTypeSupported("video/webm;codecs=vp8")
          ? "video/webm;codecs=vp8"
          : "video/webm";
        this.aslRecorder = new MediaRecorder(stream, { mimeType });
        this.aslRecorder.ondataavailable = (ev) => {
          if (ev.data?.size > 0) chunks.push(ev.data);
        };
        this.aslRecorder.onstop = () => {
          stream.getTracks().forEach((t) => t.stop());
          this.aslStream = null;
          const blob = new Blob(chunks, { type: "video/webm" });
          selectVideoFile(new File([blob], `asl-recording-${Date.now()}.webm`, { type: "video/webm" }));
          recordBtn.classList.remove("d-none");
          stopBtn?.classList.add("d-none");
          if (this.aslRecTimer) clearInterval(this.aslRecTimer);
        };
        this.aslRecorder.start();

        let sec = 0;
        if (recTimerEl) recTimerEl.textContent = "0s";
        this.aslRecTimer = setInterval(() => {
          sec += 1;
          if (recTimerEl) recTimerEl.textContent = `${sec}s`;
        }, 1000);

        recordBtn.classList.add("d-none");
        stopBtn?.classList.remove("d-none");
      } catch (err) {
        if (this.demoMode.isEnabled()) {
          const fakeBlob = new Blob(["demo-asl-video"], { type: "video/webm" });
          selectVideoFile(new File([fakeBlob], "demo-asl-clip.webm", { type: "video/webm" }));
          emitVisualToast("An example video is loaded. Choose Translate to English.", "info");
        } else {
          emitGlobalAlert(`The camera could not be opened (${err.message}). You can choose a video file instead.`, {
            variant: "warning",
            suggestDemo: true,
          });
        }
      }
    });

    stopBtn?.addEventListener("click", () => {
      if (this.aslRecorder && this.aslRecorder.state !== "inactive") {
        this.aslRecorder.stop();
      }
    });

    translateBtn?.addEventListener("click", () => {
      if (!this.aslFile && !this.demoMode.isEnabled()) return;
      runWithProgress({ button: translateBtn, progress, uploads, label: "Uploading your video…" }, async () => {
        const result = this.demoMode.isEnabled()
          ? await this._runExample("translate", this.aslFile?.name || "demo.webm", progress)
          : await runFileJob({
              submitUrl: "/api/translate/video",
              base: "/api/translate",
              file: this.aslFile,
              model: modelSelect?.value || "iris.5.glance",
              progress,
              uploads,
            });

        this.aslResultText = result.text || "No signing was found in this video.";
        this.aslOther = null;
        uploads.add(result.file_id);
        showResult(resultTextEl, this.aslResultText);
        if (speakBtn) speakBtn.disabled = false;
        if (copyBtn) copyBtn.disabled = false;
        if (result.text && hearingLanguage() !== ENGLISH) {
          progress.set(100, `Putting it into ${LANGUAGES[hearingLanguage()].name}…`);
          await addOtherLanguage(hearingLanguage());
        }
      });
    });

    const addOtherLanguage = async (language) => {
      const english = this.aslResultText;
      this.aslOther = null;
      const other = language === ENGLISH ? null : { language, text: await this.khaya.translate(english, ENGLISH, language) };
      if (this.aslResultText !== english || languageSelect.value !== language) return; // changed in the meantime
      this.aslOther = other;
      showResult(resultTextEl, english, { other: other && { ...other, ...this._exampleMark() } });
    };
    // Another language for a result that is already here
    languageSelect.addEventListener("change", () => {
      if (!this.aslResultText || translateBtn.disabled) return;
      addOtherLanguage(languageSelect.value).catch((err) => showKhayaProblem("The text could not be translated.", err));
    });

    speakBtn?.addEventListener("click", async () => {
      if (!this.aslResultText) return;
      if (hearingLanguage() !== ENGLISH) {
        speakBtn.disabled = true;
        try {
          if (this.aslOther?.language !== hearingLanguage()) await addOtherLanguage(hearingLanguage());
          const { language, text } = this.aslOther;
          emitVisualToast(`Speaking aloud in ${LANGUAGES[language].name}: “${text}”`, "info");
          const sound = await this.khaya.speech(text, language);
          if (sound) this._play(sound, ttsAudio);
          else this.demoMode.speakWithBrowserTts(text);
        } catch (err) {
          showKhayaProblem("The message could not be spoken.", err);
        }
        speakBtn.disabled = false;
        return;
      }
      if (this.demoMode.isEnabled()) {
        this.demoMode.speakWithBrowserTts(this.aslResultText);
        emitVisualToast(`Speaking aloud: “${this.aslResultText}”`, "info");
        return;
      }
      emitVisualToast(`Speaking aloud: “${this.aslResultText}”`, "info");
      await this._fetchAndPlayTts(this.aslResultText, getPrefs().voice, ttsAudio);
    });

    copyBtn?.addEventListener("click", async () => {
      if (!this.aslResultText) return;
      const text = [this.aslResultText, this.aslOther?.text].filter(Boolean).join("\n");
      await navigator.clipboard?.writeText(text).catch(() => {});
      emitVisualToast("Text copied.", "success");
    });
  }

  // =========================================================================
  // TOOL 4: Text to ASL Avatar
  // =========================================================================
  _initToolAvatar() {
    const inputEl = document.getElementById("toolAvatarTextInput");
    const presetsBar = document.getElementById("toolAvatarPresetsBar");
    const avatarSel = document.getElementById("toolAvatarSelect");
    const modelSel = document.getElementById("toolAvatarModelSelect");
    const genBtn = document.getElementById("toolAvatarGenerateBtn");
    const progress = createProgress("toolAvatar");
    const videoEl = document.getElementById("toolAvatarResultVideo");
    const emptyEl = document.getElementById("toolAvatarResultEmpty");
    const replayBtn = document.getElementById("toolAvatarReplayBtn");
    const loopToggle = document.getElementById("toolAvatarLoopToggle");
    const downloadLink = document.getElementById("toolAvatarDownloadLink");
    const captionEl = document.getElementById("toolAvatarCaption");

    presetsBar?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-avatar-phrase]");
      if (btn && inputEl) {
        inputEl.value = btn.getAttribute("data-avatar-phrase") || "";
        inputEl.focus();
      }
    });

    loopToggle?.addEventListener("change", (e) => {
      if (videoEl) videoEl.loop = e.target.checked;
    });

    replayBtn?.addEventListener("click", () => {
      if (!videoEl) return;
      if (this.demoMode.isEnabled() && inputEl?.value.trim()) {
        this.demoMode.avatarRenderer.attachToVideo(videoEl);
        this.demoMode.avatarRenderer.signText(inputEl.value.trim());
        return;
      }
      videoEl.currentTime = 0;
      videoEl.play().catch(() => {});
    });

    genBtn?.addEventListener("click", () => {
      const typed = String(inputEl?.value || "").trim();
      if (!typed) {
        emitVisualToast("Type a message or choose a quick phrase first.", "warning");
        return;
      }
      const language = getPhrases().includes(typed) ? ENGLISH : hearingLanguage(); // quick phrases are in English

      let text = typed; // what the avatar signs, always English
      downloadLink?.classList.add("d-none");
      const showSignedText = () => {
        if (!captionEl) return;
        captionEl.textContent = `“${text}”`;
        if (language !== ENGLISH) captionEl.append(otherLanguageLine({ language, text: typed, ...this._exampleMark() }));
        captionEl.classList.remove("d-none");
      };

      const label = language === ENGLISH ? "Sending your message…" : `Putting your ${LANGUAGES[language].name} into English…`;
      runWithProgress({ button: genBtn, progress, label }, async () => {
        if (language !== ENGLISH) {
          text = await this.khaya.translate(typed, language, ENGLISH);
          if (progress.cancelRequested) throw new CanceledError("Cancelled. No video was made.");
        }
        if (this.demoMode.isEnabled()) {
          await this._runExample("avatar", text, progress);
          if (videoEl) {
            videoEl.classList.remove("d-none");
            emptyEl?.classList.add("d-none");
            this.demoMode.avatarRenderer.attachToVideo(videoEl);
            this.demoMode.avatarRenderer.signText(text);
          }
          showSignedText();
          if (replayBtn) replayBtn.disabled = false;
          return;
        }

        const { video_url: videoUrl } = await runJob({
          submitUrl: "/api/avatar/generate",
          base: "/api/avatar",
          body: {
            text,
            avatar: avatarSel?.value || getPrefs().avatar || "default-female",
            model: modelSel?.value || getPrefs().slgModel || "slg.3.md",
            ...backgroundRequest(getPrefs()),
          },
          progress,
        });
        if (!videoUrl) throw new Error("Sign-Speak did not return a video. Please try again.");

        if (videoEl) {
          videoEl.srcObject = null;
          videoEl.src = videoUrl;
          videoEl.loop = Boolean(loopToggle?.checked);
          videoEl.classList.remove("d-none");
          emptyEl?.classList.add("d-none");
          videoEl.play().catch(() => {});
        }
        showSignedText();
        if (replayBtn) replayBtn.disabled = false;
        if (downloadLink) {
          downloadLink.href = videoUrl;
          downloadLink.classList.remove("d-none");
        }
      });
    });
  }

  // =========================================================================
  // TOOL 5: English Text to Speech
  // =========================================================================
  _initToolTts() {
    const inputEl = document.getElementById("toolTtsInput");
    const charCountEl = document.getElementById("toolTtsCharCount");
    const presetsBar = document.getElementById("toolTtsPresetsBar");
    const voiceSel = document.getElementById("toolTtsVoiceSelect");
    const speakBtn = document.getElementById("toolTtsSpeakBtn");
    const replayBtn = document.getElementById("toolTtsReplayBtn");
    const downloadLink = document.getElementById("toolTtsDownloadLink");
    const statusIcon = document.getElementById("toolTtsStatusIcon");
    const statusText = document.getElementById("toolTtsStatusText");
    const player = document.getElementById("toolTtsAudioPlayer");
    const captionEl = document.getElementById("toolTtsCaption");

    // Words and movement show what is being said, and when it has finished
    const setSpeaking = (speaking, label) => {
      statusIcon?.classList.toggle("speaking", speaking);
      if (statusText) statusText.textContent = label;
    };
    player?.addEventListener("play", () => setSpeaking(true, "Speaking now"));
    player?.addEventListener("pause", () => setSpeaking(false, player.ended ? "Finished speaking" : "Paused"));
    player?.addEventListener("ended", () => setSpeaking(false, "Finished speaking"));
    const speakDemo = (text) => {
      setSpeaking(true, "Speaking now");
      this.demoMode.speakWithBrowserTts(text, {
        onEnd: () => {
          setSpeaking(false, "Finished speaking");
          if (replayBtn) replayBtn.disabled = false;
        },
      });
    };

    const translateToggle = document.getElementById("toolTtsTranslateToggle");
    translateToggle.addEventListener("change", () => this.syncLanguage(hearingLanguage()));

    /** What is said in another language, and its voice (nothing in Demo Mode). */
    const prepareLocal = async (typed, language) => {
      const translate = translateToggle.checked || getPhrases().includes(typed); // quick phrases are in English
      if (translate) setSpeaking(false, `Putting it into ${LANGUAGES[language].name}…`);
      const text = translate ? await this.khaya.translate(typed, ENGLISH, language) : typed;
      const other = translate ? { language: ENGLISH, text: typed, ...this._exampleMark() } : null;
      showResult(captionEl, text, { language, other });
      setSpeaking(false, "Getting the voice ready…");
      return { text, sound: await this.khaya.speech(text, language) };
    };

    const updateCount = () => {
      if (charCountEl && inputEl) {
        charCountEl.textContent = `${inputEl.value.length.toLocaleString()} / 4,096`;
      }
    };
    inputEl?.addEventListener("input", updateCount);

    presetsBar?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-tts-phrase]");
      if (btn && inputEl) {
        inputEl.value = btn.getAttribute("data-tts-phrase") || "";
        updateCount();
        speakBtn?.click();
      }
    });

    replayBtn?.addEventListener("click", () => {
      if (this.demoMode.isEnabled() && hearingLanguage() !== ENGLISH) {
        speakBtn?.click();
        return;
      }
      if (this.demoMode.isEnabled() && inputEl?.value.trim()) {
        showResult(captionEl, inputEl.value.trim());
        speakDemo(inputEl.value.trim());
        return;
      }
      if (player && player.src) {
        player.currentTime = 0;
        player.play().catch(() => {});
      }
    });

    speakBtn?.addEventListener("click", async () => {
      const text = String(inputEl?.value || "").trim();
      if (!text) {
        emitVisualToast("Type a message first.", "warning");
        return;
      }

      const language = hearingLanguage();
      if (language === ENGLISH) showResult(captionEl, text);
      if (language === ENGLISH && this.demoMode.isEnabled()) {
        speakDemo(text);
        return;
      }

      speakBtn.disabled = true;
      setSpeaking(false, "Getting the voice ready…");
      try {
        let objectUrl;
        if (language === ENGLISH) {
          objectUrl = await this._fetchAndPlayTts(text, voiceSel?.value || "default-female", player);
        } else {
          const local = await prepareLocal(text, language);
          if (!local.sound) {
            speakDemo(local.text);
            return;
          }
          objectUrl = this._play(local.sound, player);
        }
        if (objectUrl) {
          if (this.ttsObjectUrl) URL.revokeObjectURL(this.ttsObjectUrl);
          this.ttsObjectUrl = objectUrl;
          if (replayBtn) replayBtn.disabled = false;
          if (downloadLink) {
            downloadLink.href = objectUrl;
            downloadLink.classList.remove("d-none");
          }
        } else {
          setSpeaking(false, "Not spoken. See the message above");
        }
      } catch (err) {
        setSpeaking(false, "Not spoken");
        showKhayaProblem("The message could not be spoken.", err);
      } finally {
        speakBtn.disabled = false;
      }
    });
  }

  async _fetchAndPlayTts(text, voice, audioEl) {
    const resp = await fetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, voice: voice || "default-female" }),
    });
    if (!resp.ok) {
      const errData = await resp.json().catch(() => ({}));
      emitGlobalAlert(serverMessage(errData) || `The message could not be spoken (error ${resp.status}).`, {
        variant: resp.status === 402 ? "warning" : "danger",
        suggestDemo: Boolean(errData?.suggest_demo || resp.status === 402),
      });
      return null;
    }
    return this._play(await resp.blob(), audioEl);
  }

  _play(sound, audioEl) {
    const objectUrl = URL.createObjectURL(sound);
    if (audioEl) {
      audioEl.src = objectUrl;
      audioEl.classList.remove("d-none");
      audioEl.play().catch(() => {});
    }
    return objectUrl;
  }

  // =========================================================================
  // TOOL 6: Speech to English Text
  // =========================================================================
  _initToolStt() {
    const recordBtn = document.getElementById("toolSttRecordBtn");
    const stopBtn = document.getElementById("toolSttStopBtn");
    const recTimerEl = document.getElementById("toolSttRecTimer");
    const fileInput = document.getElementById("toolSttFileInput");
    const liveToggleBtn = document.getElementById("toolSttLiveToggleBtn");
    const liveLabel = document.getElementById("toolSttLiveLabel");
    const fileInfo = document.getElementById("toolSttFileInfo");
    const transcribeBtn = document.getElementById("toolSttTranscribeBtn");
    const progress = createProgress("toolStt");
    const uploads = createUploads("toolSttDeleteFileBtn", "recording");
    const statusBadge = document.getElementById("toolSttStatusBadge");
    const resultTextEl = document.getElementById("toolSttResultText");
    const copyBtn = document.getElementById("toolSttCopyBtn");
    const downloadBtn = document.getElementById("toolSttDownloadBtn");

    const selectAudioFile = (file) => {
      this.sttFile = file;
      if (transcribeBtn) transcribeBtn.disabled = !file;
      if (fileInfo && file) {
        const kb = Math.max(1, Math.round(file.size / 1024));
        fileInfo.textContent = `Ready to turn into text: ${file.name} (${kb} KB)`;
      }
    };

    fileInput?.addEventListener("change", (e) => {
      const f = e.target.files?.[0];
      if (f) selectAudioFile(f);
    });

    recordBtn?.addEventListener("click", async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        this.sttStream = stream;
        const chunks = [];
        this.sttRecorder = new MediaRecorder(stream);
        this.sttRecorder.ondataavailable = (ev) => {
          if (ev.data?.size > 0) chunks.push(ev.data);
        };
        this.sttRecorder.onstop = () => {
          stream.getTracks().forEach((t) => t.stop());
          this.sttStream = null;
          const blob = new Blob(chunks, { type: "audio/webm" });
          selectAudioFile(new File([blob], `speech-${Date.now()}.webm`, { type: "audio/webm" }));
          recordBtn.classList.remove("d-none");
          stopBtn?.classList.add("d-none");
          if (this.sttRecTimer) clearInterval(this.sttRecTimer);
          if (statusBadge) statusBadge.textContent = "Recording ready";
        };
        this.sttRecorder.start();

        let sec = 0;
        if (recTimerEl) recTimerEl.textContent = "0s";
        this.sttRecTimer = setInterval(() => {
          sec += 1;
          if (recTimerEl) recTimerEl.textContent = `${sec}s`;
        }, 1000);

        recordBtn.classList.add("d-none");
        stopBtn?.classList.remove("d-none");
        if (statusBadge) statusBadge.textContent = "Recording…";
      } catch (err) {
        if (this.demoMode.isEnabled()) {
          const fakeBlob = new Blob(["demo-audio"], { type: "audio/webm" });
          selectAudioFile(new File([fakeBlob], "demo-speech.webm", { type: "audio/webm" }));
          emitVisualToast("An example recording is loaded. Choose Turn recording into text.", "info");
        } else {
          emitGlobalAlert(`The microphone could not be opened (${err.message}). You can choose a sound file instead.`, {
            variant: "warning",
            suggestDemo: true,
          });
        }
      }
    });

    stopBtn?.addEventListener("click", () => {
      if (this.sttRecorder && this.sttRecorder.state !== "inactive") {
        this.sttRecorder.stop();
      }
    });

    // Optional Live Mic Captions (Web Speech API / Demo fallback)
    liveToggleBtn?.addEventListener("click", () => {
      if (this.liveSttActive) {
        this.liveSttActive = false;
        this.speechRecognition?.stop();
        if (liveLabel) liveLabel.textContent = "Start live captions";
        if (statusBadge) statusBadge.textContent = "Ready";
        return;
      }

      if (this.demoMode.isEnabled()) {
        this.sttResultText = "This is an example. When people speak near you, their words appear here.";
        showResult(resultTextEl, this.sttResultText);
        if (copyBtn) copyBtn.disabled = false;
        if (downloadBtn) downloadBtn.disabled = false;
        if (statusBadge) statusBadge.textContent = "Example";
        return;
      }

      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SpeechRec) {
        emitVisualToast("This browser has no live captions. Use Chrome or Edge, or record and turn it into text.", "info");
        return;
      }

      const rec = new SpeechRec();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = "en-US";
      let finalTranscript = "";

      rec.onresult = (event) => {
        let interim = "";
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const chunk = event.results[i][0].transcript;
          if (event.results[i].isFinal) finalTranscript += `${chunk} `;
          else interim += chunk;
        }
        this.sttResultText = `${finalTranscript}${interim}`.trim();
        showResult(resultTextEl, this.sttResultText || "Listening…");
        if (copyBtn) copyBtn.disabled = !this.sttResultText;
        if (downloadBtn) downloadBtn.disabled = !this.sttResultText;
      };
      rec.onerror = (event) => {
        if (event.error === "no-speech" || event.error === "aborted") return;
        emitGlobalAlert(
          event.error === "not-allowed"
            ? "Your browser blocked the microphone. Allow it in the site settings, then start live captions again."
            : `Live captions stopped (${event.error}). You can record and turn it into text instead.`,
          { variant: "warning" },
        );
      };
      rec.onend = () => {
        this.liveSttActive = false;
        if (liveLabel) liveLabel.textContent = "Start live captions";
        if (statusBadge) statusBadge.textContent = "Stopped";
      };

      this.speechRecognition = rec;
      this.liveSttActive = true;
      rec.start();
      if (liveLabel) liveLabel.textContent = "Stop live captions";
      if (statusBadge) statusBadge.textContent = "Listening…";
    });

    const transcribeLocal = async (language) => {
      const translate = document.getElementById("toolSttTranslateToggle").checked;
      const heard = await this.khaya.transcribe(this.sttFile, language, { translate });
      const { local, english } = heard || {};
      this.sttResultText = [english, local].filter(Boolean).join("\n") || "No speech was found in this recording.";
      if (english) showResult(resultTextEl, english, { other: { language, text: local, ...this._exampleMark() } });
      else showResult(resultTextEl, this.sttResultText, heard ? { language } : {});
      if (heard?.problem) showKhayaProblem("The text could not be put into English.", heard.problem);
      if (statusBadge) statusBadge.textContent = "Finished";
      if (copyBtn) copyBtn.disabled = false;
      if (downloadBtn) downloadBtn.disabled = false;
    };

    transcribeBtn?.addEventListener("click", () => {
      if (!this.sttFile && !this.demoMode.isEnabled()) return;
      const language = hearingLanguage();
      if (language !== ENGLISH) {
        const label = `Turning ${LANGUAGES[language].name} into text…`;
        runWithProgress({ button: transcribeBtn, progress, label }, () => transcribeLocal(language));
        return;
      }
      runWithProgress({ button: transcribeBtn, progress, uploads, label: "Uploading your recording…" }, async () => {
        const result = this.demoMode.isEnabled()
          ? await this._runExample("transcribe", this.sttFile?.name || "demo.webm", progress)
          : await runFileJob({
              submitUrl: "/api/transcribe/audio",
              base: "/api/transcribe",
              file: this.sttFile,
              model: "asr.1",
              progress,
              uploads,
            });

        this.sttResultText = result.text || "No speech was found in this recording.";
        uploads.add(result.file_id);
        showResult(resultTextEl, this.sttResultText);
        if (statusBadge) statusBadge.textContent = "Finished";
        if (copyBtn) copyBtn.disabled = false;
        if (downloadBtn) downloadBtn.disabled = false;
      });
    });

    copyBtn?.addEventListener("click", async () => {
      if (!this.sttResultText) return;
      await navigator.clipboard?.writeText(this.sttResultText).catch(() => {});
      emitVisualToast("Text copied.", "success");
    });

    downloadBtn?.addEventListener("click", () => {
      if (!this.sttResultText) return;
      downloadTextFile(`visualhandgh-transcript-${Date.now()}.txt`, this.sttResultText);
    });
  }
}
