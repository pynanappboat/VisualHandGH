/**
 * VisualHandGH — One message over the whole screen, to turn towards a hearing person
 *
 * Used for emergency phrases, the Deaf card and a question in a lecture. Always black on white, in both themes.
 */

const byId = (id) => document.getElementById(id);

/**
 * @param text  what the other person reads
 * @param say   () => Promise, speaks it aloud. Without it there is no voice.
 * @param extra (true | false) => void, shows or hides more on the card (the Deaf card's notes)
 */
export function showBigCard(text, { say = null, extra = null } = {}) {
  const dialog = byId("vhBigCard");
  const status = byId("vhBigCardStatus");
  const sayBtn = byId("vhBigCardSayBtn");
  const words = byId("vhBigCardText");
  words.textContent = text;
  words.dataset.length = text.length > 160 ? "long" : text.length > 60 ? "medium" : "short";
  status.textContent = "";
  extra?.(true);

  const speak = async () => {
    sayBtn.disabled = true;
    status.textContent = "Speaking aloud now…";
    const spoken = await say();
    sayBtn.disabled = false;
    status.textContent = spoken === false ? "Not spoken. Show this screen instead." : "Spoken.";
  };
  sayBtn.classList.toggle("d-none", !say);
  sayBtn.disabled = false;
  sayBtn.onclick = speak;
  byId("vhBigCardCloseBtn").onclick = () => dialog.close();
  dialog.onclose = () => extra?.(false);
  if (!dialog.open) dialog.showModal();
  byId("vhBigCardCloseBtn").focus();
  return { speak };
}
