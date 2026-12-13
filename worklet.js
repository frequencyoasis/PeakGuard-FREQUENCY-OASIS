/* Real-time engine: runs on the audio thread, independent of the screen refresh. */
import { Limiter, TruePeak, lin, db } from './limiter.js';
const FRAME = 1024;

class PeakGuardProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const { channels, params } = options.processorOptions;
    this.ch = channels;
    this.lim = new Limiter(sampleRate, channels, params);
    this.buf = () => Array.from({ length: channels }, () => new Float32Array(128));
    this.wet = this.buf(); this.dry = this.buf(); this.gain = new Float32Array(128);
    this.tp = Array.from({ length: channels }, () => new TruePeak());
    this.monitor = { ab: 'B', bypass: false, match: 0 };
    this.gd = 0; this.gw = 1; this.fade = 0;
    this.smooth = 1 - Math.exp(-1 / (0.008 * sampleRate));
    this.newFrame();
    this.port.onmessage = ({ data }) => {
      if (data.type === 'params') { if (this.lim.setParams(data.params)) this.restart(); }
      else if (data.type === 'monitor') Object.assign(this.monitor, data.monitor);
      else if (data.type === 'reset') { this.lim.reset(); this.restart(); this.newFrame(); }
    };
  }
  restart() { for (const t of this.tp) t.reset(); this.fade = 0; }
  newFrame() {
    this.f = { pre: new Float32Array(FRAME), post: new Float32Array(FRAME), gain: new Float32Array(FRAME),
      inPk: 0, outPk: 0, outTP: 0, inSq: 0, outSq: 0, inClip: 0, outClip: 0 };
    this.k = 0; this.lim.inTP = 0;
  }
  process(inputs, outputs) {
    const inp = inputs[0], out = outputs[0], n = out[0].length, ch = Math.min(this.ch, out.length);
    this.lim.process(inp, this.wet, this.dry, this.gain, n);
    const m = this.monitor;
    const td = m.bypass ? 1 : (m.ab === 'A' ? lin(Math.min(0, m.match)) : 0);
    const tw = m.bypass || m.ab === 'A' ? 0 : lin(Math.min(0, -m.match));
    const gin = lin(this.lim.p.inputGain);
    for (let i = 0; i < n; i++) {
      this.gd += (td - this.gd) * this.smooth; this.gw += (tw - this.gw) * this.smooth;
      this.fade = Math.min(1, this.fade + 1 / 480);
      const f = this.f, k = this.k;
      let pre = 0, post = 0;
      for (let c = 0; c < ch; c++) {
        const d = this.dry[c][i], w = this.wet[c][i];
        const y = (d * this.gd + w * this.gw) * this.fade;
        out[c][i] = y;
        const ad = Math.abs(d), ay = Math.abs(y), t = this.tp[c].push(y);
        if (ad > f.inPk) f.inPk = ad; if (ay > f.outPk) f.outPk = ay; if (t > f.outTP) f.outTP = t;
        f.inSq += d * d; f.outSq += y * y;
        if (ad >= 1) f.inClip++; if (ay >= 1) f.outClip++;
        if (Math.abs(d * gin) > Math.abs(pre)) { pre = d * gin; post = w; }
      }
      f.pre[k] = pre; f.post[k] = post; f.gain[k] = this.gain[i];
      if (++this.k === FRAME) {
        f.inTP = this.lim.inTP; f.n = FRAME * ch; f.latency = this.lim.latency;
        this.port.postMessage(f, [f.pre.buffer, f.post.buffer, f.gain.buffer]);
        this.newFrame();
      }
    }
    return true;
  }
}
registerProcessor('peakguard', PeakGuardProcessor);
