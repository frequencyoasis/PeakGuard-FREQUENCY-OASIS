/* Frequency Oasis PeakGuard - DSP core.
 * Pure JavaScript with no browser APIs: the same code runs in the AudioWorklet
 * (live), the render worker (analysis / export) and the Node tests.
 *
 * Signal path: input gain -> peak detector -> required gain -> look-ahead
 * minimum -> release -> attack ramp -> delayed audio x gain -> output gain.
 */
export const HALF = 32;
export const OVERSAMPLE = 8;               // interpolator half-length (samples)
export const MAX_LOOKAHEAD_MS = 20;
/* true-peak mode aims this far under the ceiling to cover detector error */
export const TP_GUARD = 0.3;
export const db = v => (v > 1e-9 ? 20 * Math.log10(v) : -180);
export const lin = d => Math.pow(10, d / 20);

export const DEFAULTS = Object.freeze({
  inputGain: 0, threshold: -3, ceiling: -1, outputGain: 0,
  lookahead: 5, attack: 5, release: 200, knee: 4, strength: 100, truePeak: true, adaptive: false
});

/* 8x polyphase windowed-sinc interpolator, 64 taps per phase */
const PHASES = Array.from({ length: OVERSAMPLE - 1 }, (_, i) => i + 1).map(k => {
  const f = k / OVERSAMPLE, taps = new Float64Array(HALF * 2);
  let sum = 0;
  for (let i = 0; i < HALF * 2; i++) {
    const t = i - HALF + 1 - f;                      // distance from the new point
    const w = 0.42 + 0.5 * Math.cos(Math.PI * t / HALF) + 0.08 * Math.cos(2 * Math.PI * t / HALF);
    taps[i] = Math.sin(Math.PI * t) / (Math.PI * t) * w;
    sum += taps[i];
  }
  for (let i = 0; i < HALF * 2; i++) taps[i] /= sum;
  return taps;
});

/* push(x) returns the largest magnitude in [m, m+1), where m is HALF samples ago */
export class TruePeak {
  constructor() { this.h = new Float64Array(HALF * 4); this.p = 0; }
  reset() { this.h.fill(0); this.p = 0; }
  push(x) {
    const N = HALF * 2, h = this.h;
    h[this.p] = x; h[this.p + N] = x;                // mirrored ring, no wrap in the loop
    this.p = (this.p + 1) % N;
    const s = this.p;                                // oldest sample = m-HALF+1
    let pk = Math.abs(h[s + HALF - 1]);
    for (let k = 0; k < OVERSAMPLE - 1; k++) {
      const t = PHASES[k]; let v = 0;
      for (let i = 0; i < N; i += 4)                  // unrolled: this is the hot loop
        v += t[i] * h[s + i] + t[i + 1] * h[s + i + 1] + t[i + 2] * h[s + i + 2] + t[i + 3] * h[s + i + 3];
      if (v < 0) v = -v;
      if (v > pk) pk = v;
    }
    return pk;
  }
}

/* Static gain (dB, <= 0) for a level L (dB, measured after input gain). */
export function staticGainDb(L, p, outDb = p.outputGain) {
  const W = p.knee, T = p.threshold;
  let g = 0;
  if (W > 0 && L > T - W / 2 && L < T + W / 2) g = -((L - T + W / 2) ** 2) / (2 * W);
  else if (L >= T + W / 2) g = T - L;
  g *= p.strength / 100;                             // strength scales threshold limiting only
  const guard = p.truePeak ? TP_GUARD : 0;
  return Math.min(g, p.ceiling - guard - outDb - L, 0);   // the ceiling is always enforced
}

