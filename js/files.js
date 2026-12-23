// Versioned files, kept in the browser (IndexedDB).
//
//   files: { id, name, w, h, count, modified }
//   revs:  [id, n] → the picture, n = 1 … count; 'mix' → the mixing area; 'well' → the image
//          colours are picked from;
//          ['draft', id or 'new'] → unsaved changes to that file, or to a picture never saved;
//          ['undo', 'list'] → what the undo history belongs to, and the order of its steps;
//          ['undo', n] → one step of it
//
// A picture is PNG bytes if it's one plain layer, or else { layers: [{ id, name, visible,
// opacity, blend, rect, data }], active }, each layer's data PNG bytes at the layer's own size. Here it comes and goes as
// { layers: [{ …, blob }], active }.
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
  return unstored(data);
}
const png = (data) => new Blob([data], { type: 'image/png' });
export const PLAIN = { id: 'L1', name: 'Layer 1', visible: true, opacity: 1 }; // what a picture of PNG bytes has
function unstored(data) {
  if (data instanceof ArrayBuffer) return { layers: [{ ...PLAIN, blob: png(data) }], active: PLAIN.id };
  return { ...data, layers: data.layers.map(({ data: d, ...l }) => ({ ...l, blob: png(d) })) };
}
// bytes, not Blobs: older iPads lose stored Blobs
async function storable({ layers, active }) {
  const [only] = layers;
  if (layers.length === 1 && only.id === PLAIN.id && only.name === PLAIN.name && only.visible && only.opacity === 1 && !only.rect && (only.blend ?? 'normal') === 'normal') return only.blob.arrayBuffer();
  return { active, layers: await Promise.all(layers.map(async ({ blob, ...l }) => ({ ...l, data: await blob.arrayBuffer() }))) };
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

// Drafts: { rev, name, w, h, stamp, data }, the picture with its unsaved changes, and the
// revision they were made to. There's at most one per file.
const draftKey = (id) => ['draft', id ?? 'new'];
export async function loadDraft(id) {
  const d = (await opening) ? await read('revs', draftKey(id)) : null;
  if (!d) return null;
  const { data, ...about } = d;
  return { ...about, picture: unstored(data) };
}
export async function dropDraft(id) {
  if (await opening) await tx('readwrite', (_, revs) => { revs.delete(draftKey(id)); revs.delete(UNDO_LIST); revs.delete(UNDO_STEPS()); });
}

// The undo history, of one picture only: the last to be changed. A step is worth nothing, or
// worse, on any picture but the one it was made on, so it's written together with the draft, all
// or nothing, and both carry the same stamp. With nothing unsaved there's no draft, and it
// belongs to the revision in the list.
//   list: { id, stamp, rev, dirty, w, h, undo: [n…], redo: [n…] }, the next to use at the end
const UNDO_LIST = ['undo', 'list'], UNDO_STEPS = () => IDBKeyRange.bound(['undo', 0], ['undo', Infinity]);
export async function saveWork(id, draft, list, steps) {
  if (!(await opening)) return;
  const { picture, ...about } = draft || {}, data = draft && await storable(picture), packed = await Promise.all(steps.map(pack));
  await tx('readwrite', (_, revs) => {
    if (draft) revs.put({ ...about, data }, draftKey(id)); else revs.delete(draftKey(id));
    revs.put(list, UNDO_LIST);
    packed.forEach((s, i) => revs.put(s, ['undo', steps[i].n]));
    const keep = new Set([...list.undo, ...list.redo]), rq = revs.getAllKeys(UNDO_STEPS());
    rq.onsuccess = () => { for (const k of rq.result) if (!keep.has(k[1])) revs.delete(k); };
  });
}
export const loadUndoList = async () => ((await opening) ? read('revs', UNDO_LIST) : null);
export async function loadUndoSteps({ undo, redo }) {
  const found = new Map();
  await tx('readonly', (_, revs) => { for (const n of [...undo, ...redo]) revs.get(['undo', n]).onsuccess = (e) => { if (e.target.result) found.set(n, e.target.result); }; });
  // if any are missing, those beyond them are no use
  const whole = (ns) => Promise.all(ns.slice(ns.findLastIndex((n) => !found.has(n)) + 1).map((n) => unpack(n, found.get(n))));
  return { undo: await whole(undo), redo: await whole(redo) };
}
// A step's squares are one colour, kept as a number, or pixels: those are run together and
// squeezed. A step may hold several sets of squares (see Surface.record); `flat` and `sizes`
// list all of them in the order they're met.
function squares(e, each) {
  if (e.group) e.group.forEach((s) => squares(s, each));
  else if (e.layers) Object.values(e.content).forEach(each);
  else each(e);
}
async function pack({ n, ...step }) {
  const sets = []; squares(step, (s) => sets.push(s));
  const px = sets.flatMap((s) => s.px), full = px.filter((p) => typeof p !== 'number');
  const shape = (e) => (e.group ? { ...e, group: e.group.map(shape) } : e.layers ? { ...e, content: Object.fromEntries(Object.entries(e.content).map(([k, c]) => [k, { tiles: c.tiles, bytes: c.bytes, w: c.w, h: c.h }])) } : (({ px: _, ...rest }) => rest)(e));
  const joined = () => {
    const all = new Uint32Array(full.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of full) { all.set(p, at); at += p.length; }
    return all.buffer;
  };
  const about = { step: shape(step), flat: px.map((p) => (typeof p === 'number' ? p : null)), sizes: full.map((p) => p.length) };
  if (!full.length) return { ...about, data: null };
  try { return { ...about, data: await inWorker({ raw: joined() }), squeezed: true }; }
  catch { return { ...about, data: joined() }; } // an older browser: as it is. (The worker kept the first copy)
}
async function unpack(n, { step, flat, sizes, data, squeezed, ...old }) {
  if (squeezed) data = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
  let at = 0, i = 0, k = 0;
  // each square gets its own memory, so that dropping one step frees it
  const px = flat.map((f) => { if (f !== null) return f; const size = sizes[i++], p = new Uint32Array(data, at * 4, size).slice(); at += size; return p; });
  step ||= { tiles: old.tiles, bytes: old.bytes, meta: old.meta, layer: PLAIN.id }; // kept before there were layers
  squares(step, (s) => { s.px = px.slice(k, (k += s.tiles.length)); });
  return { ...step, n };
}

// Append a revision (creating the file if it's new) and return the updated file record.
// The number is worked out inside the transaction, so two open tabs can't overwrite each other.
export async function addRevision({ id, name, w, h }, picture) {
  const draft = draftKey(id);
  const data = await storable(picture);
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
async function inWorker(what) { // hands over what it's given
  worker ??= new Worker(new URL('encoder.js', import.meta.url));
  const id = ++job, w = worker;
  return new Promise((resolve, reject) => {
    const onMsg = ({ data }) => {
      if (data.id !== id) return;
      stop(); data.bytes ? resolve(data.bytes) : reject(new Error(data.error));
    };
    const onErr = (e) => { stop(); reject(e); };
    const stop = () => { w.removeEventListener('message', onMsg); w.removeEventListener('error', onErr); };
    w.addEventListener('message', onMsg); w.addEventListener('error', onErr);
    w.postMessage({ id, ...what }, Object.values(what));
  });
}
export async function encodePNG(canvas) {
  try {
    return new Blob([await inWorker({ img: await createImageBitmap(canvas) })], { type: 'image/png' });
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
    const rq = revs.get(UNDO_LIST);
    rq.onsuccess = () => { if (rq.result?.id === id) { revs.delete(UNDO_LIST); revs.delete(UNDO_STEPS()); } };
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
