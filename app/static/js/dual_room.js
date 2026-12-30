/**
 * VisualHandGH — Two screens (QR room), the signer's side
 *
 * The partner scans a code and gets a page of their own (room_guest.js). What the user signs is shown and spoken on that
 * phone, and what the partner says or types comes back as captions and signing. This computer needs no microphone.
 * The room lives as long as the conversation, and is wiped with it.
 */

import { requestError } from "./jobs.js";
import { ENGLISH, copyText, emitGlobalAlert, emitVisualToast, getPrefs } from "./presets.js";
import { RoomLink } from "./room_link.js";

const byId = (id) => document.getElementById(id);
const spaced = (code) => `${code.slice(0, 3)} ${code.slice(3)}`;

const PARTNER = {
  opening: { look: "vh-badge-idle", text: "Getting a code…" },
  waiting: { look: "vh-badge-warning", text: "Waiting for your partner to scan" },
  connected: { look: "vh-badge-live", text: "Partner connected" },
  away: { look: "vh-badge-warning", text: "Your partner’s phone is away" },
  offline: { look: "vh-badge-warning", text: "Connection problem. Trying again…" },
};

export class DualRoom {
  /**
   * @param isDemo    () => boolean
   * @param onMessage (message) => void, from the partner: { text, local_text, language, how }
   * @param onDoing   ("" | "speaking" | "writing") => void, what the partner is doing now
   */
  constructor({ isDemo, onMessage, onDoing }) {
    this.isDemo = isDemo;
    this.onMessage = onMessage;
    this.onDoing = onDoing;
    this.link = null;
    this.room = null;
    this.opening = null; // the request for a room that is on its way
    this.lastSent = null; // { id, text }

    byId("roomCopyBtn").addEventListener("click", () => this.room && copyText(this.room.join_url, "Link copied. Send it to your partner."));
    byId("roomNewCodeBtn").addEventListener("click", () => {
      this.close();
      this.open();
    });
    byId("roomShowCodeBtn").addEventListener("click", () => this._showCode(byId("roomInvite").classList.contains("d-none")));
    window.addEventListener("pagehide", () => this.link?.sendLast("", { method: "DELETE" }));
    window.addEventListener("vh:prefs-changed", () => this._tellSettings());
    this._clear();
  }

