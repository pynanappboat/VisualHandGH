/**
 * VisualHandGH — Mode 3: Sign-to-AI Assistant (Hybrid: Gemini, ChatGPT & Claude)
 *
 * - Appends finalized `slr.transcript.done` signed sentences into the editable Prompt Builder
 *   Buffer (never auto-sends, never triggers TTS).
 * - Replaces live interim preview on `slr.transcript.delta`.
 * - Explicit submission to Built-in AI (`POST /api/ai/chat`) with concise ASL-friendly replies
 *   automatically signed via live WebRTC `slg.render` (or async `/api/avatar/generate` fallback).
 * - The same screen is used by Practice (roleplay_mode.js), with its own list of messages (openThread).
 * - One-click External Platform Launchers (zero extra API keys):
 *   - ChatGPT: copies prompt & opens https://chatgpt.com/?q=<encoded>
 *   - Claude:  copies prompt & opens https://claude.ai/new?q=<encoded>
 *   - Gemini:  copies prompt, shows clear visual toast, & opens https://gemini.google.com/app
 */

import { serverMessage } from "./feedback.js";
import { copyText, emitGlobalAlert, emitVisualToast, escapeHtml, getPrefs, updatePrefs } from "./presets.js";
import { LAST_SENTENCE_MS } from "./webrtc.js";

const PROVIDER_NAMES = { gemini: "Gemini", openai: "ChatGPT", claude: "Claude" };

export class SignToAiController {
  constructor({ rtcClient, demoMode, onRecordEntry }) {
    this.rtcClient = rtcClient;
    this.demoMode = demoMode;
    this.onRecordEntry = onRecordEntry;

    this.promptCapturePaused = false;
    this.pausedAt = 0;
    this.promptSigned = false; // the question has signed sentences in it
    this.isSending = false;
    this.history = [];
    this.role = null; // set while Practice is open
    this.thread = "sign-to-ai";
    this.threads = {}; // the messages of the other mode, while it is not on screen
    this.aiProviders = { gemini: false, openai: false, claude: false };

    this.els = {
      signStateBadge: document.getElementById("aiSignStateBadge"),
      signStateText: document.getElementById("aiSignStateText"),
      localCamVideo: document.getElementById("aiLocalCamVideo"),
      camEmpty: document.getElementById("aiCamEmpty"),
      interimText: document.getElementById("aiInterimText"),
      promptBuffer: document.getElementById("aiPromptBuffer"),
      pauseSigningBtn: document.getElementById("aiPauseSigningBtn"),
      pauseSigningLabel: document.getElementById("aiPauseSigningLabel"),
      clearPromptBtn: document.getElementById("aiClearPromptBtn"),
      providerSelect: document.getElementById("aiProviderSelect"),
      sendBuiltInBtn: document.getElementById("aiSendBuiltInBtn"),
      launchChatGptBtn: document.getElementById("aiLaunchChatGptBtn"),
      launchClaudeBtn: document.getElementById("aiLaunchClaudeBtn"),
      launchGeminiBtn: document.getElementById("aiLaunchGeminiBtn"),
      thinkingBadge: document.getElementById("aiThinkingBadge"),
      autoSignToggle: document.getElementById("aiAutoSignToggle"),
      avatarVideo: document.getElementById("aiAvatarVideo"),
      avatarEmpty: document.getElementById("aiAvatarEmpty"),
      avatarRenderBadge: document.getElementById("aiAvatarRenderingBadge"),
      chatLog: document.getElementById("aiChatLog"),
    };

    this._bindEvents();
    this._syncPrefs();
  }

  _bindEvents() {
    this.els.pauseSigningBtn?.addEventListener("click", () => {
      this.setSigningPaused(!this.promptCapturePaused);
    });

    this.els.clearPromptBtn?.addEventListener("click", () => {
      if (this.els.promptBuffer) this.els.promptBuffer.value = "";
      this.promptSigned = false;
      if (this.els.interimText) this.els.interimText.textContent = "Waiting for signs…";
    });

    // Like a signed sentence, a ready question is only added: the user sends it
    document.getElementById("aiReadyQuestions")?.addEventListener("click", (e) => {
      const question = e.target.closest("[data-ai-question]")?.dataset.aiQuestion;
      const area = this.els.promptBuffer;
      if (!question || !area) return;
      if (!area.value.includes(question)) this._addToPrompt(question); // a second tap does not write it twice
      area.scrollIntoView({ block: "nearest" }); // on a phone the drawer is below the question
    });

    this.els.providerSelect?.addEventListener("change", (e) => {
      updatePrefs({ aiProvider: e.target.value });
    });

    this.els.sendBuiltInBtn?.addEventListener("click", () => this.sendToBuiltInAi());

    this.els.launchChatGptBtn?.addEventListener("click", () => this.launchExternal("chatgpt"));
    this.els.launchClaudeBtn?.addEventListener("click", () => this.launchExternal("claude"));
    this.els.launchGeminiBtn?.addEventListener("click", () => this.launchExternal("gemini"));

    this.els.chatLog?.addEventListener("click", (e) => {
      const replayBtn = e.target.closest("[data-replay-asl]");
      if (replayBtn) {
        const text = replayBtn.getAttribute("data-replay-asl") || "";
        this._signReplyInAsl(text);
        return;
      }
      const copyBtn = e.target.closest("[data-copy-reply]");
      if (copyBtn) {
        copyText(copyBtn.getAttribute("data-copy-reply") || "", "Answer copied.");
      }
    });

    window.addEventListener("vh:prefs-changed", () => this._syncPrefs());
  }

