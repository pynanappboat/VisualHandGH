/**
 * VisualHandGH — LocalStorage Persistence, Personalization, Everyday Phrases & Session History
 * Zero database or login wall required.
 */

const PREFS_KEY = "vh_prefs_v1";
const PHRASES_KEY = "vh_phrases_v1";
const SESSIONS_KEY = "vh_sessions_v1";
const COLOR_SCHEME_KEY = "vh_color_scheme";

export const ENGLISH = "eng";

/** What a hearing person can speak or read. `tag` is for the page's lang attribute. */
export const LANGUAGES = Object.freeze({
  [ENGLISH]: { name: "English", tag: "en" }, // Sign-Speak
  twi: { name: "Asante Twi", tag: "tw" }, // these four: Khaya AI
  fat: { name: "Fante", tag: "fat" },
  gaa: { name: "Ga", tag: "gaa" },
  ewe: { name: "Ewe", tag: "ee" },
});

const SIZES = ["small", "normal", "large", "xlarge"];

export const DEFAULT_PREFS = Object.freeze({
  avatar: "default-female",
  avatarBackground: "", // "" keeps the avatar's own background, or a colour such as "#bfdcff"
  clearBackground: true, // use a lighter shade when a colour would hide the signing
  slgModel: "slg.3.md",
  slrModel: "iris.5.glance",
  voice: "default-female", // in English
  hearingLanguage: ENGLISH, // what the hearing person speaks
  khayaVoice: "female", // in the other languages: female | male_low | male_high
  fontSize: "normal", // the whole app except captions: one of SIZES
  captionSize: "normal", // what people say and sign: one of SIZES
  theme: "light", // light | dark | system
  showCaptions: true, // read what others say
  autoSpeak: true,
  speakCheck: "wait", // before signed text is spoken: wait (3 seconds) | ask (every time) | now (at once)
  autoSign: true,
  autoSignAi: true,
  aiProvider: "gemini",
  preferredAudioInput: "",
  preferredAudioOutput: "",
  preferredMicInput: "", // Phone call and Lecture. "" is the usual microphone.
  phoneIntro: "Hello, I am Deaf and using VisualHandGH live sign interpreter. Please speak clearly and pause briefly after each sentence.",
  demoMode: false,
  sidebarCollapsed: false,
  toolsDrawerOpen: true, // Quick Tools and Replies, in the three main types of conversation
  holdMessages: false, // keep updates open until closed
});

export const DEFAULT_PHRASES = Object.freeze([
  "Hi! Nice to meet you!",
  "Could you repeat that a little slower?",
  "One moment, let me sign that.",
  "Where would you like to meet?",
  "Thanks so much, have a great day!",
]);

// Example conversations, shown only in Demo Mode
const SAMPLE_SESSIONS = Object.freeze([
  {
    id: "sess_sample_1",
    timestamp: "2:45 PM",
    conversation: "Coffee Chat (Alex)",
    mode: "side-by-side",
    duration: "5m 12s",
    aslCount: 18,
    speechCount: 14,
    status: "Completed",
    entries: [
      { time: "2:45 PM", speaker: "Signer (ASL)", text: "Hi Alex! Good to see you. How was your morning?" },
      { time: "2:46 PM", speaker: "Partner (speech)", text: "Hey! It was great, thanks. Want to grab an iced latte?" },
      { time: "2:47 PM", speaker: "Signer (ASL)", text: "Yes please! Oat milk latte sounds perfect." },
    ],
  },
  {
    id: "sess_sample_2",
    timestamp: "1:15 PM",
    conversation: "Zoom Meeting Bridge",
    mode: "meeting-bridge",
    duration: "5m 45s",
    aslCount: 14,
    speechCount: 12,
    status: "Completed",
    entries: [
      { time: "1:15 PM", speaker: "Meeting (speech)", text: "Welcome everyone to the Q4 accessibility design review." },
      { time: "1:17 PM", speaker: "Your question (ASL)", text: "Could you share the link to the latest Figma prototype in chat?" },
      { time: "1:18 PM", speaker: "Meeting (speech)", text: "Great question — pasting the prototype link into the chat right now." },
    ],
  },
  {
    id: "sess_sample_3",
    timestamp: "11:20 AM",
    conversation: "Sign-to-AI (Gemini)",
    mode: "sign-to-ai",
    duration: "4m 10s",
    aslCount: 11,
    speechCount: 9,
    status: "Completed",
    entries: [
      { time: "11:20 AM", speaker: "Your question (ASL)", text: "Give me three quick tips for good webcam lighting when signing ASL." },
      { time: "11:20 AM", speaker: "AI answer (Gemini)", text: "Face a soft front light like a window or desk lamp so your hands and expressions stay bright. Avoid bright windows behind you, and wear a solid shirt that contrasts with your skin tone." },
    ],
  },
]);

