/* PeakGuard visual language. Every shape is drawn from samples the limiter processed.
 *   Corona: time runs round a circle; what the limiter removed breaks off and flies out.
 *   Strata: slices of the real waveform recede into depth under the ceiling.
 *   Lens:   individual samples around the deepest recent reduction. */
import { db, lin, staticGainDb } from './limiter.js';

const GOLD = a => `rgba(212,175,55,${a})`, PALE = a => `rgba(255,226,138,${a})`;
const SLICES = 8, SPAN = 6, ROWS = 34, COLS = 96;

export function fit(canvas) {
  const r = Math.min(2, devicePixelRatio || 1), w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * r) || canvas.height !== Math.round(h * r)) { canvas.width = Math.round(w * r); canvas.height = Math.round(h * r); }
  const g = canvas.getContext('2d'); g.setTransform(r, 0, 0, r, 0, 0);
  return [g, w, h];
}

export class Scope {
  constructor(canvas) { this.canvas = canvas; this.view = 'corona'; this.rate = 48000; this.clear(); }
  clear() { this.ring = []; this.rows = []; this.shards = []; this.focus = null; this.pending = null; this.rowTick = 0; }
  setRate(rate) { this.rate = rate; this.clear(); }
  get size() { return Math.round(SPAN * this.rate / (1024 / SLICES)); }

  push(f) {
    const step = f.pre.length / SLICES;
    let worst = 1, at = 0;
    for (let s = 0; s < SLICES; s++) {
      let a = 0, b = 0;
      for (let i = s * step; i < (s + 1) * step; i++) {
        a = Math.max(a, Math.abs(f.pre[i])); b = Math.max(b, Math.abs(f.post[i]));
        if (f.gain[i] < worst) { worst = f.gain[i]; at = i; }
      }
      const point = { pre: db(a), post: db(b), cut: Math.max(0, db(a) - db(b)) };
      this.ring.push(point);
      if (point.cut > 0.4 && this.shards.length < 420)
        for (let k = 0; k < Math.min(5, Math.ceil(point.cut)); k++)
          this.shards.push({ n: this.ring.length - 1, d: point.pre, j: Math.random() - 0.5, v: 0.4 + Math.random(), life: 1, cut: point.cut });
    }
    const over = this.ring.length - this.size;
    if (over > 0) { this.ring.splice(0, over); for (const s of this.shards) s.n -= over; }
    const row = this.pending || (this.pending = { pre: new Float32Array(COLS), post: new Float32Array(COLS) });
    {
      for (let i = 0; i < f.pre.length; i++) {
        const c = Math.floor(i / f.pre.length * COLS);
        row.pre[c] = Math.max(row.pre[c], Math.abs(f.pre[i])); row.post[c] = Math.max(row.post[c], Math.abs(f.post[i]));
      }
    }
    if (++this.rowTick % 2 === 0) { this.rows.unshift(row); this.rows.length = Math.min(this.rows.length, ROWS); this.pending = null; }
    const now = performance.now();
    if (!this.focus || worst < this.focus.worst || now - this.focus.t > 900)
      this.focus = { pre: f.pre, post: f.post, gain: f.gain, worst, at, t: now };
  }

  draw(state) {
    const [g, w, h] = fit(this.canvas);
    if (!w) return;
    g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
    g.lineCap = 'butt'; g.textAlign = 'center';
    this[this.view](g, w, h, state);
  }

