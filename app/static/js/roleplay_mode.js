/**
 * VisualHandGH — Practice: a pretend conversation with the AI assistant, in English
 *
 * Uses the Sign-to-AI screen. The AI plays a person and the avatar signs what they say; the user signs an answer into
 * the reply box, can change it, and sends it. At the end the AI gives tips about the written words only:
 * it never sees the signing itself.
 */

import { emitVisualToast } from "./presets.js";

const SCENARIOS = {
  interview: {
    name: "Job interview",
    who: "Interviewer",
    role: "a friendly interviewer who wants to know if I fit an office job",
    demo: {
      them: [
        "Good morning, and welcome! I am glad you could come today. Can you tell me a little about yourself?",
        "Thank you, that is helpful. What kind of work have you enjoyed the most?",
        "That sounds like good experience. When would you be able to start?",
      ],
      you: ["Good morning. I have worked in an office for three years.", "I enjoyed helping customers and solving problems.", "I can start next Monday."],
    },
  },
  doctor: {
    name: "Doctor visit",
    who: "Doctor",
    role: "a kind doctor at the start of a visit. This is only language practice, so ask simple questions and never give real medical advice or a diagnosis",
    demo: {
      them: [
        "Hello, please take a seat. How are you feeling today?",
        "I am sorry to hear that. When did it start?",
        "Thank you for telling me. Have you eaten and slept well this week?",
      ],
      you: ["Hello. My head hurts and I feel tired.", "It started two days ago.", "I ate well, but I slept badly."],
    },
  },
  service: {
    name: "Bank or customer service",
    who: "Clerk",
    role: "a helpful clerk at a bank or customer service desk. Never ask for real account numbers, passwords or PIN codes",
    demo: {
      them: [
        "Good afternoon, how can I help you today?",
        "Of course, I can help with that. Would you like it written down as well?",
        "Here is your receipt. Is there anything else you need?",
      ],
      you: ["Good afternoon. I want to ask about opening an account.", "Yes, please write it down for me.", "No, that is all. Thank you."],
    },
  },
  smalltalk: {
    name: "Everyday small talk",
    who: "Neighbour",
    role: "a cheerful neighbour who meets me outside",
    demo: {
      them: [
        "Hi there! Lovely weather today. How was your weekend?",
        "That sounds nice! What did you enjoy the most?",
        "I would like to try that too. Shall we have a coffee together soon?",
      ],
      you: ["Hi! It was good. I visited my family.", "I liked cooking together with my sister.", "Yes, let us meet on Friday."],
    },
  },
};

const PACES = {
  beginner: "Use very simple words and short sentences of at most 10 words.",
  normal: "Use natural everyday English.",
};

const DEMO_FEEDBACK =
  "Well done, you answered every question clearly. Next time, add one small example to each answer. " +
  "Try ending with a question of your own, so the talk goes on. Useful words to practise: experience, appointment, available.";

const STARTING_MS = 15_000;
const byId = (id) => document.getElementById(id);

export class RoleplayMode {
  /** @param startConversation () => Promise, turns the camera and avatar on if they are not on yet */
  constructor({ signToAi, rtcClient, demoMode, startConversation, onRecordEntry }) {
    this.ai = signToAi;
    this.rtcClient = rtcClient;
    this.demoMode = demoMode;
    this.startConversation = startConversation;
    this.onRecordEntry = onRecordEntry;
    this.scene = null; // the scenario that is running
    this.lines = []; // the whole conversation, for the feedback
    this.els = {
      scenario: byId("practiceScenarioSelect"),
      pace: byId("practicePaceSelect"),
      start: byId("practiceStartBtn"),
      startLabel: byId("practiceStartLabel"),
      end: byId("practiceEndBtn"),
    };
    this.els.start.addEventListener("click", () => this.start());
    this.els.end.addEventListener("click", () => this.finish());
    this._sync();
  }

  get name() {
    return (this.scene || SCENARIOS[this.els.scenario.value]).name;
  }

