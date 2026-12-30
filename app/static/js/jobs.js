/**
 * VisualHandGH — Uploads and background jobs at Sign-Speak
 *
 * Sign-Speak finishes a job, and charges for it, even when nobody is waiting for the result. So the app does
 * not stop after a fixed time: it waits until the job has ended, or until the user cancels it.
 */

import { serverMessage } from "./feedback.js";
import { emitGlobalAlert, emitVisualToast } from "./presets.js";

const ENDED = new Set(["completed", "failed", "canceled", "ready", "rejected"]); // jobs and files
const MAX_MISSES = 10; // checks in a row without an answer, about a minute

const byId = (id) => document.getElementById(id);

export class CanceledError extends Error {}

export function requestError(resp, data, fallback) {
  return Object.assign(new Error(serverMessage(data) || `${fallback} (error ${resp.status}).`), {
    status: resp.status,
    suggestDemo: Boolean(data?.suggest_demo || resp.status === 402),
  });
}

// ---------------------------------------------------------------------------
// Progress bar and Cancel button
// ---------------------------------------------------------------------------

/** Progress in words, with the time so far and a Cancel button. finish() clears it, whether the job worked or not. */
export function createProgress(prefix) {
  const el = (name) => byId(`${prefix}Progress${name}`);
  const cancelBtn = byId(`${prefix}CancelBtn`);
  let clock = null;
  let wake = null;
  let cancelRequested = false;

  const setCancelRequested = (requested) => {
    cancelRequested = requested;
    if (cancelBtn) cancelBtn.disabled = requested;
  };
  const showTime = (startedAt) => {
    const sec = Math.floor((Date.now() - startedAt) / 1000);
    if (el("Time")) el("Time").textContent = sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${sec % 60}s`;
  };

  cancelBtn?.addEventListener("click", () => {
    setCancelRequested(true);
    if (el("Label")) el("Label").textContent = "Cancelling…";
    wake?.();
  });

  const progress = {
    get cancelRequested() {
      return cancelRequested;
    },
    start(label) {
      setCancelRequested(false);
      const startedAt = Date.now();
      showTime(startedAt);
      clearInterval(clock);
      clock = setInterval(() => showTime(startedAt), 1000);
      progress.set(5, label);
      el("Wrap")?.classList.remove("d-none");
    },
    set(pct, label) {
      if (el("Bar")) el("Bar").style.width = `${pct}%`;
      if (el("Label") && !cancelRequested) el("Label").textContent = label;
    },
    /** Pause between checks. Pressing Cancel ends the pause at once. */
    wait(ms) {
      if (cancelRequested) return Promise.resolve();
      return new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    },
    allowCancel: () => setCancelRequested(false),
    finish() {
      clearInterval(clock);
      el("Wrap")?.classList.add("d-none");
    },
  };
  return progress;
}

/** For a job with no progress bar of its own. */
export const NO_PROGRESS = Object.freeze({
  cancelRequested: false,
  set() {},
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  allowCancel() {},
});

/** Run one tool action with its progress bar, and say in words if it was cancelled or failed. */
export async function runWithProgress({ button, progress, uploads = null, label }, work) {
  let canceled = false;
  button.disabled = true;
  uploads?.setBusy(true);
  progress.start(label);
  try {
    await work();
  } catch (err) {
    canceled = err instanceof CanceledError;
    const message = [err.message, uploads?.reminder()].filter(Boolean).join(" ");
    if (canceled) emitVisualToast(message, "info");
    else emitGlobalAlert(message, { variant: err.status === 402 ? "warning" : "danger", suggestDemo: err.suggestDemo });
  } finally {
    progress.finish();
    uploads?.setBusy(false);
    button.disabled = false;
    if (canceled) button.focus(); // the Cancel button is gone, so keyboard users go back to where they started
  }
}

// ---------------------------------------------------------------------------
// Uploaded files
// ---------------------------------------------------------------------------

/** The files sent from this page and not deleted yet, with the button that deletes them. */
export function createUploads(buttonId, noun) {
  const btn = byId(buttonId);
  const ids = new Set();
  const isExample = (id) => id.startsWith("file_demo_");
  const realIds = () => [...ids].filter((id) => !isExample(id));

  const render = () => {
    btn?.classList.toggle("d-none", ids.size === 0);
    const label = btn?.querySelector("span");
    if (label) label.textContent = ids.size > 1 ? `Delete ${ids.size} uploaded ${noun}s` : `Delete uploaded ${noun}`;
  };

  btn?.addEventListener("click", async () => {
    const real = realIds().length;
    let problem = "";
    btn.disabled = true;
    for (const id of [...ids]) {
      if (!isExample(id)) {
        const resp = await fetch(`/api/files/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => null);
        // 404: it is already gone
        if (!resp?.ok && resp?.status !== 404) {
          problem = serverMessage(await resp?.json().catch(() => null)) || "Please try again.";
          continue;
        }
      }
      ids.delete(id);
    }
    btn.disabled = false;
    render();
    if (problem) emitGlobalAlert(`Your ${noun} could not be deleted. ${problem}`, { variant: "warning" });
    else if (!real) emitVisualToast(`The example ${noun} was deleted.`, "success");
    else emitVisualToast(`Your ${noun}${real > 1 ? "s were" : " was"} deleted from Sign-Speak.`, "success");
  });

  return {
    add(id) {
      if (id) ids.add(id);
      render();
    },
    forget(id) {
      ids.delete(id);
      render();
    },
    setBusy(busy) {
      if (btn) btn.disabled = busy;
    },
    reminder() {
      const real = realIds().length;
      if (!real) return "";
      const stored = real > 1 ? `Your ${noun}s are still stored at Sign-Speak` : `Your ${noun} is still stored at Sign-Speak`;
      return `${stored}. To remove ${real > 1 ? "them" : "it"}, choose “${btn?.textContent.trim()}”.`;
    },
  };
}

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------

