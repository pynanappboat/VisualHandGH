/**
 * VisualHandGH — Hears when someone starts and stops speaking (used by vad_khaya.js)
 *
 * Runs on the browser's sound thread. Timers in a page slow down when the page is behind a Zoom window; this does not.
 * Speech is what is clearly louder than the background. The background is the quietest moment of the last 2 seconds:
 * people pause between words, a fan does not. So a fan that is switched on is soon part of the background.
 */

const FRAME_MS = 20;
const START_FRAMES = 3; // loud for 60 ms: speech, not a click
const PAUSE_MS = 900; // the sentence has ended
const LONG_MS = 12_000; // someone who hardly pauses: from here a short pause is enough
const SHORT_PAUSE_MS = 300;
const LONGEST_MS = 20_000; // never keep the reader waiting longer than this

const QUIETEST_SPEECH = 0.006;
const START_TIMES_BACKGROUND = 3;
const KEEP_TIMES_BACKGROUND = 2;
const STEP_FRAMES = 10; // the background is updated every 200 ms
const STEPS = 10;

class SpeechDetector extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frameLength = Math.round((sampleRate * FRAME_MS) / 1000);
    this.quietest = []; // of each step
    this.paused = false;
    this._reset();
    this.port.onmessage = ({ data }) => {
      this.paused = data.paused;
      this._reset();
    };
  }

  _reset() {
    this.sum = 0;
    this.samples = 0;
    this.step = Infinity;
    this.stepFrames = 0;
    this.loudInARow = 0;
    this.speaking = false;
  }

  process([input]) {
    if (this.paused) return true;
    const sound = input[0]; // missing while the track gives nothing
    for (let i = 0; i < 128; i += 1) {
      const value = sound ? sound[i] : 0;
      this.sum += value * value;
      this.samples += 1;
      if (this.samples === this.frameLength) {
        this._frame(Math.sqrt(this.sum / this.samples));
        this.sum = 0;
        this.samples = 0;
      }
    }
    return true;
  }

  _frame(level) {
    this.step = Math.min(this.step, level);
    this.stepFrames += 1;
    if (this.stepFrames === STEP_FRAMES) {
      this.quietest.push(this.step);
      if (this.quietest.length > STEPS) this.quietest.shift();
      this.step = Infinity;
      this.stepFrames = 0;
    }
    const background = Math.min(...this.quietest); // Infinity at first: nothing counts as speech before it is known
    const times = this.speaking ? KEEP_TIMES_BACKGROUND : START_TIMES_BACKGROUND;
    const loud = level > Math.max(QUIETEST_SPEECH, background * times);

    if (!this.speaking) {
      this.loudInARow = loud ? this.loudInARow + 1 : 0;
      if (this.loudInARow < START_FRAMES) return;
      this.speaking = true;
      this.frames = START_FRAMES;
      this.speechFrames = START_FRAMES;
      this.quietInARow = 0;
      this.port.postMessage({ type: "start" });
      return;
    }

    this.frames += 1;
    if (loud) {
      this.speechFrames += 1;
      this.quietInARow = 0;
    } else {
      this.quietInARow += 1;
    }
    const ms = this.frames * FRAME_MS;
    if (this.quietInARow * FRAME_MS >= (ms >= LONG_MS ? SHORT_PAUSE_MS : PAUSE_MS)) {
      this._say("end");
      this.speaking = false;
      this.loudInARow = 0;
    } else if (ms >= LONGEST_MS) {
      this._say("cut");
      this.frames = 0;
      this.speechFrames = 0;
    }
  }

  _say(type) {
    this.port.postMessage({ type, speechMs: this.speechFrames * FRAME_MS });
  }
}

registerProcessor("speech-detector", SpeechDetector);
