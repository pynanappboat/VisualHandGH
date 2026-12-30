/**
 * VisualHandGH — Phone call: the caller is captioned and signed, and what the user signs, types or taps is spoken
 *
 * Uses the Meeting Bridge screen (meeting_bridge.js), with the phone on speaker beside the microphone. Signing is private
 * until the user turns it on, and listening rests while the app speaks, so its own voice is never captioned.
 */

import { ROOM_SOUND } from "./meeting_bridge.js";
import { DEFAULT_PREFS, emitVisualToast, getPrefs, updatePrefs } from "./presets.js";

export const PHONE = {
  ...ROOM_SOUND,
  heard: "Caller (speech)",
  mine: "Your answer",
  signing: {
    off: {
      badge: "Your signing is private",
      help: "<strong>Nothing you sign is sent or spoken.</strong> Turn this on when you want to answer by signing.",
      button: "Speak my signing to the caller",
    },
    on: {
      badge: "The caller can hear your signing",
      help: "<strong>The caller can hear you.</strong> What you sign is spoken aloud. Stop when you have finished.",
      button: "Stop speaking my signing",
    },
  },
};

export const CALL_REPLIES = ["Yes", "No", "Please repeat that", "One moment, I am signing", "Thank you, goodbye"];

const byId = (id) => document.getElementById(id);

export class PhoneAssist {
  /** @param say (text) => void, speaks it to the caller */
  constructor({ say }) {
    const box = byId("prefPhoneIntro");
    byId("phoneIntroBtn").addEventListener("click", () => say(getPrefs().phoneIntro));
    box.addEventListener("change", () => this._save(box.value));
    byId("prefPhoneIntroResetBtn").addEventListener("click", () => this._save(""));
    window.addEventListener("vh:prefs-changed", (e) => this._show(e.detail));
    this._show(getPrefs());
  }

  _save(text) {
    updatePrefs({ phoneIntro: text.trim() || DEFAULT_PREFS.phoneIntro });
    emitVisualToast("Your phone introduction is saved.", "success");
  }

  _show({ phoneIntro }) {
    byId("phoneIntroText").textContent = `“${phoneIntro}”`;
    byId("prefPhoneIntro").value = phoneIntro;
  }
}
