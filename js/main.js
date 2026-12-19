import { Surface } from './brush.js';
import { pannable } from './pan.js';
import { listFiles, getFile, getRevision, addRevision, renameFile, removeFile, duplicateFile, loadDraft, saveDraft, dropDraft, encodePNG, lasting } from './files.js';
import { TOOL_ICONS, SHAPE_ICONS, BADGE } from './icons.js';
import { Palette, defaultSwatches } from './palette.js';
import {
  clamp, rgbToHsv, hsvToRgb, rgbToHwb, hwbToRgb, rgbToCmyk, cmykToRgb, rgbToOklch, oklchToRgb,
  toCss, toHex, fromHex, sameColour, isLight,
} from './colour.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const DPR = Math.min(window.devicePixelRatio || 1, 3);

// ---------------------------------------------------------------- state

const DEFAULTS = {
  category: 'paint',
  tool: 'paint',
  shape: 'freehand',
  fill: false, square: false, centre: false,
  size: 20, opacity: 100, softness: 25,
  pressureSize: true, pressureOpacity: false,
  colour: { r: 214, g: 40, b: 40 },
  stack: null, si: 0,        // colour stack: every colour used, and where we are in it
  system: 'hsb',             // hsb | hwb | cmyk | oklch
  mixMode: 'digital',        // digital | pigment
  menuAt: 'top',
  fileId: null,              // the file to reopen next time
  swatches: null,
};

const state = (() => {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('quantelish.state') || '{}') }; }
  catch { return { ...DEFAULTS }; }
})();
if (!Array.isArray(state.swatches) || state.swatches.length !== 32) state.swatches = defaultSwatches();
if (!Array.isArray(state.stack) || !state.stack.length) { state.stack = [{ ...state.colour }]; state.si = 0; }
state.si = clamp(state.si | 0, 0, state.stack.length - 1);
delete state.prev; // from v1

// Settings are written shortly after the last change, or at once if the page is going away.
let saveT = 0;
function writeState() {
  clearTimeout(saveT); saveT = 0;
  const { cv, ...rest } = state;
  try { localStorage.setItem('quantelish.state', JSON.stringify(rest)); } catch { /* storage unavailable */ }
}
function save() {
  clearTimeout(saveT);
  saveT = setTimeout(writeState, 300);
}
const leaving = () => { if (saveT) writeState(); if (draftT) writeDraft(); };
addEventListener('pagehide', leaving);
document.addEventListener('visibilitychange', () => { if (document.hidden) leaving(); });

const brush = () => ({
  tool: state.tool,
  size: state.size,
  opacity: state.opacity / 100,
  softness: state.softness / 100,
  colour: state.colour,
  pressureSize: state.pressureSize,
  pressureOpacity: state.pressureOpacity,
  pigment: state.mixMode === 'pigment',
});

function set(patch) { Object.assign(state, patch); save(); refresh(); }

// ----- colour systems: each shows its own sliders on the left of the Colour tab -----
const SYSTEMS = {
  hsb: {
    label: 'HSB', keys: ['hue', 'sat', 'bri'],
    from: (c) => { const v = rgbToHsv(c); return { hue: v.h, sat: v.s, bri: v.v }; },
    to: (v) => hsvToRgb({ h: v.hue, s: v.sat, v: v.bri }),
  },
  hwb: {
    label: 'HWB', keys: ['hue', 'white', 'black'],
    from: (c) => { const v = rgbToHwb(c); return { hue: v.h, white: v.w, black: v.b }; },
    to: (v) => hwbToRgb({ h: v.hue, w: v.white, b: v.black }),
  },
  cmyk: {
    label: 'CMYK', keys: ['cyan', 'magenta', 'yellow', 'key'],
    from: (c) => { const v = rgbToCmyk(c); return { cyan: v.c, magenta: v.m, yellow: v.y, key: v.k }; },
    to: (v) => cmykToRgb({ c: v.cyan, m: v.magenta, y: v.yellow, k: v.key }),
  },
  oklch: {
    label: 'OKLCH', keys: ['light', 'chroma', 'okhue'],
    from: (c) => { const v = rgbToOklch(c); return { light: v.l, chroma: v.c, okhue: v.h }; },
    to: (v) => oklchToRgb({ l: v.light, c: v.chroma, h: v.okhue }),
  },
};
const SYSTEM_ORDER = Object.keys(SYSTEMS);
if (!SYSTEMS[state.system]) state.system = 'hsb';

// Recompute the slider values from the colour. A grey has no hue, so keep the old one.
function syncComponents() {
  const old = state.cv || {}, c = state.colour;
  const nv = SYSTEMS[state.system].from(c);
  const grey = Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b) < 2;
  for (const k of ['hue', 'okhue']) if (k in nv && grey && k in old) nv[k] = old[k];
  if (grey && 'chroma' in nv) nv.chroma = 0;
  state.cv = nv;
}
syncComponents();

function setComponent(key, v) {
  state.cv = { ...state.cv, [key]: v };
  state.colour = SYSTEMS[state.system].to(state.cv);
  save(); refresh();
}

// ----- the colour stack -----
// Every colour you settle on is pushed on the end; prev / next walk back and forth.
function pushColour() {
  const c = state.colour;
  if (sameColour(state.stack[state.si], c)) return;
  if (sameColour(state.stack.at(-1), c)) { state.si = state.stack.length - 1; return; }
  state.stack.push({ ...c });
  state.si = state.stack.length - 1;
}
function setColour(c, commit = false) {
  state.colour = { ...c };
  syncComponents();
  if (commit) pushColour();
  save(); refresh();
}
function stepColour(dir) {
  const i = state.si + dir;
  if (i < 0 || i >= state.stack.length) return;
  state.si = i;
  state.colour = { ...state.stack[i] };
  syncComponents();
  save(); refresh();
}
function commitColour() { pushColour(); save(); refresh(); }

// ---------------------------------------------------------------- picture & view

const viewport = $('#viewport'), stage = $('#stage'), ring = $('#ring');

// From the Home Screen, recent iPadOS can put the app under the status bar and yet report that
// the bar takes no room (WebKit bug 301994). If we have the whole height of the screen and
// haven't been told of a bar, leave room for one.
function clearStatusBar() {
  const root = document.documentElement.style;
  root.setProperty('--bar', '0px');
  const told = parseFloat(getComputedStyle(document.body).paddingTop) > 0;
  const high = (innerWidth > innerHeight ? Math.min : Math.max)(screen.width, screen.height); // iPads don't turn these round
  if (navigator.standalone === true && !told && innerHeight >= high - 1) root.setProperty('--bar', '32px');
}
clearStatusBar();

// a new picture fills the screen, pixel for pixel
const pageSize = () => [viewport.clientWidth, viewport.clientHeight].map((n) => Math.min(4096, Math.round(n * DPR)));
const doc = new Surface(stage, ...pageSize(), { gpu: true });
const sizeStage = () => { stage.style.width = doc.w + 'px'; stage.style.height = doc.h + 'px'; };
sizeStage();
doc.onchange = () => { draftSoon(); refresh(); };

// Zoom, where 1 is 100%: one picture pixel to one screen pixel. At 0% there'd be nothing to
// see or to zoom back into, so it stops just short.
const ZOOM_MIN = 0.01, ZOOM_MAX = 10;
// The slider runs from 0% to 1000% with 100% exactly in the middle: evenly up to 100%, then
// by equal ratios, so each step looks the same size.
const zoomToPos = (z) => (z <= 1 ? z / 2 : 0.5 + Math.log(z) / Math.log(ZOOM_MAX) / 2);
const posToZoom = (p) => (p <= 0.5 ? p * 2 : ZOOM_MAX ** ((p - 0.5) * 2));