export class Limiter {
  constructor(sampleRate, channels, params = {}) {
    this.fs = sampleRate; this.ch = channels;
    this.maxD = Math.ceil(MAX_LOOKAHEAD_MS / 1000 * sampleRate);
    const size = this.size = this.maxD + HALF + 2;
    this.wet = Array.from({ length: channels }, () => new Float64Array(size));
    this.dry = Array.from({ length: channels }, () => new Float64Array(size));
    this.req = new Float64Array(size); this.go = new Float64Array(size);
    this.env = new Float64Array(this.maxD + 1);
    this.qv = new Float64Array(this.maxD + 2); this.qi = new Float64Array(this.maxD + 2);
    this.tp = Array.from({ length: channels }, () => new TruePeak());
    this.gSmooth = 1 - Math.exp(-1 / (0.01 * sampleRate));
    this.p = { ...DEFAULTS }; this.D = -1;
    this.setParams(params, true);
  }
  /* returns true when the delay line had to be restarted (look-ahead changed) */
  setParams(next, snap = false) {
    Object.assign(this.p, next);
    const p = this.p, fs = this.fs;
    this.slowDown = 1 - Math.exp(-1 / (0.2 * fs));                  // adaptive release
    this.slowUp = 1 - Math.exp(-1 / (Math.max(1, p.release) * 6 / 1000 * fs));
    const D = Math.max(0, Math.min(this.maxD, Math.round(p.lookahead / 1000 * fs)));
    const A = Math.max(1, Math.min(D + 1, Math.round(p.attack / 1000 * fs)));
    this.rel = 1 - Math.exp(-1 / (Math.max(1, p.release) / 1000 * fs));
    this.tin = lin(p.inputGain); this.tout = lin(p.outputGain);
    if (snap) { this.gin = this.tin; this.gout = this.tout; }
    if (D !== this.D) { this.D = D; this.A = A; this.reset(); return true; }
    if (A !== this.A) { this.A = A; this.env.fill(this.e); this.sum = this.e * A; this.ei = 0; }
    return false;
  }
  get latency() { return this.D + HALF; }
  reset() {
    for (let c = 0; c < this.ch; c++) { this.wet[c].fill(0); this.dry[c].fill(0); this.tp[c].reset(); }
    this.req.fill(1); this.go.fill(this.gout); this.env.fill(1);
    this.n = 0; this.e = 1; this.slow = 1; this.inTP = 0; this.ei = 0; this.sum = this.A;
    this.head = 0; this.len = 0; this.prevSeg = 0;
  }
  /* out = limited audio, dryOut = untouched input, both delayed by `latency`.
   * gainOut (optional) receives the limiter gain applied to each sample. */
  process(inp, out, dryOut, gainOut, count) {
    const { ch, size, D, A, p, qv, qi } = this, cap = qv.length;
    for (let i = 0; i < count; i++) {
      const n = this.n, w = n % size;
      this.gin += (this.tin - this.gin) * this.gSmooth;
      this.gout += (this.tout - this.gout) * this.gSmooth;
      // 1. detect the peak belonging to sample m = n - HALF (channels linked)
      const m = n - HALF;
      let seg = 0, smp = 0;
      for (let c = 0; c < ch; c++) {
        let x = inp[c] ? inp[c][i] : 0;
        if (!(x > -64 && x < 64)) x = 0;              // NaN, Infinity or garbage must not stick
        const y = x * this.gin;
        this.dry[c][w] = x; this.wet[c][w] = y;
        const t = this.tp[c].push(y);
        if (t > seg) seg = t;
        if (m >= 0) { const a = Math.abs(this.wet[c][m % size]); if (a > smp) smp = a; }
      }
      if (seg / this.gin > this.inTP) this.inTP = seg / this.gin;   // input true peak, for meters
      const peak = p.truePeak ? Math.max(seg, this.prevSeg) : smp;
      this.prevSeg = seg;
      // 2. gain that sample needs
      let r = 1;
      if (m >= 0) {
        this.go[m % size] = this.gout;
        if (peak > 1e-6) r = lin(staticGainDb(db(peak), p, db(this.gout)));
        this.req[m % size] = r;
      }
      // 3. minimum over the look-ahead window (monotonic queue)
      while (this.len && qv[(this.head + this.len - 1) % cap] >= r) this.len--;
      const tail = (this.head + this.len) % cap; qv[tail] = r; qi[tail] = n; this.len++;
      while (qi[this.head] < n - D) { this.head = (this.head + 1) % cap; this.len--; }
      const h = qv[this.head];
      // 4. release, then 5. attack ramp (moving average, never longer than look-ahead)
      // adaptive: sustained reduction also loads a slow stage, so dense material pumps less
      let target = h;
      if (p.adaptive) {
        this.slow += (h - this.slow) * (h < this.slow ? this.slowDown : this.slowUp);
        if (this.slow < target) target = this.slow;
      }
      this.e = target < this.e ? target : this.e + (target - this.e) * this.rel;
      this.sum += this.e - this.env[this.ei]; this.env[this.ei] = this.e;
      if (++this.ei >= A) { this.ei = 0; let s = 0; for (let k = 0; k < A; k++) s += this.env[k]; this.sum = s; }
      // 6. apply to the delayed sample; min() keeps the sample ceiling exact
      const o = n - HALF - D;
      let g = 1;
      if (o >= 0) {
        const ri = o % size;
        g = Math.min(this.sum / A, this.req[ri]);
        for (let c = 0; c < ch; c++) {
          out[c][i] = this.wet[c][ri] * g * this.go[ri];
          if (dryOut) dryOut[c][i] = this.dry[c][ri];
        }
      } else {
        for (let c = 0; c < ch; c++) { out[c][i] = 0; if (dryOut) dryOut[c][i] = 0; }
      }
      if (gainOut) gainOut[i] = g;
      this.n++;
    }
  }
}

