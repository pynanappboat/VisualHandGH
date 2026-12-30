/**
 * VisualHandGH — The conversation list
 *
 * Who said what, in order, for all three live screens, with copy and download at any time.
 * After Start it is saved in this browser with every message, so closing the page loses nothing.
 */

import { otherLanguageLine } from "./captions.js";
import { copyText, downloadTextFile, emitVisualToast, escapeHtml, formatTranscriptTxt, saveSessionRecord } from "./presets.js";

/** One message, on the live page and in a saved conversation. */
export const transcriptItem = (entry) => `
  <li>
    <div><strong>${escapeHtml(entry.speaker)}</strong><time>${escapeHtml(entry.time || "")}</time>${entry.bookmark ? '<span class="vh-tag vh-bookmark"><i class="bi bi-bookmark-fill" aria-hidden="true"></i>Bookmark</span>' : ""}</div>
    <p>${escapeHtml(entry.text)}</p>
    ${entry.other ? otherLanguageLine(entry.other).outerHTML : ""}
  </li>`;

export function downloadTranscript(session) {
  downloadTextFile(`visualhandgh-${session.id}.txt`, formatTranscriptTxt(session));
  emitVisualToast("Conversation downloaded as a text file.", "success");
}

export class ConversationLog {
  /** @param describe () => ({ conversation, mode }), the name and type to save it under */
  constructor({ describe }) {
    this.describe = describe;
    this.list = document.getElementById("liveLogList");
    this.empty = document.getElementById("liveLogEmpty");
    this.details = document.getElementById("liveLogDetails");
    this.count = document.getElementById("liveLogCount");
    this.clear();

    document.getElementById("liveLogCopyBtn").addEventListener("click", () => {
      if (this._hasMessages()) copyText(formatTranscriptTxt(this._record()), "Conversation copied.");
    });
    document.getElementById("liveLogDownloadBtn").addEventListener("click", () => {
      if (this._hasMessages()) downloadTranscript(this._record());
    });
  }

  /** Start was pressed. Messages typed before that belong to the same conversation. */
  start() {
    if (this.id) this.clear();
    this.startedAt = Date.now();
    this.id = `sess_${this.startedAt}`;
    this._save();
  }

  /** @param other the same message in the hearing person's language: { language, text } */
  add(speaker, text, other = null) {
    const clean = String(text || "").trim();
    if (!clean) return;
    const entry = { time: new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }), speaker, text: clean, ...(other && { other }) };
    this.entries.push(entry);

    const { scrollTop, scrollHeight, clientHeight } = this.list;
    const atNewest = scrollHeight - scrollTop - clientHeight < 40; // do not pull the reader away from an older message
    this.list.insertAdjacentHTML("beforeend", transcriptItem(entry));
    if (atNewest) this.list.scrollTop = this.list.scrollHeight;
    this._showCount();
    this._save();
  }

  /** Mark the newest message, or take the mark away again. Returns that message, or null if there is none. */
  toggleBookmark() {
    const entry = this.entries.at(-1);
    if (!entry) return null;
    entry.bookmark = !entry.bookmark;
    this.list.lastElementChild.outerHTML = transcriptItem(entry);
    this._save();
    return entry;
  }

  /** The conversation is over. The list stays on screen until the next Start. True if there was something to save. */
  end() {
    if (!this.id || this.endedAt) return false;
    this.about = this.describe();
    this.endedAt = Date.now();
    this._save();
    return this.entries.length > 0;
  }

  clear() {
    this.id = null; // set by start(): only started conversations are saved
    this.startedAt = null;
    this.endedAt = null;
    this.about = null;
    this.entries = [];
    this.list.replaceChildren();
    this._showCount();
  }

  _showCount() {
    this.count.textContent = this.entries.length ? `(${this.entries.length})` : "";
    this.empty.classList.toggle("d-none", this.entries.length > 0);
    this.details.classList.toggle("d-none", this.entries.length === 0);
  }

  _hasMessages() {
    if (!this.entries.length) emitVisualToast("There are no messages in this conversation yet.", "info");
    return this.entries.length > 0;
  }

  _record() {
    const sec = this.startedAt ? Math.max(1, Math.round(((this.endedAt || Date.now()) - this.startedAt) / 1000)) : 0;
    const signed = this.entries.filter((entry) => entry.speaker.includes("ASL")).length;
    return {
      ...(this.about || this.describe()),
      id: this.id || `sess_${Date.now()}`,
      savedAt: Date.now(),
      duration: `${Math.floor(sec / 60)}m ${sec % 60}s`,
      aslCount: signed,
      speechCount: this.entries.length - signed,
      status: this.endedAt ? "Completed" : "In progress",
      entries: [...this.entries],
    };
  }

  _save() {
    if (this.id && this.entries.length) saveSessionRecord(this._record());
  }
}
