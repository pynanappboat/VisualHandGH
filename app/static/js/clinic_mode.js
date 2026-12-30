/**
 * VisualHandGH — Services desk: clinic, pharmacy, bank, transport and emergency
 *
 * The Side-by-Side screen, with ready phrases for the place you are in, a Deaf card, and a gentle way to get attention.
 * Emergency phrases never use Sign-Speak, whose terms exclude medical emergencies: they are shown over the whole
 * screen at once and spoken by the browser's own voice, so they need no credits.
 */

import { showBigCard } from "./big_card.js";
import { emitVisualToast, escapeHtml, getPhrases } from "./presets.js";

const DECKS = {
  clinic: [
    "I have a headache.",
    "I have a fever.",
    "It hurts here.",
    "Please write down my dosage.",
    "Do I need a lab test?",
    "Can I have a sign language interpreter?",
  ],
  pharmacy: [
    "How many times a day should I take this?",
    "Are there side effects?",
    "Should I take it with food?",
    "For how many days?",
    "How much does it cost?",
  ],
  bank: [
    "I want to withdraw money.",
    "I want to deposit money.",
    "Please show me the total amount.",
    "Which form do I need?",
    "Please write it down for me.",
  ],
  transport: [
    "Please drop me at the next stop.",
    "How much is the fare?",
    "Where does this go?",
    "I am waiting at the entrance.",
    "Please send me a text message. I cannot answer calls.",
  ],
  emergency: ["Please call an ambulance.", "I need urgent help.", "Contact my emergency person.", "Please call the fire service."],
};

const CARD_TEXT = "I am Deaf and use ASL. Please speak clearly, one sentence at a time.";
const CARD_KEY = "vh_deaf_card_v1"; // only in this browser
const CARD_FIELDS = { name: "Name", contact: "Emergency contact", blood: "Blood type", allergies: "Allergies", other: "Other notes" };
const ATTENTION_MS = 2600;

const byId = (id) => document.getElementById(id);

function readCard() {
  try {
    const card = JSON.parse(localStorage.getItem(CARD_KEY));
    return card && typeof card === "object" ? card : {};
  } catch {
    return {};
  }
}

export class ClinicMode {
  /**
   * @param onDeckChange () => void, the phrases to tap are different now
   * @param sayEmergency (text) => Promise, speaks with the browser's own voice and writes it into the conversation list
   */
  constructor({ onDeckChange, sayEmergency }) {
    this.sayEmergency = sayEmergency;
    this.deck = "clinic";
    this.decks = byId("servicesDecks");
    this.decks.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-deck]");
      if (!btn) return;
      this.deck = btn.dataset.deck;
      this._showDeck();
      onDeckChange();
    });
    this._showDeck();
    byId("servicesCardBtn").addEventListener("click", () => this._openCard());
    byId("servicesAttentionBtn").addEventListener("click", () => this._getAttention());
    this._bindCard();
  }

  /** The phrases to tap under the message box. */
  get phrases() {
    return DECKS[this.deck] || getPhrases();
  }

  _showDeck() {
    this.decks.querySelectorAll("[data-deck]").forEach((btn) => btn.setAttribute("aria-pressed", String(btn.dataset.deck === this.deck)));
    byId("servicesEmergencyNote").classList.toggle("d-none", this.deck !== "emergency");
  }

  /** True if the text was an emergency phrase, which is shown and spoken here. */
  handleEmergency(text) {
    if (this.deck !== "emergency" || !DECKS.emergency.includes(text)) return false;
    const contact = text === "Contact my emergency person." ? readCard().contact : "";
    const words = contact ? `Please contact my emergency person: ${contact}` : text;
    if (text === "Contact my emergency person." && !contact) {
      emitVisualToast("Add your emergency contact with Deaf card, then Edit my notes. It will show here next time.", "info");
    }
    showBigCard(words, { say: () => this.sayEmergency(words) }).speak();
    return true;
  }

  // =========================================================================
  // Deaf card
  // =========================================================================
  _bindCard() {
    byId("deafCardNotesBtn").addEventListener("click", () => this._showNotes(byId("deafCardNotes").classList.contains("d-none")));
    byId("deafCardEditBtn").addEventListener("click", () => this._edit(true));
    byId("deafCardCancelBtn").addEventListener("click", () => this._edit(false));
    byId("deafCardForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const card = {};
      for (const key of Object.keys(CARD_FIELDS)) {
        const value = byId(`deafCard_${key}`).value.trim();
        if (value) card[key] = value;
      }
      try {
        if (Object.keys(card).length) localStorage.setItem(CARD_KEY, JSON.stringify(card));
        else localStorage.removeItem(CARD_KEY);
        byId("vhBigCardStatus").textContent = "Saved, only in this browser.";
      } catch {
        byId("vhBigCardStatus").textContent = "This browser did not allow saving.";
      }
      this._edit(false);
      this._showNotes(Object.keys(card).length > 0);
    });
  }

  _openCard() {
    showBigCard(CARD_TEXT, {
      extra: (open) => {
        byId("deafCardTools").classList.toggle("d-none", !open);
        this._edit(false);
        this._showNotes(false); // private until the user wants to show them
      },
    });
  }

  _showNotes(show) {
    const card = readCard();
    const filled = Object.keys(CARD_FIELDS).filter((key) => card[key]);
    byId("deafCardNotes").innerHTML = filled
      .map((key) => `<div><dt>${CARD_FIELDS[key]}</dt><dd>${escapeHtml(card[key])}</dd></div>`)
      .join("");
    byId("deafCardNotes").classList.toggle("d-none", !show || !filled.length);
    byId("deafCardNotesBtn").classList.toggle("d-none", !filled.length);
    byId("deafCardNotesBtn").textContent = show ? "Hide my notes" : "Show my notes";
  }

  _edit(on) {
    const form = byId("deafCardForm");
    form.classList.toggle("d-none", !on);
    byId("vhBigCardText").classList.toggle("d-none", on);
    byId("deafCardEditBtn").classList.toggle("d-none", on);
    if (!on) return;
    this._showNotes(false);
    byId("deafCardNotesBtn").classList.add("d-none");
    const card = readCard();
    for (const key of Object.keys(CARD_FIELDS)) byId(`deafCard_${key}`).value = card[key] || "";
    byId("deafCard_name").focus();
  }

  // Two slow pulses in 2.6 seconds, far below the three flashes a second that can cause seizures.
  // With "reduce motion" the same words simply appear and go away (app.css).
  _getAttention() {
    const banner = byId("vhAttention");
    clearTimeout(this.attentionTimer);
    banner.classList.remove("d-none");
    this.attentionTimer = setTimeout(() => banner.classList.add("d-none"), ATTENTION_MS);
  }
}