function safeRead(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function safeWrite(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota / privacy mode errors gracefully
  }
}

export function getPrefs() {
  const stored = safeRead(PREFS_KEY, {}) || {};
  // Text and captions once had one size. Whoever chose a size then keeps it for both.
  const captionSize = stored.fontSize || DEFAULT_PREFS.captionSize;
  return { ...DEFAULT_PREFS, captionSize, ...(typeof stored === "object" ? stored : {}) };
}

export function updatePrefs(patch) {
  const next = { ...getPrefs(), ...patch };
  safeWrite(PREFS_KEY, next);
  applyThemeAndTypography(next);
  window.dispatchEvent(new CustomEvent("vh:prefs-changed", { detail: next }));
  return next;
}

/** Settings go back to how they started. Phrases, conversations and Demo Mode are left alone, and so is the text for phone calls. */
export function resetPrefs() {
  const { demoMode, sidebarCollapsed, toolsDrawerOpen, phoneIntro } = getPrefs();
  return updatePrefs({ ...DEFAULT_PREFS, demoMode, sidebarCollapsed, toolsDrawerOpen, phoneIntro });
}

export function applyThemeAndTypography(prefs = getPrefs()) {
  const meta = document.querySelector('meta[name="color-scheme"]');
  const theme = prefs.theme || "system";

  try {
    if (theme === "dark" || theme === "light" || theme === "system") {
      localStorage.setItem(COLOR_SCHEME_KEY, theme);
    } else {
      localStorage.removeItem(COLOR_SCHEME_KEY);
    }
  } catch {
    // Ignore storage write errors
  }

  if (theme === "dark") {
    if (meta) meta.setAttribute("content", "dark");
    document.documentElement.setAttribute("data-bs-theme", "dark");
    document.documentElement.setAttribute("data-vh-theme", "dark");
  } else if (theme === "light") {
    if (meta) meta.setAttribute("content", "light");
    document.documentElement.setAttribute("data-bs-theme", "light");
    document.documentElement.setAttribute("data-vh-theme", "light");
  } else {
    if (meta) meta.setAttribute("content", "light dark");
    const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    document.documentElement.setAttribute("data-bs-theme", prefersDark ? "dark" : "light");
    document.documentElement.setAttribute("data-vh-theme", "system");
  }

  const known = (size) => (SIZES.includes(size) ? size : "normal");
  document.documentElement.setAttribute("data-vh-font", known(prefs.fontSize));
  document.documentElement.setAttribute("data-vh-caption-size", known(prefs.captionSize));
  document.documentElement.setAttribute("data-vh-captions", prefs.showCaptions === false ? "off" : "on");
}

export function getPhrases() {
  const stored = safeRead(PHRASES_KEY, null);
  if (Array.isArray(stored)) {
    return stored.filter((item) => typeof item === "string" && item.trim().length > 0);
  }
  return [...DEFAULT_PHRASES];
}

export function savePhrases(list) {
  const clean = list.map((s) => String(s || "").trim()).filter(Boolean);
  safeWrite(PHRASES_KEY, clean);
  window.dispatchEvent(new CustomEvent("vh:phrases-changed", { detail: clean }));
  return clean;
}

export function addPhrase(text) {
  const clean = String(text || "").trim();
  if (!clean) return getPhrases();
  const list = getPhrases();
  if (!list.includes(clean)) {
    list.unshift(clean);
  }
  return savePhrases(list);
}

export function editPhrase(index, newText) {
  const clean = String(newText || "").trim();
  if (!clean) return getPhrases();
  const list = getPhrases();
  if (index >= 0 && index < list.length) {
    list[index] = clean;
  }
  return savePhrases(list);
}

export function deletePhrase(index) {
  const list = getPhrases();
  if (index >= 0 && index < list.length) {
    list.splice(index, 1);
  }
  return savePhrases(list);
}

/** Put back any starter phrase that was removed, keeping the user's own. */
export function restoreStarterPhrases() {
  const list = getPhrases();
  return savePhrases([...list, ...DEFAULT_PHRASES.filter((p) => !list.includes(p))]);
}

