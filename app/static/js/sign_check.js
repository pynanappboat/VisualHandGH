/**
 * VisualHandGH — Checks what Sign-Speak says the user signed, before it becomes a message
 *
 * Sign-Speak alone decides when the user signs, and sometimes it is wrong while they only sit and look at the camera.
 * - Nothing moved in the camera picture: no "Signing now", no green frame, no message.
 * - A low score or a very short sign: the message is marked "unsure", and the user is asked before it is spoken.
 * What the user signs with the Sign now button is never checked.
 *
 * Movement can never START anything here: it is not proof of signing. Only stillness counts, and it can only block.
 */

const LOW_SCORE = 0.4; // Sign-Speak names no limit. Its own example of a good sentence has 0.65.
const SHORT_SECONDS = 0.5;
const LOOK_BACK_MS = 2500; // Sign-Speak notices signing a moment after it began
const LONG_SIGNING_MS = 10_000;

const WIDTH = 80;
const HEIGHT = 60;
const HALVINGS = 2; // the camera picture is made this small in steps
const LOOK_EVERY_MS = 125;
const KEEP_MS = 30_000;
const LEAST_CHANGE = 6; // how much a point's brightness (0-255) must change to count, in a dim room
const MOST_CHANGE = 16; // and in a bright one, where every movement changes the picture more
const HANDS = 0.012; // share of the points beside and below the head that must change: about one hand
const ANYWHERE = 0.03; // or share of the whole picture, for hands in front of the face. Blinking and breathing are far less.
const ENOUGH_LOOKS = 3; // looks with movement, about a third of a second: the shortest sign
const CLOSE_LOOKS = 5; // they must be this close together, so that single blinks do not add up
const isHead = (x, y) => x > WIDTH * 0.28 && x < WIDTH * 0.72 && y < HEIGHT * 0.6;

const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

/** Compares small grey pictures of the camera, on this computer. Nothing is saved or sent. */
export class Movement {
  constructor() {
    this.looks = []; // { at, moved, share }
    this.onLook = null;
    this.timer = null;
  }

  /** Watch this camera, or stop when there is none */
  watch(stream) {
    clearInterval(this.timer);
    this.timer = null;
    this.looks = [];
    this.pictures = [];
    if (!stream) {
      if (this.video) this.video.srcObject = null;
      return;
    }
    if (!this.video) {
      this.video = document.createElement("video");
      this.video.muted = true;
      this.video.playsInline = true;
      const canvas = document.createElement("canvas");
      canvas.width = WIDTH * 2 ** HALVINGS;
      canvas.height = HEIGHT * 2 ** HALVINGS;
      this.ctx = canvas.getContext("2d", { willReadFrequently: true });
    }
    this.video.srcObject = stream;
    this.video.play().catch(() => {});
    this.timer = setInterval(() => this._look(), LOOK_EVERY_MS);
  }

  _look() {
    const { currentTime } = this.video;
    // Without a new picture the app knows nothing, and a frozen picture must not count as stillness
    if (this.video.readyState < 2 || document.hidden || currentTime === this.lastTime) return;
    this.lastTime = currentTime;
    const { canvas } = this.ctx;
    let { width, height } = canvas;
    this.ctx.drawImage(this.video, 0, 0, width, height);
    // Halving averages neighbouring points, so camera grain in a dim room is not seen as movement
    for (let i = 0; i < HALVINGS; i += 1) {
      this.ctx.drawImage(canvas, 0, 0, width, height, 0, 0, width / 2, height / 2);
      width /= 2;
      height /= 2;
    }
    const { data } = this.ctx.getImageData(0, 0, WIDTH, HEIGHT);
    const picture = new Float32Array(WIDTH * HEIGHT);
    for (let i = 0; i < picture.length; i += 1) picture[i] = data[i * 4 + 1];
    this.pictures = [...this.pictures.slice(-2), picture];
    if (this.pictures.length < 3) return;

    const at = performance.now();
    const share = this._change(this.pictures[0], picture); // a quarter of a second apart, so slow signs count too
    const moved = share.hands > HANDS || share.all > ANYWHERE;
    this.looks = [...this.looks.filter((look) => at - look.at < KEEP_MS), { at, moved, share: Math.max(share.hands, share.all) }];
    this.onLook?.();
  }

  _change(before, now) {
    const average = mean(now);
    const drift = average - mean(before); // the whole picture getting lighter or darker is not movement
    const contrast = Math.sqrt(mean(now.map((value) => (value - average) ** 2)));
    const enough = Math.min(MOST_CHANGE, Math.max(LEAST_CHANGE, contrast * 0.2));
    let all = 0;
    let hands = 0;
    let handPoints = 0;
    for (let i = 0; i < now.length; i += 1) {
      const changed = Math.abs(now[i] - before[i] - drift) > enough;
      const beside = !isHead(i % WIDTH, Math.floor(i / WIDTH));
      if (changed) all += 1;
      if (beside) handPoints += 1;
      if (changed && beside) hands += 1;
    }
    return { all: all / now.length, hands: hands / handPoints };
  }

  /** "moved", "still", or "unknown" if the app could not look often enough, for example while the page was hidden */
  between(from, to) {
    const looks = this.looks.filter(({ at }) => at >= from && at <= to);
    if (looks.some((_, i) => looks.slice(i, i + CLOSE_LOOKS).filter(({ moved }) => moved).length >= ENOUGH_LOOKS)) return "moved";
    const expected = (to - Math.max(from, to - KEEP_MS)) / LOOK_EVERY_MS;
    return looks.length < expected / 2 ? "unknown" : "still";
  }
}

