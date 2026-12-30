/**
 * VisualHandGH — Test view for sign_check.js, only with ?signtest in the address of the live page
 *
 * Lists every sentence Sign-Speak sent, with its score, and what the app did with it. Nothing is saved or sent.
 */

import { copyText, escapeHtml } from "./presets.js";

const RESULTS = {
  accepted: "Accepted",
  asked: "Asked: did you sign this?",
  blocked: "Blocked: nothing moved",
  trusted: "Accepted: Sign now",
};
const KEEP = 30;
const percent = (share) => `${(share * 100).toFixed(1)} %`;

export function showSignTest(signCheck) {
  const lines = [];
  const panel = document.createElement("details");
  panel.className = "vh-sign-test";
  panel.open = true;
  panel.innerHTML = `
    <summary>Sign test</summary>
    <p>Movement now: <strong data-now>no camera</strong></p>
    <ol data-list></ol>
    <button type="button" class="btn btn-sm btn-outline-secondary">Copy the list</button>`;
  document.body.append(panel);
  const now = panel.querySelector("[data-now]");
  const list = panel.querySelector("[data-list]");
  list.innerHTML = "<li>Start a conversation. Every sentence is listed here.</li>";
  panel.querySelector("button").addEventListener("click", () => copyText(lines.join("\n"), "List copied."));

  signCheck.movement.onLook = ((show) => () => {
    show();
    const { moved, share } = signCheck.movement.looks.at(-1);
    now.textContent = `${moved ? "yes" : "no"} (${percent(share)})`;
  })(signCheck.movement.onLook);

  signCheck.onResult = ({ text, score, seconds, most, movedLooks, looks, result }) => {
    const facts = [
      `score ${typeof score === "number" ? score.toFixed(2) : "none"}`,
      `${seconds === null ? "?" : seconds.toFixed(1)} s`,
      `moved ${movedLooks} of ${looks}, most ${percent(most)}`,
    ].join(", ");
    lines.unshift(`${new Date().toLocaleTimeString()} | ${RESULTS[result]} | ${facts} | ${text}`);
    lines.length = Math.min(lines.length, KEEP);
    list.innerHTML = lines
      .map((line) => line.split(" | "))
      .map(([time, what, how, ...words]) => `<li><strong>${escapeHtml(what)}</strong> ${escapeHtml(words.join(" | "))}<br>${escapeHtml(`${time}, ${how}`)}</li>`)
      .join("");
  };
}
