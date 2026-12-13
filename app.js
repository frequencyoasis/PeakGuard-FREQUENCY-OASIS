/* Interface, transport, presets and comparison. No audio is processed here. */
import { DEFAULTS, HALF, TP_GUARD, db } from './limiter.js';
import { decode, demoSignal, encodeWav } from './audio-io.js';
import { Scope, drawCurve, drawHistory, drawTimeline } from './visuals.js';
import { load, save } from './store.js';

const $ = id => document.getElementById(id);
const fmt = (v, d = 1) => v <= -120 ? '−∞' : v.toFixed(d);
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/* ---------- settings ---------- */
const MODE_KEYS = ['threshold', 'ceiling', 'lookahead', 'attack', 'release', 'knee', 'strength', 'truePeak', 'adaptive'];
const MODES = {
  transparent: { name: 'Transparent Control', note: 'Restrained peak management. Catches the tops only.', p: { threshold: -3, ceiling: -1, lookahead: 5, attack: 5, release: 200, knee: 4, strength: 100, truePeak: true, adaptive: false } },
  firm: { name: 'Firm Control', note: 'Stronger reduction with adaptive release. You will hear it working.', p: { threshold: -9, ceiling: -1, lookahead: 5, attack: 3, release: 90, knee: 2, strength: 100, truePeak: true, adaptive: true } },
  protect: { name: 'Peak Protection', note: 'Ceiling-focused: nothing happens until a peak nears the ceiling.', p: { threshold: 0, ceiling: -2, lookahead: 8, attack: 8, release: 120, knee: 0, strength: 100, truePeak: true, adaptive: false } },
  custom: { name: 'Custom', note: 'Your own settings.' }
};
const SLIDERS = [
  ['inputGain', 'Input gain', -12, 24, 0.1, 'dB', 'Level going into the limiter'],
  ['threshold', 'Threshold', -30, 0, 0.1, 'dB', 'Limiting starts here'],
  ['ceiling', 'Output ceiling', -12, 0, 0.1, 'dBFS', 'Peak level the output is held to'],
  ['lookahead', 'Look-ahead', 0, 20, 0.5, 'ms', 'How early the gain can move. Adds latency'],
  ['attack', 'Attack ramp', 0.1, 20, 0.1, 'ms', 'Time to ramp the gain down, capped by look-ahead'],
  ['release', 'Release', 10, 1000, 5, 'ms', 'Recovery time constant'],
  ['knee', 'Knee', 0, 12, 0.5, 'dB', '0 is hard, higher eases in'],
  ['strength', 'Strength', 0, 100, 1, '%', 'Scales threshold limiting. The ceiling still applies'],
  ['outputGain', 'Output gain', -12, 12, 0.1, 'dB', 'Applied after limiting, counted against the ceiling']
];
let params = { ...DEFAULTS }, mode = 'transparent', userPresets = [];
const monitor = { ab: 'B', bypass: false };
let matchOn = false;

$('sliders').innerHTML = SLIDERS.map(([k, label, min, max, step, , help]) =>
  `<div class="slider"><label for="s-${k}"><span>${label}<small>${help}</small></span><output id="o-${k}"></output></label><input id="s-${k}" type="range" min="${min}" max="${max}" step="${step}"></div>`).join('');
$('modes').innerHTML = Object.entries(MODES).map(([k, m]) => `<button class="chip" data-mode="${k}">${m.name}</button>`).join('');