  corona(g, w, h, { params, file, stats, position, playing, gr }) {
    const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - 6, r0 = R * 0.34;
    const rad = d => r0 + (Math.max(-36, Math.min(12, d)) + 36) / 48 * (R - r0);
    const xy = (a, r) => [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
    const live = playing || (this.ring.length && !stats);
    let pts = this.ring, total = this.size;
    if (!live && stats) {                      // stopped: the whole file as one revolution
      const gin = lin(params.inputGain);
      total = stats.pkMap.length;
      pts = Array.from(stats.pkMap, (p, i) => { const pre = db(p * gin); return { pre, post: pre - stats.grMap[i], cut: stats.grMap[i] }; });
    }
    const angle = i => -Math.PI / 2 + i / total * Math.PI * 2;
    g.lineWidth = Math.max(1, 2 * Math.PI * R * 0.7 / total * 0.85);
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], a = angle(i), age = live ? (i + 1) / pts.length : 1;
      if (p.pre <= -36) continue;
      g.strokeStyle = GOLD(0.15 + 0.8 * age * age);
      g.beginPath(); g.moveTo(...xy(a, r0)); g.lineTo(...xy(a, rad(p.post))); g.stroke();
      if (p.cut > 0.1) {
        g.strokeStyle = PALE(0.25 + 0.65 * age);
        g.beginPath(); g.moveTo(...xy(a, rad(p.post) + 2)); g.lineTo(...xy(a, rad(p.pre) + 2)); g.stroke();
      }
    }
    if (live) for (const s of this.shards) {
      const a = angle(s.n) + s.j * 0.09 * (1 - s.life), r = rad(s.d) + (1 - s.life) * R * 0.3 * s.v;
      const len = 2 + s.cut * 1.3;
      g.strokeStyle = PALE(s.life); g.lineWidth = 1.4;
      g.beginPath(); g.moveTo(...xy(a, r)); g.lineTo(...xy(a + s.j * 0.05, r + len)); g.stroke();
      s.life -= 0.022;
    }
    this.shards = this.shards.filter(s => s.life > 0 && s.n >= 0);
    for (const [d, dash, col, width] of [[params.threshold, [3, 5], GOLD(0.9), 1], [params.ceiling - params.outputGain, [], PALE(1), 1.6]]) {
      g.setLineDash(dash); g.strokeStyle = col; g.lineWidth = width;
      g.beginPath(); g.arc(cx, cy, rad(d), 0, Math.PI * 2); g.stroke();
    }
    g.setLineDash([]);
    if (file) {
      const a = live ? angle(pts.length) : angle(position / file.duration * total);
      g.strokeStyle = PALE(0.9); g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(...xy(a, r0 - 8)); g.lineTo(...xy(a, R)); g.stroke();
    }
    g.fillStyle = '#000'; g.beginPath(); g.arc(cx, cy, r0 - 9, 0, Math.PI * 2); g.fill();
    g.strokeStyle = GOLD(0.35); g.lineWidth = 1; g.stroke();
    g.strokeStyle = PALE(1); g.lineWidth = 4;
    g.beginPath(); g.arc(cx, cy, r0 - 14, -Math.PI / 2, -Math.PI / 2 + Math.min(1, gr / 12) * Math.PI * 2); g.stroke();
    const shown = live ? gr : stats ? stats.maxGr : 0;
    g.fillStyle = PALE(1); g.font = `300 ${Math.round(r0 * 0.46)}px Roboto, system-ui, sans-serif`;
    g.fillText(shown.toFixed(1), cx, cy + r0 * 0.08);
    g.fillStyle = GOLD(1); g.font = `${Math.max(9, Math.round(r0 * 0.14))}px Roboto, system-ui, sans-serif`;
    g.fillText(live ? 'dB HELD BACK' : 'dB MAX IN FILE', cx, cy + r0 * 0.34);
  }

  strata(g, w, h, { params }) {
    const ceil = lin(params.ceiling - params.outputGain);
    const top = Math.max(1.15, ceil * 1.2, ...this.rows.map(r => Math.max(...r.pre)));
    const place = k => { const z = k / ROWS, s = 1 - z * 0.45; return { s, base: h * 0.94 - z * h * 0.64 - 4, x0: w / 2 - w * 0.47 * s, wd: w * 0.94 * s, amp: h * 0.3 * s / top }; };
    for (let k = ROWS - 1; k >= 0; k--) {
      const q = place(k), row = this.rows[k], fade = 1 - k / ROWS;
      const X = c => q.x0 + c / (COLS - 1) * q.wd, Y = v => q.base - v * q.amp;
      g.strokeStyle = GOLD(0.08 + 0.2 * fade); g.lineWidth = 1;
      if (k % 6 === 0) { g.beginPath(); g.moveTo(X(0), Y(ceil)); g.lineTo(X(COLS - 1), Y(ceil)); g.stroke(); }
      if (!row) continue;
      g.beginPath(); g.moveTo(X(0), q.base);
      for (let c = 0; c < COLS; c++) g.lineTo(X(c), Y(row.post[c]));
      g.lineTo(X(COLS - 1), q.base); g.closePath();
      g.fillStyle = '#000'; g.fill();                       // nearer slices hide farther ones
      g.fillStyle = GOLD(0.04 + 0.16 * fade * fade); g.fill();
      g.strokeStyle = GOLD(0.2 + 0.8 * fade); g.lineWidth = k ? 1 : 2; g.stroke();
      g.beginPath();                                        // the part the limiter took off
      for (let c = 0; c < COLS; c++) g[c ? 'lineTo' : 'moveTo'](X(c), Y(row.pre[c]));
      for (let c = COLS - 1; c >= 0; c--) g.lineTo(X(c), Y(row.post[c]));
      g.closePath(); g.fillStyle = PALE(0.15 + 0.7 * fade); g.fill();
    }
    g.strokeStyle = PALE(0.8); g.lineWidth = 1;             // ceiling rails running into depth
    for (const side of [0, 1]) {
      const a = place(0), b = place(ROWS - 1);
      g.beginPath(); g.moveTo(a.x0 + side * a.wd, a.base - ceil * a.amp); g.lineTo(b.x0 + side * b.wd, b.base - ceil * b.amp); g.stroke();
    }
    this.caption(g, w, h, this.rows.length ? 'bright = removed by the limiter · rails = ceiling' : 'press play to grow the landscape');
  }

  lens(g, w, h, { params }) {
    const L = this.focus;
    if (!L) return this.caption(g, w, h / 2 + 8, 'press play to look at individual samples');
    const N = 512, from = Math.max(0, Math.min(L.pre.length - N, L.at - (N >> 1)));
    const ceil = lin(params.ceiling - params.outputGain);
    let top = ceil * 1.15; for (let i = from; i < from + N; i++) top = Math.max(top, Math.abs(L.pre[i]) * 1.05);
    const mid = h * 0.56, amp = h * 0.36 / top, X = i => i / (N - 1) * w;
    const drop = i => Math.min(h * 0.17, 2 - db(L.gain[from + i]) / 18 * h * 0.17);   // gain applied: hangs from the top
    g.beginPath(); g.moveTo(0, 0);
    for (let i = 0; i < N; i++) g.lineTo(X(i), drop(i));
    g.lineTo(w, 0); g.closePath(); g.fillStyle = GOLD(0.22); g.fill();
    g.beginPath();
    for (let i = 0; i < N; i++) g[i ? 'lineTo' : 'moveTo'](X(i), drop(i));
    g.strokeStyle = PALE(1); g.lineWidth = 2; g.stroke();
    const trace = (data, style, width) => {
      g.strokeStyle = style; g.lineWidth = width; g.beginPath();
      for (let i = 0; i < N; i++) g[i ? 'lineTo' : 'moveTo'](X(i), mid - data[from + i] * amp);
      g.stroke();
    };
    trace(L.pre, GOLD(0.45), 1); trace(L.post, PALE(1), 2);
    g.setLineDash([6, 4]); g.strokeStyle = GOLD(1); g.lineWidth = 1;
    for (const s of [-1, 1]) { g.beginPath(); g.moveTo(0, mid + s * ceil * amp); g.lineTo(w, mid + s * ceil * amp); g.stroke(); }
    g.setLineDash([]);
    this.caption(g, w, h, `${(N / this.rate * 1000).toFixed(1)} ms · thin = before · solid = after · top = gain ${db(L.worst).toFixed(1)} dB`);
  }

  caption(g, w, h, text) { g.fillStyle = GOLD(0.85); g.font = '11px Roboto, system-ui, sans-serif'; g.fillText(text, w / 2, h - 7); }
}

