/**
 * VisualHandGH — Captions
 *
 * The newest caption is always large and in the same place. Earlier ones move into a list below it,
 * so nothing is lost while the reader is watching the signer.
 */

import { ENGLISH, LANGUAGES } from "./presets.js";

const KEEP_EARLIER = 30;

/** The same message in the other language: smaller, under the caption, with the name of the language. */
export function otherLanguageLine({ language, text, example = false }) {
  const { name, tag } = LANGUAGES[language];
  const line = document.createElement("span");
  line.className = "vh-other-language";
  const label = document.createElement("strong");
  label.textContent = example ? `${name} (example)` : name;
  const words = document.createElement("span");
  words.lang = tag;
  words.textContent = text;
  line.append(label, " ", words);
  return line;
}

/**
 * @param other the same message in another language: { language, text, example }
 * @param time  show when it was said (Lecture)
 */
export function showCaption(el, text, { keepEarlier = true, language = ENGLISH, other = null, time = false } = {}) {
  if (!el) return;
  if (el.hasAttribute("data-placeholder")) {
    el.dataset.hint = el.textContent;
    el.removeAttribute("data-placeholder");
  } else if (keepEarlier && el.textContent.trim()) {
    let list = el.nextElementSibling;
    if (!list?.classList.contains("vh-caption-history")) {
      list = document.createElement("ol");
      list.className = "vh-caption-history";
      list.setAttribute("aria-label", "Earlier, newest first");
      list.tabIndex = 0;
      el.after(list);
    }
    const item = document.createElement("li");
    item.lang = el.lang;
    item.append(...el.childNodes);
    list.prepend(item);
    while (list.children.length > KEEP_EARLIER) list.lastElementChild.remove();
  }
  el.textContent = text;
  el.lang = LANGUAGES[language].tag;
  if (time) {
    const when = document.createElement("time");
    when.textContent = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    el.prepend(when, " ");
  }
  if (other) el.append(otherLanguageLine(other));
}

/** Back to the starting text, for a new conversation. */
export function clearCaption(el) {
  if (!el || el.hasAttribute("data-placeholder")) return;
  if (el.nextElementSibling?.classList.contains("vh-caption-history")) el.nextElementSibling.remove();
  el.textContent = el.dataset.hint || "";
  el.removeAttribute("lang");
  el.setAttribute("data-placeholder", "");
}