function paintRange(el) { el.style.setProperty('--fill', `${(el.value - el.min) / (el.max - el.min) * 100}%`); }
function showSettings() {
  for (const [k, , , , step, unit] of SLIDERS) {
    const el = $(`s-${k}`); el.value = params[k]; paintRange(el);
    $(`o-${k}`).textContent = `${Number(params[k]).toFixed(step < 1 ? 1 : 0)} ${unit}`;
  }
  $('truePeak').checked = params.truePeak; $('adaptive').checked = params.adaptive;
  for (const b of document.querySelectorAll('[data-mode]')) b.setAttribute('aria-pressed', b.dataset.mode === mode);
  const m = MODES[mode];
  $('modeNote').textContent = m.note + (m.p ? ` Sets: threshold ${m.p.threshold} dB, ceiling ${m.p.ceiling} dBFS, look-ahead ${m.p.lookahead} ms, attack ${m.p.attack} ms, release ${m.p.release} ms, knee ${m.p.knee} dB, strength ${m.p.strength}%, true-peak ${m.p.truePeak ? 'on' : 'off'}, adaptive ${m.p.adaptive ? 'on' : 'off'}. Gains are left alone.` : '');
  const rate = engine.ctx?.sampleRate || 48000;
  const samples = Math.round(params.lookahead / 1000 * rate) + HALF;
  $('latency').textContent = `Latency: ${(samples / rate * 1000).toFixed(2)} ms (${samples} samples: look-ahead + ${HALF} for the detector). Effective attack: ${Math.min(params.attack, params.lookahead).toFixed(1)} ms.` + (params.truePeak ? ` True-peak target: ${(params.ceiling - TP_GUARD).toFixed(1)} dBTP.` : ' Sample-peak only: inter-sample peaks can exceed the ceiling.');
}
let saveTimer, analyseTimer;
function changed(reanalyse = true) {
  showSettings();
  engine.node?.port.postMessage({ type: 'params', params });
  clearTimeout(saveTimer); saveTimer = setTimeout(() => save('settings', { params, mode }), 300);
  if (reanalyse) { if (file) $('anState').textContent = 'measuring…'; clearTimeout(analyseTimer); analyseTimer = setTimeout(analyse, 350); }
}
function applyMode(k) { mode = k; if (MODES[k].p) Object.assign(params, MODES[k].p); changed(); }
$('modes').onclick = e => e.target.dataset.mode && applyMode(e.target.dataset.mode);
for (const [k] of SLIDERS) $(`s-${k}`).oninput = e => { params[k] = Number(e.target.value); if (MODE_KEYS.includes(k)) mode = 'custom'; changed(); };
for (const k of ['truePeak', 'adaptive']) $(k).onchange = e => { params[k] = e.target.checked; mode = 'custom'; changed(); };
$('reset').onclick = () => { params = { ...DEFAULTS }; applyMode('transparent'); toast('Settings reset'); };

/* ---------- presets ---------- */
function showPresets() {
  $('presets').replaceChildren(...userPresets.map((pr, i) => {
    const li = document.createElement('li'), use = document.createElement('button'), del = document.createElement('button');
    use.className = del.className = 'chip'; use.textContent = pr.name; del.textContent = 'Delete';
    use.onclick = () => { params = { ...DEFAULTS, ...pr.params }; mode = 'custom'; changed(); toast(`Loaded ${pr.name}`); };
    del.onclick = () => { userPresets.splice(i, 1); save('presets', userPresets); showPresets(); };
    li.append(use, del); return li;
  }));
}
$('presetSave').onclick = () => {
  const name = $('presetName').value.trim();
  if (!name) return toast('Give the preset a name first');
  userPresets = userPresets.filter(p => p.name !== name).concat({ name, params: { ...params } });
  save('presets', userPresets); $('presetName').value = ''; showPresets(); toast('Preset saved');
};

/* ---------- engine and transport ---------- */
const engine = { ctx: null, node: null, src: null };
let file = null, playing = false, offset = 0, startedAt = 0, stats = null, loadId = 0;
const scope = new Scope($('scope'));

