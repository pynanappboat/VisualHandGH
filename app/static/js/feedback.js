/**
 * VisualHandGH — Messages and dialogs
 *
 * Everything the app has to say is shown in writing, with an icon and a word as well as a colour:
 * - Updates close after 8 seconds (or stay, if the user chose that in Settings). Warnings and problems always stay.
 * - During a live conversation they appear in the session's message line, so nothing covers the signer.
 * - Every message is kept in the Messages menu.
 */

import { getPrefs } from "./presets.js";

const KINDS = {
  success: { icon: "bi-check-circle-fill", word: "Done" },
  info: { icon: "bi-info-circle-fill", word: "Update" },
  warning: { icon: "bi-exclamation-triangle-fill", word: "Please check" },
  danger: { icon: "bi-x-octagon-fill", word: "Problem" },
};
const kindOf = (variant) => (KINDS[variant] ? variant : "info");
const staysOpen = (variant) => variant === "warning" || variant === "danger" || Boolean(getPrefs().holdMessages);

const UPDATE_MS = 8000;
const WARNING_READ_MS = 4000;
const MAX_TOASTS = 3;
const MAX_LOG = 30;

// The server names the missing key, for whoever runs the app. People using the app get plain words.
const PLAIN_SERVER_MESSAGES = {
  missing_api_key: "Live signing is not set up yet. Turn on Demo Mode to try it with example data, using no credits.",
  ai_provider_not_configured:
    "This AI assistant is not set up yet. You can open your question in ChatGPT, Claude or Gemini with the buttons under it, or turn on Demo Mode for an example answer.",
};

/** What to show for an error answer from the server; empty if it gave no reason. */
export const serverMessage = (data) => PLAIN_SERVER_MESSAGES[data?.error?.code] || data?.error?.message || "";

const byId = (id) => document.getElementById(id);