const view = { s: 1 / DPR, tx: 0, ty: 0, fitted: true };
function applyView() {
  stage.style.transform = `translate(${view.tx}px,${view.ty}px) scale(${view.s})`;
  stage.classList.toggle('pixelated', view.s * DPR >= 2);
  refreshInfo();
}
function fit() {
  const r = viewport.getBoundingClientRect();
  const s = Math.min(r.width / doc.w, r.height / doc.h);
  Object.assign(view, { s, tx: (r.width - doc.w * s) / 2, ty: (r.height - doc.h * s) / 2, fitted: true });
  applyView();
}
function zoomAbout(s, cx, cy) {
  s = clamp(s, ZOOM_MIN / DPR, ZOOM_MAX / DPR);
  const dx = (cx - view.tx) / view.s, dy = (cy - view.ty) / view.s;
  Object.assign(view, { s, tx: cx - dx * s, ty: cy - dy * s, fitted: false });
  applyView();
}
function zoomTo(s) {
  const r = viewport.getBoundingClientRect();
  zoomAbout(s, r.width / 2, r.height / 2);
}

// The zoom buttons step through round percentages, so 100% is always one of the stops.
const STOPS = [ZOOM_MIN, 0.05, 0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, ZOOM_MAX];
const nextStop = (dir) => {
  const z = view.s * DPR;
  return dir > 0 ? STOPS.find((s) => s > z * 1.01) : STOPS.findLast((s) => s < z * 0.99);
};
function zoomStep(dir) { const z = nextStop(dir); if (z) zoomTo(z / DPR); }

const pressureOf = (e) => (e.pointerType === 'pen' ? Math.max(0.05, e.pressure || 0.5) : 1);
function toDoc(e) {
  const r = viewport.getBoundingClientRect();
  return { x: (e.clientX - r.left - view.tx) / view.s, y: (e.clientY - r.top - view.ty) / view.s, pressure: pressureOf(e) };
}

// ---------------------------------------------------------------- files & revisions
// A file is a straight list of revisions. Saving appends one, whichever revision the changes
// were made to. doc.meta says which revision is on the artboard and whether it's been changed.

let file = null;          // the open file's record, or null until the first save
let suggested = '';       // a name to offer at the first save
let listing = '';         // which list of files is showing: 'open', 'pictures' or none
let chosen = null;        // the file picked in the Pictures list
let session = null;       // a trip through the revisions: { want, shown, running, ended }
let working = false;      // saving or opening

const docName = () => file?.name || suggested || 'Untitled';
const canSave = () => !working && !session && (doc.meta.dirty || (!!file && doc.meta.rev !== file.count));
const idle = () => !working && !session && !active;

// Decoded revisions, most recent last; a few are plenty to make scrubbing back and forth smooth.
const decoded = new Map();
async function revisionImage(n, id = file.id) {
  const key = `${id}/${n}`;
  let img = decoded.get(key);
  if (img) decoded.delete(key);
  else img = await createImageBitmap(await getRevision(id, n));
  decoded.set(key, img);
  // and none at all once the scrubbing is over: each is as big as the picture
  clearTimeout(decoded.timer);
  decoded.timer = setTimeout(() => { for (const i of decoded.values()) i.close(); decoded.clear(); }, 8000);
  while (decoded.size > 6) { const [k, old] = decoded.entries().next().value; decoded.delete(k); old.close(); }
  return img;
}

// Scrubbing: show the wanted revision as fast as they load, skipping any that were passed over.
// The whole trip is one step in the undo history, so unsaved changes can be got back.
function goTo(n) {
  if (working || active) return;
  if (!session) {
    doc.snapshot();
    session = { want: n, shown: doc.meta.dirty ? 0 : doc.meta.rev, running: false, ended: false };
  }
  session.want = n; session.ended = false;
  refresh();
  runSession();
}
async function runSession() {
  const s = session;
  if (s.running) return;
  s.running = true;
  while (s.shown !== s.want) {
    const n = s.want;
    try { doc.show(await revisionImage(n)); s.shown = n; refresh(); }
    catch {
      flash(`Revision ${n} couldn't be loaded`);
      doc.show(doc.before); session = null; refresh();
      return;
    }
    // let the artboard repaint before fetching the next one
    await new Promise((r) => setTimeout(r));
  }
  s.running = false;
  if (s.ended) finishSession();
}
function endScrub() {
  if (!session) return;
  session.ended = true;
  if (!session.running) finishSession();
}
function finishSession() {
  const { shown } = session, { rev, dirty } = doc.meta;
  session = null;
  if (shown === rev && !dirty) { refresh(); return; }
  storeRev = shown; doc.store = doc.copy();
  doc.commit([0, 0, doc.w, doc.h], { rev: shown, dirty: false });
  if (dirty) flash('Unsaved changes set aside. Undo brings them back.');
}

// The restore brush paints back the revision you're working from.
let storeRev = 0;
async function syncStore() {
  const n = doc.meta.rev;
  if (n === storeRev) return;
  storeRev = n;
  if (!n) { doc.store = null; return; }
  const f = file, img = await revisionImage(n).catch(() => null);
  if (!img || file !== f || storeRev !== n) return;
  doc.store = null;
  doc.getStore().getContext('2d').drawImage(img, 0, 0);
}
// (fine while a save is being written: that has its own copy of the picture)
const canStep = () => !session && !active && working !== 'open';
function undo() { if (canStep() && doc.undo()) syncStore(); }
function redo() { if (canStep() && doc.redo()) syncStore(); }

// ----- autosave -----
// Unsaved changes are kept as a draft, written a moment after painting stops, so they survive
// a reload or a dropped tab. Nothing unsaved, no draft.
const DRAFT_REST = 1000;  // wait for a pause this long…
const DRAFT_MOST = 5000;  // …but while painting goes on and on, write at least this often
let draftT = 0, draftDue = 0, drafts = Promise.resolve(); // writes and removals, strictly in turn

function draftSoon() {
  const now = performance.now();
  draftDue ||= now + DRAFT_MOST;
  clearTimeout(draftT);
  draftT = setTimeout(() => {
    if (active || session || working) draftSoon(); // not in the middle of something
    else writeDraft();
  }, Math.max(100, Math.min(DRAFT_REST, draftDue - now)));
}
function writeDraft() {
  clearTimeout(draftT); draftT = draftDue = 0;
  const id = file?.id, { rev, dirty } = doc.meta;
  if (!dirty) return forgetDraft();
  const about = { rev, name: docName(), w: doc.w, h: doc.h }, png = encodePNG(doc.base); // as it is right now
  drafts = drafts.then(async () => saveDraft(id, { ...about, blob: await png })).catch(() => { /* no room: nothing lost but the safety net */ });
  return drafts;
}
function forgetDraft() {
  clearTimeout(draftT); draftT = draftDue = 0;
  const id = file?.id;
  drafts = drafts.then(() => dropDraft(id)).catch(() => {});
  return drafts;
}
// Put a draft back on the artboard, as a change that undo can take away again.
async function recoverDraft(d) {
  const img = await createImageBitmap(d.blob);
  doc.edit((g) => { g.clearRect(0, 0, doc.w, doc.h); g.drawImage(img, 0, 0); });
  img.close();
  flash(d.rev ? `Recovered unsaved changes. Undo goes back to revision ${d.rev}.` : 'Recovered your unsaved picture.');
}
async function recoverNew() {
  working = 'open';
  try {
    const d = await loadDraft();
    if (d) {
      suggested = d.name === 'Untitled' ? '' : d.name;
      startPicture(d.w, d.h);
      await recoverDraft(d);
    }
  } catch { /* unreadable: start blank */ }
  working = false;
  renderPanel();
}

// Returns false if it was cancelled or failed.
async function saveRevision() {
  if (!canSave() || active) return false;
  let name = file?.name || suggested;
  if (!name) {
    name = await confirmModal({
      title: 'Save new file', body: 'Each save after this adds a revision.', ok: 'Save',
      input: `Picture ${(await listFiles().catch(() => [])).length + 1}`,
    });
    if (!name) return false;
  }
  working = true; refresh();
  const copy = doc.copy(), seq = doc.seq;
  try {
    await drafts; // a draft still being written mustn't land after the save
    file = await addRevision({ id: file?.id, name, w: doc.w, h: doc.h }, await encodePNG(copy));
    // anything painted while it was saving is a change to the new revision
    doc.meta = { rev: file.count, dirty: doc.seq !== seq };
    doc.store = copy; storeRev = file.count;
    if (doc.meta.dirty) draftSoon();
    state.fileId = file.id; save();
    flash(`Saved revision ${file.count}${lasting ? '' : ' (until this page closes)'}`);
    return true;
  } catch {
    flash("Couldn't save. The browser may be out of space.");
    return false;
  } finally {
    working = false;
    if (chosen && chosen.id === file?.id) chosen = file;
    if (listing && state.category === 'picture') renderPanel(); else refresh();
  }
}

