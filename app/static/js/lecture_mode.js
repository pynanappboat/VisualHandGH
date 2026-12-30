/**
 * VisualHandGH — Lecture: long listening in a classroom, a church or at an event
 *
 * Uses the Meeting Bridge screen (meeting_bridge.js) with a bigger avatar. The camera stays off until the user raises
 * their hand, and joins the connection that is already running (openCamera in webrtc.js).
 * Bookmarks and the AI summary are part of the conversation list, so they are also in the downloaded text.
 */

import { showBigCard } from "./big_card.js";
import { ROOM_SOUND } from "./meeting_bridge.js";
import { emitVisualToast } from "./presets.js";

export const LECTURE = {
  ...ROOM_SOUND,
  cameraOnDemand: true,
  showsTime: true,
  heard: "Speaker (speech)",
  mine: "Your question",
  signing: {
    off: {
      badge: "Your camera is off",
      help: "<strong>Your camera is off.</strong> Raise your hand to sign a question, or type it below.",
      button: "Raise hand and sign",
    },
    on: {
      badge: "Your hand is up",
      help: "<strong>Your camera is on.</strong> What you sign is spoken aloud. Lower your hand when you have finished.",
      button: "Lower hand",
    },
    closing: "Reading your last sentence, then the camera turns off",
  },
};

const SUMMARY = "Summary";
const LONGEST_TEXT = 60_000; // characters, about 3 hours of speech
const ASK_FOR_SUMMARY = `Summarize this talk for a Deaf reader, in plain and short English sentences.
First write 2 to 4 sentences with the main message. Then write up to 5 key points, each on its own line starting with a hyphen.
Include what is in the lines marked [BOOKMARK]. Use only what is in the text.
The text comes from speech recognition, so some words can be wrong. Say so if something important is unclear.

The text:
`;
const EXAMPLE_SUMMARY = `The speaker explained how small habits save water at home.
- Fix dripping taps: one tap can waste more than ten buckets a month.
- Collect rain water for washing and plants, and keep the container covered.
- Next week the group visits the water treatment plant. Bring your student card.`;

const byId = (id) => document.getElementById(id);

export class LectureMode {
  /**
   * @param log          the conversation list (conversation.js)
   * @param signToAi     asks the AI assistant that is set up (sign_to_ai.js)
   * @param sign         (text) => void, lets the avatar sign it
   * @param lastQuestion () => the last thing the user said
   */
  constructor({ log, signToAi, sign, lastQuestion }) {
    this.log = log;
    this.signToAi = signToAi;
    byId("lectureHandBtn").addEventListener("click", () => byId("mbToggleAslLiveBtn").click()); // the same, beside the avatar
    byId("lectureBookmarkBtn").addEventListener("click", () => this._bookmark());
    byId("lectureSummaryBtn").addEventListener("click", () => this._summarize());
    byId("lectureSignSummaryBtn").addEventListener("click", () => sign(byId("lectureSummaryText").textContent.replaceAll("\n- ", "\n")));
    byId("lectureShowLargeBtn").addEventListener("click", () => {
      const question = lastQuestion();
      if (question) showBigCard(question);
      else emitVisualToast("Nothing said yet. Sign it, type it or tap a phrase first.", "info");
    });
  }

  /** A new conversation starts, so the old summary goes away. */
  clear() {
    byId("lectureSummary").classList.add("d-none");
  }

  _bookmark() {
    const entry = this.log.toggleBookmark();
    if (!entry) emitVisualToast("Nothing to bookmark yet.", "info");
    else emitVisualToast(`${entry.bookmark ? "Bookmarked" : "Bookmark removed"}: “${entry.text}”`, "success");
  }

  async _summarize() {
    const lines = this.log.entries
      .filter(({ speaker }) => speaker !== SUMMARY)
      .map(({ time, speaker, text, bookmark }) => `[${time}] ${bookmark ? "[BOOKMARK] " : ""}${speaker}: ${text}`);
    if (!lines.length) {
      emitVisualToast("There is nothing to summarize yet.", "info");
      return;
    }
    const text = lines.join("\n");
    if (text.length > LONGEST_TEXT) emitVisualToast("This talk is very long, so the summary is about the last part.", "info");

    const button = byId("lectureSummaryBtn");
    const label = byId("lectureSummaryLabel");
    const conversation = this.log.id;
    button.disabled = true;
    label.textContent = "Writing a summary…";
    const answer = await this.signToAi.ask(ASK_FOR_SUMMARY + text.slice(-LONGEST_TEXT), { anyProvider: true, demoReply: () => EXAMPLE_SUMMARY });
    button.disabled = false;
    label.textContent = "Summarize with AI";
    if (!answer || conversation !== this.log.id) return;

    byId("lectureSummaryText").textContent = answer.reply;
    byId("lectureSummaryExample").classList.toggle("d-none", !answer.demo);
    byId("lectureSummary").classList.remove("d-none");
    byId("lectureSummary").scrollIntoView({ block: "nearest" });
    this.log.add(SUMMARY, answer.reply);
  }
}