const latencySeconds = () => (Math.round(params.lookahead / 1000 * engine.ctx.sampleRate) + HALF) / engine.ctx.sampleRate;
function position() {
  if (!playing) return offset;
  return Math.max(offset, Math.min(file.duration, offset + engine.ctx.currentTime - startedAt - latencySeconds()));
}
async function buildEngine(f) {
  await engine.ctx?.close();
  let ctx;
  try { ctx = new AudioContext({ sampleRate: f.sampleRate }); } catch { ctx = new AudioContext(); }
  if (!ctx.audioWorklet) throw new Error('This browser has no AudioWorklet. Use a current Chrome, Edge, Firefox or Safari over https.');
  await ctx.audioWorklet.addModule('worklet.js');
  const ch = f.channels.length;
  const node = new AudioWorkletNode(ctx, 'peakguard', { numberOfInputs: 1, outputChannelCount: [ch], channelCount: ch, channelCountMode: 'explicit', processorOptions: { channels: ch, params } });
  node.port.onmessage = e => onFrame(e.data);
  node.onprocessorerror = () => toast('The audio engine stopped. Reload the file.');
  node.connect(ctx.destination);
  const buffer = ctx.createBuffer(ch, f.channels[0].length, f.sampleRate);
  f.channels.forEach((d, c) => buffer.copyToChannel(d, c));
  Object.assign(engine, { ctx, node, buffer, src: null });
}
function killSource() { if (engine.src) { engine.src.onended = null; engine.src.stop(); engine.src.disconnect(); engine.src = null; } }
async function play() {
  if (!file) return;
  if (offset >= file.duration - 0.01) offset = 0;
  await engine.ctx.resume();
  startSource();
}
function startSource() {
  killSource();
  engine.node.port.postMessage({ type: 'reset' }); sendMonitor();
  const src = engine.ctx.createBufferSource();
  src.buffer = engine.buffer; src.connect(engine.node);
  src.onended = () => setTimeout(() => { if (engine.src === src) { playing = false; offset = file.duration; killSource(); showTransport(); rest(); } }, latencySeconds() * 1000 + 30);
  startedAt = engine.ctx.currentTime; src.start(0, offset);
  engine.src = src; playing = true; showTransport();
}
// stop the audio thread when idle so it does not drain the battery
const rest = () => setTimeout(() => { if (!playing) engine.ctx?.suspend().catch(() => {}); }, 250);
function pause() { if (!playing) return; offset = position(); playing = false; killSource(); showTransport(); rest(); }
function stop() { playing = false; offset = 0; killSource(); engine.node?.port.postMessage({ type: 'reset' }); scope.clear(); idleMeters(); showTransport(); rest(); }
function seek(t) { offset = Math.max(0, Math.min(file.duration, t)); if (playing) startSource(); }
function showTransport() {
  $('playIcon').setAttribute('d', playing ? 'M6 5h4v14H6zm8 0h4v14h-4z' : 'M8 5v14l11-7z');
  $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  if (!playing) idleMeters();
}
$('play').onclick = () => playing ? pause() : play();
$('stop').onclick = stop;
$('seek').oninput = e => file && seek(e.target.value / 1000 * file.duration);

async function open(source) {
  const id = ++loadId;
  try {
    toast('Loading…');
    const f = await source();
    if (id !== loadId) return;
    f.duration = f.channels[0].length / f.sampleRate;
    stop(); file = null; stats = null;
    for (const k of ['play', 'stop', 'seek', 'export']) $(k).disabled = true;
    await buildEngine(f);
    file = f; stats = null; scope.setRate(engine.ctx.sampleRate); resetPeaks();
    for (const k of ['play', 'stop', 'seek']) $(k).disabled = false;
    $('duration').textContent = clock(f.duration);
    const rows = [['File', f.name], ['Format', f.format + (f.bits ? ` ${f.bits}-bit` : '')], ['Sample rate', f.fileRate ? `${f.fileRate} Hz` : 'unknown'], ['Processing at', `${engine.ctx.sampleRate} Hz`], ['Channels', f.channels.length === 1 ? '1 (mono)' : '2 (stereo)'], ['Duration', clock(f.duration)], ['Input sample peak', 'measuring…']];
    $('info').replaceChildren(...rows.map(([t, d]) => { const div = document.createElement('div'), a = document.createElement('dt'), b = document.createElement('dd'); a.textContent = t; b.textContent = d; div.append(a, b); return div; }));
    showSettings(); toast('Ready. Press play.'); analyse();
  } catch (e) { toast(e.message || 'Could not open that file.', 6000); }
}
$('file').onchange = e => { const f = e.target.files[0]; if (f) open(() => decode(f)); e.target.value = ''; };
$('demo').onclick = () => open(async () => demoSignal());
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) open(() => decode(f)); });