// Before leaving the picture: deal with unsaved changes. False means stay.
async function settle() {
  if (!idle()) return false;
  if (!doc.meta.dirty) return true;
  const v = await confirmModal({ title: 'Save your changes?', body: `“${docName()}” has changes that haven't been saved.`, ok: 'Save', alt: "Don't save" });
  if (v === 'alt') { await forgetDraft(); return true; }
  return v === true && saveRevision();
}

function startPicture(w, h) {
  doc.reset(w, h); storeRev = 0;
  sizeStage(); fit();
}
function newPicture(name = '', size = pageSize()) {
  file = null; suggested = name; listing = '';
  state.fileId = null; save();
  startPicture(...size);
  renderPanel();
}
async function openFile(id) {
  if (!(await settle())) return;
  working = 'open';
  const was = file;
  try {
    const rec = await getFile(id);
    if (!rec) throw new Error('gone');
    file = rec;
    const draft = await loadDraft(id).catch(() => null);
    const rev = draft ? clamp(draft.rev, 1, rec.count) : rec.count, img = await revisionImage(rev);
    startPicture(rec.w, rec.h);
    doc.show(img); doc.store = doc.copy(); storeRev = rev;
    doc.meta = { rev, dirty: false };
    state.fileId = id; save(); listing = '';
    if (draft) await recoverDraft(draft).catch(() => {});
  } catch {
    file = was; flash("That file couldn't be opened");
    if (doc.meta.dirty) draftSoon(); // its draft went when we set out
  }
  working = false;
  renderPanel();
}

// ----- the file lists, and the pane beside them -----
// The pane (thumbnail, name, details) describes the picture on the artboard, or in the
// Pictures list the file picked there, which also gets buttons to duplicate and delete it.
const inPictures = () => listing === 'pictures' && state.category === 'picture';

function showList(which) {
  listing = listing === which ? '' : which;
  chosen = which === 'pictures' ? file : null;
  renderPanel();
  // show the list with its pane if there's room for both, or else the list
  const d = $('#detail');
  if (listing) mid.reveal(d.offsetWidth <= $('#mid').clientWidth ? d : $('.files', d));
}

let filesTop = 0;
async function renderFiles() {
  const all = await listFiles().catch(() => []), box = $('#detail .files');
  if (!box) return;
  if (!all.length) {
    const p = document.createElement('p');
    p.textContent = 'No saved files yet';
    box.replaceChildren(p);
    return;
  }
  const picked = inPictures() ? chosen?.id : file?.id;
  box.onscroll = () => { filesTop = box.scrollTop; };
  box.replaceChildren(...all.map((f) => {
    const b = document.createElement('button'), n = document.createElement('span'), m = document.createElement('small');
    b.type = 'button'; b.dataset.file = f.id;
    n.textContent = f.name; m.textContent = (f.id === file?.id ? 'open · ' : '') + `rev ${f.count}`;
    b.append(n, m);
    b.classList.toggle('on', f.id === picked);
    return b;
  }));
  box.scrollTop = filesTop; // stay put when the list is redrawn
}

async function pickFile(id) {
  chosen = (await getFile(id).catch(() => null)) || null;
  renderPanel();
  mid.reveal($('#detail .side'));
}

// Rename a saved file, or the picture on the artboard before its first save.
async function rename(id, name) {
  name = name.trim();
  if (!name) { refresh(); return; }
  if (!id) { suggested = name; if (doc.meta.dirty) draftSoon(); }
  else {
    try { await renameFile(id, name); } catch { flash("Couldn't rename it"); refresh(); return; }
    if (file?.id === id) file.name = name;
    if (chosen?.id === id) chosen.name = name;
    if (listing) renderFiles();
  }
  refresh();
}

async function duplicateChosen() {
  if (!chosen || !idle()) return;
  const names = new Set((await listFiles()).map((f) => f.name)), stem = `${chosen.name} copy`;
  let name = stem;
  for (let i = 2; names.has(name); i++) name = `${stem} ${i}`;
  working = true; refresh();
  try { chosen = await duplicateFile(chosen.id, name); } catch { flash("Couldn't duplicate it. The browser may be out of space."); }
  working = false;
  renderPanel();
}

async function deleteChosen() {
  if (!chosen || !idle()) return;
  const { id, name, count } = chosen, open = file?.id === id;
  const ok = await confirmModal({
    title: `Delete “${name}”?`, ok: 'Delete',
    body: `${count === 1 ? 'Its one revision goes' : `All ${count} revisions go`} with it. This can't be undone.` +
      (open ? ' This is the picture you have open, so the artboard will be cleared too.' : ''),
  });
  if (!ok) return;
  if (open) clearTimeout(draftT);
  try { await drafts; await removeFile(id); } catch { flash("Couldn't delete it"); return; }
  for (const [k, img] of decoded) if (k.startsWith(id + '/')) { decoded.delete(k); img.close(); }
  if (open) {
    file = null; suggested = ''; state.fileId = null; save();
    startPicture(...pageSize());
  }
  chosen = file;
  renderPanel();
}

// ---------------------------------------------------------------- shapes

let shiftDown = false, altDown = false, spaceDown = false;

function shapeGeom(a, b) {
  const sq = state.square || shiftDown, ctr = state.centre || altDown;
  if (state.shape === 'line') {
    if (!sq) return { a, b };
    const ang = Math.round(Math.atan2(b.y - a.y, b.x - a.x) / (Math.PI / 4)) * (Math.PI / 4);
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    return { a, b: { x: a.x + Math.cos(ang) * len, y: a.y + Math.sin(ang) * len } };
  }
  let dx = b.x - a.x, dy = b.y - a.y;
  if (sq) { const m = Math.max(Math.abs(dx), Math.abs(dy)); dx = Math.sign(dx || 1) * m; dy = Math.sign(dy || 1) * m; }
  return ctr
    ? { x: a.x - Math.abs(dx), y: a.y - Math.abs(dy), w: Math.abs(dx) * 2, h: Math.abs(dy) * 2 }
    : { x: Math.min(a.x, a.x + dx), y: Math.min(a.y, a.y + dy), w: Math.abs(dx), h: Math.abs(dy) };
}
function shapePath(g, geo) {
  g.beginPath();
  if (state.shape === 'line') { g.moveTo(geo.a.x, geo.a.y); g.lineTo(geo.b.x, geo.b.y); }
  else if (state.shape === 'rect') g.rect(geo.x, geo.y, geo.w, geo.h);
  else g.ellipse(geo.x + geo.w / 2, geo.y + geo.h / 2, geo.w / 2, geo.h / 2, 0, 0, Math.PI * 2);
}
function shapePoints(geo) {
  if (state.shape === 'line') return [geo.a, geo.b];
  if (state.shape === 'rect') {
    const { x, y, w, h } = geo;
    return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }, { x, y }];
  }
  const n = Math.max(48, Math.round((geo.w + geo.h) / 6)), pts = [];
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * Math.PI * 2;
    pts.push({ x: geo.x + geo.w / 2 + Math.cos(t) * geo.w / 2, y: geo.y + geo.h / 2 + Math.sin(t) * geo.h / 2 });
  }
  return pts;
}
const filled = () => state.fill && state.shape !== 'line';
function previewShape(a, b) {
  const g = doc.octx;
  g.clearRect(0, 0, doc.w, doc.h);
  const geo = shapeGeom(a, b);
  g.save();
  g.globalAlpha = state.opacity / 100;
  g.fillStyle = g.strokeStyle = state.tool === 'eraser' ? '#fff' : toCss(state.colour);
  g.lineWidth = state.size; g.lineCap = g.lineJoin = 'round';
  shapePath(g, geo);
  filled() ? g.fill() : g.stroke();
  g.restore();
}
function commitShape(a, b) {
  doc.octx.clearRect(0, 0, doc.w, doc.h);
  const geo = shapeGeom(a, b);
  if (filled()) {
    doc.fillPath(brush(), (g) => shapePath(g, geo), [geo.x - 2, geo.y - 2, geo.x + geo.w + 2, geo.y + geo.h + 2]);
    return;
  }
  const pts = shapePoints(geo).map((p) => ({ ...p, pressure: 1 }));
  doc.beginStroke({ ...brush(), pressureSize: false, pressureOpacity: false }, pts[0]);
  for (const p of pts.slice(1)) doc.strokeTo(p);
  doc.endStroke();
}

