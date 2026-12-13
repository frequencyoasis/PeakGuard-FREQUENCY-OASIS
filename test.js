/* node test.js - checks the limiter's claims against real signals */
import { Limiter, renderFile, DEFAULTS, HALF, lin, db, staticGainDb } from './limiter.js';
let fail = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${info}`); if (!ok) fail++; };
let seed = 7; const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;
const fs = 48000;
const make = (n, f) => Float32Array.from({ length: n }, (_, i) => f(i));

/* independent reference meter: 16x, 128-tap Blackman-Harris windowed sinc */
const H = 64, F = 16;
const tabs = Array.from({ length: F }, (_, k) => Array.from({ length: 2 * H }, (_, i) => {
  const t = i - H + 1 - k / F; if (Math.abs(t) < 1e-12) return 1;
  const u = Math.PI * t / H;
  return Math.sin(Math.PI * t) / (Math.PI * t) * (0.35875 + 0.48829 * Math.cos(u) + 0.14128 * Math.cos(2 * u) + 0.01168 * Math.cos(3 * u));
}));
function refTruePeak(x) {
  let best = 0;
  for (let m = 0; m < x.length; m++) {
    if (Math.abs(x[m]) > best) best = Math.abs(x[m]);
    for (let k = 1; k < F; k++) { let v = 0; for (let i = 0; i < 2 * H; i++) v += (x[m + i - H + 1] || 0) * tabs[k][i]; if (Math.abs(v) > best) best = Math.abs(v); }
  }
  return db(best);
}

const music = make(fs * 2, i => {
  const t = i / fs, beat = (t * 4) % 1;
  return 0.45 * Math.sin(2 * Math.PI * 55 * t) + 0.3 * Math.sin(2 * Math.PI * 440 * t) + 0.9 * Math.exp(-beat * 30) * rnd() + 0.05 * rnd();
});
const noise = make(fs, () => rnd());
const impulses = make(fs, i => (i % 997 === 0 ? (i % 2 ? 1 : -1) : 0));

for (const [name, sig] of [['music', music], ['noise', noise], ['impulses', impulses]])
  for (const extra of [{}, { lookahead: 0 }, { outputGain: 9 }, { inputGain: 18, knee: 0 }, { strength: 20 }, { truePeak: false, release: 5, attack: 0.1 }]) {
    const p = { ...DEFAULTS, ...extra };
    const { stats } = renderFile([sig, sig.map(v => -v * 0.5)], fs, p);
    check(`sample ceiling ${name} ${JSON.stringify(extra)}`, stats.outPeak <= p.ceiling + 1e-4, `${stats.outPeak.toFixed(4)} dBFS`);
  }

{ const q = make(fs, () => rnd() * 0.2);
  const { out } = renderFile([q], fs, { ...DEFAULTS });
  check('bit-identical below threshold', out[0].every((v, i) => v === q[i])); }

{ const l = new Limiter(fs, 1, { lookahead: 5 });
  const x = new Float32Array(1000); x[100] = 0.1; const y = new Float32Array(1000);
  l.process([x], [y], null, null, 1000);
  check('reported latency', y.indexOf(x[100]) === 100 + l.latency && l.latency === 240 + HALF, `${l.latency} samples`); }

/* fs/4 sine at 45 degrees: -3.01 dBFS sample peak, 0 dBTP true peak */
{ const s = make(4800, i => Math.sin(Math.PI / 2 * i + Math.PI / 4) * Math.min(1, i / 500, (4800 - i) / 500));
  const { stats } = renderFile([s], fs, { ...DEFAULTS, threshold: 0, ceiling: 0, knee: 0, truePeak: false });
  check('sample peak of fs/4 sine', Math.abs(stats.inPeak + 3.01) < 0.01, stats.inPeak.toFixed(2));
  check('true peak of fs/4 sine', Math.abs(stats.inTrue) < 0.1, stats.inTrue.toFixed(3)); }

/* true-peak detection mode with the ceiling as the binding limit (threshold out of the way) */
const hot = make(9600, i => Math.sin(Math.PI / 2 * i + Math.PI / 4) * Math.min(1, i / 500, (9600 - i) / 500));
for (const [name, sig] of [['music', music], ['white noise', noise], ['fs/4 sine', hot], ['impulses', impulses]])
  for (const extra of [{}, { release: 30, attack: 0.5, lookahead: 1.5 }, { adaptive: true }]) {
    const p = { ...DEFAULTS, threshold: 0, knee: 0, ceiling: -3, inputGain: 6, ...extra };
    const { out } = renderFile([sig], fs, p);
    const over = refTruePeak(out[0]) - p.ceiling;
    const limit = name === 'white noise' ? 0.15 : 0.001;     // noise is the worst case
    check(`true peak ${name} ${JSON.stringify(extra)}`, over <= limit, `${over >= 0 ? '+' : ''}${over.toFixed(3)} dB vs ceiling`);
  }

{ const x = make(2000, () => 0.2); x[500] = NaN; x[600] = Infinity;
  const { out } = renderFile([x], fs, { ...DEFAULTS });
  check('bad samples do not poison the engine', out[0].every(Number.isFinite) && Math.abs(out[0][1999] - x[1999]) < 1e-6); }

{ for (const [name, sig] of [['music', music], ['noise', noise], ['impulses', impulses]]) {
    const { stats } = renderFile([sig], fs, { ...DEFAULTS, adaptive: true, inputGain: 24, truePeak: false });
    check(`sample ceiling adaptive ${name} +24 dB drive`, stats.outPeak <= -1 + 1e-4, stats.outPeak.toFixed(4)); } }

/* the drawn transfer curve matches what the engine does at steady state */
for (const L of [-20, -8, -6, -4, 0]) {
  const p = { ...DEFAULTS, threshold: -6, knee: 6, strength: 70, truePeak: false, release: 1000 };
  const s = make(fs, () => lin(L)); const { out } = renderFile([s], fs, p);
  const want = L + staticGainDb(L, p);
  check(`curve at ${L} dB`, Math.abs(db(out[0][fs / 2]) - want) < 0.01, `${db(out[0][fs / 2]).toFixed(3)} vs ${want.toFixed(3)}`);
}
/* settings moved while audio runs must never break the ceiling */
{ const l = new Limiter(fs, 1, { ...DEFAULTS, truePeak: false }); const o = new Float32Array(128); let worst = 0;
  for (let b = 0; b < 1500; b++) {
    if (b % 7 === 0) l.setParams({ inputGain: rnd() * 12 + 12, outputGain: rnd() * 12, threshold: -15 + rnd() * 15, knee: 6 + rnd() * 6,
      attack: 10 + rnd() * 9.9, release: 505 + rnd() * 495, strength: 50 + rnd() * 50, adaptive: rnd() > 0, lookahead: b % 91 ? l.p.lookahead : 10 + rnd() * 10 });
    l.process([noise.subarray((b * 128) % (fs - 128))], [o], null, null, 128);
    for (const v of o) worst = Math.max(worst, Math.abs(v));
  }
  check('ceiling holds through 200+ live setting changes', db(worst) <= -1 + 1e-4, db(worst).toFixed(4)); }

/* block size must not change the result */
{ const a = new Limiter(fs, 1), bl = new Limiter(fs, 1), x = music.subarray(0, 8192), p = new Float32Array(8192), q = new Float32Array(8192);
  a.process([x], [p], null, null, 8192);
  for (let i = 0; i < 8192; i += 128) bl.process([x.subarray(i, i + 128)], [q.subarray(i, i + 128)], null, null, 128);
  check('same output in 128 and 8192 sample blocks', p.every((v, i) => v === q[i])); }

console.log(fail ? `\n${fail} FAILED` : '\nAll checks passed');
process.exit(fail ? 1 : 0);
