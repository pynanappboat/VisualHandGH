/**
 * VisualHandGH — Search from any page: conversations, quick phrases and pages.
 */

import { getPhrases, getVisibleSessions } from "./presets.js";

const MAX_PER_GROUP = 5;

function snippetAround(text, query) {
  const at = text.toLowerCase().indexOf(query);
  const start = Math.max(0, at - 30);
  return `${start ? "…" : ""}${text.slice(start, at + query.length + 50)}${text.length > at + query.length + 50 ? "…" : ""}`;
}

function findSessions(query) {
  return getVisibleSessions().flatMap((session) => {
    if (session.conversation.toLowerCase().includes(query)) return [{ title: session.conversation, detail: "Conversation", session }];
    const line = (session.entries || []).flatMap(({ text, other }) => [text, other?.text || ""]).find((words) => String(words).toLowerCase().includes(query));
    return line ? [{ title: session.conversation, detail: snippetAround(line, query), session }] : [];
  });
}

export function bindSearch({ pages, onPage, onSession, onPhrase }) {
  const box = document.getElementById("vhSearch");
  const input = document.getElementById("vhGlobalSearch");
  const panel = document.getElementById("vhSearchResults");
  const status = document.getElementById("vhSearchStatus");
  if (!box || !input || !panel) return;

  const close = () => panel.classList.add("d-none");

  const addGroup = (heading, items, onPick) => {
    if (!items.length) return;
    const title = document.createElement("h2");
    title.textContent = heading;
    panel.append(title);
    for (const item of items.slice(0, MAX_PER_GROUP)) {
      const btn = document.createElement("button");
      btn.type = "button";
      const name = document.createElement("span");
      name.textContent = item.title;
      const detail = document.createElement("span");
      detail.className = "vh-hint";
      detail.textContent = item.detail;
      btn.append(name, detail);
      btn.addEventListener("click", () => {
        close();
        input.value = "";
        onPick(item);
      });
      panel.append(btn);
    }
  };

  const render = () => {
    const query = input.value.trim().toLowerCase();
    panel.replaceChildren();
    if (!query) {
      status.textContent = "";
      close();
      return;
    }
    addGroup("Conversations", findSessions(query), (item) => onSession(item.session));
    addGroup(
      "Quick phrases",
      getPhrases().filter((p) => p.toLowerCase().includes(query)).map((p) => ({ title: p, detail: "Speak aloud" })),
      (item) => onPhrase(item.title),
    );
    addGroup(
      "Pages",
      pages.filter((p) => p.title.toLowerCase().includes(query)).map((p) => ({ title: p.title, detail: "Open page", view: p.view })),
      (item) => onPage(item.view),
    );
    const count = panel.querySelectorAll("button").length;
    if (!count) {
      const none = document.createElement("p");
      none.textContent = `Nothing found for “${input.value.trim()}”. Try a word that was signed or said.`;
      panel.append(none);
    }
    status.textContent = count ? `${count} result${count === 1 ? "" : "s"}. Press the down arrow to choose.` : "Nothing found.";
    panel.classList.remove("d-none");
  };

  input.addEventListener("input", render);
  input.addEventListener("focus", render);
  box.addEventListener("focusout", (e) => {
    if (!box.contains(e.relatedTarget)) close();
  });
  panel.addEventListener("mousedown", (e) => e.preventDefault()); // keep focus, so a click is not lost to closing
  box.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      input.focus();
      close();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const stops = [input, ...panel.querySelectorAll("button")];
    const next = stops[stops.indexOf(document.activeElement) + (e.key === "ArrowDown" ? 1 : -1)];
    if (next) {
      e.preventDefault();
      next.focus();
    }
  });
  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      input.focus();
      input.select();
    }
  });
}
