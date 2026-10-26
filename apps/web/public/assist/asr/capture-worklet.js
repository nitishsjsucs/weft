// Live captions' capture worklet (apps/web/src/components/assist/local-asr.ts; the conversation spec 5): mixes the
// microphone to mono, resamples it to 16 kHz with a windowed-sinc low-pass (any context rate), and posts 512-sample
// (32 ms) Float32 frames on the MessagePort it is handed, which is the live captions worker's. A fixed ring buffer, so
// the audio thread allocates nothing per quantum except the posted frame. Served by Weft itself (worklets load only
// from the page's own origin under the hosted CSP).
const OUT_RATE = 16000, FRAME = 512, HALF = 16, RING = 4096;

class WeftCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / OUT_RATE;                 // input samples per output sample
    this.fc = Math.min(0.5, 0.45 * OUT_RATE / sampleRate); // cut-off in cycles per input sample
    this.ring = new Float32Array(RING);
    this.written = 0;                                   // absolute count of input samples written
    this.next = HALF;                                   // absolute input position of the next output sample
    this.frame = new Float32Array(FRAME);
    this.fi = 0;
    this.seq = 0;
    this.out = null;
    this.stopped = false;
    this.port.onmessage = (e) => {
      if (e.data.type === "port") this.out = e.data.port;
      else if (e.data.type === "stop") this.stopped = true;
    };
  }
  sinc(u) {
    const w = 0.42 + 0.5 * Math.cos(Math.PI * u / HALF) + 0.08 * Math.cos(2 * Math.PI * u / HALF);
    return (u === 0 ? 2 * this.fc : Math.sin(2 * Math.PI * this.fc * u) / (Math.PI * u)) * w;
  }
  process(inputs) {
    const input = inputs[0];
    if (this.stopped) return false;
    if (!input || input.length === 0) return true;
    const n = input[0].length;
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let c = 0; c < input.length; c++) s += input[c][i];
      this.ring[(this.written + i) % RING] = s / input.length;
    }
    this.written += n;
    while (this.next + HALF < this.written) {
      const c = Math.floor(this.next);
      let acc = 0, wsum = 0;
      for (let i = c - HALF + 1; i <= c + HALF; i++) {
        if (i < 0) continue;
        const h = this.sinc(this.next - i);
        acc += this.ring[i % RING] * h; wsum += h;
      }
      this.frame[this.fi++] = wsum ? acc / wsum : 0;
      this.next += this.ratio;
      if (this.fi === FRAME) {
        if (this.out) this.out.postMessage({ type: "frame", seq: this.seq, samples: this.frame }, [this.frame.buffer]);
        this.seq++;
        this.frame = new Float32Array(FRAME);
        this.fi = 0;
      }
    }
    return true;
  }
}
registerProcessor("weft-capture", WeftCapture);