/* ---------- whole-file analysis and export ---------- */
let worker = null, jobId = 0;
function render(wantOutput) {
  worker?.terminate();
  worker = new Worker('render-worker.js', { type: 'module' });
  const id = ++jobId, w = worker;
  return new Promise((res, rej) => {
    w.onmessage = ({ data }) => data.id === id && (data.error ? rej(new Error(data.error)) : res(data));
    w.onerror = () => rej(new Error('Background processing failed.'));
    w.postMessage({ id, channels: file.channels, sampleRate: file.sampleRate, params: { ...params }, wantOutput });
  });
}
let exporting = false;
async function analyse() {
  if (!file || exporting) return;
  $('anState').textContent = 'measuring…'; $('export').disabled = true;
  try { useStats((await render(false)).stats); } catch (e) { $('anState').textContent = 'failed'; toast(e.message); }
}
function useStats(s) {
  stats = s; sendMonitor();
  const row = (name, a, b) => `<tr><td>${name}</td><td>${a}</td><td>${b}</td></tr>`;
  $('analysis').innerHTML =
    row('Sample peak (dBFS)', fmt(s.inPeak, 2), fmt(s.outPeak, 2)) + row('True peak (dBTP est.)', fmt(s.inTrue, 2), fmt(s.outTrue, 2)) +
    row('RMS (dBFS)', fmt(s.inRms), fmt(s.outRms)) + row('Clipped samples', s.inClip, s.outClip);
  const heavy = s.activePct > 40 ? 'Continuous, heavy limiting.' : s.activePct > 8 ? 'Frequent limiting.' : s.activePct > 0 ? 'Occasional peak control.' : 'No limiting at these settings.';
  $('anNote').textContent = `Max reduction ${s.maxGr.toFixed(1)} dB. Limiting ${s.activePct.toFixed(1)}% of the time. ${heavy}`;
  $('anState').textContent = 'up to date'; $('export').disabled = false;
  const peak = $('info').lastElementChild?.querySelector('dd');
  if (peak) peak.textContent = `${fmt(s.inPeak, 2)} dBFS`;
}
$('export').onclick = async () => {
  exporting = true; $('export').disabled = true; toast('Rendering…');
  clearTimeout(analyseTimer);
  try {
    const depth = Number($('depth').value), used = file, settings = JSON.stringify(params), { out, stats: s } = await render(true);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(encodeWav(out, used.sampleRate, depth));
    a.download = `${used.name.replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N} ._-]/gu, '')} PeakGuard.wav`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    toast('Exported');
    exporting = false;
    if (used === file && settings === JSON.stringify(params)) useStats(s); else analyse();
  } catch (e) { toast(e.message); exporting = false; analyse(); }
};

/* ---------- A/B ---------- */
function sendMonitor() {
  const match = matchOn && stats && stats.inRms > -120 ? stats.outRms - stats.inRms : 0;
  engine.node?.port.postMessage({ type: 'monitor', monitor: { ...monitor, match } });
  $('monitorNote').textContent = monitor.bypass ? 'Bypass: the original at its actual level.'
    : !matchOn ? 'Actual output levels (not level-matched).'
    : !stats ? 'Level match: measuring…'
    : `Level-matched by RMS: ${match <= 0 ? 'original' : 'limited'} turned down ${Math.abs(match).toFixed(1)} dB. Export is unaffected.`;
  $('abA').setAttribute('aria-pressed', monitor.ab === 'A'); $('abB').setAttribute('aria-pressed', monitor.ab === 'B');
  $('match').setAttribute('aria-pressed', matchOn); $('bypass').setAttribute('aria-pressed', monitor.bypass);
}
$('abA').onclick = () => { monitor.ab = 'A'; monitor.bypass = false; sendMonitor(); };
$('abB').onclick = () => { monitor.ab = 'B'; monitor.bypass = false; sendMonitor(); };
$('match').onclick = () => { matchOn = !matchOn; sendMonitor(); };
$('bypass').onclick = () => { monitor.bypass = !monitor.bypass; sendMonitor(); };

/* ---------- meters ---------- */
const HIST = 300;
const meter = { gr: 0, hold: 0, holdAt: 0, max: 0, hist: [], level: -180 };
const side = name => ({ name, pk: -180, hold: -180, holdAt: 0, tp: -180, rms: -180, clip: false, sq: 0, n: 0 });
const sides = [side('Input (source)'), side('Output (what you hear)')];
for (const [i, id] of ['inMeter', 'outMeter'].entries()) {
  $(id).innerHTML = `<header><span>${sides[i].name}</span><span class="lamp">CLIP</span></header><div class="bar"><i></i><b></b></div>
  <dl><div><dt>Peak</dt><dd></dd></div><div><dt>Hold</dt><dd></dd></div><div><dt>True pk</dt><dd></dd></div><div><dt>RMS</dt><dd></dd></div></dl>`;
}
function onFrame(f) {
  if (!playing) return;
  scope.push(f);
  const now = performance.now();
  let g = 1, level = 0;
  for (let i = 0; i < f.gain.length; i++) { if (f.gain[i] < g) g = f.gain[i]; level = Math.max(level, Math.abs(f.pre[i])); }
  meter.level = db(level);
  meter.gr = Math.max(0, -db(g));
  if (meter.gr >= meter.hold || now - meter.holdAt > 1500) { meter.hold = meter.gr; meter.holdAt = now; }
  meter.max = Math.max(meter.max, meter.gr);
  meter.hist.push(meter.gr); if (meter.hist.length > HIST) meter.hist.shift();
  const data = [[f.inPk, f.inTP, f.inSq, f.inClip], [f.outPk, f.outTP, f.outSq, f.outClip]];
  sides.forEach((s, i) => {
    const [pk, tp, sq, clip] = data[i];
    s.pk = db(pk); s.tp = Math.max(s.tp, db(tp));
    s.sq = s.sq * 0.9 + sq / f.n * 0.1; s.rms = db(Math.sqrt(s.sq));
    if (s.pk >= s.hold || now - s.holdAt > 2000) { s.hold = s.pk; s.holdAt = now; }
    if (clip) s.clip = true;
  });
}
function idleMeters() { meter.gr = meter.hold = 0; meter.level = -180; for (const s of sides) { s.pk = s.rms = s.hold = -180; s.sq = 0; } }
function resetPeaks() { meter.max = meter.hold = 0; meter.hist = []; for (const s of sides) { s.tp = s.hold = -180; s.clip = false; } }
$('peakReset').onclick = resetPeaks;