export class SignCheck {
  /**
   * @param onSeen     (seen) => void, whether the page shows that the user is signing
   * @param onText     (text) => void, the sentence so far. Empty when the user has stopped.
   * @param onMessage  (text, { unsure }) => void, a finished sentence. Empty if there is none.
   * @param onLongSign () => void, during a long sentence, so that the conversation does not end as idle
   * @param lateMs     a sentence can arrive this long after the user stopped
   */
  constructor({ onSeen, onText, onMessage, onLongSign, lateMs, movement = new Movement() }) {
    Object.assign(this, { onSeen, onText, onMessage, onLongSign, lateMs, movement });
    this.onResult = null; // for the test view (sign_test.js)
    movement.onLook = () => this._show();
    this._forget();
  }

  watch(stream) {
    this.movement.watch(stream);
  }

  /** The conversation is over. */
  reset() {
    this._forget();
    this._setText("");
    this._show();
  }

  _forget() {
    this.signing = false; // what Sign-Speak says
    this.manual = false; // the Sign now button is on
    this.trustedUntil = 0;
    this.lastEnd = 0; // when the user last stopped signing
    this.lastDone = 0; // and when the last final text came
    this.open = []; // sentences without their final text
    this.textShown ??= "";
    this.seen ??= false;
  }

  setManual(on) {
    this.manual = on;
    this.trustedUntil = on ? Infinity : performance.now() + this.lateMs;
    if (!on) this._stopped();
    this._show();
  }

  get _trusted() {
    return performance.now() < this.trustedUntil;
  }

  activity(state) {
    const signing = state === "signing";
    if (signing === this.signing) return;
    this.signing = signing;
    if (!signing && !this.manual) this._stopped();
    else if (signing && this.open.every(({ end }) => end)) this._begin(performance.now() - LOOK_BACK_MS);
    this._show();
  }

  _stopped() {
    this.lastEnd = performance.now();
    this.open = this.open.filter(({ spare, id }) => !spare || id);
    for (const sentence of this.open) sentence.end ||= this.lastEnd;
    this._setText("");
  }

  delta(text, { item_id: id = null } = {}) {
    const sentence = this._sentence(id, ({ end }) => !end) || this._begin(performance.now() - LOOK_BACK_MS, id);
    if (sentence.end) return; // the user has stopped, so "Signing now" does not come back
    sentence.text = text;
    if (this._trusted || (this._isReal(sentence) && performance.now() - sentence.start > LONG_SIGNING_MS)) this.onLongSign();
    this._show();
  }

  done(text, { item_id: id = null, confidence = null, segments = [] } = {}) {
    const sentence = this._sentence(id, ({ end }) => end) || this._begin(Math.max(performance.now() - this.lateMs, this.lastDone), id, 0);
    const trusted = this._trusted;
    const looked = (sentence.end || performance.now()) - sentence.from;
    const tooShort = !trusted && !this._isReal(sentence) && looked < LOOK_EVERY_MS * CLOSE_LOOKS; // to be sure that nothing moved
    const real = trusted || tooShort || this._isReal(sentence);
    const message = String(text || "").trim();
    const seconds = segments?.length ? segments.at(-1).end - segments[0].start : null;
    const weak = (typeof confidence === "number" && confidence < LOW_SCORE) || (seconds !== null && seconds < SHORT_SECONDS);
    const unsure = !trusted && (weak || tooShort);

    this.open = this.open.slice(this.open.indexOf(sentence) + 1);
    if (!this.manual) this.trustedUntil = 0;
    this.lastDone = performance.now();
    if (!sentence.end) this.lastEnd = this.lastDone;
    if (this.signing && !this.open.length) this._begin(this.lastDone).spare = true; // Sign-Speak still sees signing
    this._setText("");
    this._show();

    this.onMessage(real ? message : "", { unsure });
    if (message) this.onResult?.({ text: message, score: confidence, seconds, ...this._movement(sentence), result: trusted ? "trusted" : !real ? "blocked" : unsure ? "asked" : "accepted" });
  }

  /** @param from movement counts from here, but not the movement of the sentence before (notBefore) */
  _begin(from, id = null, notBefore = this.lastEnd) {
    const sentence = { id, from: Math.max(from, notBefore), start: performance.now(), end: 0, moved: false, text: "" };
    this.open.push(sentence);
    return sentence;
  }

  /** The sentence with this id. Its first text has an id that is new, so it belongs to a sentence without one. */
  _sentence(id, isLikely) {
    this.open = this.open.filter(({ end }) => !end || performance.now() - end < this.lateMs);
    const without = this.open.filter((s) => !s.id);
    const sentence = this.open.find((s) => id && s.id === id) || without.find(isLikely) || without[0];
    if (sentence) sentence.id = id;
    return sentence;
  }

  // Not knowing counts as real: a sentence that was signed must not get lost
  _isReal(sentence) {
    if (!sentence.moved) sentence.moved = this.movement.between(sentence.from, sentence.end || performance.now()) === "moved";
    return sentence.moved || this.movement.between(sentence.from, sentence.end || performance.now()) === "unknown";
  }

  _movement({ from, end }) {
    const looks = this.movement.looks.filter(({ at }) => at >= from && at <= (end || performance.now()));
    return { most: Math.max(0, ...looks.map(({ share }) => share)), movedLooks: looks.filter(({ moved }) => moved).length, looks: looks.length };
  }

  _show() {
    const sentence = this.open.at(-1);
    const real = this.manual || Boolean(sentence && this._isReal(sentence));
    if (real && sentence?.text && !sentence.end) this._setText(sentence.text);
    const seen = this.signing && real;
    if (seen !== this.seen) {
      this.seen = seen;
      this.onSeen(seen);
    }
  }

  _setText(text) {
    if (text === this.textShown) return;
    this.textShown = text;
    this.onText(text);
  }
}
