import { renderFile, DEFAULTS, HALF, db } from './limiter.js';
import { demoSignal } from './audio-io.js';

let failed = 0;
const report = (name, ok, info) => {
  const li = document.createElement('li');
  li.textContent = `${ok ? '✓ PASS' : '✗ FAIL'} · ${name} · ${info}`;
  if (!ok) failed++;
  document.getElementById('log').append(li);
};

async function live(signal, params) {
  const { channels, sampleRate } = signal, len = channels[0].length;
  const lat = Math.round(params.lookahead / 1000 * sampleRate) + HALF;
  const ctx = new OfflineAudioContext(2, len + lat, sampleRate);
  await ctx.audioWorklet.addModule('worklet.js');
  const node = new AudioWorkletNode(ctx, 'peakguard', { numberOfInputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit', processorOptions: { channels: 2, params } });
  const buffer = ctx.createBuffer(2, len, sampleRate);
  channels.forEach((d, c) => buffer.copyToChannel(d, c));
  const src = ctx.createBufferSource(); src.buffer = buffer; src.connect(node); node.connect(ctx.destination); src.start();
  const t = performance.now(), out = await ctx.startRendering();
  return { out: [0, 1].map(c => out.getChannelData(c).subarray(lat)), seconds: (performance.now() - t) / 1000 };
}

try {
  const signal = demoSignal(48000);
  for (const [name, extra] of [['default', {}], ['driven hard, adaptive', { inputGain: 12, threshold: -9, adaptive: true }]]) {
    const params = { ...DEFAULTS, ...extra };
    const offline = renderFile(signal.channels, signal.sampleRate, params);
    const run = await live(signal, params);
    let diff = 0, peak = 0;
    for (let c = 0; c < 2; c++) for (let i = 480; i < signal.channels[c].length; i++) {   // skip the 10 ms start fade
      diff = Math.max(diff, Math.abs(run.out[c][i] - offline.out[c][i]));
      peak = Math.max(peak, Math.abs(run.out[c][i]));
    }
    report(`${name}: audio thread matches engine`, diff < 1e-6, `largest difference ${diff.toExponential(1)}`);
    report(`${name}: ceiling held`, db(peak) <= params.ceiling + 1e-4, `${db(peak).toFixed(3)} dBFS against ${params.ceiling}`);
    const speed = 12 / run.seconds;
    report(`${name}: fast enough for live playback`, speed > 1.5, `${speed.toFixed(1)}× real time`);
  }
  document.getElementById('verdict').textContent = failed ? `${failed} check(s) failed on this device.` : 'All checks passed on this device.';
} catch (e) {
  report('self-test could run', false, e.message);
  document.getElementById('verdict').textContent = 'The engine could not start in this browser.';
}