  /** Open a room, unless there is one already. */
  async open() {
    if (this.room || this.opening) return;
    const opening = (this.opening = {});
    this._showPartner("opening");
    this.settings = this._settings();
    try {
      const resp = await fetch("/api/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(this.settings),
      }).catch(() => null);
      if (!resp) throw new Error("The app could not reach its server.");
      const room = await resp.json().catch(() => ({}));
      if (!resp.ok) throw requestError(resp, room, "No room could be opened");
      const { default: qrcode } = await import("../vendor/qrcode-generator-2.0.4/qrcode.mjs");
      if (this.opening !== opening) {
        // The conversation ended in the meantime
        fetch(`/api/rooms/${room.room_code}`, { method: "DELETE", headers: { "X-Room-Key": room.host_key } }).catch(() => {});
        return;
      }
      this.opening = null;
      this._enter(room, qrcode);
    } catch (err) {
      if (this.opening !== opening) return;
      this._clear();
      emitGlobalAlert(`There is no code for your partner. ${err.message} End this conversation and start again to try once more.`, { variant: "danger" });
    }
  }

  close() {
    if (!this.opening && !this.link) return;
    this.link?.stop();
    this.link?.sendLast("", { method: "DELETE" });
    this._clear();
  }

  /** @param speak false if the user turned the voice off */
  async send({ text, localText = null, language = ENGLISH, how = "typed", speak = true }) {
    const { link } = this;
    if (!link) return;
    try {
      const resp = await link.send({ sender: "deaf", text, local_text: localText, language, how, speak });
      this.lastSent = await resp.json();
      this._showLastSent();
    } catch (err) {
      if (link === this.link) emitGlobalAlert(`Not sent to the phone: “${text}”. ${err.message}`, { variant: "danger" });
    }
  }

  /** So that the partner does not start to talk in the middle of a sentence. */
  setSigning(signing) {
    if (!this.link || signing === this.signing) return;
    this.signing = signing;
    this.link.tell({ doing: signing ? "signing" : "" });
  }

  _settings() {
    const { hearingLanguage, voice, khayaVoice } = getPrefs();
    return { language: hearingLanguage, voice, khaya_voice: khayaVoice, demo: this.isDemo() };
  }

  _tellSettings() {
    if (!this.link) return;
    const next = this._settings();
    if (JSON.stringify(next) === JSON.stringify(this.settings)) return;
    this.settings = next;
    this.link.tell(next);
  }

  _enter(room, qrcode) {
    this.room = room;
    const qr = qrcode(0, "M");
    qr.addData(room.join_url);
    qr.make();
    byId("roomQr").innerHTML = qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
    byId("roomCode").textContent = spaced(room.room_code);
    byId("roomAddress").textContent = room.join_url.replace(/^https?:\/\//, "").replace(/\/[^/]+$/, "");
    byId("roomWifiNote").classList.toggle("d-none", !room.same_wifi_only);
    byId("roomNoMicNote").classList.toggle("d-none", room.phone_can_speak);
    this._showCode(true);

    this.link = new RoomLink({
      code: room.room_code,
      key: room.host_key,
      onMessage: (message) => message.sender === "hearing" && this.onMessage(message),
      onState: (state) => this._onState(state),
      onOnline: (online) => this._showPartner(online ? this.partner : "offline"),
      onClosed: () => {
        this._clear();
        emitGlobalAlert("The room for your partner’s phone has ended. End this conversation and start again to get a new code.", { variant: "warning" });
      },
    });
    this.link.start();
    this._tellSettings(); // if one was changed while the room was opening
  }

  _onState({ partner, guest }) {
    const before = this.partner;
    this.partner = partner;
    this.guest = guest;
    this._showPartner(partner);
    if (partner === "connected" && before !== "connected") {
      this._showCode(false);
      if (before === "waiting") emitVisualToast("Your partner is connected. What you sign now appears on their phone.", "success");
    } else if (partner !== "connected" && before === "connected") {
      emitVisualToast("Your partner’s phone went away. They can scan the same code again.", "warning");
    }
    this.onDoing(partner === "connected" ? guest.doing : "");
    this._showLastSent();
  }

  _showPartner(name) {
    const { look, text } = PARTNER[name];
    const badge = byId("roomBadge");
    badge.classList.remove(...Object.values(PARTNER).map((p) => p.look));
    badge.classList.add(look);
    byId("roomBadgeText").textContent = text;
  }

  /** The code comes first, so the partner can scan it. Once they are here, the message box comes first. */
  _showCode(show) {
    byId("roomStartNote").classList.toggle("d-none", Boolean(this.room));
    byId("roomInvite").classList.toggle("d-none", !show || !this.room);
    byId("livePaneOneOnOne").dataset.room = show ? "invite" : "joined";
    byId("roomShowCodeBtn").classList.toggle("d-none", !this.partner || this.partner === "waiting");
    byId("roomShowCodeLabel").textContent = show ? "Hide code" : "Show code";
  }

  // The user cannot hear whether the phone really spoke
  _showLastSent() {
    const { id, text } = this.lastSent || {};
    byId("roomSaid").textContent = text || "What you sign, type or tap appears on your partner’s phone.";
    let status = "";
    if (id && this.guest) {
      if (this.guest.spoken >= id) status = "Spoken on the phone";
      else if (this.guest.shown < id) status = this.partner === "connected" ? "Sending…" : "Waits for the phone";
      else if (!this.lastSent.speak) status = "Shown on the phone";
      else if (!this.guest.sound) status = "Shown on the phone. Its sound is off.";
      else status = this.guest.not_spoken >= id ? "Shown on the phone, but not spoken" : "Shown on the phone, speaking…";
    }
    byId("roomSaidStatus").textContent = status;
  }

  _clear() {
    this.opening = null;
    this.link = null;
    this.room = null;
    this.partner = null;
    this.guest = null;
    this.lastSent = null;
    this.signing = false;
    this.onDoing("");
    byId("roomQr").replaceChildren();
    byId("roomCode").textContent = "";
    this._showPartner("opening");
    byId("roomBadgeText").textContent = "No code yet";
    this._showLastSent();
    this._showCode(true);
  }
}
