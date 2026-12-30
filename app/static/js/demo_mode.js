/**
 * VisualHandGH — Zero-Credit Demo Mode Simulator
 *
 * Renders an animated Canvas-streamed ASL Signing Avatar so live avatar playback
 * AND Picture-in-Picture (PiP) work seamlessly with zero API keys or credits.
 */

const DEMO_ASL_SENTENCES = [
  "Hi! Nice to meet you. Thanks for chatting with me today.",
  "Could you please repeat that a little slower so I can follow?",
  "I prefer meeting at the coffee shop near the library at 3 PM.",
  "That sounds great! Let me double check my calendar.",
];

const DEMO_SPEECH_SENTENCES = [
  "Hey there! Welcome — it is so nice to meet you today.",
  "Sure thing, I will speak clearly and keep everything on screen.",
  "Three o'clock at the library coffee shop works great for me!",
  "Let me know whenever you are ready to head over.",
];

const DEMO_MEETING_SPEAKER_LINES = [
  "Thanks everyone for joining today's product accessibility review on Zoom.",
  "Before we wrap up the design section, does anyone have questions about the caption layout?",
  "Great point — we will add high-contrast captions and floating Picture-in-Picture support.",
];

const DEMO_MEETING_DEAF_QUESTIONS = [
  "Yes, I have a question: can we make sure the shared slide deck is posted before the meeting?",
  "Could we also test Picture-in-Picture mode for the ASL signing avatar on smaller screens?",
];

const DEMO_AI_SIGNED_CHUNKS = [
  "I am preparing for a job interview as a front-end developer tomorrow.",
  "Can you give me three concise tips for explaining my accessibility projects?",
  "Please keep your answer short so the ASL avatar can sign it smoothly.",
];

// Phone call and Lecture
const DEMO_EXAMPLES = {
  caller: [
    "Good morning, this is your delivery rider. I have a parcel for you.",
    "I am at the junction near the filling station. Which house is it?",
    "No problem, I will wait at the gate for five minutes.",
  ],
  callAnswer: ["Good morning. Please come to the blue gate, house number twelve.", "Thank you. I am coming outside now."],
  lecture: [
    "Welcome everyone. Today we talk about how small habits save water at home.",
    "Fixing one dripping tap can save more than ten buckets of water in a month.",
    "Collect rain water for washing and for your plants, and keep the container covered.",
    "Next week we visit the water treatment plant, so please bring your student card.",
  ],
  lectureQuestion: ["Excuse me, what time do we meet next week?", "How can I check if my tap is leaking?"],
};

export class DemoAvatarRenderer {
  constructor() {
    this.canvas = document.createElement("canvas");
    this.canvas.width = 640;
    this.canvas.height = 480;
    this.ctx = this.canvas.getContext("2d");
    this.stream = null;
    this.rafId = null;
    this.phase = 0;
    this.activeText = "";
    this.avatarLabel = "Maya (Demo Avatar)";
    this.background = ""; // a colour chosen in Settings
    this.isSigning = false;
    this.signEndTimer = null;
    this.finishSigning = null;
  }

  setAvatarLabel(label) {
    this.avatarLabel = label || "Maya (Demo Avatar)";
    this._drawFrame();
  }