  _syncPrefs() {
    const prefs = getPrefs();
    if (this.els.providerSelect && prefs.aiProvider) {
      this.els.providerSelect.value = prefs.aiProvider;
    }
    if (this.els.autoSignToggle) {
      this.els.autoSignToggle.checked = prefs.autoSignAi !== false;
    }
  }

  setProviderAvailability(providers = {}) {
    this.aiProviders = {
      gemini: Boolean(providers.gemini),
      openai: Boolean(providers.openai),
      claude: Boolean(providers.claude),
    };
    if (!this.els.providerSelect) return;

    const current = this.els.providerSelect.value || getPrefs().aiProvider || "gemini";
    this.els.providerSelect.innerHTML = Object.entries(PROVIDER_NAMES)
      .map(([id, name]) => {
        const statusLabel = this.aiProviders[id] || this.demoMode?.isEnabled() ? "" : " (not set up)";
        return `<option value="${id}" ${id === current ? "selected" : ""}>${name}${statusLabel}</option>`;
      })
      .join("");
  }

  onModeActivated() {
    // Mute microphone by default in Sign-to-AI mode so room speech never interferes
    this.rtcClient.setUserMicMuted(true);
    this.setSigningPaused(false);
    if (this.demoMode?.isEnabled()) {
      this.demoMode.avatarRenderer.attachToVideo(this.els.avatarVideo);
      this.els.avatarEmpty?.classList.add("d-none");
    }
  }