  /** What the shared screen needs to know while Practice is open (SignToAiController.openThread). */
  get role() {
    return {
      empty: "Choose a scenario and Start practice. What is said appears here in writing.",
      isReady: () => Boolean(this.scene),
      notReady: "Choose Start practice first.",
      you: (signed) => `You (${signed ? "ASL" : "typed"})`,
      them: () => ({ name: this.scene.who, record: `${this.scene.who} (AI)` }),
      wrap: (reply) => this._instruction(`My reply: ${reply}`),
      demoReply: () => this._demoLine("them"),
      onTurn: (reply, answer) => this.lines.push(`Me: ${reply}`, `${this.scene.who}: ${answer}`),
    };
  }

  /** An example answer, for Demo Mode. */
  demoAnswer() {
    return this.scene ? this._demoLine("you") : null;
  }

  // The same place in both lists: the other person speaks first, then the user answers
  _demoLine(side) {
    const list = this.scene.demo[side];
    const turn = Math.floor(this.lines.length / 2) + (side === "them" && this.lines.length ? 1 : 0);
    return list[Math.min(turn, list.length - 1)];
  }

  _instruction(next) {
    return [
      `We are doing a role-play, so I can practise a conversation. You are ${this.scene.role}. Stay in character.`,
      `Answer in 2 or 3 short, clear sentences that are easy to sign. ${PACES[this.els.pace.value]}`,
      "No lists and no stage directions. End with one question for me.",
      next,
    ].join(" ");
  }

  async start() {
    if (this.busy) return;
    this.busy = true;
    this._sync();
    try {
      if (!this.rtcClient.isActive()) {
        await this.startConversation();
        // The avatar signs live only once the conversation has really started
        const until = Date.now() + STARTING_MS;
        while (["connecting", "waiting"].includes(this.rtcClient.state) && Date.now() < until) await new Promise((r) => setTimeout(r, 200));
        if (this.rtcClient.state === "disconnected") return; // the reason is already on the page
      }
      this.scene = SCENARIOS[this.els.scenario.value];
      this.lines = [];
      this.ai.clearThread();
      const answer = await this.ai.say({
        prompt: this._instruction("Please open the conversation now."),
        demoReply: () => this._demoLine("them"),
        them: { name: this.scene.who, record: `${this.scene.who} (AI)` },
      });
      if (answer) {
        this.lines.push(`${this.scene.who}: ${answer}`);
        this.ai.remember("Please open the conversation now.", answer);
      } else this.scene = null;
    } finally {
      this.busy = false;
      this._sync();
    }
  }

  async finish() {
    if (this.busy || !this.scene) return;
    if (this.lines.length < 2) {
      emitVisualToast("Answer at least once first, so there is something to give tips about.", "info");
      return;
    }
    this.busy = true;
    this._sync();
    const talk = this.lines.join("\n").slice(-12_000);
    const done = await this.ai.say({
      prompt:
        `The role-play "${this.scene.name}" is over. Step out of character and give me encouraging, practical feedback. ` +
        "Use at most 6 short sentences: what was clear, two things to try next time, and three useful words. " +
        "My lines were made from sign language by a computer, so a strange word can be its mistake. You did not see my signing, so do not judge it. " +
        `Here is the conversation:\n${talk}`,
      demoReply: () => DEMO_FEEDBACK,
      them: { name: "Practice feedback", record: "Practice feedback (AI)" },
    });
    this.busy = false;
    if (done) this.scene = null;
    this._sync();
  }

  /** Demo Mode was turned on or off, or a new conversation has started: an example never continues as a real one. */
  reset() {
    if (this.busy) return;
    this.scene = null;
    this.lines = [];
    this._sync();
  }

  _sync() {
    const running = Boolean(this.scene);
    this.els.scenario.disabled = Boolean(this.busy); // another scenario begins with "Start again"
    this.els.start.disabled = Boolean(this.busy);
    this.els.startLabel.textContent = this.busy && !running ? "Getting ready…" : running ? "Start again" : "Start practice";
    this.els.start.classList.toggle("btn-primary", !running);
    this.els.start.classList.toggle("btn-outline-secondary", running);
    this.els.end.classList.toggle("d-none", !running);
    this.els.end.disabled = Boolean(this.busy);
  }
}
