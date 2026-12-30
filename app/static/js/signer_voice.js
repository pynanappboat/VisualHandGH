/**
 * VisualHandGH — The signer's message box (Side-by-Side and Meeting Bridge)
 *
 * A signer cannot hear that a wrong sentence was spoken. So the English text can wait here first: it is spoken
 * after 3 seconds, or only when the signer agrees, or at once (the "Before speaking" choice).
 * If Sign-Speak may have been wrong (sign_check.js), the box always asks, whatever that choice is.
 * The same box is for typing instead of signing, and a quick phrase is spoken with one tap.
 */

import { getPrefs } from "./presets.js";

const WAIT_SECONDS = 3;

export class SignerVoice {
  /**
   * @param prefix    start of the ids on this screen (ui.signer_message in _ui.html)
   * @param onSay     (text, { signed }) => void, shows and speaks the message
   * @param isVoiceOn whether messages are spoken here, or only shown in writing
   */
  constructor({ prefix, onSay, isVoiceOn = () => true }) {
    const el = (name) => document.getElementById(`${prefix}Say${name}`);
    this.onSay = onSay;
    this.isVoiceOn = isVoiceOn;
    this.form = el("Form");
    this.box = el("Input");
    this.sayBtn = el("Btn");
    this.dropBtn = el("DropBtn");
    this.note = el("Note");
    this.noteText = el("NoteText");
    this.noteSpoken = el("NoteSpoken");
    this.choice = el("Choice");

    this.unsureText = ""; // the message that waits, if the user may not have signed it at all
    this.unsureNext = ""; // and one that comes while something else is in the box
    this.waiting = false; // a signed message is in the box and has not been spoken yet
    this.timer = null;

    this._bindEvents();
    this._syncVoice();
  }

  _bindEvents() {
    this.form.addEventListener("submit", (e) => {
      e.preventDefault();
      this._say();
    });
    this.dropBtn.addEventListener("click", () => {
      this.clear();
      this.box.focus();
      this._askNext();
    });
    this.box.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
      e.preventDefault();
      this._say();
    });
    this.box.addEventListener("input", () => this._fit());
    new ResizeObserver(() => this._fit()).observe(this.form); // also when this screen is opened
    // Changing the text takes longer than 3 seconds, so touching the box stops the countdown
    for (const type of ["focus", "pointerdown", "input"]) this.box.addEventListener(type, () => this.hold());

    this.form.addEventListener("click", (e) => {
      const phrase = e.target.closest("[data-say-phrase]");
      if (phrase) this.onSay(phrase.dataset.sayPhrase, { signed: false });
    });
    window.addEventListener("vh:prefs-changed", () => this._syncVoice());
  }

  /** What the user signed, in English. @param unsure ask "Did you sign this?" */
  offer(text, { unsure = false } = {}) {
    // The user went on signing without an answer to the question, so it goes away
    if (this.unsureText && this.box.value === this.unsureText) this.clear();
    if (unsure) {
      this.unsureNext = text;
      if (!this.box.value.trim()) this._askNext();
      return;
    }
    this.unsureText = "";
    const { speakCheck } = getPrefs();
    if (speakCheck === "now" || !this.isVoiceOn()) {
      this.onSay(text, { signed: true });
      return;
    }
    const before = this.box.value.trim();
    const userIsBusyHere = before && !this.timer; // typing something, or already changing the text
    const end = this.box.value.length;
    this.box.setRangeText(before ? ` ${text}` : text, before ? end : 0, end, "preserve");
    this.waiting = true;
    if (speakCheck === "wait" && !userIsBusyHere) this._countDown();
    else this.hold();
    this._fit();
    this.form.scrollIntoView({ block: "nearest" });
  }

  _askNext() {
    if (!this.unsureNext) return;
    this.unsureText = this.unsureNext;
    this.unsureNext = "";
    this.box.value = this.unsureText;
    this.waiting = true;
    this.hold();
    this._fit();
    this.form.scrollIntoView({ block: "nearest" });
  }

  /** Keep a signed message until the user decides. */
  hold() {
    if (!this.waiting) return;
    this._stopTimer();
    if (this.unsureText) this._showNote("Did you sign this?", "Did you sign this? Choose Speak now or Don’t speak.");
    else this._showNote("Not spoken yet");
  }

  /** Empty the box after a signed message. What the user typed is only removed by themselves. */
  clear({ keepTyped = false } = {}) {
    if (keepTyped) this.unsureNext = ""; // from the conversation before
    if (keepTyped && !this.waiting) return;
    this._stopTimer();
    this.unsureText = "";
    this.waiting = false;
    this.box.value = "";
    this._showNote("");
    this._fit();
  }

  _countDown() {
    this._stopTimer();
    let left = WAIT_SECONDS;
    this._showNote(`Speaking in ${left}`, `Check your message. Speaking in ${left} seconds.`);
    this.timer = setInterval(() => {
      left -= 1;
      if (left > 0) this.noteText.textContent = `Speaking in ${left}`;
      else this._say();
    }, 1000);
  }

  _stopTimer() {
    clearInterval(this.timer);
    this.timer = null;
  }

  _say() {
    const text = this.box.value.trim();
    const signed = this.waiting;
    if (!text) {
      this.clear();
      this.box.focus();
      return;
    }
    this.clear();
    this.onSay(text, { signed });
    this._askNext();
  }

  // For screen readers and braille displays the note is announced once, not at every number
  _showNote(text, spoken = text) {
    this.noteText.textContent = text;
    this.noteSpoken.textContent = spoken;
    this.note.classList.toggle("is-empty", !text);
    this.form.classList.toggle("is-waiting", Boolean(text));
    this.dropBtn.classList.toggle("d-none", !text);
  }

  // The whole message must be readable before it is spoken
  _fit() {
    this.box.style.height = "auto";
    if (this.box.scrollHeight) this.box.style.height = `${this.box.scrollHeight + 2}px`;
  }

  // With the voice turned off, messages are shown in writing, so there is nothing to check
  _syncVoice() {
    const on = this.isVoiceOn();
    this.sayBtn.querySelector("span").textContent = on ? "Speak now" : "Show";
    this.sayBtn.querySelector(".bi").className = `bi ${on ? "bi-volume-up-fill" : "bi-send-fill"}`;
    this.choice.classList.toggle("d-none", !on);
  }
}
