/* Settings and user presets in IndexedDB. Failures never stop the app. */
let dbp;
const open = () => dbp || (dbp = new Promise((res, rej) => {
  const r = indexedDB.open('peakguard', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
}));
const run = async (mode, fn) => {
  try {
    const d = await open();
    return await new Promise((res, rej) => {
      const t = d.transaction('kv', mode), q = fn(t.objectStore('kv'));
      t.oncomplete = () => res(q.result); t.onerror = () => rej(t.error);
    });
  } catch { return undefined; }
};
export const load = key => run('readonly', s => s.get(key));
export const save = (key, value) => run('readwrite', s => s.put(value, key));
