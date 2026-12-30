/**
 * VisualHandGH — Puts a colour behind the live signing avatar
 *
 * Sign-Speak sends a see-through avatar as a double-height picture: the avatar on top, and below it how solid
 * each point is, as grey. The two halves are joined in a worker, so the avatar keeps moving when this page is
 * behind a meeting window (Pop out avatar). The result is a normal video stream.
 */

/** Chrome and Edge. In other browsers Sign-Speak fills in the colour itself, when a conversation starts. */
export const canRecolorLive = () =>
  ["MediaStreamTrackProcessor", "MediaStreamTrackGenerator", "OffscreenCanvas", "Worker"].every(
    (name) => typeof window[name] === "function",
  );

export class AvatarCompositor {
  constructor(track, color) {
    const { readable } = new MediaStreamTrackProcessor({ track });
    this.output = new MediaStreamTrackGenerator({ kind: "video" });
    const { writable } = this.output;
    this.worker = new Worker(new URL("./avatar_compositor_worker.js", import.meta.url));
    this.worker.postMessage({ color, readable, writable }, [readable, writable]);
    this.stream = new MediaStream([this.output]);
  }

  setColor(color) {
    this.worker.postMessage({ color });
  }

  stop() {
    this.output.stop();
    this.worker.terminate();
  }
}
