/**
 * VisualHandGH — Background behind the signing avatar
 *
 * The user picks any colour in Settings. Signing is read from the hands, face and arms, so a colour that hides
 * them is replaced by a lighter shade of it, unless the user turns that off.
 */

import { DEFAULT_PREFS, updatePrefs } from "./presets.js";

// Sign-Speak can only change the backdrop of these avatars (see BACKDROP_AVATARS on the server).
// The colour is close to the avatar's own backdrop, for a live avatar that was started with a see-through one.
const OWN_BACKDROP = {
  "default-female": "#ffffff",
  "default-male": "#9b9d9b",
  "v2-subject-1": "#9b9d9b",
  "v2-subject-2": "#ffffff",
  "v2-subject-3": "#ffffff",
};

// Measured from the avatars' own videos: the lightest skin tone, and the black sleeves
const HARD_TO_TELL_APART_FROM = ["#866259", "#100e0b"];
const MIN_CONTRAST = 3; // WCAG 1.4.11, for graphics that carry meaning

const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;

function luminance(hex) {
  const [r, g, b] = channels(hex).map((v) => (v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

export const isClear = (hex) => HARD_TO_TELL_APART_FROM.every((part) => contrast(hex, part) >= MIN_CONTRAST);

/** The same colour, mixed with just enough white for the signing to stand out. */
export function clearShade(hex) {
  const rgb = channels(hex);
  for (let white = 0; white <= 1; white += 0.02) {
    const shade = toHex(rgb.map((v) => v + (255 - v) * white));
    if (isClear(shade)) return shade;
  }
  return "#ffffff";
}

const chosen = (prefs) => (/^#[0-9a-f]{6}$/i.test(prefs.avatarBackground) ? prefs.avatarBackground.toLowerCase() : "");

/** The colour to show behind the avatar, or "" for the avatar's own background. */
export function backgroundFor(prefs) {
  const hex = chosen(prefs);
  return hex && prefs.clearBackground !== false ? clearShade(hex) : hex;
}

/** For a see-through live avatar, which always needs a colour behind it. */
export const liveBackgroundFor = (prefs) => backgroundFor(prefs) || OWN_BACKDROP[prefs.avatar] || "#ffffff";

/** What to ask Sign-Speak for. A see-through avatar can change colour while it is signing. */
export function backgroundRequest(prefs, { seeThrough = false } = {}) {
  const hex = backgroundFor(prefs);
  if (!hex) return {};
  return seeThrough ? { background: "transparent" } : { background: "solid", background_color: hex };
}

function describe(prefs, { waitsForNextConversation }) {
  const hex = chosen(prefs);
  if (!hex) return { ok: true, text: "The avatar’s own background is used." };
  if (!OWN_BACKDROP[prefs.avatar]) {
    return { ok: false, text: "This avatar always keeps its own background. Choose another signing avatar to use a colour." };
  }
  const later = waitsForNextConversation ? " The avatar changes when you start your next conversation." : "";
  if (isClear(hex)) return { ok: true, text: `Hands, face and arms are easy to see.${later}` };
  if (prefs.clearBackground !== false) {
    return { ok: true, text: `A lighter shade of your colour is used, so hands, face and arms are easy to see.${later}` };
  }
  return { ok: false, text: `This colour makes the hands or arms hard to see.${later}` };
}

/** The Background settings in the Settings panel. Returns a function that shows the current choice. */
export function bindBackgroundSettings({ waitsForNextConversation }) {
  const byId = (id) => document.getElementById(id);
  const radios = [...document.querySelectorAll('input[name="avatarBackground"]')];
  const picker = byId("prefBackgroundPicker");
  const status = byId("prefBackgroundStatus");
  const preview = document.querySelector(".vh-background-preview");

  const choose = (avatarBackground) => updatePrefs({ avatarBackground });
  radios.forEach((radio) => radio.addEventListener("change", () => choose(radio.value)));
  picker?.addEventListener("input", () => choose(picker.value)); // already while the colour is being picked
  byId("prefBackgroundResetBtn")?.addEventListener("click", () => {
    const { avatarBackground, clearBackground } = DEFAULT_PREFS;
    updatePrefs({ avatarBackground, clearBackground });
  });

  return (prefs) => {
    const hex = chosen(prefs);
    const shown = backgroundFor(prefs);
    const { style } = document.documentElement;
    if (shown) {
      style.setProperty("--vh-avatar-bg", shown);
      style.setProperty("--vh-avatar-ink", contrast(shown, "#000000") > contrast(shown, "#ffffff") ? "#000000" : "#ffffff");
    } else {
      style.removeProperty("--vh-avatar-bg");
      style.removeProperty("--vh-avatar-ink");
    }

    const preset = radios.find((radio) => radio.value === hex);
    radios.forEach((radio) => (radio.checked = radio === preset));
    if (preview) preview.style.backgroundColor = liveBackgroundFor(prefs);
    if (picker) picker.value = hex || liveBackgroundFor(prefs);
    byId("prefBackgroundPickerInUse")?.classList.toggle("d-none", Boolean(preset));

    if (!status) return;
    const { ok, text } = describe(prefs, { waitsForNextConversation: waitsForNextConversation() });
    status.dataset.ok = String(ok);
    status.querySelector(".bi").className = `bi ${ok ? "bi-check-circle-fill" : "bi-exclamation-triangle-fill"}`;
    const label = status.querySelector("span");
    if (label.textContent !== text) label.textContent = text;
  };
}