// ---------------------------------------------------------------- pointer input on the picture

const touches = new Map();
let active = null;       // { kind: 'stroke'|'shape'|'pick'|'pan'|'gesture', id, ... }
let penSeen = false;     // once a pencil is used, fingers navigate instead of paint

function abortActive() {
  if (!active) return;
  if (active.kind === 'stroke') doc.cancelStroke();
  if (active.kind === 'shape') doc.octx.clearRect(0, 0, doc.w, doc.h);
  active = null;
}

// Two fingers move the picture. They zoom as well only once they clearly mean to: fingers
// drift apart and together during any drag, so the change in the gap between them has to beat
// the distance they've travelled. From then until they lift, they do both.
const grip = (zoom) => ({ kind: 'gesture', zoom, f0: gestureFrame(), s0: view.s, tx0: view.tx, ty0: view.ty, trail: [] });
function meansZoom({ f0, trail }, f) {
  const now = performance.now();
  trail.push({ ...f, t: now });
  while (trail.length > 2 && now - trail[0].t > 180) trail.shift();
  const since = (a) => [Math.abs(f.d - a.d), Math.hypot(f.cx - a.cx, f.cy - a.cy)];
  const [gap, way] = since(trail[0]), [gapAll, wayAll] = since(f0);
  return (gap > 14 && gap > way * 1.2) // a pinch just now, even in the middle of a long drag
    || (gapAll > 28 && gapAll > wayAll * 1.5); // or a slow one
}
function moveGesture() {
  if (active?.kind !== 'gesture') return;
  active.raf = 0;
  if (touches.size < 2) return;
  const f = gestureFrame();
  if (!active.zoom && meansZoom(active, f)) active = grip(true); // start from here, so nothing jumps
  const { f0, s0, tx0, ty0, zoom } = active;
  const s = zoom ? clamp(s0 * (f.d / f0.d), ZOOM_MIN / DPR, ZOOM_MAX / DPR) : s0;
  const dx = (f0.cx - tx0) / s0, dy = (f0.cy - ty0) / s0;
  Object.assign(view, { s, tx: f.cx - dx * s, ty: f.cy - dy * s, fitted: false });
  applyView();
}

function gestureFrame() {
  const [p, q] = [...touches.values()];
  return { cx: (p.x + q.x) / 2, cy: (p.y + q.y) / 2, d: Math.hypot(p.x - q.x, p.y - q.y) || 1 };
}