  ensureStream() {
    if (!this.rafId) {
      const tick = () => {
        this.phase += this.isSigning ? 0.14 : 0.03;
        this._drawFrame();
        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    }
    if (!this.stream && typeof this.canvas.captureStream === "function") {
      this.stream = this.canvas.captureStream(20);
    }
    return this.stream;
  }

  attachToVideo(videoEl) {
    if (!videoEl) return;
    const stream = this.ensureStream();
    if (stream && videoEl.srcObject !== stream) {
      videoEl.srcObject = stream;
      videoEl.muted = true;
      videoEl.play().catch(() => {});
    }
  }

  signText(text, { onStart, onDone } = {}) {
    const clean = String(text || "").trim();
    if (!clean) return;
    this.ensureStream();
    if (this.signEndTimer) clearTimeout(this.signEndTimer);

    this.activeText = clean;
    this.isSigning = true;
    onStart?.(clean);

    const durationMs = Math.min(5200, Math.max(2200, clean.length * 42));
    this.finishSigning = () => {
      this.isSigning = false;
      this.finishSigning = null;
      onDone?.(clean);
    };
    this.signEndTimer = setTimeout(this.finishSigning, durationMs);
  }

  stopSigning() {
    clearTimeout(this.signEndTimer);
    this.activeText = "";
    this.finishSigning?.();
  }

  drawDashboardThumb(targetCanvas, avatarName) {
    if (!targetCanvas) return;
    const ctx = targetCanvas.getContext("2d");
    if (!ctx) return;
    const w = targetCanvas.width;
    const h = targetCanvas.height;
    ctx.clearRect(0, 0, w, h);

    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, "#DCE8FB");
    grad.addColorStop(1, "#BFD5F7");
    ctx.fillStyle = this.background || grad;
    ctx.fillRect(0, 0, w, h);

    // Stylized signer silhouette
    ctx.fillStyle = "#1B2C4A";
    ctx.beginPath();
    ctx.arc(w * 0.5, h * 0.34, w * 0.16, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#1D5FD1";
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.82, w * 0.3, h * 0.28, 0, Math.PI, Math.PI * 2);
    ctx.fill();

    // Signing hands
    ctx.fillStyle = "#F59E0B";
    ctx.beginPath();
    ctx.arc(w * 0.36, h * 0.62, w * 0.08, 0, Math.PI * 2);
    ctx.arc(w * 0.64, h * 0.56, w * 0.08, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#17202E";
    ctx.font = "700 10px Inter, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText((avatarName || "Maya").split(" ")[0], w * 0.5, h * 0.94);
  }

  _drawFrame() {
    const ctx = this.ctx;
    if (!ctx) return;
    const w = this.canvas.width;
    const h = this.canvas.height;

    const bg = ctx.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, "#0F172A");
    bg.addColorStop(1, "#1E293B");
    ctx.fillStyle = this.background || bg;
    ctx.fillRect(0, 0, w, h);

    // On a chosen background the example has the colours of the real avatars, so it shows what they look like there
    const [sleeve, face, hand, handEdge] = this.background
      ? ["#100E0B", "#866259", "#866259", "#6A4A41"]
      : ["#2F6BE4", "#F8FAFC", "#FDE68A", "#F59E0B"];

    // Subtle glowing backdrop circle
    if (!this.background) {
      ctx.fillStyle = this.isSigning ? "rgba(47, 107, 228, 0.28)" : "rgba(59, 130, 246, 0.14)";
      ctx.beginPath();
      ctx.arc(w * 0.5, h * 0.44, 118 + Math.sin(this.phase) * (this.isSigning ? 8 : 2), 0, Math.PI * 2);
      ctx.fill();
    }

    // Frame the signer like the live avatars: a little space above the head, down to just below the waist
    const figH = 360; // the figure is laid out on a 640x360 grid, then zoomed into the frame
    const headTop = figH * 0.32 - 42;
    const waist = figH * 0.84;
    const pictureH = h - 64; // above the caption bar
    const headroom = pictureH * 0.08;
    const zoom = (pictureH * 0.9 - headroom) / (waist - headTop);
    ctx.save();
    ctx.translate(w * 0.5, headroom);
    ctx.scale(zoom, zoom);
    ctx.translate(-w * 0.5, -headTop);

    // Torso
    ctx.fillStyle = sleeve;
    ctx.beginPath();
    ctx.roundRect(w * 0.37, figH * 0.48, w * 0.26, waist - figH * 0.48, [36, 36, 0, 0]);
    ctx.fill();

    // Trousers, showing just below the waist
    ctx.fillStyle = "#334155";
    ctx.fillRect(w * 0.365, waist, w * 0.27, 28);
    ctx.fillStyle = "#F59E0B";
    ctx.beginPath();
    ctx.arc(w * 0.5, waist + 9, 3.5, 0, Math.PI * 2);
    ctx.fill();

    // Head
    const headTilt = this.isSigning ? Math.sin(this.phase * 0.7) * 3 : 0;
    ctx.fillStyle = face;
    ctx.beginPath();
    ctx.arc(w * 0.5 + headTilt, figH * 0.32, 42, 0, Math.PI * 2);
    ctx.fill();

    // Friendly eyes & smile
    ctx.fillStyle = "#0F172A";
    ctx.beginPath();
    ctx.arc(w * 0.5 - 13 + headTilt, figH * 0.3, 4, 0, Math.PI * 2);
    ctx.arc(w * 0.5 + 13 + headTilt, figH * 0.3, 4, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = "#0F172A";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(w * 0.5 + headTilt, figH * 0.34, 14, 0.15 * Math.PI, 0.85 * Math.PI);
    ctx.stroke();

    // Animated Signing Hands
    const leftX = w * 0.39 + Math.cos(this.phase * 1.4) * (this.isSigning ? 34 : 5);
    const leftY = figH * 0.62 + Math.sin(this.phase * 1.8) * (this.isSigning ? 26 : 4);
    const rightX = w * 0.61 + Math.sin(this.phase * 1.6) * (this.isSigning ? 36 : 5);
    const rightY = figH * 0.58 + Math.cos(this.phase * 1.3) * (this.isSigning ? 28 : 4);

    // Arms
    ctx.strokeStyle = sleeve;
    ctx.lineWidth = 14;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(w * 0.39, figH * 0.6);
    ctx.lineTo(leftX, leftY);
    ctx.moveTo(w * 0.61, figH * 0.6);
    ctx.lineTo(rightX, rightY);
    ctx.stroke();

    // Hands
    for (const [hx, hy] of [
      [leftX, leftY],
      [rightX, rightY],
    ]) {
      ctx.fillStyle = hand;
      ctx.beginPath();
      ctx.arc(hx, hy, 15, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = handEdge;
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }
    ctx.restore();

    // Who is signing, large enough to read when the frame is small
    const label = `Demo: ${this.avatarLabel.split(" (")[0]}${this.isSigning ? ", signing" : ""}`;
    ctx.font = "600 22px Inter, sans-serif";
    ctx.textAlign = "left";
    ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
    ctx.beginPath();
    ctx.roundRect(14, 14, ctx.measureText(label).width + 32, 40, 20);
    ctx.fill();
    ctx.fillStyle = "#FDE68A";
    ctx.fillText(label, 30, 42);

    // What is being signed, on up to two lines
    if (!this.activeText) return;
    ctx.font = "600 24px Inter, sans-serif";
    ctx.textAlign = "center";
    const lines = [""];
    for (const word of this.activeText.split(/\s+/)) {
      const next = `${lines.at(-1)} ${word}`.trim();
      if (ctx.measureText(next).width <= w - 48) lines[lines.length - 1] = next;
      else lines.push(word);
    }
    if (lines.length > 2) lines.splice(1, lines.length, `${lines[1]}…`);
    const barHeight = 24 + lines.length * 30;
    ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
    ctx.fillRect(0, h - barHeight, w, barHeight);
    ctx.fillStyle = "#F8FAFC";
    lines.forEach((line, n) => ctx.fillText(line, w * 0.5, h - barHeight + 36 + n * 30));
  }
}

export class DemoModeController {
  constructor() {
    this.enabled = false;
    this.avatarRenderer = new DemoAvatarRenderer();
    this.counters = {
      asl: 0,
      speech: 0,
      meetingSpeaker: 0,
      meetingQuestion: 0,
      aiSign: 0,
    };
  }

  isEnabled() {
    return this.enabled;
  }

  setEnabled(flag) {
    this.enabled = Boolean(flag);
    window.dispatchEvent(new CustomEvent("vh:demo-mode-changed", { detail: { enabled: this.enabled } }));
  }

  speakWithBrowserTts(text, { onStart, onEnd } = {}) {
    const clean = String(text || "").trim();
    if (!clean) {
      onEnd?.();
      return;
    }

    let ended = false;
    let started = false;
    // onEnd learns whether the browser really spoke: some have no voice at all
    const finish = () => {
      if (ended) return;
      ended = true;
      onEnd?.(started);
    };

    onStart?.();

    const fallbackDuration = Math.min(3500, Math.max(1200, clean.length * 45));
    const safetyTimer = setTimeout(finish, fallbackDuration + 1200);

    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(clean);
        utter.lang = "en-US";
        utter.rate = 1.0;
        utter.onstart = () => {
          started = true;
        };
        utter.onend = () => {
          clearTimeout(safetyTimer);
          finish();
        };
        utter.onerror = () => {
          started = false;
          clearTimeout(safetyTimer);
          setTimeout(finish, 900);
        };
        window.speechSynthesis.speak(utter);
        return;
      } catch {
        // Fall through to deterministic timer fallback
      }
    }

    setTimeout(() => {
      clearTimeout(safetyTimer);
      finish();
    }, fallbackDuration);
  }

