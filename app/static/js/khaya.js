/**
 * VisualHandGH — Asante Twi, Fante, Ga and Ewe (Khaya AI, through /api/khaya)
 *
 * English never goes through this file: Sign-Speak speaks it and listens to it.
 * - Khaya:     translate, make a voice, turn a recording into text. Waits when the limit of the plan is reached.
 * - LocalTalk: the messages of a live conversation, in both directions and always in order.
 */

import { requestError } from "./jobs.js";
import { ENGLISH, LANGUAGES, emitGlobalAlert, emitVisualToast, getPrefs } from "./presets.js";

// Demo Mode. The same greeting in every language, because nothing is really translated there.
export const EXAMPLE_ENGLISH = "Hello, how are you?";
const EXAMPLES = {
  twi: "Akwaaba, wo ho te sɛn?",
  fat: "Akwaaba, wo ho te dɛn?",
  gaa: "Ojekoo, te oyɔɔ tɛŋŋ?",
  ewe: "Woezɔ, aleke nèle?",
};
const EXAMPLE_MS = 700;

const LONGEST_WAIT_S = 65; // the limit per minute is worth waiting for, the one per hour is not
const MAX_TRIES = 4;
const KEEP = 40; // translations and voices, so saying something again is free

const pause = (ms, signal) =>
  new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });

const json = (body) => ({ headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export function showKhayaProblem(what, err) {
  emitGlobalAlert(`${what} ${err.message}`, { variant: err.status === 402 ? "warning" : "danger", suggestDemo: err.suggestDemo });
}

export class Khaya {
  constructor({ demoMode }) {
    this.demoMode = demoMode;
    this.configured = null; // known when /api/config/options has answered
    this.kept = new Map();
    this.freeAt = 0; // when Khaya takes requests again, after its limit was reached
  }

  /** Whether the local languages can be used now. */
  get isReady() {
    return this.demoMode.isEnabled() || this.configured !== false;
  }

  /** Between English and a local language, in either direction. */
  async translate(text, from, to, { signal } = {}) {
    if (this.demoMode.isEnabled()) {
      await pause(EXAMPLE_MS, signal);
      return to === ENGLISH ? EXAMPLE_ENGLISH : EXAMPLES[to];
    }
    return this._keep(`${from}>${to} ${text}`, async () => {
      const resp = await this._send("translate", json({ text, source_language: from, target_language: to }), signal);
      return (await resp.json()).text;
    });
  }

  /** The voice for a text, as an MP3. Nothing in Demo Mode, where the browser's own voice speaks. */
  async speech(text, language, { signal, speaker = getPrefs().khayaVoice } = {}) {
    if (this.demoMode.isEnabled()) return null;
    return this._keep(`${language} ${speaker} ${text}`, async () => {
      const resp = await this._send("tts", json({ text, language, speaker_id: speaker }), signal);
      return resp.blob();
    });
  }

  /**
   * What was said in a recording: { local, english, problem }, or null if nobody spoke.
   * `english` is null when it was not asked for, or when only the translation failed: then `problem` says why.
   */
  async transcribe(recording, language, { translate = true, signal } = {}) {
    if (this.demoMode.isEnabled()) {
      await pause(EXAMPLE_MS, signal);
      return { local: EXAMPLES[language], english: translate ? EXAMPLE_ENGLISH : null };
    }
    const query = new URLSearchParams({ language, translate_to_english: String(translate) });
    const options = { headers: { "Content-Type": recording.type.split(";")[0] || "audio/webm" }, body: recording };
    const data = await (await this._send(`asr?${query}`, options, signal)).json();
    if (data.no_speech) return null;

    const heard = { local: data.local_text, english: data.english_text };
    if (data.translation_error) {
      try {
        // Only the translation is asked for again: the recording is already paid for
        await this._waitForLimit(data.translation_error.retry_after, signal);
        heard.english = await this.translate(heard.local, language, ENGLISH, { signal });
      } catch (err) {
        signal?.throwIfAborted();
        heard.problem = err;
      }
    }
    return heard;
  }

  async _keep(key, make) {
    if (!this.kept.has(key)) {
      const made = await make();
      this.kept.set(key, made);
      if (this.kept.size > KEEP) this.kept.delete(this.kept.keys().next().value);
    }
    return this.kept.get(key);
  }

  async _send(path, options, signal) {
    for (let tries = 1; ; tries += 1) {
      await pause(Math.max(0, this.freeAt - Date.now()), signal);
      const resp = await fetch(`/api/khaya/${path}`, { method: "POST", signal, ...options }).catch(() => null);
      signal?.throwIfAborted();
      if (!resp) throw new Error("The app could not reach its server. Check your connection, then try again.");
      if (resp.ok) return resp;

      const data = await resp.json().catch(() => ({}));
      const canWait = resp.status === 429 && data.retry_after <= LONGEST_WAIT_S;
      if (!canWait || tries >= MAX_TRIES) throw requestError(resp, data, "Khaya did not answer");
      await this._waitForLimit(data.retry_after, signal);
    }
  }

  async _waitForLimit(seconds, signal) {
    if (!seconds || seconds > LONGEST_WAIT_S) return;
    this.freeAt = Date.now() + (seconds + 0.5) * 1000;
    emitVisualToast(`Khaya is busy. Trying again in ${seconds} second${seconds === 1 ? "" : "s"}. Nothing is lost.`, "info");
    await pause(this.freeAt - Date.now(), signal);
  }
}

export class LocalTalk {
  /** @param onBusy ({ out, in }) => void: how many messages are being translated in each direction */
  constructor({ khaya, onBusy }) {
    this.khaya = khaya;
    this.onBusy = onBusy;
    this.queues = { out: Promise.resolve(), in: Promise.resolve() };
    this.busy = { out: 0, in: 0 };
    this.ending = new AbortController();
  }

  /** The conversation is over: nothing that is still waiting is translated, shown or spoken. */
  stop() {
    this.ending.abort();
    this.ending = new AbortController();
  }

  /**
   * From the signer to the hearing person.
   * @param show (local) => void, with null if it could not be translated
   * @param play (local, sound) => void, left out when the message is only shown
   */
  say(english, { language, show, play }) {
    return this._inOrder("out", async (signal) => {
      let local = null;
      try {
        local = await this.khaya.translate(english, ENGLISH, language, { signal });
        show?.(local);
        if (!play) return;
        const sound = await this.khaya.speech(local, language, { signal });
        signal.throwIfAborted();
        play(local, sound);
      } catch (err) {
        if (signal.aborted) return;
        if (local === null) show?.(null);
        // The signer cannot hear that nothing was said
        showKhayaProblem(`${play ? "Not spoken" : "Not translated"}: “${english}”`, err);
      }
    });
  }

  /** From the hearing person, typed. @param show ({ language, local, english }) => void, `english` null if it failed */
  typed(local, { language, show }) {
    return this._inOrder("in", async (signal) => {
      let english = null;
      try {
        english = await this.khaya.translate(local, language, ENGLISH, { signal });
      } catch (err) {
        if (signal.aborted) return;
        showKhayaProblem("This message could not be put into English.", err);
      }
      show({ language, local, english });
    });
  }

  /** From the hearing person, spoken. */
  spoken(recording, { language, show }) {
    return this._inOrder("in", async (signal) => {
      try {
        const heard = await this.khaya.transcribe(recording, language, { signal });
        signal.throwIfAborted();
        if (!heard) return;
        if (heard.problem) showKhayaProblem("What was said could not be put into English.", heard.problem);
        show({ language, ...heard });
      } catch (err) {
        if (!signal.aborted) showKhayaProblem(`Something was said in ${LANGUAGES[language].name}, but it could not be read.`, err);
      }
    });
  }

  _inOrder(way, work) {
    const { signal } = this.ending;
    const count = (step) => {
      this.busy[way] += step;
      this.onBusy(this.busy);
    };
    count(1);
    this.queues[way] = this.queues[way].then(() => (signal.aborted ? undefined : work(signal))).finally(() => count(-1));
    return this.queues[way];
  }
}