function localXY(e) {
  const r = viewport.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

viewport.addEventListener('pointerdown', (e) => {
  $('#detail .fname:focus')?.blur(); // iPads keep the keyboard up otherwise
  if (session || working === 'open') return; // a picture is still loading
  if (e.pointerType === 'touch') {
    touches.set(e.pointerId, localXY(e));
    if (touches.size === 2) {
      if (active && active.kind !== 'gesture') abortActive();
      active = grip(false);
      return;
    }
    if (touches.size > 2 || active) return;
    if (penSeen) { active = { kind: 'pan', id: e.pointerId, start: localXY(e), tx0: view.tx, ty0: view.ty }; return; }
  }
  if (e.pointerType === 'pen') penSeen = true;
  if (active) return;
  if (e.button === 1 || (e.button === 0 && spaceDown)) {
    active = { kind: 'pan', id: e.pointerId, start: localXY(e), tx0: view.tx, ty0: view.ty };
    viewport.setPointerCapture(e.pointerId);
    return;
  }
  if (e.button > 0) return;
  viewport.setPointerCapture(e.pointerId);
  const p = toDoc(e);
  if (palette.open) {
    // with the palette up, touching the picture picks its colour (as on the Paintbox)
    active = { kind: 'pick', id: e.pointerId };
    setColour(doc.pick(p.x, p.y, 1));
    return;
  }
  if (state.shape === 'freehand') {
    doc.beginStroke(brush(), p);
    active = { kind: 'stroke', id: e.pointerId };
  } else {
    active = { kind: 'shape', id: e.pointerId, a: p };
    previewShape(p, p);
  }
});

viewport.addEventListener('pointermove', (e) => {
  moveRing(e);
  if (e.pointerType === 'touch' && touches.has(e.pointerId)) touches.set(e.pointerId, localXY(e));
  if (!active) return;
  if (active.kind === 'gesture') {
    // once a frame, when both fingers have reported: one at a time, a drag looks like a pinch
    active.raf ||= requestAnimationFrame(moveGesture);
    return;
  }
  if (e.pointerId !== active.id) return;
  if (active.kind === 'pan') {
    const p = localXY(e);
    Object.assign(view, { tx: active.tx0 + p.x - active.start.x, ty: active.ty0 + p.y - active.start.y, fitted: false });
    applyView();
  } else if (active.kind === 'stroke') {
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    for (const ev of evs.length ? evs : [e]) doc.strokeTo(toDoc(ev));
  } else if (active.kind === 'shape') {
    active.b = toDoc(e);
    previewShape(active.a, active.b);
  } else if (active.kind === 'pick') {
    const p = toDoc(e);
    setColour(doc.pick(p.x, p.y, 1));
  }
});

function pointerEnd(e) {
  touches.delete(e.pointerId);
  if (!active) return;
  if (active.kind === 'gesture') { if (touches.size === 0) active = null; return; }
  if (e.pointerId !== active.id) return;
  if (e.type === 'pointercancel') { abortActive(); return; }
  if (active.kind === 'stroke') doc.endStroke();
  else if (active.kind === 'shape') commitShape(active.a, active.b || active.a);
  else if (active.kind === 'pick') commitColour();
  active = null;
}
viewport.addEventListener('pointerup', pointerEnd);
viewport.addEventListener('pointercancel', pointerEnd);
viewport.addEventListener('pointerleave', () => ring.classList.remove('show'));

viewport.addEventListener('wheel', (e) => {
  e.preventDefault();
  const p = localXY(e);
  if (e.ctrlKey || e.metaKey) zoomAbout(view.s * Math.exp(-e.deltaY * 0.01), p.x, p.y);
  else if (e.altKey) zoomAbout(view.s * Math.exp(-e.deltaY * 0.002), p.x, p.y);
  else { Object.assign(view, { tx: view.tx - e.deltaX, ty: view.ty - e.deltaY, fitted: false }); applyView(); }
}, { passive: false });

function moveRing(e) {
  if (e.pointerType === 'touch') { ring.classList.remove('show'); return; }
  const r = viewport.getBoundingClientRect();
  const picking = palette.open;
  const d = picking ? 18 : Math.max(4, state.size * view.s);
  ring.style.transform = `translate(${e.clientX - r.left - d / 2}px,${e.clientY - r.top - d / 2}px)`;
  ring.style.width = ring.style.height = d + 'px';
  ring.classList.toggle('pick', picking);
  ring.classList.add('show');
}

// ---------------------------------------------------------------- the menu panel

const CATS = [['picture', 'Picture'], ['paint', 'Paint'], ['shapes', 'Shapes'], ['colour', 'Colour']];
const TOOLS = ['paint', 'airbrush', 'chalk', 'pencil', 'wash', 'smudge', 'restore', 'eraser'];

// Green value fields: drag sideways to scrub, tap the ends to step.
const pct = (v) => Math.round(v) + '%';
// a colour-system component field
const comp = (key, label, max, fmt, rate = 0.4) => ({
  [key]: { label, min: 0, max, fmt, step: rate < 0.01 ? 0.005 : 1, get: () => state.cv[key] ?? 0, set: (v) => setComponent(key, v), scrub: (v, dx) => v + dx * rate },
});
const VALS = {
  zoom: {
    min: ZOOM_MIN, max: ZOOM_MAX, get: () => view.s * DPR, set: (v) => zoomTo(v / DPR),
    fmt: (v) => Math.round(v * 100) + '%',
    // the fill keeps up with the finger, and settles on 100% as it passes the middle
    scrub: (v, dx, width) => {
      const p = clamp(zoomToPos(v) + dx / width, 0, 1);
      return Math.abs(p - 0.5) * width < 2 ? 1 : posToZoom(p);
    },
    fill: zoomToPos,
    notch: 0.5, // 100%
    nudge: (dir) => zoomStep(dir),
    reset: () => fit(),
  },
  revision: {
    label: 'Revision', min: 1, get max() { return file?.count || 1; },
    get: () => session?.want ?? doc.meta.rev,
    set: (v) => goTo(Math.round(v)),
    done: () => endScrub(),
    fmt: (v) => (file ? `${v} of ${file.count}` : 'none saved'),
    // a full sweep of the slider covers every revision, however many there are
    scrub: (v, dx) => v + dx * Math.max(1 / 24, (file.count - 1) / 180),
    fill: (v) => (!file ? 0 : file.count > 1 ? (v - 1) / (file.count - 1) : 1),
  },
  size: { label: 'size', min: 1, max: 500, get: () => state.size, set: (v) => set({ size: v }), fmt: (v) => Math.round(v), scrub: (v, dx) => v * Math.pow(1.012, dx), fill: (v) => Math.log(v) / Math.log(500) },
  opacity: { label: 'opacity', min: 1, max: 100, get: () => state.opacity, set: (v) => set({ opacity: v }), fmt: (v) => Math.round(v) + '%', scrub: (v, dx) => v + dx * 0.4 },
  softness: { label: 'softness', min: 0, max: 100, get: () => state.softness, set: (v) => set({ softness: v }), fmt: (v) => Math.round(v) + '%', scrub: (v, dx) => v + dx * 0.4 },
  ...comp('hue', 'hue', 360, (v) => Math.round(v) + '°', 0.8),
  ...comp('sat', 'saturation', 100, pct),
  ...comp('bri', 'brightness', 100, pct),
  ...comp('white', 'whiteness', 100, pct),
  ...comp('black', 'blackness', 100, pct),
  ...comp('cyan', 'cyan', 100, pct),
  ...comp('magenta', 'magenta', 100, pct),
  ...comp('yellow', 'yellow', 100, pct),
  ...comp('key', 'black (K)', 100, pct),
  ...comp('light', 'lightness', 100, pct),
  ...comp('chroma', 'chroma', 0.37, (v) => v.toFixed(3), 0.001),
  ...comp('okhue', 'hue', 360, (v) => Math.round(v) + '°', 0.8),
  red: { label: 'red', min: 0, max: 255, get: () => state.colour.r, set: (v) => setColour({ ...state.colour, r: Math.round(v) }), fmt: Math.round, scrub: (v, dx) => v + dx * 0.8 },
  green: { label: 'green', min: 0, max: 255, get: () => state.colour.g, set: (v) => setColour({ ...state.colour, g: Math.round(v) }), fmt: Math.round, scrub: (v, dx) => v + dx * 0.8 },
  blue: { label: 'blue', min: 0, max: 255, get: () => state.colour.b, set: (v) => setColour({ ...state.colour, b: Math.round(v) }), fmt: Math.round, scrub: (v, dx) => v + dx * 0.8 },
};

const cmd = (label, attrs = '', cls = '') => `<button type="button" class="cell ${cls}" ${attrs}>${label}</button>`;
const val = (key, cls = 'span2') => `<div class="cell val ${cls}" data-val="${key}"><span class="step">‹</span><span class="lab">${VALS[key].label}</span><span class="num"></span><span class="step">›</span></div>`;
const blank = (cls = '') => `<div class="cell blank ${cls}"></div>`;

const COMMANDS = {
  paint: () =>
    TOOLS.map((t) => cmd(TOOL_ICONS[t] + t, `data-tool="${t}"`)).join('') +
    val('size') + val('opacity') +
    val('softness') + cmd('pen › size', 'data-toggle="pressureSize"') + cmd('pen › opac', 'data-toggle="pressureOpacity"'),
  shapes: () =>
    cmd(SHAPE_ICONS.freehand + 'freehand', 'data-shape="freehand"') + cmd(SHAPE_ICONS.line + 'lines', 'data-shape="line"') + cmd(SHAPE_ICONS.rect + 'rectangles', 'data-shape="rect"') + cmd(SHAPE_ICONS.ellipse + 'ellipses', 'data-shape="ellipse"') +
    cmd('outline', 'data-fill="0"') + cmd('filled', 'data-fill="1"') + cmd('square / 45°', 'data-toggle="square"') + cmd('from centre', 'data-toggle="centre"') +
    val('size') + val('opacity') +
    cmd('', 'data-goto="paint" data-brushname', 'special span2') + blank('span2'),
  colour: () => {
    const keys = SYSTEMS[state.system].keys, left = (i) => (keys[i] ? val(keys[i]) : blank('span2'));
    return left(0) + val('red') + left(1) + val('green') + left(2) + val('blue') +
      left(3) + cmd('', 'data-act="hex"', 'hex') + cmd('', 'data-act="mixmode"', 'mixmode');
  },
  picture: () =>
    cmd('new', 'data-act="new"') + cmd('import', 'data-act="import"') +
    cmd('open', 'data-act="open"') + cmd('export', 'data-act="export"') +
    cmd('save', 'data-act="save"') + cmd('pictures', 'data-act="pictures"') +
    val('revision'),
};

// An extra column between the tabs and the commands, for tabs that need one.
const SUB = {
  colour: () =>
    cmd('<span class="lab">system</span><b data-sysname></b>', 'data-act="system"', 'special sys') +
    cmd('palette', 'data-act="palette"', 'special') + blank() + blank(),
};

const DETAIL = {
  paint: () => `<div class="preview"><canvas></canvas><span class="caption"></span></div>`,
  shapes: () => `<div class="preview"><canvas></canvas><span class="caption"></span></div>`,
  colour: () => `<div class="chips">
      <button type="button" class="chip-step" data-act="back"><span>‹ prev</span></button>
      <div class="chip-cur"><span class="hexv"></span><span class="pos"></span></div>
      <button type="button" class="chip-step" data-act="fwd"><span>next ›</span></button></div>`,
  picture: () => {
    const rows = (o) => Object.entries(o).map(([k, l]) => `<dt>${l}</dt><dd data-info="${k}"></dd>`).join('');
    const pane = !inPictures() || chosen, files = inPictures();
    return (listing ? '<div class="files scrolls"></div>' : '') + (pane ? `
      <div class="thumb"><canvas></canvas></div>
      <div class="side">
        <input class="fname" type="text" aria-label="Name" maxlength="80" autocomplete="off" autocapitalize="sentences" spellcheck="false" enterkeyhint="done">
        <dl class="info">${rows(files ? { fdim: 'Dimension', revs: 'Revisions', saved: 'Last saved' } : { dim: 'Dimension', zoom: 'Zoom', undo: 'Undo levels' })}</dl>
        ${files ? `<div class="does">${cmd('duplicate', 'data-act="duplicate"')}${cmd('delete', 'data-act="delete"')}</div>` : ''}
      </div>` : '');
  },
};

function renderPanel() {
  $('#detail .fname:focus')?.blur(); // finish renaming before the field goes
  $$('#cats [data-cat]').forEach((b) => b.classList.toggle('on', b.dataset.cat === state.category));
  const sub = SUB[state.category];
  $('#sub').innerHTML = sub ? sub() : '';
  $('#sub').hidden = !sub;
  $('#cmds').innerHTML = COMMANDS[state.category]();
  $('#detail').innerHTML = DETAIL[state.category]();
  document.body.dataset.tab = state.category;
  preview = null;
  refresh();
  if (listing && state.category === 'picture') renderFiles();
  mid.edges();
}

// The pane's thumbnail: the artboard as it is now, or the picked file's latest revision.
async function drawThumb() {
  const c = $('#detail .thumb canvas');
  if (!c) return;
  const f = inPictures() ? chosen : null, src = f || doc;
  const maxH = $('#detail').clientHeight - 12, maxW = 180;
  const k = Math.min(maxH / src.h, maxW / src.w), w = Math.round(src.w * k), h = Math.round(src.h * k);
  const key = f ? `${f.id}/${f.count}/${w}` : '';
  if (f && c.dataset.key === key) return; // a saved revision never changes
  c.dataset.key = key;
  // size it before the picture loads, so nothing beside it jumps
  c.width = w * DPR; c.height = h * DPR; c.style.width = w + 'px'; c.style.height = h + 'px';
  mid.edges(); // the pane's width has changed, so how much is hidden may have too
  const img = f ? await revisionImage(f.count, f.id).catch(() => null) : doc.base;
  if (c.dataset.key !== key) return;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = 'high';
  if (img) g.drawImage(img, 0, 0, c.width, c.height);
}

let preview = null, previewQueued = false;
function drawPreview() {
  previewQueued = false;
  drawThumb();
  const box = $('#detail .preview');
  if (!box) return;
  const res = state.tool === 'smudge' ? DPR / 2 : DPR; // smudge is slow to draw, and soft anyway
  const r = box.getBoundingClientRect(), w = Math.round(r.width * res), h = Math.round(r.height * res);
  if (!preview || preview.w !== w || preview.h !== h) {
    box.querySelectorAll('canvas').forEach((c) => c.remove());
    preview = new Surface(box, w, h, { history: false });
  }
  const g = preview.bctx, grad = g.createLinearGradient(0, 0, w, 0);
  // bare paper on the left, grey paint building up to the right
  grad.addColorStop(0, 'rgba(140,140,140,0)'); grad.addColorStop(1, 'rgba(140,140,140,1)');
  preview.wipe();
  g.fillStyle = grad; g.fillRect(0, 0, w, h);
  g.fillStyle = '#1a1a1a';
  for (let i = 1; i < 4; i++) g.fillRect(Math.round((w * i) / 4), 0, Math.max(2, res * 2), h);
  const b = brush(), m = 18 * res;
  b.size = Math.min(b.size * DPR * view.s * (res / DPR), h * 0.6);
  const N = 90, pts = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    pts.push({ x: m + t * (w - 2 * m), y: h / 2 + Math.sin(t * Math.PI * 2.2) * (h / 2 - m), pressure: Math.sin(t * Math.PI) * 0.95 + 0.05 });
  }
  if (state.category === 'shapes' && state.shape !== 'freehand') {
    pts.length = 0;
    const W = w - 2 * m, H = h - 2 * m;
    if (state.shape === 'line') pts.push({ x: m, y: h - m }, { x: w - m, y: m });
    else if (state.shape === 'rect') pts.push({ x: m, y: m }, { x: m + W, y: m }, { x: m + W, y: m + H }, { x: m, y: m + H }, { x: m, y: m });
    else for (let i = 0; i <= 64; i++) { const t = (i / 64) * Math.PI * 2; pts.push({ x: w / 2 + Math.cos(t) * W / 2, y: h / 2 + Math.sin(t) * H / 2 }); }
    pts.forEach((p) => (p.pressure = 1));
    b.pressureSize = b.pressureOpacity = false;
    if (filled()) {
      preview.fillPath(b, (c) => {
        c.beginPath();
        if (state.shape === 'rect') c.rect(m, m, W, H); else c.ellipse(w / 2, h / 2, W / 2, H / 2, 0, 0, Math.PI * 2);
      }, [m, m, m + W, m + H]);
      return;
    }
  }
  preview.beginStroke(b, pts[0]);
  for (const p of pts.slice(1)) preview.strokeTo(p);
  preview.endStroke();
}
// Redraw at the next frame. If it was slow last time, leave a gap first, so that it keeps out of
// the way of whatever is being dragged; it still catches up with the latest settings.
let previewCost = 0;
function queuePreview() {
  if (previewQueued) return;
  previewQueued = true;
  const draw = () => requestAnimationFrame(() => { const t = performance.now(); drawPreview(); previewCost = performance.now() - t; });
  if (previewCost > 6) setTimeout(draw, Math.min(250, previewCost * 5)); else draw();
}

