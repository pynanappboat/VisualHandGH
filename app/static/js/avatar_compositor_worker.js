/* Joins the two halves of a see-through avatar picture over one colour. Started by avatar_compositor.js. */

let background = [255, 255, 255];
const canvas = new OffscreenCanvas(1, 1);
const ctx = canvas.getContext("2d", { willReadFrequently: true });

function compose(frame) {
  const width = frame.displayWidth;
  const height = Math.floor(frame.displayHeight / 2);
  if (canvas.width !== width || canvas.height !== height * 2) {
    canvas.width = width;
    canvas.height = height * 2;
  }
  ctx.drawImage(frame, 0, 0, width, height * 2);
  const { data } = ctx.getImageData(0, 0, width, height * 2);
  const half = width * height * 4;
  const [r, g, b] = background;

  for (let i = 0; i < half; i += 4) {
    const solid = data[half + i];
    if (solid > 247) continue; // the avatar itself
    if (solid < 8) {
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      continue;
    }
    const a = solid / 255; // soft edges, such as hair
    data[i] = data[i] * a + r * (1 - a);
    data[i + 1] = data[i + 1] * a + g * (1 - a);
    data[i + 2] = data[i + 2] * a + b * (1 - a);
  }
  return new VideoFrame(data.subarray(0, half), {
    format: "RGBX",
    codedWidth: width,
    codedHeight: height,
    timestamp: frame.timestamp,
  });
}

const joinHalves = {
  transform(frame, controller) {
    // Avatars are wider than tall. A frame that is not has the second half below it.
    if (frame.displayWidth >= frame.displayHeight) {
      controller.enqueue(frame);
      return;
    }
    controller.enqueue(compose(frame));
    frame.close();
  },
};

self.onmessage = ({ data: { color, readable, writable } }) => {
  if (color) background = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  if (readable) readable.pipeThrough(new TransformStream(joinHalves)).pipeTo(writable).catch(() => {});
};
