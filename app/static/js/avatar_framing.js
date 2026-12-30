/**
 * VisualHandGH — Signing Avatar Framing
 *
 * The avatar fills a 4:3 frame, showing as much as the Deaf user's camera: a little space above the head, both elbows
 * in view, and everything Sign-Speak renders at the bottom (its videos end at or just below the waist).
 */

// Avatars whose video has spare backdrop to trim, in % of the video, measured from real clips.
// Other avatars already match the frame. Keyed by video shape, since one avatar id can be served by
// either avatar generation.
const AVATAR_TRIMS = [
  { aspect: 668 / 512, top: 4.9, sides: 1.4 }, // v2-subject-3
  { aspect: 720 / 512, top: 0, sides: 2.6 }, // first-generation default-female / default-male
];
const ASPECT_TOLERANCE = 0.015; // WebRTC may resize the stream and round its dimensions

function applyFrame(video) {
  if (!video.videoWidth || !video.videoHeight) return;
  const aspect = video.videoWidth / video.videoHeight;
  const trim = AVATAR_TRIMS.find((t) => Math.abs(t.aspect - aspect) <= ASPECT_TOLERANCE);
  video.style.setProperty("object-view-box", trim ? `inset(${trim.top}% ${trim.sides}% 0)` : "none");
}

/** Keep one avatar <video> framed, with its own backdrop colour filling the rest of the stage. */
export function frameAvatarVideo(video) {
  const backdrop = document.createElement("canvas");
  backdrop.className = "vh-avatar-backdrop";
  backdrop.width = 2;
  backdrop.height = 1;
  backdrop.setAttribute("aria-hidden", "true");
  video.before(backdrop);
  const ctx = backdrop.getContext("2d");

  // Paint the video's left and right edge colours. Only the upper half: elbows can touch the lower edges.
  const paintBackdrop = () => {
    const { videoWidth: w, videoHeight: h } = video;
    if (!ctx || !w || !h || video.readyState < 2) return;
    ctx.drawImage(video, 0, h * 0.1, 4, h * 0.4, 0, 0, 1, 1);
    ctx.drawImage(video, w - 4, h * 0.1, 4, h * 0.4, 1, 0, 1, 1);
  };

  for (const type of ["loadedmetadata", "resize"]) video.addEventListener(type, () => applyFrame(video));
  for (const type of ["loadeddata", "timeupdate"]) video.addEventListener(type, paintBackdrop);
}
