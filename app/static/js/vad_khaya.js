/**
 * VisualHandGH — Finds speech in Asante Twi, Fante, Ga or Ewe, and records one sentence at a time
 *
 * Khaya has no live connection and charges by the size of a recording. So the sound stays on this computer until
 * someone speaks, and silence between sentences is not sent. Never used for English: Sign-Speak listens to that.
 * The listening itself is in vad_khaya_worklet.js.
 */

export const RECORDING_FORMATS = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"]; // the last one is for Safari
const BITS_PER_SECOND = 32_000; // clear for speech, and about an eighth of the size of a 16 kHz WAV
const PRE_ROLL_S = 0.5; // the recording runs this much behind the listening, so the first sound is not cut off
const MIN_SPEECH_MS = 300; // a cough or a click is not sent

export class KhayaVad {
  /**
   * @param onHearing  (speaking) => void
   * @param onSentence (recording, language) => void
   * @param onProblem  (err) => void, the browser cannot do this
   */
  constructor({ onHearing, onSentence, onProblem }) {
    this.onHearing = onHearing;
    this.onSentence = onSentence;
    this.onProblem = onProblem;
    this.run = null; // one track in one language
    this.paused = false;
  }

  /** Listen to a sound track. The track itself is not changed: Sign-Speak may have it muted. */
  async start(track, language) {
    if (this.run?.track === track && this.run.language === language) return;
    this.stop();

    const copy = track.clone();
    copy.enabled = true;
    const run = { track, language, copy, ctx: new AudioContext(), recorder: null };
    this.run = run;
    try {
      const { ctx } = run;
      await ctx.audioWorklet.addModule(new URL("./vad_khaya_worklet.js", import.meta.url));
      if (this.run !== run) return; // stopped while it was loading
      run.format = RECORDING_FORMATS.find((type) => MediaRecorder.isTypeSupported(type));
      const oneChannel = { channelCount: 1, channelCountMode: "explicit" };
      const source = ctx.createMediaStreamSource(new MediaStream([copy]));
      run.sink = new MediaStreamAudioDestinationNode(ctx, oneChannel);
      source.connect(new DelayNode(ctx, { delayTime: PRE_ROLL_S, maxDelayTime: PRE_ROLL_S })).connect(run.sink);

      run.detector = new AudioWorkletNode(ctx, "speech-detector", oneChannel);
      run.detector.port.onmessage = ({ data }) => this._onDetector(run, data);
      run.detector.port.postMessage({ paused: this.paused });
      source.connect(run.detector).connect(run.sink); // it adds only silence, and keeps running this way
      await ctx.resume();
    } catch (err) {
      if (this.run !== run) return;
      this.stop();
      this.onProblem(err);
    }
  }

  /** @param discard drop the sentence that is being said now, instead of sending it */
  stop({ discard = false } = {}) {
    const { run } = this;
    if (!run) return;
    this.run = null;
    this._endSentence(run, discard ? 0 : undefined);
    run.copy.stop();
    run.ctx.close().catch(() => {});
  }

  /** While a voice plays from this computer, or the microphone is muted. */
  setPaused(paused) {
    if (paused === this.paused) return;
    this.paused = paused;
    if (!this.run) return;
    this.run.detector?.port.postMessage({ paused });
    if (paused) this._endSentence(this.run);
  }

  _onDetector(run, { type, speechMs }) {
    if (this.run !== run || this.paused) return;
    if (type === "start") {
      this._startSentence(run);
    } else if (type === "cut") {
      const long = run.recorder;
      this._startSentence(run); // before the other one ends, so no sound falls between them
      this._finish(run, long, speechMs);
    } else {
      this._endSentence(run, speechMs);
    }
  }

  _startSentence(run) {
    const recorder = new MediaRecorder(run.sink.stream, { mimeType: run.format, audioBitsPerSecond: BITS_PER_SECOND });
    recorder.startedAt = performance.now();
    recorder.start();
    run.recorder = recorder;
    this.onHearing(true);
  }

  _endSentence(run, speechMs) {
    if (!run.recorder) return;
    this._finish(run, run.recorder, speechMs);
    run.recorder = null;
    this.onHearing(false);
  }

  _finish({ language }, recorder, speechMs = performance.now() - recorder.startedAt) {
    if (speechMs >= MIN_SPEECH_MS) {
      recorder.ondataavailable = ({ data }) => data.size && this.onSentence(data, language);
    }
    recorder.stop();
  }
}
