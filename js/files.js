// Versioned files, kept in the browser (IndexedDB).
//
//   files: { id, name, w, h, count, modified }
//   revs:  [id, n] → PNG bytes, n = 1 … count; 'mix' → the mixing area; 'well' → the image
//          colours are picked from;
//          ['draft', id or 'new'] → unsaved changes to that file, or to a picture never saved
//
// Saving always appends: revisions are never rewritten, and there are no branches.
// Where IndexedDB isn't available, files live in memory and last until the page closes.

const mem = { files: new Map(), revs: new Map() };
export let lasting = true;

const opening = new Promise((resolve) => {
  const no = () => { lasting = false; resolve(null); };
  try {
    const rq = indexedDB.open('quantelish', 1);
    rq.onupgradeneeded = () => { rq.result.createObjectStore('files', { keyPath: 'id' }); rq.result.createObjectStore('revs'); };
    rq.onsuccess = () => {
      rq.result.onversionchange = () => rq.result.close(); // let a newer version in another tab upgrade it
      resolve(rq.result);
    };
    rq.onerror = rq.onblocked = no;
  } catch { no(); }
});

// Run one transaction; fn gets the two stores and a callback for its result.
async function tx(mode, fn) {
  const db = await opening;
  return new Promise((resolve, reject) => {
    const t = db.transaction(['files', 'revs'], mode);
    let out;
    t.oncomplete = () => resolve(out);
    t.onerror = t.onabort = () => reject(t.error);
    fn(t.objectStore('files'), t.objectStore('revs'), (v) => { out = v; });
  });
}
const read = (store, key) => tx('readonly', (files, revs, done) => {
  const rq = (store === 'files' ? files : revs).get(key);
  rq.onsuccess = () => done(rq.result);
});

export async function listFiles() {
  const all = (await opening)
    ? await tx('readonly', (files, _, done) => { const rq = files.getAll(); rq.onsuccess = () => done(rq.result); })
    : [...mem.files.values()];
  return all.sort((a, b) => b.modified - a.modified);
}

export const getFile = async (id) => ((await opening) ? read('files', id) : mem.files.get(id));

export async function getRevision(id, n) {
  const data = (await opening) ? await read('revs', [id, n]) : mem.revs.get(`${id}/${n}`);
  if (!data) throw new Error(`no revision ${n}`);
  return new Blob([data], { type: 'image/png' });
}

// The mixing area, kept between visits. It has no history.
export const loadMix = () => loadOne('mix');
export const saveMix = (blob) => saveOne('mix', blob);
// and the image that colours are picked from
export const loadWell = () => loadOne('well');
export const saveWell = (blob) => saveOne('well', blob);
async function loadOne(key) {
  const data = (await opening) ? await read('revs', key) : null;
  return data ? new Blob([data], { type: 'image/png' }) : null;
}
async function saveOne(key, blob) {
  if (!(await opening)) return;
  const data = blob && await blob.arrayBuffer();
  await tx('readwrite', (_, revs) => { data ? revs.put(data, key) : revs.delete(key); });
}

// Drafts: { rev, name, w, h, data }, the picture with its unsaved changes as PNG bytes, and
// the revision they were made to. There's at most one per file.
const draftKey = (id) => ['draft', id ?? 'new'];
export async function loadDraft(id) {
  const d = (await opening) ? await read('revs', draftKey(id)) : null;
  return d ? { ...d, blob: new Blob([d.data], { type: 'image/png' }) } : null;
}
export async function saveDraft(id, { blob, ...about }) {
  if (!(await opening)) return;
  const data = await blob.arrayBuffer();
  await tx('readwrite', (_, revs) => { revs.put({ ...about, data }, draftKey(id)); });
}
export async function dropDraft(id) {
  if (await opening) await tx('readwrite', (_, revs) => { revs.delete(draftKey(id)); });
}

// Append a revision (creating the file if it's new) and return the updated file record.
// The number is worked out inside the transaction, so two open tabs can't overwrite each other.
export async function addRevision({ id, name, w, h }, blob) {
  const draft = draftKey(id);
  const data = await blob.arrayBuffer(); // bytes, not a Blob: older iPads lose stored Blobs
  id ??= Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const next = (old) => ({ name, w, h, ...old, id, count: (old?.count || 0) + 1, modified: Date.now() });
  if (!(await opening)) {
    const rec = next(mem.files.get(id));
    mem.files.set(id, rec); mem.revs.set(`${id}/${rec.count}`, data);
    return rec;
  }
  navigator.storage?.persist?.().catch(() => {}); // ask the browser not to evict saved files
  return tx('readwrite', (files, revs, done) => {
    const rq = files.get(id);
    rq.onsuccess = () => {
      const rec = next(rq.result);
      files.put(rec); revs.add(data, [id, rec.count]);
      revs.delete(draft); // together or not at all: what was a draft is now a revision
      done(rec);
    };
  });
}

// Canvas → PNG blob. Encoding happens in a worker: canvas.toBlob waits for the browser to be
// idle, which can take seconds. It's still the fallback where workers can't draw.
let worker, job = 0;
export async function encodePNG(canvas) {
  try {
    worker ??= new Worker(new URL('encoder.js', import.meta.url));
    const img = await createImageBitmap(canvas), id = ++job, w = worker;
    const bytes = await new Promise((resolve, reject) => {
      const onMsg = ({ data }) => {
        if (data.id !== id) return;
        stop(); data.bytes ? resolve(data.bytes) : reject(new Error(data.error));
      };
      const onErr = (e) => { stop(); reject(e); };
      const stop = () => { w.removeEventListener('message', onMsg); w.removeEventListener('error', onErr); };
      w.addEventListener('message', onMsg); w.addEventListener('error', onErr);
      w.postMessage({ id, img }, [img]);
    });
    return new Blob([bytes], { type: 'image/png' });
  } catch {
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
    if (!blob) throw new Error('could not encode the picture');
    return blob;
  }
}

export async function renameFile(id, name) {
  if (!(await opening)) { const f = mem.files.get(id); if (f) f.name = name; return f; }
  return tx('readwrite', (files, _, done) => {
    const rq = files.get(id);
    rq.onsuccess = () => { if (rq.result) { rq.result.name = name; files.put(rq.result); } done(rq.result); };
  });
}

export async function removeFile(id) {
  if (!(await opening)) {
    for (const k of [...mem.revs.keys()]) if (k.startsWith(id + '/')) mem.revs.delete(k);
    mem.files.delete(id);
    return;
  }
  return tx('readwrite', (files, revs) => {
    files.delete(id);
    revs.delete(IDBKeyRange.bound([id, 0], [id, Infinity]));
    revs.delete(draftKey(id));
  });
}

// Copy a file with its whole history; resolves to the new record.
export async function duplicateFile(id, name) {
  const copy = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const rec = (old) => ({ ...old, id: copy, name, modified: Date.now() });
  if (!(await opening)) {
    const r = rec(mem.files.get(id));
    for (let n = 1; n <= r.count; n++) mem.revs.set(`${copy}/${n}`, mem.revs.get(`${id}/${n}`));
    mem.files.set(copy, r);
    return r;
  }
  return tx('readwrite', (files, revs, done) => {
    const rq = files.get(id);
    rq.onsuccess = () => {
      const r = rec(rq.result);
      files.put(r); done(r);
      // one revision at a time, so a long history isn't all in memory at once
      const next = (n) => {
        if (n > r.count) return;
        const g = revs.get([id, n]);
        g.onsuccess = () => { revs.put(g.result, [copy, n]); next(n + 1); };
      };
      next(1);
    };
  });
}