  simulateAslUtterance(callbacks) {
    const sentence = DEMO_ASL_SENTENCES[this.counters.asl % DEMO_ASL_SENTENCES.length];
    this.counters.asl += 1;
    this.simulateSentence(sentence, callbacks);
  }

  simulateHearingSpeech({ onDelta, onDone }) {
    const sentence = DEMO_SPEECH_SENTENCES[this.counters.speech % DEMO_SPEECH_SENTENCES.length];
    this.counters.speech += 1;
    this.simulateSentence(sentence, { onDelta, onDone });
  }

  simulateMeetingSpeaker({ onDelta, onDone }) {
    const sentence = DEMO_MEETING_SPEAKER_LINES[this.counters.meetingSpeaker % DEMO_MEETING_SPEAKER_LINES.length];
    this.counters.meetingSpeaker += 1;
    this.simulateSentence(sentence, { onDelta, onDone });
  }

  simulateMeetingDeafQuestion({ onActivity, onDelta, onDone }) {
    const sentence = DEMO_MEETING_DEAF_QUESTIONS[this.counters.meetingQuestion % DEMO_MEETING_DEAF_QUESTIONS.length];
    this.counters.meetingQuestion += 1;
    this.simulateSentence(sentence, { onActivity, onDelta, onDone });
  }