const meterPos = d => Math.max(0, Math.min(1, (d + 48) / 54)) * 100;
let lastText = 0;
function tick(now) {
  requestAnimationFrame(tick);
  const pos = file ? position() : 0;
  const state = { params, file, stats, position: pos, playing, gr: meter.gr };
  if ($('scope').clientWidth) scope.draw(state);
  drawTimeline($('overview'), stats, file ? pos / file.duration : 0);
  $('grFill').style.width = `${Math.min(100, meter.gr / 18 * 100)}%`;
  $('grHold').style.cssText = `right:${Math.min(99, meter.hold / 18 * 100)}%;opacity:${meter.hold > 0.05 ? 1 : 0}`;
  if ($('history').clientWidth) { drawHistory($('history'), meter.hist, HIST); drawCurve($('curve'), params, meter.level); }
  if (now - lastText < 80) return;
  lastText = now;
  $('grNow').textContent = `−${meter.gr.toFixed(1)} dB`;
  $('time').textContent = clock(pos);
  if (file) { $('seek').value = pos / file.duration * 1000; }
  $('mCur').textContent = meter.gr.toFixed(1); $('mHold').textContent = meter.hold.toFixed(1); $('mMax').textContent = meter.max.toFixed(1);
  const active = meter.hist.length ? meter.hist.filter(v => v > 0.1).length / meter.hist.length * 100 : 0;
  $('mActive').textContent = !playing ? 'Not playing.' : `Limiting ${active.toFixed(0)}% of recent time: ${active > 60 ? 'continuous' : active > 10 ? 'frequent' : active > 0 ? 'occasional' : 'idle'}.`;
  ['inMeter', 'outMeter'].forEach((id, i) => {
    const s = sides[i], el = $(id);
    el.querySelector('.bar i').style.width = `${meterPos(s.pk)}%`;
    el.querySelector('.bar b').style.left = `calc(${meterPos(s.hold)}% - 2px)`;
    el.querySelector('.lamp').classList.toggle('on', s.clip);
    el.querySelectorAll('dd').forEach((dd, k) => { dd.textContent = fmt([s.pk, s.hold, s.tp, s.rms][k]); });
  });
}

/* ---------- chrome ---------- */
let toastTimer;
function toast(text, ms = 2200) { $('toast').textContent = text; $('toast').classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('show'), ms); }
for (const b of document.querySelectorAll('[data-view]')) b.onclick = () => {
  scope.view = b.dataset.view; save('view', scope.view);
  for (const o of document.querySelectorAll('[data-view]')) o.setAttribute('aria-pressed', o === b);
};
for (const b of document.querySelectorAll('[data-go]')) b.onclick = () => {
  $('main').dataset.tab = b.dataset.go; $('main').scrollTop = 0;
  for (const o of document.querySelectorAll('[data-go]')) o.toggleAttribute('aria-current', false);
  b.setAttribute('aria-current', 'page');
};
addEventListener('keydown', e => { if (e.code === 'Space' && !/INPUT|BUTTON|SELECT|LABEL/.test(e.target.tagName)) { e.preventDefault(); $('play').click(); } });
let installEvent;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvent = e; $('install').hidden = false; });
$('install').onclick = async () => { $('install').hidden = true; await installEvent?.prompt(); };
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

(async () => {
  const s = await load('settings');
  if (s?.params) { params = { ...DEFAULTS, ...s.params }; mode = MODES[s.mode] ? s.mode : 'custom'; }
  userPresets = (await load('presets')) || [];
  const view = await load('view');
  if (view) document.querySelector(`[data-view="${view}"]`)?.click();
  showSettings(); showPresets(); sendMonitor(); requestAnimationFrame(tick);
})();