export function truePeakOf(channels) {
  let best = 0;
  for (const d of channels) {
    const t = new TruePeak();
    for (let i = 0; i < d.length + HALF; i++) { const v = t.push(i < d.length ? d[i] : 0); if (v > best) best = v; }
  }
  return best;
}

/* Whole-file pass used by the render worker and the tests. Output is latency-compensated. */
export function renderFile(channels, sampleRate, params, buckets = 800) {
  const ch = channels.length, len = channels[0].length;
  const lim = new Limiter(sampleRate, ch, params), lat = lim.latency, B = 4096;
  const out = channels.map(() => new Float32Array(len));
  const bi = channels.map(() => new Float32Array(B));
  const bo = channels.map(() => new Float64Array(B));
  const gain = new Float64Array(B);
  const grMap = new Float32Array(buckets), pkMap = new Float32Array(buckets);
  let minG = 1, active = 0, sqIn = 0, sqOut = 0, inPk = 0, outPk = 0, inClip = 0, outClip = 0;
  for (let pos = 0; pos < len + lat; pos += B) {
    const count = Math.min(B, len + lat - pos);
    for (let c = 0; c < ch; c++) { bi[c].fill(0); if (pos < len) bi[c].set(channels[c].subarray(pos, Math.min(len, pos + count))); }
    lim.process(bi, bo, null, gain, count);
    for (let i = 0; i < count; i++) {
      const o = pos + i - lat;
      if (o < 0 || o >= len) continue;
      const g = gain[i], b = Math.floor(o / len * buckets), gr = -db(g);
      if (g < minG) minG = g;
      if (gr > 0.1) active++;
      if (gr > grMap[b]) grMap[b] = gr;
      for (let c = 0; c < ch; c++) {
        const x = channels[c][o];
        out[c][o] = bo[c][i];
        const y = out[c][o], ax = Math.abs(x), ay = Math.abs(y);
        sqIn += x * x; sqOut += y * y;
        if (ax > inPk) inPk = ax; if (ay > outPk) outPk = ay;
        if (ax >= 1) inClip++; if (ay >= 1) outClip++;
        if (ax > pkMap[b]) pkMap[b] = ax;
      }
    }
  }
  return { out, stats: {
    inPeak: db(inPk), outPeak: db(outPk), inTrue: db(truePeakOf(channels)), outTrue: db(truePeakOf(out)),
    inRms: db(Math.sqrt(sqIn / (len * ch))), outRms: db(Math.sqrt(sqOut / (len * ch))),
    maxGr: Math.max(0, -db(minG)), activePct: 100 * active / len, inClip, outClip,
    latencyMs: lat / sampleRate * 1000, grMap, pkMap
  } };
}
