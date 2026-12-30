/**
 * VisualHandGH — The connection of one device to a room (QR room), for the signer's page and the partner's phone
 *
 * Messages arrive over a stream (Server-Sent Events). If a network or the server cannot keep a stream open, the same
 * messages are asked for every 1.5 seconds. They are numbered, so nothing is lost or shown twice after a break.
 */

import { requestError } from "./jobs.js";

const POLL_MS = 1500;
const FIRST_SIGN_MS = 5000; // some networks hold a stream back: without a first event, ask instead
const SILENCE_MS = 15_000; // the server sends something every 5 seconds
const LONGEST_PAUSE_MS = 5000;

/** Ends early when the signal does. */
const pause = (ms, signal) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });

export class RoomLink {
  /**
   * @param onMessage (message) => void, in order, also this device's own
   * @param onState   (state) => void: { partner, host, guest }
   * @param onOnline  (online) => void, false while the server cannot be reached
   * @param onClosed  () => void, the room does not exist any more
   */
  constructor({ code, key, onMessage, onState, onOnline = () => {}, onClosed }) {
    this.address = `/api/rooms/${encodeURIComponent(code)}`;
    this.headers = { "X-Room-Key": key };
    this.onMessage = onMessage;
    this.onState = onState;
    this.onOnline = onOnline;
    this.onClosed = onClosed;
    this.lastId = 0;
    this.usePolling = false;
    this.misses = 0; // tries in a row without an answer
    this.ending = new AbortController();
    this.turn = null; // one stream, or one question and the pause after it
    this.sending = Promise.resolve();
  }

  start() {
    const { signal } = this.ending;
    // A phone that was asleep looks for new messages at once
    document.addEventListener("visibilitychange", () => document.hidden || this._wake(), { signal });
    window.addEventListener("online", () => this._wake(), { signal });
    this._run();
  }

  stop() {
    this.ending.abort();
    this.turn?.abort();
  }

  get ended() {
    return this.ending.signal.aborted;
  }

  /** Send one message. Throws if it did not arrive. */
  send(message) {
    return this._post("messages", { timestamp: Date.now(), ...message });
  }

  /** Tell the other side something small, such as "speaking". In order, and not worth an error if it gets lost. */
  tell(patch) {
    this.sending = this.sending.then(() => this._post("state", patch)).catch(() => {});
    return this.sending;
  }

  /** Works while the page is being closed. */
  sendLast(path, options) {
    fetch(`${this.address}${path}`, { ...options, keepalive: true, headers: { ...this.headers, "Content-Type": "application/json" } }).catch(() => {});
  }

  async _post(path, body) {
    const resp = await fetch(`${this.address}/${path}`, {
      method: "POST",
      headers: { ...this.headers, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    if (!resp) throw new Error("The app could not reach its server. Check your connection, then try again.");
    if (!resp.ok) throw requestError(resp, await resp.json().catch(() => ({})), "This could not be sent");
    return resp;
  }

  async _run() {
    while (!this.ended) {
      this.turn = new AbortController();
      this.woken = false;
      const { signal } = this.turn;
      try {
        if (this.usePolling) await this._poll(signal);
        else await this._follow(signal);
      } catch (err) {
        if (this.ended) return;
        if (err.status === 404 || err.status === 403) this._close();
        else if (err.useMessages) this.usePolling = true;
        else if (!this.woken) await this._missed(signal);
      }
    }
  }

  async _missed(signal) {
    this.misses += 1;
    if (this.misses === 2) this.onOnline(false);
    if (this.misses === 3) this.usePolling = true; // if only the stream has the problem, this helps
    await pause(Math.min(this.misses * 1000, LONGEST_PAUSE_MS), signal.aborted ? this.ending.signal : signal);
  }

  _answered() {
    if (this.misses >= 2) this.onOnline(true);
    this.misses = 0;
  }

  _wake() {
    this.woken = true;
    this.turn?.abort();
  }

  _close() {
    if (this.ended) return;
    this.stop();
    this.onClosed();
  }

  async _get(path, signal) {
    const resp = await fetch(`${this.address}/${path}?since=${this.lastId}`, { headers: this.headers, signal, cache: "no-store" });
    if (resp.ok) return resp;
    const data = await resp.json().catch(() => ({}));
    throw Object.assign(requestError(resp, data, "The room did not answer"), { useMessages: data.error?.code === "too_many_streams" });
  }

  async _poll(signal) {
    const { turn } = this;
    const tooLong = setTimeout(() => turn.abort(), SILENCE_MS);
    try {
      const data = await (await this._get("messages", signal)).json();
      this._answered();
      this.onState(data.state);
      data.messages.forEach((message) => this._receive(message));
    } finally {
      clearTimeout(tooLong);
    }
    await pause(POLL_MS, signal);
  }

  async _follow(signal) {
    const { turn } = this;
    let started = false;
    let silence = setTimeout(() => turn.abort(), FIRST_SIGN_MS);
    try {
      const reader = (await this._get("events", signal)).body.pipeThrough(new TextDecoderStream()).getReader();
      let text = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done || this.ended) return; // the server ends a stream now and then, and the next one starts at once
        started = true;
        this._answered();
        clearTimeout(silence);
        silence = setTimeout(() => turn.abort(), SILENCE_MS);
        const blocks = (text + value).split("\n\n");
        text = blocks.pop();
        blocks.forEach((block) => this._readEvent(block));
      }
    } catch (err) {
      if (signal.aborted && !started && !this.woken && !this.ended) throw Object.assign(new Error("No stream"), { useMessages: true });
      throw err;
    } finally {
      clearTimeout(silence);
    }
  }

  _readEvent(block) {
    const lines = Object.fromEntries(
      block.split("\n").filter((line) => line && !line.startsWith(":")).map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 2)]),
    );
    if (lines.event === "closed") this._close();
    else if (lines.event === "state") this.onState(JSON.parse(lines.data));
    else if (lines.event === "message") this._receive(JSON.parse(lines.data));
  }

  _receive(message) {
    if (message.id <= this.lastId) return;
    this.lastId = message.id;
    this.onMessage(message);
  }
}
