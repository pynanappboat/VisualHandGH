/**
 * VisualHandGH — Real camera and microphone status for the dashboard.
 * Reports what the browser actually says, never an assumed "Ready".
 */

const ICONS = { ok: "bi-check-circle-fill", warn: "bi-exclamation-triangle-fill", bad: "bi-x-circle-fill", idle: "bi-circle" };

const DEVICES = {
  Video: { permission: "camera", kind: "videoinput", missing: "No camera found" },
  Mic: { permission: "microphone", kind: "audioinput", missing: "No microphone found" },
};

/** Set one dashboard row. state: ok | warn | bad | idle */
export function setStatus(name, state, text) {
  const row = document.getElementById(`health${name}`);
  if (!row) return;
  row.dataset.state = state;
  row.querySelector("[data-device-icon]").className = `bi ${ICONS[state]}`;
  document.getElementById(`health${name}Text`).textContent = text;
}

/** Say why a camera or microphone could not be opened, in plain words. */
export function describeDeviceError(err) {
  if (err?.name === "NotAllowedError") return "Blocked. Allow it in your browser’s site settings";
  if (err?.name === "NotFoundError") return "Not found. Is it plugged in?";
  if (err?.name === "NotReadableError") return "In use by another app";
  return "Could not be opened";
}

async function permissionFor(name) {
  try {
    return await navigator.permissions.query({ name });
  } catch {
    return null; // this browser does not report it
  }
}

const watched = new Set();

export async function refreshDeviceStatus() {
  if (!navigator.mediaDevices?.getUserMedia) {
    // Browsers only allow the camera on https:// or on this computer itself
    for (const name of Object.keys(DEVICES)) setStatus(name, "bad", "Needs a secure (https) address");
    return;
  }
  const found = await navigator.mediaDevices.enumerateDevices().catch(() => null);
  for (const [name, device] of Object.entries(DEVICES)) {
    const permission = await permissionFor(device.permission);
    if (permission && !watched.has(name)) {
      watched.add(name);
      permission.addEventListener?.("change", refreshDeviceStatus);
    }
    if (found && !found.some((d) => d.kind === device.kind)) setStatus(name, "bad", device.missing);
    else if (permission?.state === "denied") setStatus(name, "bad", describeDeviceError({ name: "NotAllowedError" }));
    else if (permission?.state === "granted") setStatus(name, "ok", "Ready");
    else setStatus(name, "idle", "Not checked yet");
  }
}

navigator.mediaDevices?.addEventListener?.("devicechange", refreshDeviceStatus);
