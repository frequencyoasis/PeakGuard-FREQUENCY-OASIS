/* Whole-file analysis and export, off the main thread. */
import { renderFile } from './limiter.js';
self.onmessage = ({ data }) => {
  try {
    const { out, stats } = renderFile(data.channels, data.sampleRate, data.params);
    const reply = { id: data.id, stats, out: data.wantOutput ? out : null };
    self.postMessage(reply, data.wantOutput ? out.map(a => a.buffer) : []);
  } catch (e) { self.postMessage({ id: data.id, error: String(e.message || e) }); }
};