async function submit(url, options, uploads) {
  const resp = await fetch(url, { method: "POST", ...options }).catch(() => null);
  if (!resp) throw new Error("The app could not reach its server. Check your connection, then try again.");
  const data = await resp.json().catch(() => ({}));
  uploads?.add(resp.ok ? data.file_id : data.stored_file_id);
  if (!resp.ok) throw requestError(resp, data, "This could not be sent");
  return data;
}

/** Check a file or a job until it has ended, and return it. Short connection problems are waited out. */
async function waitUntilEnded(url, progress, { onCheck, onCancel }) {
  const startedAt = Date.now();
  let misses = 0;
  for (;;) {
    const waited = Date.now() - startedAt;
    await progress.wait(waited < 10_000 ? 1500 : waited < 60_000 ? 2500 : 5000);
    if (progress.cancelRequested && (await onCancel())) return null;

    const resp = await fetch(url).catch(() => null);
    const data = (await resp?.json().catch(() => null)) || {};
    const seconds = (Date.now() - startedAt) / 1000;
    if (!resp || resp.status >= 500) {
      misses += 1;
      if (misses >= MAX_MISSES) {
        throw new Error("The app lost contact with Sign-Speak. The work may still finish there and use credits.");
      }
      onCheck("connection_problem", seconds);
      continue;
    }
    misses = 0;
    if (data.error?.code === "rate_limited") {
      onCheck("rate_limited", seconds);
      await progress.wait(Number(resp.headers.get("Retry-After") || data.retry_after || 3) * 1000);
      continue;
    }
    if (!resp.ok) throw requestError(resp, data, "Sign-Speak did not answer");
    if (ENDED.has(data.status)) return data;
    onCheck(data.status, seconds);
  }
}

const WAITING_WORDS = {
  processing: "Checking your file…",
  queued: "Waiting in line…",
  in_progress: "Working on it…",
  rate_limited: "Sign-Speak is busy. Trying again soon…",
  connection_problem: "Connection problem. Trying again…",
};

function describe(status, seconds) {
  if (status === "in_progress" && seconds > 60) return "Still working. Long recordings take a few minutes…";
  return WAITING_WORDS[status] || "Working on it…";
}

async function cancelJob(url, progress) {
  const resp = await fetch(url, { method: "POST" }).catch(() => null);
  if (resp?.ok) return true;
  const data = await resp?.json().catch(() => null);
  if (data?.error?.code === "not_cancelable") {
    emitVisualToast("It had already ended, so there was nothing to cancel.", "info");
  } else {
    emitVisualToast("The cancel request did not get through. The work is still running. Choose Cancel to try again.", "warning");
  }
  progress.allowCancel();
  return false;
}

/** Wait for a job and return it when completed. `base` is its address in this app, such as /api/translate. */
export async function waitForJob(base, jobId, progress) {
  const id = encodeURIComponent(jobId);
  const job = await waitUntilEnded(`${base}/status/${id}`, progress, {
    // Sign-Speak gives no percentage, so the bar only moves more and more slowly towards the end
    onCheck: (status, seconds) => progress.set(35 + 60 * (1 - Math.exp(-seconds / 60)), describe(status, seconds)),
    onCancel: () => cancelJob(`${base}/cancel/${id}`, progress),
  });
  if (!job || job.status === "canceled") {
    throw new CanceledError("Cancelled. Sign-Speak may charge for the part it had already done.");
  }
  if (job.status !== "completed") {
    throw new Error(serverMessage(job) || "Sign-Speak could not finish this. Please try again.");
  }
  progress.set(100, "Finished");
  return job;
}

/** Start a job from a JSON request and wait for it. */
export async function runJob({ submitUrl, base, body, progress }) {
  const job = await submit(submitUrl, { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return waitForJob(base, job.id, progress);
}

/** Upload a recording, start its job and wait for it. */
export async function runFileJob({ submitUrl, base, file, model, progress, uploads }) {
  const form = new FormData();
  form.append("file", file);
  form.append("model", model);
  let job = await submit(submitUrl, { body: form }, uploads);

  if (job.phase === "file_processing") {
    const fileId = job.file_id;
    const checked = await waitUntilEnded(`/api/files/${encodeURIComponent(fileId)}`, progress, {
      onCheck: (status, seconds) => progress.set(25, describe(status, seconds)),
      onCancel: () => true,
    });
    if (!checked || progress.cancelRequested) {
      throw new CanceledError("Cancelled. The work had not started, so nothing was charged.");
    }
    if (checked.status === "rejected") {
      uploads.forget(fileId); // Sign-Speak deletes rejected files itself
      throw new Error(serverMessage(checked) || "Sign-Speak could not use this file. Please try another one.");
    }
    job = await submit(
      submitUrl,
      { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ file_id: fileId, model }) },
      uploads,
    );
  }
  return waitForJob(base, job.id, progress);
}