function showVal(el) {
  const v = VALS[el.dataset.val], x = v.get();
  $('.num', el).textContent = v.fmt(x);
  // a notch lights up over the last few pixels before the value reaches it
  if (v.notch) el.style.setProperty('--near', Math.max(0, 1 - (Math.abs(v.fill(x) - v.notch) * el.offsetWidth) / 14).toFixed(3));
  el.style.setProperty('--p', (clamp(v.fill ? v.fill(x) : (x - v.min) / (v.max - v.min), 0, 1) * 100).toFixed(1) + '%');
}

function refreshInfo() {
  const set = (k, v) => { const el = $(`[data-info="${k}"]`); if (el) el.textContent = v; };
  set('dim', `${doc.w} × ${doc.h} px`);
  set('zoom', `${Math.round(view.s * DPR * 100)}%`);
  set('undo', doc.undoStack.length);
  showVal($('#persist [data-val="zoom"]'));
  if (inPictures() && chosen) {
    set('fdim', `${chosen.w} × ${chosen.h} px`);
    set('revs', chosen.count);
    set('saved', new Date(chosen.modified).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }));
  }
  const nm = $('#detail .fname');
  if (nm && nm !== document.activeElement) nm.value = inPictures() && chosen ? chosen.name : docName();
  $('#docname').textContent = docName();
  $('#docinfo').textContent = `${doc.w} × ${doc.h} · ${Math.round(view.s * DPR * 100)}%`;
}

// What each tab currently has selected, shown on the tab itself.
function refreshTabs() {
  const now = {
    paint: [state.tool, TOOL_ICONS[state.tool]],
    shapes: [state.shape + (filled() ? ' filled' : ''), SHAPE_ICONS[state.shape]],
    colour: [toHex(state.colour), ''],
  };
  for (const [cat, [name, icon]] of Object.entries(now)) {
    const el = $(`#cats [data-cat="${cat}"] .now`);
    if (el.dataset.name === name) continue;
    el.dataset.name = name;
    el.innerHTML = icon;
    el.classList.toggle('filled', cat === 'shapes' && filled());
    if (cat === 'colour') el.style.background = name;
    el.parentElement.setAttribute('aria-label', `${el.nextElementSibling.textContent}, ${name} selected`);
  }
}