/* Transfer curve drawn with the engine's own gain function. */
export function drawCurve(canvas, params, levelDb) {
  const [g, w, h] = fit(canvas);
  if (!w) return;
  const lo = -30, hi = 6, X = d => (d - lo) / (hi - lo) * w, Y = d => h - (d - lo) / (hi - lo) * h;
  const out = d => d + staticGainDb(d, params) + params.outputGain;   // d = level after input gain
  g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
  g.strokeStyle = GOLD(0.13); g.lineWidth = 1;
  for (let d = -24; d <= 0; d += 6) { g.beginPath(); g.moveTo(X(d), 0); g.lineTo(X(d), h); g.moveTo(0, Y(d)); g.lineTo(w, Y(d)); g.stroke(); }
  g.setLineDash([3, 4]); g.strokeStyle = GOLD(0.6);
  g.beginPath(); g.moveTo(X(lo), Y(lo)); g.lineTo(X(hi), Y(hi)); g.moveTo(X(params.threshold), 0); g.lineTo(X(params.threshold), h); g.stroke();
  g.setLineDash([]); g.strokeStyle = GOLD(1);
  g.beginPath(); g.moveTo(0, Y(params.ceiling)); g.lineTo(w, Y(params.ceiling)); g.stroke();
  g.strokeStyle = PALE(1); g.lineWidth = 2.5; g.beginPath();
  for (let i = 0; i <= 200; i++) { const d = lo + (hi - lo) * i / 200; g[i ? 'lineTo' : 'moveTo'](X(d), Y(out(d))); }
  g.stroke();
  if (levelDb > lo) { g.fillStyle = PALE(1); g.beginPath(); g.arc(X(Math.min(hi, levelDb)), Y(out(Math.min(hi, levelDb))), 5, 0, 7); g.fill(); }
  g.fillStyle = GOLD(1); g.font = '10px Roboto, system-ui, sans-serif'; g.textAlign = 'left';
  g.fillText('OUT', 5, 12); g.textAlign = 'right'; g.fillText('IN (after input gain)', w - 5, h - 5);
  g.fillText('ceiling', w - 5, Y(params.ceiling) - 4);
}