  simulateAiSignedSentence({ onActivity, onDelta, onDone }) {
    const sentence = DEMO_AI_SIGNED_CHUNKS[this.counters.aiSign % DEMO_AI_SIGNED_CHUNKS.length];
    this.counters.aiSign += 1;
    this.simulateSentence(sentence, { onActivity, onDelta, onDone });
  }

  /** @param kind a list in DEMO_EXAMPLES */
  simulateExample(kind, callbacks) {
    const at = this.counters[kind] || 0;
    this.counters[kind] = at + 1;
    this.simulateSentence(DEMO_EXAMPLES[kind][at % DEMO_EXAMPLES[kind].length], callbacks);
  }

  simulateAiReply(provider, prompt) {
    const name = provider === "openai" ? "ChatGPT" : provider === "claude" ? "Claude" : "Gemini";
    const lower = String(prompt || "").toLowerCase();
    let reply =
      `Here is a clear ${name} demo reply designed for ASL signing. ` +
      `Start by highlighting the user impact of your work, then share one concrete accessibility feature you built. ` +
      `Ask me if you want practice follow-up questions!`;

    if (lower.includes("interview") || lower.includes("accessibility")) {
      reply =
        "Share one clear story about how your project removes a real barrier for users. " +
        "Explain your technical choices in plain terms, such as high-contrast captions and keyboard navigation. " +
        "Finish by mentioning how you tested it with real workflows.";
    } else if (lower.includes("meeting") || lower.includes("zoom") || lower.includes("teams")) {
      reply =
        "Use Meeting Bridge to capture Zoom or Teams audio directly into live captions and the floating Picture-in-Picture avatar. " +
        "Keep ASL muted until you are ready to ask a question, then unmute ASL-to-Voice cleanly.";
    } else if (lower.includes("weather") || lower.includes("coffee") || lower.includes("meet")) {
      reply =
        "That sounds like a great plan. Confirm the time and location clearly, and let your friend know you are using VisualHandGH for live captions and signing.";
    }

    return new Promise((resolve) => {
      setTimeout(() => {
        resolve({ reply, provider, demo: true });
      }, 650);
    });
  }

  simulateAsyncJob(type, inputLabel, onProgress) {
    return new Promise((resolve) => {
      onProgress?.(25, "Starting the example…");
      setTimeout(() => onProgress?.(60, "Working on it…"), 450);
      setTimeout(() => {
        onProgress?.(100, "Finished");
        if (type === "translate") {
          resolve({
            id: `demo_tx_${Date.now()}`,
            file_id: `file_demo_${Date.now()}`,
            status: "completed",
            text: "Hello! Thank you for meeting with me today. Shall we find somewhere quiet to talk?",
            demo: true,
          });
        } else if (type === "transcribe") {
          resolve({
            id: `demo_asr_${Date.now()}`,
            file_id: `file_demo_${Date.now()}`,
            status: "completed",
            text: "Welcome everyone. The meeting starts at ten, and lunch is at half past twelve.",
            demo: true,
          });
        } else {
          resolve({
            id: `demo_slg_${Date.now()}`,
            status: "completed",
            text: inputLabel,
            demo: true,
          });
        }
      }, 1050);
    });
  }

  /** One signed or spoken sentence, arriving word by word. */
  simulateSentence(sentence, { onActivity, onDelta, onDone }) {
    const words = sentence.split(" ");
    onActivity?.("signing");

    const step1 = words.slice(0, Math.max(2, Math.floor(words.length * 0.4))).join(" ");
    const step2 = words.slice(0, Math.max(3, Math.floor(words.length * 0.78))).join(" ");

    setTimeout(() => onDelta?.(step1), 160);
    setTimeout(() => onDelta?.(step2), 420);
    setTimeout(() => {
      onActivity?.("idle");
      onDone?.(sentence);
    }, 760);
  }
}