  attachLocalCamera(stream) {
    if (!this.els.localCamVideo) return;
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
      this.els.avatarVideo.srcObject = null;
      this.els.avatarEmpty?.classList.remove("d-none");
    }
  }

  setAvatarRendering(active) {
    this.els.avatarRenderBadge?.classList.toggle("d-none", !active);
  }

  setSigningPaused(paused) {
    if (paused && !this.promptCapturePaused) this.pausedAt = Date.now();
    this.promptCapturePaused = Boolean(paused);
    this.rtcClient.setLocalVideoGated(this.promptCapturePaused);

    if (this.els.pauseSigningLabel) {
      this.els.pauseSigningLabel.textContent = this.promptCapturePaused ? "Continue signing" : "Pause signing";
    }
    this._updateSignStateBadge(this.promptCapturePaused ? "paused" : "idle");
  }

  handleSignActivity(state) {
    if (this.promptCapturePaused) return;
    this._updateSignStateBadge(state);
  }

  _updateSignStateBadge(state) {
    if (!this.els.signStateBadge || !this.els.signStateText) return;
    this.els.signStateBadge.classList.remove("vh-badge-live", "vh-badge-warning", "vh-badge-idle");

    if (state === "signing") {
      this.els.signStateBadge.classList.add("vh-badge-live");
      this.els.signStateText.textContent = "Seeing your signs";
    } else if (state === "paused") {
      this.els.signStateBadge.classList.add("vh-badge-warning");
      this.els.signStateText.textContent = "Signing paused";
    } else {
      this.els.signStateBadge.classList.add("vh-badge-idle");
      this.els.signStateText.textContent = "Ready to sign";
    }
  }

  // The camera picture sent while paused is black, so text that arrives just after pausing was signed before it
  _ignoresSigning() {
    return this.promptCapturePaused && Date.now() - this.pausedAt > LAST_SENTENCE_MS;
  }

  handleSlrDelta(text) {
    if (this._ignoresSigning()) return;
    if (this.els.interimText) {
      this.els.interimText.textContent = text || "Waiting for signs…";
    }
  }

  /** @param unsure the sentence may not have been signed at all (sign_check.js) */
  handleSlrDone(text, { unsure = false } = {}) {
    // STRICT BUFFER CONTRACT: Append to editable textarea, NEVER auto-send, NEVER play TTS!
    if (this._ignoresSigning()) return;
    const clean = String(text || "").trim();
    if (!clean) {
      this.handleSlrDelta(""); // Sign-Speak found nothing in the end
      return;
    }

    if (this.els.interimText) {
      this.els.interimText.textContent = unsure ? "Did you sign the last sentence? Please check it." : `Sentence added. Sign more, or send your ${this.role ? "reply" : "question"}.`;
    }

    this._addToPrompt(clean);
    this.promptSigned = true;
  }

  _addToPrompt(text) {
    const area = this.els.promptBuffer;
    if (!area) return;
    const existing = area.value.trim();
    area.value = existing ? `${existing} ${text}` : text;
    area.scrollTop = area.scrollHeight; // the new words are at the end
    area.classList.add("vh-buffer-flash");
    setTimeout(() => area.classList.remove("vh-buffer-flash"), 700);
  }

  async sendToBuiltInAi() {
    if (this.isSending) return;
    const prompt = String(this.els.promptBuffer?.value || "").trim();
    const { role } = this;
    if (!prompt) {
      emitVisualToast(role ? "Sign or type your reply first." : "Sign or type a question first.", "warning");
      return;
    }
    if (role && !role.isReady()) {
      emitVisualToast(role.notReady, "info");
      return;
    }

    this._appendChatBubble("user", prompt);
    const signed = this.promptSigned;
    this.onRecordEntry?.(role ? role.you(signed) : signed ? "Your question (ASL)" : "Your question (typed)", prompt);
    this.promptSigned = false;
    if (this.els.promptBuffer) this.els.promptBuffer.value = "";

    const reply = await this.say({
      prompt: role ? role.wrap(prompt) : prompt,
      history: this.history.slice(-10),
      demoReply: role?.demoReply,
      them: role?.them(),
    });
    if (reply) {
      this.remember(prompt, reply);
      role?.onTurn(prompt, reply);
    } else {
      // Restore prompt so the user can immediately use an external launcher without re-signing!
      if (this.els.promptBuffer) this.els.promptBuffer.value = prompt;
      this.promptSigned = signed;
    }
  }

  /**
   * Ask the AI, show the answer in the list and let the avatar sign it. Returns the answer, or null if there is none.
   * @param them who is answering, when it is not simply the AI assistant: { name, record }
   */
  async say({ prompt, history = [], demoReply = null, them = null }) {
    if (this.isSending) return null;
    this.isSending = true;
    this._setThinking(true);
    const { thread } = this;
    try {
      const data = await this.ask(prompt, { history, demoReply });
      if (!data) return null;
      if (thread !== this.thread) return null; // the user went to the other mode in the meantime
      this._appendChatBubble("assistant", data.reply, { ...data, name: them?.name });
      this.onRecordEntry?.(them?.record || `AI answer (${PROVIDER_NAMES[data.provider] || "Gemini"})`, data.reply);
      if (this.els.autoSignToggle?.checked) this._signReplyInAsl(data.reply);
      return data.reply;
    } finally {
      this.isSending = false;
      this._setThinking(false);
    }
  }

  /**
   * One question to the AI assistant: { reply, provider, demo }. Null if there is no answer; the reason is then on the page.
   * @param anyProvider use whichever assistant is set up, for modes without the list to choose from
   */
  async ask(prompt, { history = [], demoReply = null, anyProvider = this.thread !== "sign-to-ai" } = {}) {
    const provider = this._provider(anyProvider);
    if (this.demoMode?.isEnabled()) {
      const example = await this.demoMode.simulateAiReply(provider, prompt);
      return demoReply ? { ...example, reply: demoReply() } : example;
    }
    try {
      const resp = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider, prompt, history }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const notSetUp = data?.error?.code === "ai_provider_not_configured" && anyProvider;
        const msg = notSetUp ? "No AI assistant is set up yet. In Demo Mode you can try this with example answers." : serverMessage(data);
        emitGlobalAlert(msg || `The AI assistant did not answer (error ${resp.status}).`, {
          variant: "warning",
          suggestDemo: Boolean(data?.suggest_demo),
        });
        return null;
      }
      const reply = String(data?.reply || "").trim();
      return reply ? { reply, provider: data.provider || provider, demo: Boolean(data.demo) } : null;
    } catch (err) {
      emitGlobalAlert(`The AI assistant could not be reached. ${err.message}`, { variant: "danger", suggestDemo: true });
      return null;
    }
  }

  _provider(anyProvider) {
    const chosen = this.els.providerSelect?.value || "gemini";
    if (!anyProvider || this.aiProviders[chosen]) return chosen;
    return Object.keys(this.aiProviders).find((id) => this.aiProviders[id]) || chosen;
  }

  remember(prompt, reply) {
    this.history.push({ role: "user", content: prompt }, { role: "assistant", content: reply });
  }

  /** Show the messages of this mode and put the others away. @param role what Practice needs (roleplay_mode.js) */
  openThread(name, role = null) {
    this.role = role;
    if (name === this.thread) return;
    const { chatLog, promptBuffer } = this.els;
    this.threads[this.thread] = { history: this.history, bubbles: [...chatLog.childNodes], prompt: promptBuffer.value, signed: this.promptSigned };
    this.thread = name;
    const kept = this.threads[name];
    this.history = kept?.history || [];
    promptBuffer.value = kept?.prompt || "";
    this.promptSigned = Boolean(kept?.signed);
    if (kept) chatLog.replaceChildren(...kept.bubbles);
    else this.clearThread();
  }

  clearThread() {
    this.history = [];
    const empty = document.createElement("div");
    empty.className = "vh-chat-empty";
    empty.textContent = this.role?.empty || "Your questions and the answers appear here in writing.";
    this.els.chatLog.replaceChildren(empty);
  }

  _signReplyInAsl(text) {
    if (!text) return;
    this.els.avatarEmpty?.classList.add("d-none");
    this.rtcClient.renderAvatar(text, {
      fallbackVideoEl: this.els.avatarVideo,
      onRenderingChange: (active) => this.setAvatarRendering(active),
    });
  }

  _setThinking(active) {
    this.els.thinkingBadge?.classList.toggle("d-none", !active);
    if (this.els.sendBuiltInBtn) {
      this.els.sendBuiltInBtn.disabled = active;
    }
  }

  _appendChatBubble(role, text, { provider = "gemini", demo = false, name = "" } = {}) {
    if (!this.els.chatLog) return;
    const empty = this.els.chatLog.querySelector(".vh-chat-empty");
    if (empty) empty.remove();

    const bubble = document.createElement("div");
    bubble.className = `vh-chat-bubble ${role === "user" ? "vh-chat-user" : "vh-chat-ai"}`;

    if (role === "user") {
      bubble.innerHTML = `
        <div class="vh-chat-head">You</div>
        <div>${escapeHtml(text)}</div>
      `;
    } else {
      const providerTitle = name || PROVIDER_NAMES[provider] || "Gemini";
      const demoTag = demo ? ' <span class="vh-tag">Example</span>' : "";
      bubble.innerHTML = `
        <div class="vh-chat-head">
          <span>${escapeHtml(providerTitle)}${demoTag}</span>
          <div class="vh-btn-row">
            <button type="button" class="btn btn-sm btn-outline-secondary" data-replay-asl="${escapeHtml(text)}">
              <i class="bi bi-person-video3" aria-hidden="true"></i>Sign it again
            </button>
            <button type="button" class="btn btn-sm btn-outline-secondary" data-copy-reply="${escapeHtml(text)}">
              <i class="bi bi-clipboard" aria-hidden="true"></i>Copy
            </button>
          </div>
        </div>
        <div>${escapeHtml(text)}</div>
      `;
    }

    this.els.chatLog.appendChild(bubble);
    // Start of the newest message, so a long answer is read from its first line
    this.els.chatLog.scrollTop = bubble.offsetTop - this.els.chatLog.offsetTop - 12;
  }

  async launchExternal(platform) {
    const prompt = String(this.els.promptBuffer?.value || "").trim();
    if (!prompt) {
      emitVisualToast("Sign or type a question first.", "warning");
      return;
    }

    try {
      await navigator.clipboard?.writeText(prompt);
    } catch {
      // Clipboard may be blocked in non-HTTPS or automated contexts; still open launcher cleanly
    }

    const encoded = encodeURIComponent(prompt);
    if (platform === "chatgpt") {
      emitVisualToast("Question copied. ChatGPT opens in a new tab.", "success");
      window.open(`https://chatgpt.com/?q=${encoded}`, "_blank", "noopener,noreferrer");
    } else if (platform === "claude") {
      emitVisualToast("Question copied. Claude opens in a new tab.", "success");
      window.open(`https://claude.ai/new?q=${encoded}`, "_blank", "noopener,noreferrer");
    } else {
      emitVisualToast("Question copied. Gemini opens in a new tab: paste it there with Ctrl+V.", "info");
      window.open("https://gemini.google.com/app", "_blank", "noopener,noreferrer");
    }
  }
}
