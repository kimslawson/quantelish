import { Surface, BLENDS } from './brush.js';
import { AREAS, band, along, place, paintArea, paintChart, inChart, chartSpot } from './picker.js';
import { coloursIn, slotsFor, slotNear, SLOTS } from './used.js';
import { CUBES, VIZ, atSpot, paintCube } from './cube.js';
import { Drift } from './drift.js';
import { calc } from './calc.js';
import { pannable } from './pan.js';
import { listFiles, getFile, getRevision, addRevision, renameFile, removeFile, duplicateFile, loadDraft, dropDraft, saveWork, loadUndoList, loadUndoSteps, loadWell, saveWell, encodePNG, lasting } from './files.js';
import { TOOL_ICONS, SHAPE_ICONS, BADGE } from './icons.js';
import { Palette, defaultSwatches } from './palette.js';
import {
  clamp, rgbToHsv, hsvToRgb, rgbToHwb, hwbToRgb, rgbToCmyk, cmykToRgb, rgbToOklch, oklchToRgb, oklchMost,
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
  sliders: 'sliders',        // how the Colour tab shows them: sliders | coloured | space | image | random
  viz: 'chart',              // how space shows RGB and CMYK: chart, or one of CUBES
  mixMode: 'digital',        // digital | pigment
  menuAt: 'top',
  layersOn: false,           // the Picture tab shows the layers in place of the picture's details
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
if (state.tool === 'wash') state.tool = 'tint'; // its old name
if (!VIZ.includes(state.viz)) state.viz = 'chart';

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

function setComponent(key, v) { setComponents({ [key]: v }); }
function setComponents(some) {
  state.cv = { ...state.cv, ...some };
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
const doc = new Surface(stage, ...pageSize());
const sizeStage = () => { stage.style.width = doc.w + 'px'; stage.style.height = doc.h + 'px'; };
sizeStage();
doc.onchange = () => { draftSoon(); refresh(); if (usage.on) countSoon(); };

// Zoom, where 1 is 100%: one picture pixel to one screen pixel. At 0% there'd be nothing to
// see or to zoom back into, so it stops just short.
const ZOOM_MIN = 0.01, ZOOM_MAX = 10;
// The slider runs from 0% to 1000% with 100% exactly in the middle: evenly up to 100%, then
// by equal ratios, so each step looks the same size.
const zoomToPos = (z) => (z <= 1 ? z / 2 : 0.5 + Math.log(z) / Math.log(ZOOM_MAX) / 2);
const posToZoom = (p) => (p <= 0.5 ? p * 2 : ZOOM_MAX ** ((p - 0.5) * 2));

const view = { s: 1 / DPR, tx: 0, ty: 0, fitted: true };
let previewedAt = 0;
function applyView() {
  if (view.s !== previewedAt) { previewedAt = view.s; queuePreview(); } // the preview shows the brush at the size it has on screen
  stage.style.transform = `translate(${view.tx}px,${view.ty}px) scale(${view.s})`;
  if (resizing) updateHandles();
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

// A picture as it's stored, { layers: [{ id, name, visible, opacity, blob }], active }, made
// ready to show: each layer's `image` decoded.
async function decode(pic) { return { ...pic, layers: await Promise.all(pic.layers.map(async (l) => ({ ...l, image: await createImageBitmap(l.blob) }))) }; }
const shut = (pic) => pic.layers.forEach((l) => l.image.close());
// and the picture on the artboard, ready to store: each layer's `blob` encoded, as it is right now
function picture() {
  const { layers, active } = doc.describe(), blobs = doc.layers.map((l) => encodePNG(l.canvas));
  return Promise.all(blobs).then((b) => ({ active, layers: layers.map((l, i) => ({ ...l, blob: b[i] })) }));
}
// Paint a picture's visible layers onto g, at w × h.
// (k: its size on g, as a part of the picture's size W × H)
function drawPicture(g, { layers }, W, H, k) {
  for (const l of layers) {
    if (!l.visible) continue;
    const r = l.rect || { x: 0, y: 0, w: W, h: H };
    g.globalAlpha = l.opacity; g.globalCompositeOperation = !l.blend || l.blend === 'normal' ? 'source-over' : l.blend;
    g.drawImage(l.image, r.x * k, r.y * k, r.w * k, r.h * k);
  }
  g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
}
// Decoded revisions, most recent last; a few are plenty to make scrubbing back and forth smooth.
const decoded = new Map();
async function revisionImage(n, id = file.id) {
  const key = `${id}/${n}`;
  let pic = decoded.get(key);
  if (pic) decoded.delete(key);
  else pic = await decode(await getRevision(id, n));
  decoded.set(key, pic);
  // and none at all once the scrubbing is over: each is as big as the picture
  clearTimeout(decoded.timer);
  decoded.timer = setTimeout(() => { for (const p of decoded.values()) shut(p); decoded.clear(); }, 8000);
  while (decoded.size > 6) { const [k, old] = decoded.entries().next().value; decoded.delete(k); shut(old); }
  return pic;
}

// Scrubbing: show the wanted revision as fast as they load, skipping any that were passed over.
// The whole trip is one step in the undo history, so unsaved changes can be got back.
function goTo(n) {
  if (working || active) return;
  if (!session) session = { want: n, shown: doc.meta.dirty ? 0 : doc.meta.rev, running: false, ended: false, held: doc.hold(), fresh: true };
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
    try { doc.load(await revisionImage(n), s.fresh); s.fresh = false; s.shown = n; refresh(); } // the first leaves what was there for undo
    catch {
      flash(`Revision ${n} couldn't be loaded`);
      doc.restoreHeld(s.held); session = null; refresh();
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
  const { shown, held } = session, { rev, dirty } = doc.meta;
  session = null;
  if (shown === rev && !dirty) { doc.restoreHeld(held); refresh(); return; }
  storeRev = shown; storeFrom(decoded.get(`${file.id}/${shown}`));
  doc.replaced(held, { rev: shown, dirty: false });
  if (dirty) flash('Unsaved changes set aside. Undo brings them back.');
}

// The restore brush paints back the revision you're working from.
let storeRev = 0;
async function syncStore() {
  const n = doc.meta.rev;
  if (n === storeRev) return;
  storeRev = n;
  if (!n) { doc.stores = new Map(); return; }
  const f = file, pic = await revisionImage(n).catch(() => null);
  if (!pic || file !== f || storeRev !== n) return;
  storeFrom(pic);
}
// Each layer restores from the layer of the same id in the revision; any other, to bare paper.
// (Copied: decoded revisions don't last.)
function storeFrom(pic) {
  doc.stores = new Map((pic?.layers || []).map((l) => { const c = document.createElement('canvas'); c.width = doc.w; c.height = doc.h; const g = c.getContext('2d'), r = l.rect || { x: 0, y: 0, w: doc.w, h: doc.h }; g.imageSmoothingQuality = 'high'; g.drawImage(l.image, r.x, r.y, r.w, r.h); return [l.id, c]; }));
}
// (fine while a save is being written: that has its own copy of the picture)
const canStep = () => !session && !active && working !== 'open';
function undo() { if (canStep() && doc.undo()) syncStore(); }
function redo() { if (canStep() && doc.redo()) syncStore(); }

// ----- autosave -----
// Unsaved changes are kept as a draft, written a moment after painting stops, so they survive
// a reload or a dropped tab. Nothing unsaved, no draft. The undo history goes with it, or with
// the saved revision on the artboard: only the steps that are new have to be written.
const DRAFT_REST = 1000;  // wait for a pause this long…
const DRAFT_MOST = 5000;  // …but while painting goes on and on, write at least this often
let draftT = 0, draftDue = 0, drafts = Promise.resolve(); // writes and removals, strictly in turn
const UNDO_KEPT = 80e6;   // bytes of undo steps to keep for next time, before they're squeezed
let stepsKept = new Set(), lastStep = 0; // the numbers of the steps that are safely stored
const stepNumber = () => (lastStep = Math.max(lastStep + 1, Date.now() * 1000)); // never used before, even by another tab
// The newest steps that fit, undo before redo
function stepsToKeep() {
  let room = UNDO_KEPT;
  const newest = (stack) => { let i = stack.length; while (i > 0 && stack[i - 1].bytes <= room) room -= stack[--i].bytes; return stack.slice(i); };
  return { undo: newest(doc.undoStack), redo: newest(doc.redoStack) };
}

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
  // everything as it is right now
  const id = file?.id, { rev, dirty } = doc.meta, { undo, redo } = stepsToKeep(), stamp = stepNumber(), w = doc.w, h = doc.h;
  const about = { rev, name: docName(), w, h, stamp }, pic = dirty && picture();
  const numbers = (steps) => steps.map((s) => (s.n ??= stepNumber())), list = { id, stamp, rev, dirty, w, h, undo: numbers(undo), redo: numbers(redo) };
  drafts = drafts.then(async () => {
    const draft = dirty ? { ...about, picture: await pic } : null;
    try {
      await saveWork(id, draft, list, [...undo, ...redo].filter((s) => !stepsKept.has(s.n)));
      stepsKept = new Set([...list.undo, ...list.redo]);
    } catch { // no room for it all: the picture matters most
      stepsKept = new Set();
      await saveWork(id, draft, { ...list, undo: [], redo: [] }, []);
    }
  }).catch(() => { /* nothing lost but the safety net */ });
  return drafts;
}
// The history kept for this picture, if it fits what's about to be shown: the draft, or the
// revision it names.
async function keptHistory(id, draft, count = 0) {
  const list = await loadUndoList().catch(() => null);
  if (!list || list.id !== id || list.rev > count) return null;
  return (draft ? list.dirty && draft.stamp === list.stamp : !list.dirty) ? list : null;
}
async function recallHistory(list) {
  doc.meta = { rev: list.rev, dirty: list.dirty };
  const { undo, redo } = await loadUndoSteps(list).catch(() => ({ undo: [], redo: [] }));
  stepsKept = new Set([...undo, ...redo].map((s) => s.n));
  doc.recall(undo, redo);
}
function forgetDraft() {
  clearTimeout(draftT); draftT = draftDue = 0;
  const id = file?.id;
  drafts = drafts.then(() => { stepsKept = new Set(); return dropDraft(id); }).catch(() => {});
  return drafts;
}
async function showDraft(d) { const pic = await decode(d.picture); doc.load(pic); shut(pic); }
// Put a draft without its history back on the artboard, as a change that undo can take away again.
async function recoverDraft(d) {
  const pic = await decode(d.picture), held = doc.hold();
  doc.load(pic, true); shut(pic);
  doc.replaced(held);
  flash(d.rev ? `Recovered unsaved changes. Undo goes back to revision ${d.rev}.` : 'Recovered your unsaved picture.');
}
async function recoverNew() {
  working = 'open';
  try {
    const d = await loadDraft(), list = await keptHistory(undefined, d);
    if (list) {
      if (d) suggested = d.name === 'Untitled' ? '' : d.name;
      startPicture(list.w, list.h);
      if (d) await showDraft(d);
      await recallHistory(list);
    } else if (d) {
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
  const pic = picture(), stores = new Map(doc.layers.map((l) => [l.id, doc.copyOf(l)])), seq = doc.seq;
  try {
    await drafts; // a draft still being written mustn't land after the save
    file = await addRevision({ id: file?.id, name, w: doc.w, h: doc.h }, await pic);
    // anything painted while it was saving is a change to the new revision
    doc.meta = { rev: file.count, dirty: doc.seq !== seq };
    doc.stores = stores; storeRev = file.count;
    if (doc.meta.dirty) draftSoon(); else writeDraft(); // the history goes with the new revision now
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
// `resume` carries on exactly where we were, even if that was an older revision.
async function openFile(id, resume = false) {
  if (!(await settle())) return;
  working = 'open';
  const was = file;
  try {
    const rec = await getFile(id);
    if (!rec) throw new Error('gone');
    file = rec;
    const draft = await loadDraft(id).catch(() => null);
    let list = await keptHistory(id, draft, rec.count);
    if (list && !draft && !resume && list.rev !== rec.count) list = null;
    const rev = draft || list ? clamp((draft || list).rev, 1, rec.count) : rec.count, pic = await revisionImage(rev);
    startPicture(rec.w, rec.h);
    doc.load(pic); storeFrom(pic); storeRev = rev;
    doc.meta = { rev, dirty: false };
    state.fileId = id; save(); listing = '';
    if (list) {
      if (draft) await showDraft(draft);
      await recallHistory(list);
      syncStore();
    } else if (draft) await recoverDraft(draft).catch(() => {});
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
  if (listing) state.layersOn = false;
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
  for (const [k, pic] of decoded) if (k.startsWith(id + '/')) { decoded.delete(k); shut(pic); }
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

const touches = new Map(); // fingers that count: { x, y, x0, y0, t, size, far }

// Resting a hand on the iPad. Measured on a third-generation Air: fingertips touch 42 to 84 px
// across, a flat thumb 146, a palm anything from 63 to 230, so size alone can't tell them apart.
// iPadOS cancels palm touches by itself, but only after they've landed, so until then:
//  - a touch that lands once a stroke is well under way is the hand, not a second finger;
//  - one that's large has to move before it paints;
//  - if a large one is resting when a small one lands, the small one is the finger.
const PALM = 100, SETTLED = 200, MOVED = 10; // px across, ms, px
const palms = new Set(); // touches being ignored until they lift

const sizeOf = (e) => Math.max(e.width || 0, e.height || 0);
function follow(e) {
  const t = touches.get(e.pointerId);
  if (!t) return null;
  Object.assign(t, localXY(e), { size: Math.max(t.size, sizeOf(e)) });
  t.far = Math.max(t.far, Math.hypot(t.x - t.x0, t.y - t.y0));
  return t;
}
// Take in a new touch. False if it's to be ignored.
function land(e) {
  if (e.isPrimary) { // a first touch: forget any whose lifting we missed
    if (touches.size) abortActive();
    touches.clear(); palms.clear();
  }
  const now = performance.now(), size = sizeOf(e), at = localXY(e), [[firstId, first] = []] = touches;
  const ignore = () => { palms.add(e.pointerId); return false; };
  if (size >= PALM && (palms.size || first?.size >= PALM)) return ignore(); // more of the same hand
  if (first && touches.size === 1 && active?.kind !== 'gesture' && now - first.t > SETTLED) {
    if (first.far > MOVED) return ignore();
    if (first.size >= PALM && size < PALM) { palms.add(firstId); touches.delete(firstId); abortActive(); }
  }
  touches.set(e.pointerId, { ...at, x0: at.x, y0: at.y, t: now, size, far: 0 });
  return true;
}
let active = null;       // { kind: 'stroke'|'shape'|'pick'|'pan'|'gesture', id, ... }
let penSeen = false;     // once a pencil is used, fingers navigate instead of paint

function abortActive() {
  if (!active) return;
  if (active.kind === 'move') doc.move(active.i, active.r0);
  if (active.kind === 'stroke') doc.cancelStroke();
  if (active.kind === 'shape') doc.octx.clearRect(0, 0, doc.w, doc.h);
  active = null;
}

// Two fingers either drag the picture or pinch it. Which one is settled in the first few
// millimetres and holds until they lift: in a drag the fingers travel together, in a pinch the
// gap between them changes more than its middle moves. A drag never zooms, however the fingers
// drift. A pinch also follows the fingers, so that what's between them stays there.
const DRAG = 24, PINCH = 20; // px of travel, or of change in the gap, that settle it
const grip = (kind = '') => ({ kind: 'gesture', is: kind, f0: gestureFrame(), s0: view.s, tx0: view.tx, ty0: view.ty });
function settleGesture({ f0 }, f) {
  const gap = Math.abs(f.d - f0.d), way = Math.hypot(f.cx - f0.cx, f.cy - f0.cy);
  if (gap >= PINCH && gap > way * 1.2) return 'pinch';
  return way >= DRAG && way > gap ? 'drag' : '';
}
function moveGesture() {
  if (active?.kind !== 'gesture') return;
  active.raf = 0;
  if (touches.size < 2 || !active.from) return;
  const f = gestureFrame(), { f0, s0, tx0, ty0 } = active;
  const s = active.is === 'pinch' ? clamp(s0 * (f.d / f0.d), ZOOM_MIN / DPR, ZOOM_MAX / DPR) : s0;
  const dx = (f0.cx - tx0) / s0, dy = (f0.cy - ty0) / s0;
  Object.assign(view, { s, tx: f.cx - dx * s, ty: f.cy - dy * s, fitted: false });
  applyView();
  // settle it only now, with this frame's movement made, and go on from here so nothing jumps
  const is = !active.is && settleGesture(active, f);
  if (is) active = { ...grip(is), from: active.from };
}

function gestureFrame(of = touches) {
  const [p, q] = [...of.values()];
  return { cx: (p.x + q.x) / 2, cy: (p.y + q.y) / 2, d: Math.hypot(p.x - q.x, p.y - q.y) || 1 };
}

function localXY(e) {
  const r = viewport.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

viewport.addEventListener('pointerdown', (e) => {
  $('#panel input:focus')?.blur(); // iPads keep the keyboard up otherwise
  if (session || working === 'open') return; // a picture is still loading
  if (e.pointerType === 'touch') {
    if (!land(e)) return;
    if (touches.size === 2) {
      if (active && active.kind !== 'gesture') abortActive();
      active = { ...grip(), from: { ...view } };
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
  if (e.pointerType === 'touch' && sizeOf(e) >= PALM) active = { kind: 'wait', id: e.pointerId, p: toDoc(e) };
  else begin(toDoc(e), e.pointerId);
});

// Start whatever a finger, pencil or mouse does on the picture just now.
function begin(p, id) {
  if (resizing) {
    const r = doc.rectOf(doc.layer), inside = p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
    active = inside && idle() ? { kind: 'move', id, p0: p, r0: { ...r }, from: doc.describe(), i: doc.active } : { kind: 'blocked', id };
    return;
  }
  if (!palette.open && !doc.layer.visible) { flash('This layer is hidden. Show it to paint on it.'); active = { kind: 'blocked', id }; return; }
  if (palette.open) {
    // with the palette up, touching the picture picks its colour (as on the Paintbox)
    active = { kind: 'pick', id };
    setColour(doc.pick(p.x, p.y, 1));
    return;
  }
  if (state.shape === 'freehand') {
    doc.beginStroke(brush(), p);
    active = { kind: 'stroke', id, p };
  } else {
    active = { kind: 'shape', id, a: p };
    previewShape(p, p);
  }
}

viewport.addEventListener('pointermove', (e) => {
  moveRing(e);
  if (palms.has(e.pointerId)) return;
  const t = e.pointerType === 'touch' ? follow(e) : null;
  if (!active) return;
  if (active.kind === 'gesture') {
    // once a frame, when both fingers have reported: one at a time, a drag looks like a pinch
    active.raf ||= requestAnimationFrame(moveGesture);
    return;
  }
  if (e.pointerId !== active.id) return;
  if (t && active.kind === 'stroke' && t.size >= PALM && t.far < MOVED) {
    // it has spread into something like a palm before going anywhere: hold off
    doc.cancelStroke();
    active = { kind: 'wait', id: active.id, p: active.p };
  }
  if (active.kind === 'wait') {
    if (t.far < MOVED) return;
    begin(active.p, active.id);
  }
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
  } else if (active.kind === 'move') {
    const p = toDoc(e), { r0, p0 } = active;
    doc.move(active.i, { ...r0, x: r0.x + p.x - p0.x, y: r0.y + p.y - p0.y });
  }
});

function pointerEnd(e) {
  if (palms.delete(e.pointerId)) return;
  if (active?.raf) { cancelAnimationFrame(active.raf); moveGesture(); } // the last bit of movement, before this finger goes
  touches.delete(e.pointerId);
  if (!active) return;
  if (active.kind === 'gesture') {
    // cancelled by the iPad: one of them wasn't a finger after all, so put the picture back
    if (e.type === 'pointercancel' && active.from) {
      Object.assign(view, active.from); applyView();
      for (const id of touches.keys()) palms.add(id); // and the rest of them are the same hand
      touches.clear();
    }
    if (touches.size === 0) active = null;
    return;
  }
  if (e.pointerId !== active.id) return;
  if (e.type === 'pointercancel') { abortActive(); return; }
  if (active.kind === 'wait') begin(active.p, active.id); // a tap with a thumb after all
  if (active.kind === 'stroke') doc.endStroke();
  else if (active.kind === 'shape') commitShape(active.a, active.b || active.a);
  else if (active.kind === 'pick') commitColour();
  else if (active.kind === 'move') { const r = rounded(doc.rectOf(doc.layers[active.i])); if (r.x !== Math.round(active.r0.x) || r.y !== Math.round(active.r0.y)) doc.move(active.i, r, active.from); else doc.move(active.i, active.r0); }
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
const TOOLS = ['paint', 'airbrush', 'chalk', 'pencil', 'tint', 'smudge', 'restore', 'eraser'];

// Green value fields: drag sideways to scrub, tap the ends to step.
const pct = (v) => Math.round(v) + '%';
// a colour-system component field
const comp = (key, label, short, max, fmt, rate = 0.4) => ({
  [key]: { label, short, min: 0, max, fmt, step: rate < 0.01 ? 0.005 : 1, get: () => state.cv[key] ?? 0, set: (v) => setComponent(key, v), scrub: (v, dx) => v + dx * rate },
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
    label: 'Rev', min: 1, get max() { return file?.count || 1; },
    get: () => session?.want ?? doc.meta.rev,
    set: (v) => goTo(Math.round(v)),
    done: () => endScrub(),
    fmt: (v) => (file ? `${v} of ${file.count}` : 'none'),
    // a full sweep of the slider covers every revision, however many there are
    scrub: (v, dx) => v + dx * Math.max(1 / 24, (file.count - 1) / 180),
    fill: (v) => (!file ? 0 : file.count > 1 ? (v - 1) / (file.count - 1) : 1),
  },
  layeropacity: {
    label: 'opacity', min: 0, max: 100, get: () => doc.layer.opacity * 100, fmt: (v) => Math.round(v) + '%', scrub: (v, dx) => v + dx * 0.4,
    set: (v) => { fading ||= doc.describe(); doc.fade(doc.active, v / 100); },
    done: () => { if (fading && fading.layers[doc.active]?.opacity !== doc.layer.opacity) doc.fade(doc.active, doc.layer.opacity, fading); fading = null; },
  },
  size: { label: 'size', min: 1, max: 500, get: () => state.size, set: (v) => set({ size: v }), fmt: (v) => Math.round(v), scrub: (v, dx) => v * Math.pow(1.012, dx), fill: (v) => Math.log(v) / Math.log(500) },
  opacity: { label: 'opacity', min: 1, max: 100, get: () => state.opacity, set: (v) => set({ opacity: v }), fmt: (v) => Math.round(v) + '%', scrub: (v, dx) => v + dx * 0.4 },
  softness: { label: 'softness', min: 0, max: 100, get: () => state.softness, set: (v) => set({ softness: v }), fmt: (v) => Math.round(v) + '%', scrub: (v, dx) => v + dx * 0.4 },
  ...comp('hue', 'hue', 'H', 360, (v) => Math.round(v) + '°', 0.8),
  ...comp('sat', 'saturation', 'S', 100, pct),
  ...comp('bri', 'brightness', 'B', 100, pct),
  ...comp('white', 'whiteness', 'W', 100, pct),
  ...comp('black', 'blackness', 'B', 100, pct),
  ...comp('cyan', 'cyan', 'C', 100, pct),
  ...comp('magenta', 'magenta', 'M', 100, pct),
  ...comp('yellow', 'yellow', 'Y', 100, pct),
  ...comp('key', 'black (K)', 'K', 100, pct),
  ...comp('light', 'lightness', 'L', 100, pct),
  ...comp('chroma', 'chroma', 'C', 0.37, (v) => v.toFixed(3), 0.001),
  ...comp('okhue', 'hue', 'H', 360, (v) => Math.round(v) + '°', 0.8),
  red: { label: 'red', short: 'R', min: 0, max: 255, get: () => state.colour.r, set: (v) => setColour({ ...state.colour, r: Math.round(v) }), fmt: Math.round, scrub: (v, dx) => v + dx * 0.8 },
  green: { label: 'green', short: 'G', min: 0, max: 255, get: () => state.colour.g, set: (v) => setColour({ ...state.colour, g: Math.round(v) }), fmt: Math.round, scrub: (v, dx) => v + dx * 0.8 },
  blue: { label: 'blue', short: 'B', min: 0, max: 255, get: () => state.colour.b, set: (v) => setColour({ ...state.colour, b: Math.round(v) }), fmt: Math.round, scrub: (v, dx) => v + dx * 0.8 },
};

const cmd = (label, attrs = '', cls = '') => `<button type="button" class="cell ${cls}" ${attrs}>${label}</button>`;
const val = (key, cls = 'span2') => `<div class="cell val ${cls}" data-val="${key}"><span class="step">‹</span><span class="lab">${VALS[key].label}</span><span class="num"></span><span class="step">›</span></div>`;
// a slider showing the colours it would give; the notches mark where it is
const coloured = (key) => `<div class="cell val coloured span2" data-val="${key}" title="${VALS[key].label}"><span class="lab">${VALS[key].short}</span><span class="num"></span></div>`;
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
    const keys = SYSTEMS[state.system].keys, mix = cmd('', 'data-act="mixmode"', 'mixmode');
    const hex = '<input class="hex" type="text" aria-label="Hex colour" maxlength="9" autocomplete="off" autocapitalize="characters" spellcheck="false" enterkeyhint="done">';
    const put = (html, column, row) => html.replace(/^<(\w+)/, `<$1 style="grid-column: ${column}; grid-row: ${row}"`);
    if (state.sliders === 'image' || state.sliders === 'random') {
      // the image is as wide as it needs to be, and everything after it moves over
      return put(state.sliders === 'random' ? '<div class="drift" role="img" aria-label="Random colours"><canvas></canvas></div>' : '<div class="well"><canvas></canvas><i hidden></i><button type="button" data-act="wellimport">choose an image to pick colours from</button></div>', 1, '1 / 5') +
        ['red', 'green', 'blue'].map((k, i) => put(coloured(k), '2 / 4', i + 1)).join('') + put(hex, 2, 4) + put(mix, 3, 4);
    }
    if (state.sliders === 'space') {
      const side = (name, columns, bottom) => {
        if (state.viz !== 'chart' && AREAS[name].cols) return put(`<div class="cube" data-cube="${name}">
          <div class="area solid" role="img" aria-label="${name.toUpperCase()} colours"><canvas></canvas><i></i></div><div class="depth"><span class="lab"></span><span class="num"></span></div></div>`, columns, `1 / ${bottom + 1}`);
        const { rest } = AREAS[name], first = bottom - rest.length + 1;
        return put(`<div class="area" data-area="${name}" role="img" aria-label="${name.toUpperCase()} colours"><canvas></canvas><i></i></div>`, columns, `1 / ${first}`) +
          rest.map((k, i) => put(coloured(k), columns, first + i)).join('');
      };
      return side(state.system, '1 / 3', 4) + side('rgb', '3 / 5', 3) + put(hex, 3, 4) + put(mix, 4, 4);
    }
    const one = state.sliders === 'coloured' ? coloured : val, left = (i) => (keys[i] ? one(keys[i]) : blank('span2'));
    return left(0) + one('red') + left(1) + one('green') + left(2) + one('blue') + left(3) + hex + mix;
  },
  picture: () =>
    cmd('new', 'data-act="new"') + cmd('import', 'data-act="import"') +
    cmd('open', 'data-act="open"') + cmd('export', 'data-act="export"') +
    cmd('save', 'data-act="save"') + cmd('pictures', 'data-act="pictures"') +
    val('revision', 'rev') + cmd('layers', 'data-act="layers"'),
};

// An extra column between the tabs and the commands, for tabs that need one.
const SUB = {
  colour: () =>
    cmd('<span class="lab">system</span><b data-sysname></b>', 'data-act="system"', 'special sys') +
    cmd('<span class="lab">mode</span><b data-mode></b>', 'data-act="mode"', 'special sys') +
    // the third place is for whatever the mode needs
    (state.sliders === 'image' ? cmd('pick image', 'data-act="wellimport"', 'special')
      : state.sliders === 'space' ? cmd(`<span class="lab">viz</span><b data-viz>${state.viz}</b>`, 'data-act="viz"', 'special sys') : blank()) +
    cmd('usage', 'data-act="usage" title="only the colours in this picture"'),
};

const DETAIL = {
  paint: () => `<div class="preview"><canvas></canvas><span class="caption"></span></div>`,
  shapes: () => `<div class="preview"><canvas></canvas><span class="caption"></span></div>`,
  colour: () => `<div class="chips">
      <button type="button" class="chip-step" data-act="back"><span>‹ prev</span></button>
      <div class="chip-cur"><span class="hexv"></span><span class="pos"></span></div>
      <button type="button" class="chip-step" data-act="fwd"><span>next ›</span></button></div>`,
  picture: () => {
    if (state.layersOn && !listing) return `<div class="layers"><div class="lyr-list scrolls"></div><div class="lyr-side">
      <input class="lname" type="text" aria-label="Layer name" maxlength="40" autocomplete="off" autocapitalize="sentences" spellcheck="false" enterkeyhint="done">
      ${val('layeropacity')}${cmd('<span class="step">‹</span><span class="lab">blend</span><b data-blendname></b><span class="step">›</span>', 'data-layers="blend"', 'special sys span2 blend')}
      ${[['add', 'new'], ['copy', 'copy'], ['drop', 'delete'], ['image', 'import'], ['up', 'up ▲'], ['down', 'down ▼'], ['merge', 'merge ▼'], ['resize', 'resize']].map(([a, l]) => cmd(l, `data-layers="${a}"`)).join('')}</div>
      ${resizing ? `<div class="lyr-rect">${['x', 'y', 'w', 'h'].map((k) => `<label><span>${k}</span><input data-rect="${k}" type="text" autocomplete="off" spellcheck="false" enterkeyhint="done" aria-label="${{ x: 'Left', y: 'Top', w: 'Width', h: 'Height' }[k]}, in picture pixels"></label>`).join('')}</div>` : ''}</div>`;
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
  if (usage.on && state.category === 'colour') countUsed(); // the picture may have changed while another tab was showing
  $('#panel input:focus')?.blur(); // finish typing before the field goes
  $$('#cats [data-cat]').forEach((b) => b.classList.toggle('on', b.dataset.cat === state.category));
  const sub = SUB[state.category];
  $('#sub').innerHTML = sub ? sub() : '';
  $('#sub').hidden = !sub;
  $('#cmds').innerHTML = COMMANDS[state.category]();
  $('#detail').innerHTML = DETAIL[state.category]();
  document.body.dataset.tab = state.category;
  $('#cmds').classList.toggle('imaged', state.category === 'colour' && ['image', 'random'].includes(state.sliders));
  if ($('#cmds .well')) showWell();
  if ($('#cmds .drift')) showDrift();
  preview = null;
  layersShown = ''; // the list is new and empty
  if (resizing && !$('#detail .lyr-list')) resizing = false; // only while the layers show
  refresh();
  if (listing && state.category === 'picture') renderFiles();
  updateHandles();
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
  const pic = f ? await revisionImage(f.count, f.id).catch(() => null) : null;
  if (c.dataset.key !== key) return;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = 'high';
  if (pic) drawPicture(g, pic, f.w, f.h, c.width / f.w); else if (!f) doc.composite(true, g, c.width, c.height);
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

const MODES = ['sliders', 'coloured', 'space', 'image', 'random'];
// The colour as a set of named values, and how to turn one back: for the chosen system or RGB.
const RGB = { keys: ['red', 'green', 'blue'], to: (v) => ({ r: Math.round(v.red), g: Math.round(v.green), b: Math.round(v.blue) }) };
const spaceOf = (key) => (RGB.keys.includes(key) || key === 'rgb' ? RGB : SYSTEMS[state.system]);
const valuesOf = (space) => (space === RGB ? { red: state.colour.r, green: state.colour.g, blue: state.colour.b } : state.cv);
const setValues = (space, some) => (space === RGB ? setColour(RGB.to({ ...valuesOf(RGB), ...some })) : setComponents(some));

// ----- usage: offer only the colours in the picture -----
const usage = { on: false, colours: [], seq: -1, timer: 0, values: new Map(), version: 0 };
const isColour = (key) => RGB.keys.includes(key) || SYSTEMS[state.system].keys.includes(key);
function countUsed() {
  clearTimeout(usage.timer);
  if (usage.seq === doc.seq) return;
  Object.assign(usage, { seq: doc.seq, colours: coloursIn(doc.layers.length > 1 ? doc.composite(true) : doc.base), version: usage.version + 1 });
  usage.values.clear();
  if (!usage.colours.length) flash('Nothing is painted yet, so there are no colours to offer');
}
// after painting has stopped for a moment, and only if it can be seen
function countSoon() {
  clearTimeout(usage.timer);
  usage.timer = setTimeout(() => { if (usage.on && state.category === 'colour' && !active) { countUsed(); refresh(); } }, 400);
}
// each used colour as named values, in the chosen system or RGB
function usedValues(space) {
  let v = usage.values.get(space);
  if (!v) usage.values.set(space, (v = usage.colours.map((c) => (space === RGB ? { red: c.r, green: c.g, blue: c.b } : space.from(c)))));
  return v;
}
const usedSlots = (key) => slotsFor(usage.colours, usedValues(spaceOf(key)), key, VALS[key].max, state.colour);
const UNUSED = '#b4b4b4', REACH = 22; // a finger can miss a used colour by this many px
const slotBand = (slots, look, angle = 90) => `linear-gradient(${angle}deg, ${slots.map((c, i) => `${c ? look(c, (i + 0.5) / SLOTS) : UNUSED} calc(5px + (100% - 10px) * ${(i / SLOTS).toFixed(4)}) calc(5px + (100% - 10px) * ${((i + 1) / SLOTS).toFixed(4)})`).join(', ')})`;

// Where an area's used colours are, in px: [x, y, colour]. With a hue slider below, only those
// of about that hue, and greys, which have none.
function usedSpots(name, w, h, now) {
  const area = AREAS[name], space = spaceOf(name), mx = VALS[area.x].max, my = area.high ?? VALS[area.y].max, hue = area.rest[0], out = [];
  usedValues(space).forEach((v, i) => {
    const c = usage.colours[i], across = v[area.x] / mx, up = Math.min(1, v[area.y] / my);
    if (area.cols) { out.push([...chartSpot(area, area.find(v), across, up, w, h), c]); return; }
    const off = Math.abs(((v[hue] - now[hue] + 540) % 360) - 180), grey = Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b) < 10;
    if (off <= 6 || grey) out.push([5 + across * (w - 10), 5 + (area.down ? up : 1 - up) * (h - 10), c]);
  });
  return out;
}
// Unused colours are greyed rather than left out, so the used ones can be seen in their place.
function paintUsed(canvas, w, h, area, spots, most) {
  canvas.width = w * DPR; canvas.height = h * DPR;
  const g = canvas.getContext('2d'); g.scale(DPR, DPR); g.fillStyle = UNUSED;
  if (most) { // the outline of the colours there are
    g.beginPath(); g.moveTo(0, h);
    for (let x = 0; x <= w; x++) g.lineTo(x, 5 + (1 - most(along(x, 0, w))) * (h - 10));
    g.lineTo(w, h); g.fill();
  }
  const tw = w / (area.cols || 1), th = h / (area.rows || 1), gap = area.cols ? 1 : 0;
  if (!most) for (let r = 0; r < (area.rows || 1); r++) for (let c = 0; c < (area.cols || 1); c++) g.fillRect(c * tw + gap, r * th + gap, tw - gap * 2, th - gap * 2);
  const size = (area.cols ? 2 : 3.5) * (spots.length < 40 ? 1.8 : 1); // a few colours would be easy to miss
  for (const [x, y, c] of spots) { g.fillStyle = toCss(c); g.beginPath(); g.arc(x, y, size, 0, 7); g.fill(); }
}

function showArea(el) {
  const name = el.dataset.area, area = AREAS[name], space = spaceOf(name), now = valuesOf(space), max = { [area.x]: VALS[area.x].max, [area.y]: area.high ?? VALS[area.y].max };
  const w = el.clientWidth, h = el.clientHeight, key = [name, w, h, ...area.rest.map((k) => now[k].toFixed(3))].join(), fresh = el.dataset.drawn !== key + usage.on + (usage.on ? usage.version : '');
  el.dataset.drawn = key + usage.on + (usage.on ? usage.version : ''); // only the values it doesn't show change how it looks
  const across = now[area.x] / max[area.x], up = Math.min(1, now[area.y] / max[area.y]);
  if (fresh && usage.on) paintUsed($('canvas', el), w, h, area, (el.spots = usedSpots(name, w, h, now)), name === 'oklch' ? (p) => oklchMost(p * 100, now.okhue) / area.high : null);
  el.classList.toggle('chart', !!area.cols);
  if (area.cols) {
    if (fresh && !usage.on) { paintChart($('canvas', el), w, h, area, space.to, max, Math.min(2, DPR)); }
    const [x, y] = chartSpot(area, el.tile || area.find(now), across, up, w, h);
    el.style.setProperty('--x', x + 'px'); el.style.setProperty('--y', y + 'px');
    return;
  }
  if (fresh && !usage.on) paintArea($('canvas', el), w, h, area, space.to, now, max, name === 'oklch' ? (light) => oklchMost(light, now.okhue) : null);
  el.style.setProperty('--x', place(across)); el.style.setProperty('--y', place(area.down ? up : 1 - up));
}

// ----- slices of the colour cube, for RGB and CMYK -----
// Each remembers its colour exactly, and what it was slid from, for as long as it's still the
// colour in use: so it can go down to black and come back up the same.
const cubes = {};
function cubeNow(name) {
  const k = cubes[name];
  if (k?.viz === state.viz && sameColour(k.colour, state.colour)) return k;
  const { r, g, b } = state.colour, c = [r / 255, g / 255, b / 255];
  return (cubes[name] = { viz: state.viz, colour: state.colour, c, base: c, L: CUBES[state.viz].level(c) });
}
function setCube(name, c, base, L) {
  const [r, g, b] = c.map((v) => Math.round(clamp(v, 0, 1) * 255));
  cubes[name] = { viz: state.viz, colour: { r, g, b }, c, base, L };
  setColour({ r, g, b });
}
const levels = () => { const way = CUBES[state.viz]; return usage.colours.map((c) => ({ level: way.level([c.r / 255, c.g / 255, c.b / 255]) })); };
const levelSlots = () => slotsFor(usage.colours, levels(), 'level', 1, state.colour);
const SLICE = 0.035; // used colours this near the slice are shown on it
function showCube(el) {
  const name = el.dataset.cube, way = CUBES[state.viz], { c, base, L } = cubeNow(name), solid = $('.solid', el), depth = $('.depth', el), w = solid.clientWidth, h = solid.clientHeight;
  const at = (p, q) => [((p + 1) / 2) * w, ((1 - q) / 2) * h], key = [state.viz, w, h, L, usage.on && usage.version].join();
  if (solid.dataset.drawn !== key) {
    solid.dataset.drawn = key;
    paintCube($('canvas', solid), w, h, Math.min(2, DPR), way, L, usage.on && parseInt(UNUSED.slice(1, 3), 16));
    if (usage.on) {
      const all = levels(), g = $('canvas', solid).getContext('2d'), k = Math.min(2, DPR);
      solid.spots = usage.colours.flatMap((u, i) => { if (Math.abs(all[i].level - L) > SLICE) return []; const v = [u.r / 255, u.g / 255, u.b / 255]; return [[...at(...way.spot(v, v)), u]]; });
      for (const [x, y, u] of solid.spots) { g.fillStyle = toCss(u); g.beginPath(); g.arc(x * k, y * k, (solid.spots.length < 40 ? 6 : 3.5) * k, 0, 7); g.fill(); }
    }
  }
  const [x, y] = at(...way.spot(c, base));
  solid.style.setProperty('--x', x + 'px'); solid.style.setProperty('--y', y + 'px');
  depth.style.background = usage.on ? slotBand(levelSlots(), toCss, 0)
    : `linear-gradient(0deg, ${Array.from({ length: 33 }, (_, i) => `rgb(${way.slide(base, i / 32).map((v) => Math.round(v * 255))}) calc(5px + (100% - 10px) * ${i / 32})`).join(', ')})`;
  depth.style.setProperty('--y', place(1 - L));
  $('.lab', depth).textContent = way.label[name]; $('.num', depth).textContent = way.show[name](L);
}
function pickCube(el, ev) {
  const name = el.closest('.cube').dataset.cube, way = CUBES[state.viz], r = el.getBoundingClientRect(), { base, L } = cubeNow(name);
  const px = ev.clientX - r.left - el.clientLeft, py = ev.clientY - r.top - el.clientTop;
  if (el.matches('.depth')) {
    const l = 1 - along(ev.clientY, r.top + el.clientTop, el.clientHeight);
    if (usage.on) { const c = slotNear(levelSlots(), l, REACH / el.clientHeight); if (c) setColour(c); } else setCube(name, way.slide(base, l), base, l);
    return;
  }
  if (usage.on) { const c = nearSpot(el, px, py); if (c) setColour(c); return; }
  const got = atSpot(way, clamp((px / el.clientWidth) * 2 - 1, -1, 1), clamp(1 - (py / el.clientHeight) * 2, -1, 1), L);
  setCube(name, got.c, got.base, L);
}
function nearSpot(el, px, py) {
  let best = REACH, c = null;
  for (const [x, y, colour] of el.spots || []) { const d = Math.hypot(x - px, y - py); if (d < best) { best = d; c = colour; } }
  return c;
}

function showVal(el) {
  const v = VALS[el.dataset.val], x = v.get();
  if (el.classList.contains('coloured')) {
    const space = spaceOf(el.dataset.val);
    $('.num', el).textContent = v.fmt(x);
    el.style.background = usage.on ? slotBand(usedSlots(el.dataset.val), toCss) : band(space.to, valuesOf(space), el.dataset.val, v.max);
    el.style.setProperty('--x', place(x / v.max));
    return;
  }
  $('.num', el).textContent = v.fmt(x);
  if (el.matches('.rev')) el.classList.toggle('long', $('.num', el).textContent.length > 8);
  if (isColour(el.dataset.val)) el.style.background = usage.on ? slotBand(usedSlots(el.dataset.val), (_, p) => (p <= x / v.max ? '#93cf8a' : '#a8dba0')) : '';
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
  $$('#panel [data-act="layers"]').forEach((b) => b.classList.toggle('on', !!state.layersOn));
  showLayers();
  if (resizing) updateHandles();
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
  const hex = $('#panel input.hex'), code = toHex(state.colour);
  if (hex && typedAs !== code) { typedAs = null; hex.value = code; } // leave what's being typed, unless the colour has moved on
  const mm = $('#panel [data-act="mixmode"]');
  if (mm) mm.textContent = state.mixMode === 'pigment' ? 'pigment mix' : 'digital mix';
  const sn = $('#panel [data-sysname]');
  if (sn) sn.textContent = SYSTEMS[state.system].label;
  const mo = $('#panel [data-mode]');
  if (mo) mo.textContent = state.sliders;
  $$('#panel [data-act="usage"]').forEach((b) => b.classList.toggle('on', usage.on));
  $$('#panel [data-area]').forEach(showArea);
  $$('#panel [data-cube]').forEach(showCube);
  markWell();
  drawDrift();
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
    (state.mixMode === 'pigment' && !['tint', 'restore', 'eraser'].includes(state.tool) ? ' · pigment' : '');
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
  skip: (e) => !!e.target.closest('.well:not(.empty)'), // it has its own two-finger gestures
  skipWheel: (e) => Math.abs(e.deltaY) > Math.abs(e.deltaX) && (e.target.closest('.files')?.scrollHeight ?? 0) > (e.target.closest('.files')?.clientHeight ?? 0),
});

// Coloured sliders and areas: the colour under the finger is the one you get.
function pickFrom(el, e) {
  el.setPointerCapture(e.pointerId);
  const was = { cv: state.cv, colour: state.colour }, name = el.dataset.area, key = el.dataset.val, space = spaceOf(name || key);
  const to = (ev) => {
    if (el.closest('.cube')) { pickCube(el, ev); return; }
    const r = el.getBoundingClientRect(), across = along(ev.clientX, r.left + el.clientLeft, el.clientWidth);
    if (usage.on && key) { const c = slotNear(usedSlots(key), across, REACH / el.clientWidth); if (c) setColour(c); return; }
    if (usage.on && name) {
      const c = nearSpot(el, ev.clientX - r.left - el.clientLeft, ev.clientY - r.top - el.clientTop);
      if (c) setColour(c);
      return;
    }
    if (key) { setValues(space, { [key]: across * VALS[key].max }); return; }
    if (el.matches('.well')) {
      const x = well.x + clamp((ev.clientX - r.left - el.clientLeft) / el.clientWidth, 0, 1) / well.z, y = well.y + clamp((ev.clientY - r.top - el.clientTop) / el.clientHeight, 0, 1) / well.z;
      Object.assign(well, { spot: [x, y], colour: wellColour(x, y) });
      setColour(well.colour);
      return;
    }
    const area = AREAS[name], { x, y, down, high } = area;
    if (area.cols) {
      const at = inChart(area, ev.clientX - r.left - el.clientLeft, ev.clientY - r.top - el.clientTop, el.clientWidth, el.clientHeight, el.tile);
      el.tile = at.tile; // a drag stays in the tile it began in, to fine-tune
      setValues(space, { ...area.tile(...at.tile), [x]: at.across * VALS[x].max, [y]: at.up * VALS[y].max });
      return;
    }
    const d = along(ev.clientY, r.top + el.clientTop, el.clientHeight);
    const some = { [x]: across * VALS[x].max, [y]: (down ? d : 1 - d) * (high ?? VALS[y].max) };
    if (name === 'oklch') some.chroma = Math.min(some.chroma, oklchMost(some.light, state.cv.okhue)); // stay among the colours there are
    setValues(space, some);
  };
  const stop = () => {
    dropScrub = null; el.tile = null;
    if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    el.removeEventListener('pointermove', to); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', cancel);
  };
  const up = () => { stop(); commitColour(); };
  const cancel = () => { stop(); Object.assign(state, was); save(); refresh(); };
  dropScrub = cancel;
  el.addEventListener('pointermove', to); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', cancel);
  to(e);
}

// value scrubbing
$('#panel').addEventListener('pointerdown', (e) => {
  const el = e.target.closest('[data-val], .area, .depth, .well, .drift');
  if (!el) return;
  if (!el.matches('.empty')) e.preventDefault();
  if (document.activeElement?.matches('input.hex')) document.activeElement.blur(); // what was typed there is settled first
  if (el.matches('.coloured, .area, .depth, .well')) { if (!el.matches('.empty')) pickFrom(el, e); return; }
  if (el.matches('.drift')) { dragDrift(el, e); return; }
  el.setPointerCapture(e.pointerId);
  const v = VALS[el.dataset.val], x0 = e.clientX, v0 = v.get();
  let moved = false;
  const only = usage.on && isColour(el.dataset.val), was = { cv: state.cv, colour: state.colour };
  const put = (x, step = 0) => {
    x = clamp(x, v.min, v.max);
    if (!only) { v.set(x); return; }
    const c = slotNear(usedSlots(el.dataset.val), (step ? v0 : x) / v.max, 1, step);
    if (c) setColour(c);
  };
  el.classList.add('scrub');
  const move = (ev) => {
    const dx = ev.clientX - x0;
    if (Math.abs(dx) > 4) moved = true;
    if (moved) put(v.scrub(v0, dx, el.offsetWidth));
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
    if (moved && only) { Object.assign(state, was); save(); refresh(); } else if (moved) v.set(v0);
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
      else if (third < 0.3) put(v0 - step, -1);
      else if (third > 0.7) put(v0 + step, 1);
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
  if (d.layers) { const r = t.getBoundingClientRect(); layerAct(d.layers, e.clientX < r.left + r.width / 3 ? -1 : 1); return; } // the left end of the blend button goes back
  if (d.eye) { if (idle()) doc.show(+d.eye, !doc.layers[+d.eye].visible); return; }
  if (d.layer) { if (idle()) doc.choose(+d.layer); return; }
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
  doc.store = doc.copy(); // what the restore brush goes back to
  doc.meta = { rev: 0, dirty: true };
  // Keep the image as it came in as revision 1, so it can always be got back
  const scaled = k < 1 ? ` Scaled to ${doc.w} × ${doc.h}: the original is too big to paint on.` : '';
  if (await saveRevision()) flash(`Imported as revision 1.${scaled}`);
  else draftSoon();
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

// The hex field. A complete code takes effect as it's typed; Enter or leaving keeps it, and
// Escape goes back to the colour there was.
let typedAs = null; // the colour as of the last keystroke, while there is one
$('#panel').addEventListener('focusin', (e) => {
  const f = e.target;
  if (!f.matches('input.hex')) return;
  const was = state.colour;
  f.select();
  f.addEventListener('mouseup', () => { if (f.selectionStart === f.selectionEnd) f.select(); }, { once: true }); // the click may have undone that
  const typing = () => {
    const c = fromHex(f.value);
    typedAs = toHex(c || state.colour);
    if (c) setColour(c);
  };
  const key = (ev) => {
    if (ev.key === 'Escape') { typedAs = null; setColour(was); }
    if (ev.key === 'Escape' || ev.key === 'Enter') f.blur();
  };
  f.addEventListener('input', typing); f.addEventListener('keydown', key);
  f.addEventListener('blur', () => {
    f.removeEventListener('input', typing); f.removeEventListener('keydown', key);
    typedAs = null; scrollTo(0, 0);
    commitColour();
  }, { once: true });
});

// ----- picking colours from an image -----
const well = { image: null, spot: null, colour: null, z: 1, x: 0, y: 0 }; // the image as a canvas, where it was last pressed (0 to 1), and which part is in view
const WELL_HIGH = 1200, WELL_MOST = 12; // px it's kept at, to have detail to zoom into; and how far
async function showWell() {
  const el = $('#cmds .well'), img = well.image;
  if (!el) return;
  el.classList.toggle('empty', !img);
  const h = el.clientHeight, w = img ? Math.max(24, Math.round((img.width / img.height) * h)) : 211;
  $('#cmds').style.setProperty('--well', w + 2 + 'px');
  if (img) { const c = $('canvas', el); c.width = w * DPR; c.height = h * DPR; drawWell(); }
  mid.edges();
}
function drawWell() {
  const c = $('#cmds .well canvas'), { image: img, z, x, y } = well;
  if (!c || !img) return;
  const g = c.getContext('2d'), W = img.width / z, H = img.height / z;
  g.imageSmoothingEnabled = c.height / H < 3; g.imageSmoothingQuality = 'high'; // close up, show the pixels
  g.drawImage(img, x * img.width, y * img.height, W, H, 0, 0, c.width, c.height);
  markWell();
}
// Zoom so that the part of the image at (u, v) shows at (px, py), all from 0 to 1.
function aimWell(z, u, v, px, py) {
  well.z = clamp(z, 1, WELL_MOST);
  const most = 1 - 1 / well.z;
  well.x = clamp(u - px / well.z, 0, most); well.y = clamp(v - py / well.z, 0, most);
  drawWell();
}
const wellAt = (x, y) => { const r = $('#cmds .well canvas').getBoundingClientRect(); return [(x - r.left) / r.width, (y - r.top) / r.height]; };
const inWell = (e) => !!e.target.closest?.('.well:not(.empty)');
// Two fingers on it: a pinch zooms; a drag moves it, or if all of it shows already, the menu.
const wellTouches = new Map();
let wellGrip = null;
const gripWell = (is = '') => { const f = gestureFrame(wellTouches), [px, py] = wellAt(f.cx, f.cy); return { is, f0: f, z0: well.z, u: well.x + px / well.z, v: well.y + py / well.z, left: $('#mid').scrollLeft }; };
$('#mid').addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'touch' || !inWell(e)) return;
  if (e.isPrimary) { wellTouches.clear(); wellGrip = null; }
  wellTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (wellTouches.size === 2) { dropScrub?.(); wellGrip = gripWell(); }
  if (wellTouches.size > 1) e.stopPropagation();
}, true);
addEventListener('pointermove', (e) => {
  const t = wellTouches.get(e.pointerId);
  if (!t) return;
  t.x = e.clientX; t.y = e.clientY;
  if (wellGrip && wellTouches.size === 2) wellGrip.raf ||= requestAnimationFrame(moveWell);
}, true);
function moveWell() {
  if (!wellGrip) return;
  wellGrip.raf = 0;
  if (wellTouches.size !== 2 || !$('#cmds .well canvas')) return;
  const f = gestureFrame(wellTouches), { f0, z0, u, v, is, left } = wellGrip;
  if (is === 'pinch' || well.z > 1) aimWell(is === 'pinch' ? z0 * (f.d / f0.d) : z0, u, v, ...wellAt(f.cx, f.cy));
  else $('#mid').scrollLeft = left - (f.cx - f0.cx);
  const now = !is && settleGesture(wellGrip, f);
  if (now) wellGrip = gripWell(now);
}
for (const t of ['pointerup', 'pointercancel']) addEventListener(t, (e) => { if (wellTouches.delete(e.pointerId)) wellGrip = null; }, true);
$('#mid').addEventListener('wheel', (e) => {
  if (!inWell(e) || !(e.ctrlKey || well.z > 1)) return;
  e.preventDefault(); e.stopPropagation();
  const [px, py] = wellAt(e.clientX, e.clientY), b = $('#cmds .well'), u = well.x + px / well.z, v = well.y + py / well.z;
  if (e.ctrlKey) aimWell(well.z * Math.exp(-e.deltaY * 0.01), u, v, px, py);
  else aimWell(well.z, u + e.deltaX / b.clientWidth / well.z, v + e.deltaY / b.clientHeight / well.z, px, py);
}, { passive: false, capture: true });
function markWell() { // the ring stays only while the colour is still the one picked there
  const i = $('#cmds .well i');
  if (!i) return;
  const at = well.spot && [(well.spot[0] - well.x) * well.z, (well.spot[1] - well.y) * well.z];
  i.hidden = !at || !sameColour(well.colour, state.colour) || at.some((v) => v < 0 || v > 1);
  if (!i.hidden) { i.style.left = at[0] * 100 + '%'; i.style.top = at[1] * 100 + '%'; }
}
async function setWell(blob) {
  const bmp = await createImageBitmap(blob), k = Math.min(1, WELL_HIGH / bmp.height, 4000 / bmp.width);
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.imageSmoothingQuality = 'high'; g.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
  Object.assign(well, { image: c, spot: null, z: 1, x: 0, y: 0 });
  showWell();
  return c;
}
const wellInput = $('#wellfile');
wellInput.addEventListener('change', async () => {
  const f = wellInput.files[0]; wellInput.value = '';
  if (!f) return;
  let c;
  try { c = await setWell(f); } catch { flash("That image couldn't be read"); return; }
  mid.reveal($('#cmds .well'));
  try { await saveWell(await encodePNG(c)); } catch { /* it lasts until the page closes */ }
});
loadWell().then((blob) => blob && !well.image && setWell(blob)).catch(() => {});
// the average of a few pixels, so grain in a photo doesn't decide it
function wellColour(x, y) {
  const { image: c } = well, r = Math.round(c.height / 160 / well.z / 1.5), X = Math.round(x * (c.width - 1)), Y = Math.round(y * (c.height - 1));
  const x0 = Math.max(0, X - r), y0 = Math.max(0, Y - r), d = c.getContext('2d').getImageData(x0, y0, Math.min(c.width, X + r + 1) - x0, Math.min(c.height, Y + r + 1) - y0).data;
  const sum = [0, 0, 0], n = d.length / 4;
  for (let i = 0; i < d.length; i++) if (i % 4 < 3) sum[i % 4] += d[i];
  const [R, G, B] = sum.map((v) => Math.round(v / n));
  return { r: R, g: G, b: B };
}

// ----- random colours: a sheet without ends. Drag it along; press a colour to pick it -----
const DRIFT_ROWS = 4, DRIFT_WIDE = 320;
const drift = { sheet: null, x: 0, raf: 0, picked: null }; // x: the column at the left edge, with its fraction
function showDrift() {
  const c = $('#cmds .drift canvas');
  $('#cmds').style.setProperty('--well', DRIFT_WIDE + 'px');
  c.width = c.clientWidth * DPR; c.height = c.clientHeight * DPR;
  drift.sheet ||= new Drift(DRIFT_ROWS);
  mid.edges(); // refresh() draws it
}
function drawDrift() {
  const c = $('#cmds .drift canvas');
  if (!c || !drift.sheet) return;
  const g = c.getContext('2d'), size = c.height / DRIFT_ROWS, first = Math.floor(drift.x), edge = (i) => Math.round(i * size);
  for (let col = first, x; (x = edge(col - drift.x)) < c.width; col++) for (let row = 0; row < DRIFT_ROWS; row++) {
    g.fillStyle = `rgb(${drift.sheet.at(col, row)})`;
    g.fillRect(x, edge(row), edge(col + 1 - drift.x) - x, edge(row + 1) - edge(row));
  }
  const p = drift.picked;
  if (!p || !sameColour(p.colour, state.colour)) return;
  const x = edge(p.col - drift.x), y = edge(p.row), w = edge(p.col + 1 - drift.x) - x, h = edge(p.row + 1) - y;
  for (const [style, wide] of [['rgba(0,0,0,.6)', 4], ['#fff', 2]]) { g.strokeStyle = style; g.lineWidth = wide * DPR; g.strokeRect(x + 2 * DPR, y + 2 * DPR, w - 4 * DPR, h - 4 * DPR); }
}
const driftCell = (el) => el.clientHeight / DRIFT_ROWS;
function dragDrift(el, e) {
  const gliding = !!drift.raf, from = drift.x, x0 = e.clientX, y0 = e.clientY;
  cancelAnimationFrame(drift.raf); drift.raf = 0;
  el.setPointerCapture(e.pointerId);
  let moved = false, trail = [], raf = 0;
  const move = (ev) => {
    if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 8) return;
    moved = true;
    drift.x = from - (ev.clientX - x0) / driftCell(el);
    trail.push([performance.now(), drift.x]);
    raf ||= requestAnimationFrame(() => { raf = 0; drawDrift(); });
  };
  const stop = () => {
    dropScrub = null;
    if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', cancel);
  };
  const cancel = () => { stop(); drift.x = from; drawDrift(); };
  const up = () => {
    stop();
    if (moved) { glideDrift(trail); return; }
    if (gliding) return; // that press was to stop it
    const r = el.getBoundingClientRect(), col = Math.floor(drift.x + (x0 - r.left - el.clientLeft) / driftCell(el)), row = clamp(Math.floor((y0 - r.top - el.clientTop) / driftCell(el)), 0, DRIFT_ROWS - 1);
    const [R, G, B] = drift.sheet.at(col, row);
    drift.picked = { col, row, colour: { r: R, g: G, b: B } };
    setColour(drift.picked.colour); commitColour();
  };
  dropScrub = cancel;
  el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', cancel);
}
// Let go while it's moving and it runs on, slowing down, as the menu does.
function glideDrift(trail) {
  const ended = performance.now();
  trail = trail.filter(([t]) => ended - t < 80);
  if (trail.length < 2) return;
  let last = ended, speed = (trail.at(-1)[1] - trail[0][1]) / Math.max(16, ended - trail[0][0]);
  const glide = (now) => {
    drift.x += speed * (now - last); speed *= 0.997 ** (now - last); last = now;
    drawDrift();
    drift.raf = Math.abs(speed) > 0.0006 && $('#cmds .drift') ? requestAnimationFrame(glide) : 0;
  };
  drift.raf = requestAnimationFrame(glide);
}
$('#mid').addEventListener('wheel', (e) => {
  const el = e.target.closest('.drift');
  if (!el || e.ctrlKey) return;
  e.preventDefault(); e.stopPropagation();
  cancelAnimationFrame(drift.raf); drift.raf = 0;
  drift.x += (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * (e.deltaMode === 1 ? 16 : 1) / driftCell(el);
  drawDrift();
}, { passive: false, capture: true });

// ----- layers, in the Picture tab -----
let fading = null; // the layers as they were when an opacity drag began
const BLEND_NAMES = { 'color-dodge': 'dodge', 'color-burn': 'burn', 'hard-light': 'hard light', 'soft-light': 'soft light', color: 'colour' };

// ----- resizing a layer: handles on the picture, and its numbers in a panel of their own -----
let resizing = false;
const rounded = (r) => ({ x: Math.round(r.x), y: Math.round(r.y), w: Math.max(1, Math.round(r.w)), h: Math.max(1, Math.round(r.h)) });
function showRect() {
  const r = rounded(doc.rectOf(doc.layer));
  for (const k of ['x', 'y', 'w', 'h']) { const f = $(`#detail [data-rect="${k}"]`); if (f && f !== document.activeElement) f.value = r[k]; }
}
// what a handle does to the rectangle, moved by (dx, dy) picture pixels. Corners keep its shape.
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
function dragged(r, h, dx, dy) {
  const sx = h.includes('e') ? 1 : h.includes('w') ? -1 : 0, sy = h.includes('s') ? 1 : h.includes('n') ? -1 : 0;
  let w = r.w + sx * dx, hh = r.h + sy * dy;
  if (sx && sy) { const k = Math.max(1 / Math.min(r.w, r.h), Math.abs(w / r.w - 1) > Math.abs(hh / r.h - 1) ? w / r.w : hh / r.h); w = r.w * k; hh = r.h * k; }
  w = Math.max(1, w); hh = Math.max(1, hh);
  return { x: sx < 0 ? r.x + r.w - w : r.x, y: sy < 0 ? r.y + r.h - hh : r.y, w, h: hh };
}
const handles = document.createElement('div');
handles.id = 'handles'; handles.hidden = true;
handles.innerHTML = `<div class="hbox"></div>${HANDLES.map((h) => `<i data-h="${h}"></i>`).join('')}<div class="htip"></div>`;
viewport.append(handles);
function updateHandles() {
  document.body.classList.toggle('resizing', resizing);
  handles.hidden = !resizing;
  if (!resizing) return;
  const r = doc.rectOf(doc.layer), x = view.tx + r.x * view.s, y = view.ty + r.y * view.s, w = r.w * view.s, h = r.h * view.s;
  Object.assign($('.hbox', handles).style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
  for (const i of $$('i', handles)) {
    const k = i.dataset.h, hx = k.includes('w') ? 0 : k.includes('e') ? 1 : 0.5, hy = k.includes('n') ? 0 : k.includes('s') ? 1 : 0.5;
    i.style.transform = `translate(${x + w * hx}px, ${y + h * hy}px)`;
  }
  const n = rounded(r), tip = $('.htip', handles);
  tip.textContent = `x ${n.x}  y ${n.y}  w ${n.w}  h ${n.h}`;
  // Out of the way of the layer: below, above, right or left of it, whichever fits first; failing
  // those, the corner of the window it covers least.
  const V = { w: viewport.clientWidth, h: viewport.clientHeight }, T = { w: tip.offsetWidth, h: tip.offsetHeight }, gap = 16, m = 6;
  const fit = (a, lo, hi) => Math.min(hi, Math.max(lo, a)), box = { x: x - gap, y: y - gap, w: w + gap * 2, h: h + gap * 2 };
  const over = (p) => Math.max(0, Math.min(p.x + T.w, box.x + box.w) - Math.max(p.x, box.x)) * Math.max(0, Math.min(p.y + T.h, box.y + box.h) - Math.max(p.y, box.y));
  const cx = fit(x + w / 2 - T.w / 2, m, V.w - T.w - m), cy = fit(y + h / 2 - T.h / 2, m, V.h - T.h - m);
  const tries = [{ x: cx, y: y + h + gap }, { x: cx, y: y - gap - T.h }, { x: x + w + gap, y: cy }, { x: x - gap - T.w, y: cy }];
  let at = tries.find((p) => p.x >= m && p.y >= m && p.x + T.w <= V.w - m && p.y + T.h <= V.h - m && !over(p));
  at ||= [{ x: m, y: m }, { x: V.w - T.w - m, y: m }, { x: m, y: V.h - T.h - m }, { x: V.w - T.w - m, y: V.h - T.h - m }].sort((a, b) => over(a) - over(b))[0];
  tip.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)`;
}
// a handle, dragged with one finger, a pencil or the mouse: one step
handles.addEventListener('pointerdown', (e) => {
  const h = e.target.closest('[data-h]')?.dataset.h;
  if (!h || !idle()) return;
  e.stopPropagation(); e.preventDefault();
  const el = e.target, from = doc.describe(), r0 = { ...doc.rectOf(doc.layer) }, p0 = toDoc(e), i = doc.active;
  el.setPointerCapture(e.pointerId);
  const move = (ev) => { const p = toDoc(ev); doc.move(i, dragged(r0, h, p.x - p0.x, p.y - p0.y)); };
  const up = (ev) => {
    el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
    if (ev.type === 'pointercancel') { doc.move(i, r0); return; }
    const r = rounded(doc.rectOf(doc.layers[i]));
    if (r.x !== r0.x || r.y !== r0.y || r.w !== r0.w || r.h !== r0.h) doc.move(i, r, from); else doc.move(i, r0);
  };
  el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
});
// the numbers: Enter or tapping away sets them. Sums work too (see calc.js)
$('#panel').addEventListener('change', (e) => {
  const k = e.target.dataset?.rect;
  if (!k || !idle()) return;
  const r = rounded(doc.rectOf(doc.layer)), v = calc(e.target.value, r[k]);
  if (v === null) flash(`Couldn't work out “${e.target.value.trim()}”`);
  else if ((k === 'w' || k === 'h') && v < 1) flash('It has to be at least 1 px');
  else if (Math.round(v) !== r[k]) { doc.move(doc.active, { ...r, [k]: Math.round(v) }, doc.describe()); return; }
  showRect();
});
$('#panel').addEventListener('keydown', (e) => { if (e.target.dataset?.rect && e.key === 'Enter') e.target.blur(); });
let layersShown = '', thumbsAt = -1, thumbsRaf = 0;
const EYE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="3.2" fill="currentColor"/></svg>';
function showLayers() {
  const list = $('#detail .lyr-list');
  if (!list) return;
  const busy = !idle(), n = doc.layers.length, i = doc.active, full = n >= doc.mostLayers;
  // the list is rebuilt only when what's in it changes; the pictures in it, as painting goes on
  const key = JSON.stringify([doc.describe(), busy]);
  if (key !== layersShown) {
    layersShown = key; thumbsAt = -1;
    list.replaceChildren(...doc.layers.map((l, k) => {
      const row = document.createElement('div');
      row.className = 'lyr' + (k === i ? ' on' : '') + (l.visible ? '' : ' hid');
      row.innerHTML = `<button type="button" class="eye" data-eye="${k}" aria-label="${l.visible ? 'Hide' : 'Show'} ${l.name}" aria-pressed="${l.visible}">${EYE}</button><button type="button" class="pick" data-layer="${k}"><canvas></canvas><span></span></button>`;
      $('span', row).textContent = l.name;
      return row;
    }).reverse()); // the top layer at the top
    const f = $('#detail .lname');
    if (f && f !== document.activeElement) f.value = doc.layer.name;
    $$('#detail [data-layers="resize"]').forEach((b) => b.classList.toggle('on', resizing));
    const bn = $('#detail [data-blendname]');
    if (bn) bn.textContent = BLEND_NAMES[doc.layer.blend] || doc.layer.blend;
    const off = { add: full, copy: full, image: full, drop: n < 2, up: i === n - 1, down: i === 0, merge: i === 0 };
    $$('#detail [data-layers]').forEach((b) => b.classList.toggle('disabled', !!(busy || off[b.dataset.layers])));
  }
  if (resizing) showRect();
  if (thumbsAt === doc.seq) return;
  thumbsAt = doc.seq;
  cancelAnimationFrame(thumbsRaf);
  thumbsRaf = requestAnimationFrame(() => {
    const k = Math.min(44 / doc.w, 30 / doc.h), w = Math.max(1, Math.round(doc.w * k)), h = Math.max(1, Math.round(doc.h * k));
    $$('#detail .lyr-list [data-layer]').forEach((b) => {
      const c = $('canvas', b), l = doc.layers[+b.dataset.layer];
      if (!l) return;
      c.width = w * DPR; c.height = h * DPR; c.style.width = w + 'px'; c.style.height = h + 'px';
      const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; doc.place(g, l, c.width / doc.w);
    });
  });
}
function layerAct(a, dir = 1) {
  if (!idle()) return;
  if (['add', 'copy', 'image'].includes(a) && doc.layers.length >= doc.mostLayers) { flash(`${doc.mostLayers} layers is the most a picture this size can have`); return; }
  if (a === 'resize') { resizing = !resizing; renderPanel(); if (resizing) mid.reveal($('#detail .lyr-rect')); return; }
  if (a === 'blend') { const i = BLENDS.indexOf(doc.layer.blend); doc.blendWith(doc.active, BLENDS[(i + (dir < 0 ? BLENDS.length - 1 : 1)) % BLENDS.length]); return; }
  ({ image: () => layerInput.click(), add: () => doc.newLayer(), copy: () => doc.duplicateLayer(), drop: () => doc.deleteLayer(), up: () => doc.moveLayer(1), down: () => doc.moveLayer(-1), merge: () => doc.mergeDown() })[a]();
}
// An image as a new layer above the chosen one: as big as fits, in the middle. The restore
// brush brings it back as it came in.
const layerInput = $('#layerfile');
layerInput.addEventListener('change', async () => {
  const f = layerInput.files[0]; layerInput.value = '';
  if (!f || !idle() || doc.layers.length >= doc.mostLayers) return;
  let img;
  try { img = await createImageBitmap(f); } catch { flash("That image couldn't be read"); return; }
  const l = doc.imageLayer(img, f.name.replace(/\.[^.]+$/, '').slice(0, 40) || 'Image'), smaller = img.width > doc.w || img.height > doc.h;
  img.close();
  doc.stores.set(l.id, doc.copyOf(l));
  if (smaller) flash('Shown smaller, to fit. Its full size is kept: resize it to see more.');
});
// the layer's name: Enter or tapping away renames it, Escape doesn't
$('#panel').addEventListener('focusin', (e) => {
  const f = e.target;
  if (!f.matches('.lname')) return;
  const i = doc.active, was = f.value;
  f.select();
  const key = (ev) => { if (ev.key === 'Escape') f.value = was; if (ev.key === 'Escape' || ev.key === 'Enter') f.blur(); };
  f.addEventListener('keydown', key);
  f.addEventListener('blur', () => {
    f.removeEventListener('keydown', key);
    const name = f.value.trim();
    if (name && name !== was && doc.layers[i]) doc.name(i, name); else f.value = doc.layer.name;
  }, { once: true });
});

function act(a) {
  switch (a) {
    case 'undo': undo(); break;
    case 'redo': redo(); break;
    case 'palette': palette.toggle(); break;
    case 'back': stepColour(-1); break;
    case 'fwd': stepColour(1); break;
    case 'about': showAbout(); break;
    case 'mode': state.sliders = MODES[(MODES.indexOf(state.sliders) + 1) % MODES.length]; save(); renderPanel(); break;
    case 'system': {
      state.system = SYSTEM_ORDER[(SYSTEM_ORDER.indexOf(state.system) + 1) % SYSTEM_ORDER.length];
      syncComponents(); save(); renderPanel();
      break;
    }
    case 'mixmode': set({ mixMode: state.mixMode === 'pigment' ? 'digital' : 'pigment' }); break;
    case 'viz': state.viz = VIZ[(VIZ.indexOf(state.viz) + 1) % VIZ.length]; save(); renderPanel(); break;
    case 'wellimport': wellInput.click(); break;
    case 'usage': usage.on = !usage.on; if (usage.on) countUsed(); refresh(); break;
    case 'new': settle().then((ok) => ok && newPicture()); break;
    case 'open': showList('open'); break;
    case 'pictures': showList('pictures'); break;
    case 'layers': state.layersOn = !state.layersOn; listing = ''; save(); renderPanel(); break;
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
if (state.fileId) openFile(state.fileId, true); else recoverNew(); // carry on where we left off
addEventListener('resize', () => { clearStatusBar(); if (view.fitted) fit(); if (palette.open) palette.ensureMix(); queuePreview(); });

window.quantelish = { state, doc, view, palette, setColour, get file() { return file; }, get busy() { return !!(working || session); } }; // for poking at from the console