/* Gain-reduction history: hangs downward, 0 to 18 dB, last ten seconds. */
export function drawHistory(canvas, hist, max) {
  const [g, w, h] = fit(canvas);
  if (!w) return;
  g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
  g.fillStyle = GOLD(1);
  for (let i = 0; i < hist.length; i++) g.fillRect(w - (hist.length - i) / max * w, 0, w / max + 0.5, Math.min(1, hist[i] / 18) * h);
  g.strokeStyle = GOLD(0.25); g.fillStyle = PALE(0.8); g.font = '10px Roboto, system-ui, sans-serif';
  for (const d of [3, 6, 12]) { const y = d / 18 * h; g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); g.fillText(`-${d}`, 3, y - 2); }
}

/* File overview for the timeline: waveform, reduction marks, playhead. */
export function drawTimeline(canvas, stats, fraction) {
  const [g, w, h] = fit(canvas);
  if (!w) return;
  g.clearRect(0, 0, w, h);
  if (!stats) { g.fillStyle = GOLD(0.3); g.fillRect(0, h / 2, w, 1); }
  else for (let x = 0; x < w; x += 3) {
    const i = Math.floor(x / w * stats.pkMap.length), a = Math.max(1, Math.min(1, stats.pkMap[i]) * h);
    g.fillStyle = x / w < fraction ? PALE(1) : GOLD(0.45); g.fillRect(x, (h - a) / 2, 2, a);
    if (stats.grMap[i] > 0.1) { g.fillStyle = PALE(1); g.fillRect(x, 0, 2, Math.min(h * 0.3, 1 + stats.grMap[i])); }
  }
  g.fillStyle = PALE(1); g.fillRect(Math.min(w - 2, fraction * w), 0, 2, h);
}