function refresh() {
  refreshTabs();
  $$('#panel [data-val]').forEach(showVal);
  const rv = $('#panel [data-val="revision"]');
  if (rv) rv.classList.toggle('disabled', !file);
  $$('#panel [data-act="save"]').forEach((b) => b.classList.toggle('disabled', !canSave()));
  $$('#panel [data-act="open"]').forEach((b) => b.classList.toggle('on', listing === 'open'));
  $$('#panel [data-act="pictures"]').forEach((b) => b.classList.toggle('on', listing === 'pictures'));
  $$('#panel [data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === state.tool));
  $$('#panel [data-shape]').forEach((b) => b.classList.toggle('on', b.dataset.shape === state.shape));
  $$('#panel [data-fill]').forEach((b) => {
    b.classList.toggle('on', (b.dataset.fill === '1') === state.fill);
    b.classList.toggle('disabled', state.shape === 'line' || state.shape === 'freehand');
  });
  $$('#panel [data-toggle]').forEach((b) => b.classList.toggle('on', !!state[b.dataset.toggle]));
  $$('#panel [data-act="palette"]').forEach((b) => b.classList.toggle('on', palette.open));
  const bn = $('#panel [data-brushname]');
  if (bn) bn.textContent = `brush: ${state.tool} ›`;
  const hex = $('#panel [data-act="hex"]');
  if (hex) hex.textContent = toHex(state.colour);
  const mm = $('#panel [data-act="mixmode"]');
  if (mm) mm.textContent = state.mixMode === 'pigment' ? 'pigment mix' : 'digital mix';
  const sn = $('#panel [data-sysname]');
  if (sn) sn.textContent = SYSTEMS[state.system].label;
  const cc = $('#detail .chip-cur');
  if (cc) {
    cc.style.background = toCss(state.colour);
    cc.classList.toggle('light', isLight(state.colour));
    $('.hexv', cc).textContent = toHex(state.colour);
    $('.pos', cc).textContent = `${state.si + 1} / ${state.stack.length}`;
    for (const [act, d] of [['back', -1], ['fwd', 1]]) {
      const b = $(`#detail [data-act="${act}"]`), c = state.stack[state.si + d];
      b.classList.toggle('none', !c);
      b.classList.toggle('light', !!c && isLight(c));
      b.style.background = c ? toCss(c) : '';
    }
  }
  const cap = $('#detail .preview .caption');
  if (cap) cap.textContent = (state.category === 'shapes' && state.shape !== 'freehand'
    ? `${state.shape} · ${!filled() ? state.tool : state.tool === 'eraser' ? 'cleared' : 'filled'}` : `${state.tool} · ${Math.round(state.size)}`) +
    (state.mixMode === 'pigment' && !['wash', 'restore', 'eraser'].includes(state.tool) ? ' · pigment' : '');
  $('#undo').classList.toggle('disabled', !doc.undoStack.length);
  $('#redo').classList.toggle('disabled', !doc.redoStack.length);
  $('#swatch').style.background = toCss(state.colour);
  $('#swatch').classList.toggle('light', isLight(state.colour));
  document.body.classList.toggle('menu-bottom', state.menuAt === 'bottom');
  palette?.refresh();
  refreshInfo();
  queuePreview();
}

// Between the two fixed columns the menu pans sideways when it doesn't fit.
let dropScrub = null; // calls off the value drag in progress, putting the value back
const mid = pannable($('#mid'), {
  cancel: () => dropScrub?.(),
  skipWheel: (e) => Math.abs(e.deltaY) > Math.abs(e.deltaX) && (e.target.closest('.files')?.scrollHeight ?? 0) > (e.target.closest('.files')?.clientHeight ?? 0),
});

// value scrubbing
$('#panel').addEventListener('pointerdown', (e) => {
  const el = e.target.closest('[data-val]');
  if (!el) return;
  e.preventDefault();
  el.setPointerCapture(e.pointerId);
  const v = VALS[el.dataset.val], x0 = e.clientX, v0 = v.get();
  let moved = false;
  el.classList.add('scrub');
  const move = (ev) => {
    const dx = ev.clientX - x0;
    if (Math.abs(dx) > 4) moved = true;
    if (moved) v.set(clamp(v.scrub(v0, dx, el.offsetWidth), v.min, v.max));
  };
  const stop = () => {
    dropScrub = null;
    if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', up);
    el.classList.remove('scrub');
  };
  dropScrub = () => {
    stop();
    if (moved) v.set(v0);
    v.done?.();
  };
  const up = (ev) => {
    stop();
    if (!moved) {
      const r = el.getBoundingClientRect(), third = (ev.clientX - r.left) / r.width;
      const step = el.dataset.val === 'size' ? Math.max(1, Math.round(v0 * 0.1)) : v.step || 1;
      if (v.reset && third >= 0.3 && third <= 0.7) {
        // double-click the number itself, so quick taps on − and + just keep stepping
        if (performance.now() - (el.tapped || -1e4) < 400) { v.reset(); el.tapped = 0; } else el.tapped = performance.now();
      } else if (v.nudge) v.nudge(third < 0.5 ? -1 : 1);
      else if (third < 0.3) v.set(clamp(v0 - step, v.min, v.max));
      else if (third > 0.7) v.set(clamp(v0 + step, v.min, v.max));
    }
    v.done?.();
    commitColour();
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
});

$('#panel').addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t || t.classList.contains('disabled')) return;
  const d = t.dataset;
  if (d.file) { inPictures() ? pickFile(d.file) : openFile(d.file); return; }
  if (d.cat) { state.category = d.cat; save(); $('#mid').scrollLeft = 0; renderPanel(); return; }
  if (d.tool) { set({ tool: d.tool }); return; }
  if (d.shape) { set({ shape: d.shape }); return; }
  if (d.fill) { set({ fill: d.fill === '1' }); return; }
  if (d.toggle) { set({ [d.toggle]: !state[d.toggle] }); return; }
  if (d.goto) { state.category = d.goto; save(); $('#mid').scrollLeft = 0; renderPanel(); return; }
  if (d.act) act(d.act);
});

// the name field: Enter or tapping away renames, Escape doesn't
$('#panel').addEventListener('focusin', (e) => {
  const f = e.target;
  if (!f.matches('.fname')) return;
  const id = inPictures() && chosen ? chosen.id : file?.id, was = f.value;
  f.select();
  const key = (ev) => {
    if (ev.key === 'Escape') f.value = was;
    if (ev.key === 'Escape' || ev.key === 'Enter') f.blur();
  };
  f.addEventListener('keydown', key);
  f.addEventListener('blur', () => {
    f.removeEventListener('keydown', key);
    scrollTo(0, 0); // the iPad keyboard may have shifted the page
    if (f.value !== was) rename(id, f.value);
  }, { once: true });
});

const IMPORT_AREA = 12.6e6, IMPORT_SIDE = 8192; // takes a 12-megapixel photo whole
const fileInput = $('#file');
fileInput.addEventListener('change', async () => {
  const f = fileInput.files[0];
  fileInput.value = '';
  if (!f) return;
  let img;
  try { img = await createImageBitmap(f); } catch { flash("That image couldn't be read"); return; }
  if (!(await settle())) return;
  // the page is the image's own size, unless that's more than an iPad can paint on
  const k = Math.min(1, Math.sqrt(IMPORT_AREA / (img.width * img.height)), IMPORT_SIDE / Math.max(img.width, img.height));
  newPicture(f.name.replace(/\.[^.]+$/, ''), [img.width, img.height].map((n) => Math.max(1, Math.round(n * k))));
  if (view.s * DPR > 1) { zoomTo(1 / DPR); view.fitted = true; } // a small one is shown at its real size
  doc.bctx.imageSmoothingQuality = 'high';
  doc.bctx.drawImage(img, 0, 0, doc.w, doc.h);
  img.close();
  doc.store = doc.copy(); // the restore brush goes back to the image as it came in
  doc.meta = { rev: 0, dirty: true };
  draftSoon(); refresh();
  if (k < 1) flash(`Scaled to ${doc.w} × ${doc.h}. The original is too big to paint on.`);
});

// Export the picture as a PNG. On an iPad this is the share sheet (Save Image, Save to Files…),
// on a computer a download. Inside claude.ai, where pages can't download by themselves, the
// viewer's own save is used if there is one; failing everything, show the picture to save by hand.
const downloads = window.top === window ? null : Promise.resolve(window.claude?.use?.('downloads')).catch(() => null);
async function exportPicture() {
  const blob = await encodePNG(doc.flatten());
  const name = `${docName().replace(/[\\/:]/g, '-')}.png`;
  const url = URL.createObjectURL(blob);
  if (window.top === window) {
    const file = new File([blob], name, { type: 'image/png' });
    if (navigator.canShare?.({ files: [file] }) && matchMedia('(pointer: coarse)').matches) {
      URL.revokeObjectURL(url);
      try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; /* cancelled */ }
    } else {
      const a = document.createElement('a');
      a.href = url; a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000); // long enough for any download to start
      return;
    }
  }
  const host = await Promise.race([downloads, new Promise((r) => setTimeout(r, 1500, null))]);
  if (host) {
    URL.revokeObjectURL(url);
    try { await host.save({ filename: name, data: blob }); return; }
    catch (e) { if (e.code === 'declined' || e.code === 'rate_limited') return; /* they said no, or are still being asked */ }
  }
  const sheet = $('#savesheet');
  $('img', sheet).src = URL.createObjectURL(blob);
  sheet.classList.add('show');
}
$('#savesheet').addEventListener('click', (e) => {
  if (e.target.closest('img')) return;
  e.currentTarget.classList.remove('show');
  URL.revokeObjectURL($('#savesheet img').src);
});

