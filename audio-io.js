/* File inspection, decoding, demo signal and WAV export. */
export const MAX_BYTES = 200 * 1024 * 1024;
export const MAX_SECONDS = 15 * 60;

export function inspect(buffer, name) {
  const b = new Uint8Array(buffer), v = new DataView(buffer);
  const tag = (o, s) => o + s.length <= b.length && [...s].every((c, i) => b[o + i] === c.charCodeAt(0));
  const find = s => { for (let o = 0; o < Math.min(b.length, 4096); o++) if (tag(o, s)) return o; return -1; };
  const info = { format: (name.split('.').pop() || '?').toUpperCase(), sampleRate: 0 };
  if (tag(0, 'RIFF') && tag(8, 'WAVE')) {
    info.format = 'WAV';
    for (let o = 12; o + 8 <= b.length; o += 8 + v.getUint32(o + 4, true) + (v.getUint32(o + 4, true) & 1))
      if (tag(o, 'fmt ') && o + 24 <= b.length) { info.sampleRate = v.getUint32(o + 12, true); info.bits = v.getUint16(o + 22, true); break; }
  } else if (tag(0, 'fLaC') && b.length > 26) {
    info.format = 'FLAC'; info.sampleRate = (b[18] << 12) | (b[19] << 4) | (b[20] >> 4);
  } else if (tag(0, 'OggS')) {
    info.format = 'OGG';
    const vb = find('\u0001vorbis');
    if (vb >= 0) info.sampleRate = v.getUint32(vb + 12, true);
    else if (find('OpusHead') >= 0) info.sampleRate = 48000;
  } else {
    let o = 0;
    if (tag(0, 'ID3') && b.length > 10) o = 10 + ((b[6] << 21) | (b[7] << 14) | (b[8] << 7) | b[9]);
    for (const end = Math.min(b.length - 3, o + 65536); o < end; o++) {
      const ver = (b[o + 1] >> 3) & 3, layer = (b[o + 1] >> 1) & 3, sr = (b[o + 2] >> 2) & 3;
      if (b[o] === 0xff && (b[o + 1] & 0xe0) === 0xe0 && ver !== 1 && layer === 1 && sr !== 3) {
        info.format = 'MP3'; info.sampleRate = [44100, 48000, 32000][sr] / [4, 1, 2, 1][ver]; break;
      }
    }
  }
  return info;
}

export async function decode(file) {
  if (!file.size) throw new Error('That file is empty.');
  if (file.size > MAX_BYTES) throw new Error('That file is over 200 MB. Trim it first.');
  const data = await file.arrayBuffer();
  const info = inspect(data, file.name);
  let audio;
  try {
    const rate = info.sampleRate >= 8000 && info.sampleRate <= 192000 ? info.sampleRate : 48000;
    audio = await new OfflineAudioContext(1, 1, rate).decodeAudioData(data);
  } catch { throw new Error(`This browser could not decode that ${info.format} file. It may be damaged or use an unsupported codec.`); }
  if (!audio.length) throw new Error('No audio found in that file.');
  if (audio.duration > MAX_SECONDS) throw new Error('Files longer than 15 minutes are not supported on-device.');
  if (audio.numberOfChannels > 2) throw new Error(`${audio.numberOfChannels}-channel audio is not supported. Use mono or stereo.`);
  const channels = Array.from({ length: audio.numberOfChannels }, (_, c) => audio.getChannelData(c).slice());
  return { channels, sampleRate: audio.sampleRate, name: file.name, format: info.format, fileRate: info.sampleRate || null, bits: info.bits };
}

/* Synthesised drum + bass loop so the app can be tried without a file. */
export function demoSignal(sampleRate = 48000) {
  const n = sampleRate * 12, L = new Float32Array(n), R = new Float32Array(n);
  let seed = 11; const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;
  const beat = 60 / 112;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate, b = t / beat, q = b % 1, bar = Math.floor(b) % 4;
    const kt = q * beat, kick = Math.sin(2 * Math.PI * (48 * kt + 3.2 * (1 - Math.exp(-kt * 30)))) * Math.exp(-kt * 9);
    const snare = bar % 2 ? rnd() * Math.exp(-kt * 22) : 0;
    const hat = rnd() * Math.exp(-((b * 2) % 1) * 18);
    const note = [55, 55, 65.4, 49][Math.floor(b / 2) % 4];
    const bass = Math.tanh(2 * Math.sin(2 * Math.PI * note * t)) * (0.35 + 0.65 * Math.min(1, q * 3));
    const swell = 0.75 + 0.25 * Math.sin(2 * Math.PI * t / 6);
    const mid = (0.72 * kick + 0.34 * bass + 0.42 * snare) * swell;
    L[i] = Math.max(-0.99, Math.min(0.99, mid + 0.12 * hat));
    R[i] = Math.max(-0.99, Math.min(0.99, mid + 0.07 * hat + 0.05 * Math.sin(2 * Math.PI * note * 4 * t)));
  }
  return { channels: [L, R], sampleRate, name: 'Demo loop (synthesised test signal)', format: 'Generated', fileRate: sampleRate };
}

export function encodeWav(channels, sampleRate, depth) {
  const ch = channels.length, len = channels[0].length, bytes = depth / 8, float = depth === 32;
  const out = new ArrayBuffer(44 + len * ch * bytes), v = new DataView(out);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, out.byteLength - 8, true); str(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, float ? 3 : 1, true); v.setUint16(22, ch, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * ch * bytes, true);
  v.setUint16(32, ch * bytes, true); v.setUint16(34, depth, true); str(36, 'data'); v.setUint32(40, len * ch * bytes, true);
  let o = 44; const full = 2 ** (depth - 1);
  for (let i = 0; i < len; i++) for (let c = 0; c < ch; c++, o += bytes) {
    const x = channels[c][i];
    if (float) { v.setFloat32(o, x, true); continue; }
    const dither = depth === 16 ? Math.random() - Math.random() : 0;
    const s = Math.max(-full, Math.min(full - 1, Math.round(x * full + dither)));
    if (depth === 16) v.setInt16(o, s, true);
    else { v.setUint8(o, s & 255); v.setUint8(o + 1, (s >> 8) & 255); v.setUint8(o + 2, (s >> 16) & 255); }
  }
  return new Blob([out], { type: 'audio/wav' });
}