/** Conversations the user really had. Older versions of the app also stored its examples; those are left out. */
export function getSessions() {
  const stored = safeRead(SESSIONS_KEY, null);
  return Array.isArray(stored) ? stored.filter((s) => s && !String(s.id).startsWith("sess_sample_")) : [];
}

/** What to list on screen: real conversations, plus clearly marked examples in Demo Mode. */
export function getVisibleSessions() {
  const examples = getPrefs().demoMode ? SAMPLE_SESSIONS.map((s) => ({ ...s, example: true })) : [];
  return [...getSessions(), ...examples];
}

export function deleteSession(id) {
  const list = getSessions().filter((s) => s.id !== id);
  safeWrite(SESSIONS_KEY, list);
  window.dispatchEvent(new CustomEvent("vh:sessions-changed", { detail: list }));
}

/** When a conversation was saved. Older records only have it inside their id. */
function savedDate(session) {
  const ms = Number(session.savedAt || String(session.id).match(/^sess_(\d{12,})$/)?.[1]);
  return ms ? new Date(ms) : null;
}

export function formatWhen(session) {
  const date = savedDate(session);
  if (!date) return session.timestamp || "";
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const daysAgo = Math.round((dayStart(new Date()) - dayStart(date)) / 86_400_000);
  if (daysAgo === 0) return `Today, ${time}`;
  if (daysAgo === 1) return `Yesterday, ${time}`;
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return `${date.toLocaleDateString([], { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) })}, ${time}`;
}

/** Seconds, from a stored length such as "5m 12s". */
export function durationSeconds(session) {
  const [, min = 0, sec = 0] = String(session.duration).match(/(\d+)m\s*(\d+)s/) || [];
  return Number(min) * 60 + Number(sec);
}

/** Save a conversation. One that is still going on is saved again with every message, under the same id. */
export function saveSessionRecord(record) {
  const list = getSessions().filter((s) => s.id !== record.id);
  list.unshift({
    id: record.id || `sess_${Date.now()}`,
    savedAt: Date.now(),
    timestamp: record.timestamp || new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    conversation: record.conversation || "Live Session",
    mode: record.mode || "side-by-side",
    duration: record.duration || "0m 30s",
    aslCount: Number(record.aslCount || 0),
    speechCount: Number(record.speechCount || 0),
    status: record.status || "Completed",
    entries: Array.isArray(record.entries) ? record.entries : [],
  });
  const trimmed = list.slice(0, 25);
  safeWrite(SESSIONS_KEY, trimmed);
  window.dispatchEvent(new CustomEvent("vh:sessions-changed", { detail: trimmed }));
  return trimmed;
}

export function formatTranscriptTxt(session) {
  const entries = Array.isArray(session.entries) ? session.entries : [];
  const bookmarks = entries.filter((entry) => entry.bookmark).length;
  const lines = [
    `VisualHandGH conversation`,
    `Conversation: ${session.conversation}`,
    `When: ${savedDate(session)?.toLocaleString() || session.timestamp}`,
    `Length: ${session.duration}`,
    `Messages: ${session.aslCount} signed, ${session.speechCount} spoken or typed`,
    ...(bookmarks ? [`Bookmarks: ${bookmarks}`] : []),
    `------------------------------------------------------------`,
    "",
  ];
  if (!entries.length) {
    lines.push("(No messages were saved in this conversation.)");
  } else {
    for (const entry of entries) {
      lines.push(`[${entry.time || "--:--"}] ${entry.bookmark ? "[BOOKMARK] " : ""}${entry.speaker || "Participant"}: ${entry.text || ""}`);
      if (entry.other) lines.push(`        ${LANGUAGES[entry.other.language]?.name || "Also"}: ${entry.other.text}`);
    }
  }
  return lines.join("\n");
}

/** Copy text, and say in writing whether it worked. */
export async function copyText(text, doneMessage) {
  try {
    await navigator.clipboard.writeText(text);
    emitVisualToast(doneMessage, "success");
  } catch {
    emitVisualToast("Your browser blocked copying. Select the text and copy it yourself.", "warning");
  }
}

export function downloadTextFile(filename, content) {
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function emitVisualToast(message, variant = "primary", title = "VisualHandGH") {
  window.dispatchEvent(new CustomEvent("vh:toast", { detail: { message, variant, title } }));
}

export function emitGlobalAlert(message, { variant = "warning", suggestDemo = false, dismissible = true } = {}) {
  window.dispatchEvent(
    new CustomEvent("vh:global-alert", {
      detail: { message, variant, suggestDemo, dismissible },
    }),
  );
}