function editHex(btn) {
  const input = document.createElement('input');
  input.className = 'cell hex hexin';
  input.value = toHex(state.colour);
  input.setAttribute('autocapitalize', 'characters');
  input.spellcheck = false;
  btn.replaceWith(input);
  input.focus(); input.select();
  let done = false;
  const finish = (apply) => {
    if (done) return; done = true;
    const c = apply && fromHex(input.value);
    if (c) setColour(c, true);
    renderPanel();
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); });
  input.addEventListener('blur', () => finish(true));
}

function act(a) {
  switch (a) {
    case 'undo': undo(); break;
    case 'redo': redo(); break;
    case 'palette': palette.toggle(); break;
    case 'back': stepColour(-1); break;
    case 'fwd': stepColour(1); break;
    case 'about': showAbout(); break;
    case 'system': {
      state.system = SYSTEM_ORDER[(SYSTEM_ORDER.indexOf(state.system) + 1) % SYSTEM_ORDER.length];
      syncComponents(); save(); renderPanel();
      break;
    }
    case 'mixmode': set({ mixMode: state.mixMode === 'pigment' ? 'digital' : 'pigment' }); break;
    case 'hex': editHex($('#panel [data-act="hex"]')); break;
    case 'new': settle().then((ok) => ok && newPicture()); break;
    case 'open': showList('open'); break;
    case 'pictures': showList('pictures'); break;
    case 'duplicate': duplicateChosen(); break;
    case 'delete': deleteChosen(); break;
    case 'save': saveRevision(); break;
    case 'import': fileInput.click(); break;
    case 'export': exportPicture(); break;
    case 'flip': set({ menuAt: state.menuAt === 'top' ? 'bottom' : 'top' }); requestAnimationFrame(() => { if (view.fitted) fit(); palette.ensureMix(); }); break;
  }
}

// In-page confirmation (the browser's confirm() is blocked in sandboxed viewers).
// Resolves to true / false, or 'alt' for the optional third button. With `input`, a text
// field is shown and OK resolves to what was typed.
function confirmModal({ title, body, ok = 'OK', cancel = 'Cancel', alt = '', input = null }) {
  const m = $('#modal');
  $('h2', m).textContent = title;
  $('p', m).textContent = body;
  $('[data-m="ok"]', m).textContent = ok;
  $('[data-m="cancel"]', m).textContent = cancel;
  const altBtn = $('[data-m="alt"]', m), field = $('input', m);
  altBtn.textContent = alt; altBtn.hidden = !alt;
  field.hidden = input === null; field.value = input ?? '';
  m.classList.add('show');
  if (input === null) $('[data-m="cancel"]', m).focus(); else { field.focus(); field.select(); }
  return new Promise((resolve) => {
    const done = (v) => {
      m.classList.remove('show');
      m.removeEventListener('click', onClick);
      removeEventListener('keydown', onKey, true);
      resolve(v === true && input !== null ? field.value.trim() || input : v);
    };
    const onClick = (e) => {
      const b = e.target.closest('[data-m]');
      if (b) done(b.dataset.m === 'alt' ? 'alt' : b.dataset.m === 'ok');
      else if (e.target === m) done(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); { const on = document.activeElement; done(on?.dataset.m === 'alt' ? 'alt' : on === field || on?.dataset.m === 'ok'); } }
      else e.stopPropagation();
    };
    m.addEventListener('click', onClick);
    addEventListener('keydown', onKey, true);
  });
}

// ----- about -----
const VERSION = '0.1';
const ABOUT = {
  'With your fingers': [
    ['Two fingers', 'move the picture; pinch to zoom'],
    ['Two fingers on the menu or mixing area', 'slide it sideways'],
    ['Drag a green field', 'change its value; tap its ends to step'],
    ['Double-tap the zoom number', 'fit the picture to the window'],
    ['Tap the mixing area', 'take that colour; drag to paint and mix'],
    ['Touch the picture with the palette open', 'take a colour from it'],
    ['Hold a swatch', 'store the current colour there'],
    ['After using a Pencil', 'one finger moves the picture'],
  ],
  'With a keyboard': [
    ['1 – 8', 'tools'], ['[ ]', 'brush size'], ['P', 'palette'], ['X, ⇧X', 'previous, next colour'],
    ['+ − 0', 'zoom in, out, fit'], ['Space-drag', 'move the picture'],
    ['⇧ or ⌥ with a shape', 'square or 45°; from the centre'], ['⌘Z, ⇧⌘Z', 'undo, redo'], ['⌘S', 'save a revision'],
  ],
};
function showAbout() {
  const d = $('#about');
  $('.version', d).textContent = `Version ${VERSION}`;
  $('.how', d).innerHTML = Object.entries(ABOUT).map(([title, rows]) =>
    `<section><h3>${title}</h3><dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl></section>`).join('');
  d.showModal();
  $('.how', d).scrollTop = 0;
}
$('#about').addEventListener('click', (e) => {
  if (e.target === e.currentTarget || e.target.closest('[data-close]')) e.currentTarget.close();
});

function flash(msg) {
  const f = $('#flash');
  f.textContent = msg; f.classList.add('show');
  clearTimeout(flash.t); flash.t = setTimeout(() => f.classList.remove('show'), 1100 + msg.length * 30);
}

// ---------------------------------------------------------------- keyboard

addEventListener('keydown', (e) => {
  shiftDown = e.shiftKey; altDown = e.altKey;
  if ($('#about').open) return; // it handles Escape itself
  if (e.target.closest?.('input,textarea')) return;
  const k = e.key.toLowerCase();
  if ((e.metaKey || e.ctrlKey) && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if ((e.metaKey || e.ctrlKey) && k === 's') { e.preventDefault(); saveRevision(); return; }
  if (e.metaKey || e.ctrlKey) return;
  if (k === ' ') { spaceDown = true; e.preventDefault(); }
  else if (k === 'p' || k === 'tab') { e.preventDefault(); palette.toggle(); }
  else if (k === '[') set({ size: Math.max(1, state.size / 1.25) });
  else if (k === ']') set({ size: Math.min(500, state.size * 1.25) });
  else if (k === '0') fit();
  else if (k === '=' || k === '+') zoomStep(1);
  else if (k === '-') zoomStep(-1);
  else if (k === 'x') stepColour(e.shiftKey ? 1 : -1);
  else if (k >= '1' && k <= '8') set({ tool: TOOLS[+k - 1] });
});
addEventListener('keyup', (e) => { shiftDown = e.shiftKey; altDown = e.altKey; if (e.key === ' ') spaceDown = false; });

// ---------------------------------------------------------------- go

const palette = new Palette($('#palette'), {
  state, set, save, brush, setColour, stepColour, confirm: confirmModal,
  refresh: () => refresh(),
});
$('#cats').innerHTML = BADGE + CATS.map(([k, l]) => `<button type="button" data-cat="${k}">${k === 'picture' ? '' : `<span class="now ${k}"></span>`}<span class="name">${l}</span></button>`).join('');
document.addEventListener('contextmenu', (e) => { if (e.target.closest('#viewport,#palette') && !e.target.closest('#savesheet')) e.preventDefault(); });
for (const t of ['pointerdown', 'pointermove', 'pointerup', 'wheel']) $('#savesheet').addEventListener(t, (e) => e.stopPropagation());
// iOS: stop double-tap zoom and rubber-banding on the chrome
document.addEventListener('dblclick', (e) => e.preventDefault());
document.addEventListener('touchmove', (e) => { if (!e.target.closest('.scrolls')) e.preventDefault(); }, { passive: false });

renderPanel();
fit();
if (state.fileId) openFile(state.fileId); else recoverNew(); // carry on where we left off
addEventListener('resize', () => { clearStatusBar(); if (view.fitted) fit(); if (palette.open) palette.ensureMix(); queuePreview(); });

window.quantelish = { state, doc, view, palette, get file() { return file; }, get busy() { return !!(working || session); } }; // for poking at from the console