function make(tag, className = "", text = "") {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

function makeIcon(name) {
  const icon = make("i", `bi ${name}`);
  icon.setAttribute("aria-hidden", "true");
  return icon;
}

function makeCloseButton(label, onClick) {
  const btn = make("button", "btn-close");
  btn.type = "button";
  btn.setAttribute("aria-label", label);
  btn.addEventListener("click", onClick);
  return btn;
}

export class Feedback {
  constructor({ isLiveOpen, isDemoOn, enableDemo }) {
    this.isLiveOpen = isLiveOpen;
    this.isDemoOn = isDemoOn;
    this.enableDemo = enableDemo;
    this.unread = 0;
    this.liveHint = "";
    this.liveTimer = null;
    this.liveWarning = null;

    window.addEventListener("vh:toast", (e) => this.show(e.detail || {}));
    window.addEventListener("vh:global-alert", (e) => this.showAlert(e.detail || {}));
    byId("liveNoticeClose")?.addEventListener("click", () => this._endLiveNotice());
    byId("vhClearActivityBtn")?.addEventListener("click", () => this._clearLog());
    byId("vhActivityBellBtn")?.addEventListener("show.bs.dropdown", () => this._setUnread(0));
  }

  show({ message = "", variant = "info" }) {
    const kind = kindOf(variant);
    this._log(message, kind);
    if (this.isLiveOpen()) this._showLiveNotice(message, kind);
    else this._showToast(message, kind);
  }

  // Important messages: shown across the page until closed
  showAlert({ message = "", variant = "warning", suggestDemo = false }) {
    const slot = byId("vhGlobalAlertSlot");
    if (!slot) return;
    const kind = kindOf(variant);
    this._log(message, kind);

    const box = make("div", "vh-alert");
    box.dataset.variant = kind;
    const text = make("p");
    text.append(make("strong", "", `${KINDS[kind].word}: `), message);
    const actions = make("div", "vh-alert-actions");
    if (suggestDemo && !this.isDemoOn()) {
      const demoBtn = make("button", "btn btn-sm btn-primary", "Turn on Demo Mode");
      demoBtn.type = "button";
      demoBtn.id = "vhAlertEnableDemoBtn";
      demoBtn.addEventListener("click", () => this.enableDemo());
      actions.append(demoBtn);
    }
    actions.append(makeCloseButton("Close message", () => this.clearAlert()));
    box.append(makeIcon(KINDS[kind].icon), text, actions);
    slot.replaceChildren(box);
    slot.classList.remove("d-none");
  }

  clearAlert() {
    const slot = byId("vhGlobalAlertSlot");
    slot?.replaceChildren();
    slot?.classList.add("d-none");
  }

  // What to do next, shown in the live message line whenever there is no message
  setLiveHint(text) {
    this.liveHint = text;
    if (byId("liveNotice")?.dataset.variant === "hint") this.clearLiveNotice();
  }

  _showLiveNotice(message, kind) {
    const line = byId("liveNotice");
    if (!line) return;
    // An update may cover an open warning once there was time to read it. The warning then comes back.
    // Until then the update waits in the Messages menu.
    const isWarning = kind === "warning" || kind === "danger";
    if (!isWarning && this.liveWarning && Date.now() - this.liveWarning.shownAt < WARNING_READ_MS) return;
    if (isWarning) this.liveWarning = { message, kind, shownAt: Date.now() };

    clearTimeout(this.liveTimer);
    line.dataset.variant = kind;
    byId("liveNoticeIcon").className = `bi ${KINDS[kind].icon}`;
    byId("liveNoticeText").textContent = message;
    byId("liveNoticeClose")?.classList.remove("d-none");
    if (!staysOpen(kind)) this.liveTimer = setTimeout(() => this._endLiveNotice(), UPDATE_MS);
  }

  // An update has ended: show the open warning again, or the hint
  _endLiveNotice() {
    const { message, kind } = this.liveWarning || {};
    if (message && byId("liveNotice")?.dataset.variant !== kind) this._showLiveNotice(message, kind);
    else this.clearLiveNotice();
  }

  clearLiveNotice() {
    const line = byId("liveNotice");
    if (!line) return;
    clearTimeout(this.liveTimer);
    this.liveWarning = null;
    line.dataset.variant = "hint";
    byId("liveNoticeIcon").className = "bi bi-info-circle";
    byId("liveNoticeText").textContent = this.liveHint;
    byId("liveNoticeClose")?.classList.add("d-none");
  }

  _showToast(message, kind) {
    const region = byId("vh-toast-region");
    if (!region) return;
    while (region.children.length >= MAX_TOASTS) {
      (region.querySelector(':not([data-variant="warning"]):not([data-variant="danger"]).vh-toast') || region.firstElementChild).remove();
    }

    const toast = make("div", "vh-toast");
    toast.dataset.variant = kind;
    const body = make("div");
    body.append(make("strong", "", KINDS[kind].word), message);
    toast.append(makeIcon(KINDS[kind].icon), body, makeCloseButton("Close message", () => toast.remove()));
    region.append(toast);

    if (staysOpen(kind)) return;
    let timer;
    const start = () => {
      clearTimeout(timer);
      timer = setTimeout(() => toast.remove(), UPDATE_MS);
    };
    // Reading or tabbing into a message keeps it open
    for (const type of ["mouseenter", "focusin"]) toast.addEventListener(type, () => clearTimeout(timer));
    for (const type of ["mouseleave", "focusout"]) toast.addEventListener(type, start);
    start();
  }

  _log(message, kind) {
    const list = byId("vhActivityLogList");
    if (!list) return;
    list.querySelector(".vh-activity-empty")?.remove();
    const item = make("li");
    item.dataset.variant = kind;
    const text = make("span", "", message);
    text.prepend(make("span", "visually-hidden", `${KINDS[kind].word}: `));
    item.append(makeIcon(KINDS[kind].icon), text, make("time", "", new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })));
    list.prepend(item);
    while (list.children.length > MAX_LOG) list.lastElementChild.remove();
    if (byId("vhActivityBellBtn")?.getAttribute("aria-expanded") !== "true") this._setUnread(this.unread + 1);
  }

  _clearLog() {
    byId("vhActivityLogList")?.replaceChildren(make("li", "vh-activity-empty", "No messages."));
    this._setUnread(0);
  }

  _setUnread(count) {
    this.unread = count;
    const badge = byId("vhActivityCount");
    if (badge) badge.textContent = count > 9 ? "9+" : String(count);
    badge?.classList.toggle("d-none", count === 0);
    byId("vhActivityBellBtn")?.setAttribute("aria-label", count ? `Messages, ${count} new` : "Messages");
  }
}

function openDialog(dialog) {
  dialog.returnValue = "cancel"; // also the answer when it is closed with Escape
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "ok"), { once: true });
    dialog.showModal();
  });
}

/** Ask before something is deleted or reset. Resolves to true only if the user agrees. */
export function confirmAction({ title, text, okLabel = "Delete" }) {
  byId("vhConfirmTitle").textContent = title;
  byId("vhConfirmText").textContent = text;
  byId("vhConfirmOkBtn").textContent = okLabel;
  return openDialog(byId("vhConfirmDialog"));
}

/** Add or edit a phrase. Resolves to the text, or null if cancelled or left empty. */
export async function askForPhrase({ title, value = "" }) {
  const dialog = byId("vhPhraseDialog");
  const input = byId("vhPhraseInput");
  byId("vhPhraseTitle").textContent = title;
  input.value = value;
  byId("vhPhraseCancelBtn").onclick = () => dialog.close("cancel");
  return (await openDialog(dialog)) ? input.value.trim() || null : null;
}
