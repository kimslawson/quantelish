// Dab-based brush engine. A Surface is a picture plus the layers needed to paint on it:
//   base     – the picture itself: paint on transparent "paper" (shown white by the page)
//   stroke   – the stroke in progress, for tools whose opacity must not build up within one stroke
//   overlay  – rubber-band previews (shapes)
// The same Surface drives the main picture, the palette's mixing area and the brush preview.
//
// Keeping bare paper apart from white paint matters to pigment mixing: paint covers paper,
// but mixes with paint.

import { clamp, toCss } from './colour.js';
import { PIGMENT, DIGITAL } from './pigment.js';
import { gpu, GpuSmudge } from './gpu.js';

const TIP = 128;

export function mkCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

const cache = new Map();
const memo = (key, fn) => (cache.has(key) ? cache.get(key) : (cache.set(key, fn()), cache.get(key)));

// White-alpha brush tips; tinted per stroke.
export function roundTip(soft) {
  soft = Math.round(clamp(soft, 0, 1) * 20) / 20;
  return memo('round' + soft, () => {
    const c = mkCanvas(TIP, TIP), g = c.getContext('2d'), r = TIP / 2;
    if (soft <= 0.02) {
      g.fillStyle = '#fff';
      g.beginPath(); g.arc(r, r, r - 0.5, 0, Math.PI * 2); g.fill();
      return c;
    }
    const gr = g.createRadialGradient(r, r, 0, r, r, r), hard = 1 - soft;
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    for (let i = 0; i <= 8; i++) {
      const t = i / 8, a = 1 - t * t * (3 - 2 * t);
      gr.addColorStop(hard + soft * t, `rgba(255,255,255,${a.toFixed(3)})`);
    }
    g.fillStyle = gr; g.fillRect(0, 0, TIP, TIP);
    return c;
  });
}

// How firmly each point of a round fingertip D pixels across presses, 0 to 1.
let lastTip = {};
function fingertip(D, soft) {
  if (lastTip.D === D && lastTip.soft === soft) return lastTip.tip;
  const tip = new Float32Array(D * D), hard = 1 - soft;
  for (let j = 0, i = 0; j < D; j++) for (let k = 0; k < D; k++, i++) {
    const x = k + 0.5 - D / 2, y = j + 0.5 - D / 2, t = clamp((Math.sqrt(x * x + y * y) / (D / 2) - hard) / soft, 0, 1);
    tip[i] = 1 - t * t * (3 - 2 * t);
  }
  lastTip = { D, soft, tip };
  return tip;
}

function airTip() {
  return memo('air', () => {
    const c = mkCanvas(TIP, TIP), g = c.getContext('2d'), r = TIP / 2;
    const gr = g.createRadialGradient(r, r, 0, r, r, r);
    for (let i = 0; i <= 12; i++) {
      const t = i / 12;
      gr.addColorStop(t, `rgba(255,255,255,${i === 12 ? 0 : Math.exp(-t * t * 5).toFixed(3)})`);
    }
    g.fillStyle = gr; g.fillRect(0, 0, TIP, TIP);
    return c;
  });
}

function chalkTips(soft) {
  soft = Math.max(0.25, Math.round(soft * 10) / 10);
  return memo('chalk' + soft, () => Array.from({ length: 6 }, () => {
    const c = mkCanvas(TIP, TIP), g = c.getContext('2d');
    const N = 40, n = mkCanvas(N, N), ng = n.getContext('2d'), id = ng.createImageData(N, N);
    for (let i = 0; i < N * N; i++) {
      const v = Math.random();
      id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = 255;
      id.data[i * 4 + 3] = v < 0.42 ? 0 : Math.round(255 * Math.min(1, (v - 0.42) * 2.4));
    }
    ng.putImageData(id, 0, 0);
    g.drawImage(n, 0, 0, TIP, TIP);
    g.globalCompositeOperation = 'destination-in';
    g.drawImage(roundTip(soft), 0, 0);
    return c;
  }));
}

function tint(tip, colour) {
  const c = mkCanvas(tip.width, tip.height), g = c.getContext('2d');
  g.fillStyle = toCss(colour); g.fillRect(0, 0, c.width, c.height);
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(tip, 0, 0);
  return c;
}

// Tools whose stroke is painted onto the stroke layer at full strength,
// then laid onto the picture once at the stroke's opacity (no build-up).
const LAYERED = new Set(['paint', 'chalk', 'pencil', 'tint', 'restore', 'eraser']);
// Tools that lay down colour, and so can lay it down as pigment.
const PIGMENTED = new Set(['paint', 'airbrush', 'chalk', 'pencil']);
const SPACING = { paint: 0.1, pencil: 0.1, chalk: 0.18, tint: 0.12, restore: 0.1, eraser: 0.1, airbrush: 0.05 };
// How far one full-strength pigment stroke moves the paint under it toward the brush colour.
const WETNESS = 0.55;
const FLOW = 0.08;      // airbrush, per dab
// Smudge is a continuous drag. Stamped in steps, every detail leaves a row of ghosts one step
// apart, so the steps are small and each is weakened to match: SMEAR and PICKUP are what a
// tenth of the brush's width adds up to, however many steps that takes.
const SMEAR = 0.45;     // smudge: how strongly the carried paint is laid down, per dab
const PICKUP = 0.4;     // smudge: how much the finger picks up, per dab
const TILE = 256;      // reading pixels back for pigment and smudge
const CELL = 64;       // smudge works on the picture in squares this size
const CELLS = 240;     // and keeps this many at hand, about 50 MB at most
const UNDO = 64;       // undo keeps only the squares of this size that a change touched

const PAPER = { r: 255, g: 255, b: 255 };
// Bytes of layers a picture may have, which decides how many: 7 at an iPad's screen size, 2 for
// a 12-megapixel photo. Each also has a copy kept for the restore brush, and iPads limit how
// much all the canvases together may take.
const LAYER_MEMORY = 100e6;

// A layer is a canvas of its own, with a name, whether it shows, how strongly, and how it blends
// with what's below. Ids last as long as the layer, through saves and reopening, so undo steps
// and the restore brush can find it.
//
// A layer's pixels are normally the size of the picture and cover it (`rect` null). A layer that
// has been placed or resized keeps its pixels at their own size and is shown at `rect`, { x, y,
// w, h } in picture pixels, scaled as it's drawn: so resizing loses nothing, however often it's
// done. Brushes need pixels the size of the picture, so the first stroke on such a layer fixes it
// where it is (and undoing that stroke puts it back as it was).
export const BLENDS = ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'];
let made = 0;
const layerId = () => 'L' + Date.now().toString(36) + (made++).toString(36);

const lum = (r, g, b) => 0.3 * r + 0.59 * g + 0.11 * b;

export class Surface {
  constructor(container, w, h, opts = {}) {
    this.w = Math.round(w); this.h = Math.round(h);
    this.history = opts.history !== false;
    this.useGpu = true; // smudge on the graphics chip where there is one
    this.budget = opts.budget || 160e6; // bytes of undo data; the oldest steps go when it's full
    this.container = container;
    this.stroke = mkCanvas(this.w, this.h);
    this.overlay = mkCanvas(1, 1); // full size once it's needed; see octx
    this.stroke.className = 's-stroke'; this.overlay.className = 's-overlay';
    this.sctx = this.stroke.getContext('2d');
    this.layers = [this.makeLayer({ id: 'L1', name: 'Layer 1' })]; this.active = 0; // as a picture of one plain layer is stored
    this.arrange();
    this.undoStack = []; this.redoStack = [];
    this.stores = new Map(); // what the restore brush paints back, by layer; none means bare paper
    // which saved revision the picture is based on (0 = none), and whether it's been changed
    // since. Undo and redo carry this along with the pixels.
    this.meta = { rev: 0, dirty: false };
    this.seq = 0; // counts every change
    this.onchange = null;
  }

  // ----- layers -----
  // The brushes always work on `base`: the chosen layer.
  get layer() { return this.layers[this.active]; }
  get base() { return this.layer.canvas; }
  get bctx() { return this.layer.ctx; }
  get store() { return this.stores.get(this.layer.id) || null; }
  set store(c) { if (c) this.stores.set(this.layer.id, c); else this.stores.delete(this.layer.id); }
  get mostLayers() { return clamp(Math.floor(LAYER_MEMORY / (this.w * this.h * 4)), 2, 16); }
  makeLayer({ id = layerId(), name = `Layer ${this.layers?.length + 1 || 1}`, visible = true, opacity = 1, blend = 'normal', rect = null } = {}, canvas) {
    const c = canvas || mkCanvas(this.w, this.h);
    c.className = 's-layer';
    return { id, name, visible, opacity, blend, rect: rect && { ...rect }, canvas: c, ctx: c.getContext('2d') };
  }
  // where a layer is on the picture
  rectOf(l) { return l.rect || { x: 0, y: 0, w: this.w, h: this.h }; }
  // Draw a layer as it's placed, at k times the picture's size.
  place(g, l, k = 1, img = l.canvas) { const r = this.rectOf(l); g.drawImage(img, r.x * k, r.y * k, r.w * k, r.h * k); }
  // Make a placed layer the size of the picture again, as it looks now.
  bake(l) {
    if (!l.rect) return;
    const t = mkCanvas(this.w, this.h), g = t.getContext('2d');
    g.imageSmoothingQuality = 'high'; this.place(g, l);
    l.canvas.width = this.w; l.canvas.height = this.h; l.ctx.drawImage(t, 0, 0);
    l.rect = null;
  }
  // Stack the canvases in order, the stroke layer just above the chosen one.
  arrange() {
    if (!this.container) return;
    const els = [];
    const at = (c, r) => Object.assign(c.style, r ? { left: (r.x / this.w) * 100 + '%', top: (r.y / this.h) * 100 + '%', width: (r.w / this.w) * 100 + '%', height: (r.h / this.h) * 100 + '%' } : { left: '', top: '', width: '', height: '' });
    this.layers.forEach((l, i) => {
      const mix = l.blend === 'normal' ? '' : l.blend;
      Object.assign(l.canvas.style, { opacity: l.opacity, visibility: l.visible ? '' : 'hidden', mixBlendMode: mix });
      at(l.canvas, l.rect);
      els.push(l.canvas);
      if (i === this.active) { if (this._view) { this._view.style.mixBlendMode = mix; els.push(this._view); } els.push(this.stroke); }
    });
    els.push(this.overlay);
    for (const c of [...this.container.querySelectorAll(':scope > canvas')]) if (!els.includes(c)) c.remove();
    this.container.prepend(...els);
  }
  describe() { return { layers: this.layers.map(({ id, name, visible, opacity, blend, rect }) => ({ id, name, visible, opacity, blend, rect: rect && { ...rect } })), active: this.layer.id }; }
  // Choosing a layer isn't a change to the picture; showing, hiding and naming one are.
  choose(i) { this.active = clamp(i, 0, this.layers.length - 1); this.arrange(); this.onchange?.(); }
  name(i, name) { const was = this.describe(); this.layers[i].name = name; this.record({ ...was, content: {} }); }
  show(i, visible) { const was = this.describe(); this.layers[i].visible = visible; this.arrange(); this.record({ ...was, content: {} }); }
  // Opacity can be dragged: it's one step from where the drag began.
  fade(i, opacity, from) {
    const was = from || this.describe();
    this.layers[i].opacity = clamp(opacity, 0, 1); this.arrange();
    if (from) this.record({ ...was, content: {} }); else { this.seq++; this.onchange?.(); }
    return was;
  }
  // and so can where a layer is, and its size; `from` makes it one step
  move(i, rect, from) {
    const was = from || this.describe(), l = this.layers[i];
    l.rect = { ...rect }; this.arrange();
    if (from) this.record({ ...was, content: {} }); else { this.seq++; this.onchange?.(); }
    return was;
  }
  blendWith(i, blend) { const was = this.describe(); this.layers[i].blend = blend; this.arrange(); this.record({ ...was, content: {} }); }
  // Changes to which layers there are are steps, holding what's needed to undo them.
  newLayer() { this.change(() => this.layers.splice(this.active + 1, 0, this.makeLayer())); this.choose(this.active + 1); return true; }
  duplicateLayer() {
    this.change(() => {
      const l = this.layer, copy = this.makeLayer({ name: `${l.name} copy`, visible: l.visible, opacity: l.opacity, blend: l.blend, rect: l.rect });
      copy.canvas.width = l.canvas.width; copy.canvas.height = l.canvas.height;
      copy.ctx.drawImage(l.canvas, 0, 0);
      this.layers.splice(this.active + 1, 0, copy);
    });
    this.choose(this.active + 1);
    return true;
  }
  deleteLayer() {
    if (this.layers.length < 2) return false;
    return this.change(() => { this.layers.splice(this.active, 1); this.active = Math.max(0, this.active - 1); });
  }
  moveLayer(dir) {
    const i = this.active, j = i + dir;
    if (j < 0 || j >= this.layers.length) return false;
    return this.change(() => { [this.layers[i], this.layers[j]] = [this.layers[j], this.layers[i]]; this.active = j; });
  }
  // A new layer above the chosen one, holding an image at its own size, up to `most` pixels,
  // shown as big as fits, in the middle.
  imageLayer(img, name, most = 16.8e6) {
    const keep = Math.min(1, Math.sqrt(most / (img.width * img.height)), 8192 / Math.max(img.width, img.height));
    const fit = Math.min(1, this.w / img.width, this.h / img.height), w = Math.round(img.width * fit), h = Math.round(img.height * fit);
    const l = this.makeLayer({ name, rect: { x: Math.round((this.w - w) / 2), y: Math.round((this.h - h) / 2), w, h } });
    l.canvas.width = Math.max(1, Math.round(img.width * keep)); l.canvas.height = Math.max(1, Math.round(img.height * keep));
    l.ctx.imageSmoothingQuality = 'high';
    l.ctx.drawImage(img, 0, 0, l.canvas.width, l.canvas.height);
    if (l.rect.x === 0 && l.rect.y === 0 && w === this.w && h === this.h && l.canvas.width === w && l.canvas.height === h) l.rect = null; // it just fits
    this.change(() => this.layers.splice(this.active + 1, 0, l));
    this.choose(this.active + 1);
    return l;
  }
  // Paint the chosen layer onto the one below, as it looks, and lose it.
  mergeDown() {
    const i = this.active;
    if (i < 1) return false;
    const up = this.layer, down = this.layers[i - 1], was = this.describe();
    const content = { [up.id]: this.grab(up.ctx, this.allTiles(up)), [down.id]: this.grab(down.ctx, this.allTiles(down)) };
    this.bake(down);
    if (up.visible) { const g = down.ctx; g.save(); g.globalAlpha = up.opacity; g.globalCompositeOperation = blendOp(up.blend); g.imageSmoothingQuality = 'high'; this.place(g, up); g.restore(); }
    this.layers.splice(i, 1); this.active = i - 1;
    this.arrange();
    this.record({ ...was, content });
    return true;
  }
  change(fn) {
    const was = this.describe(), held = new Map(this.layers.map((l) => [l.id, l]));
    fn();
    const now = new Set(this.layers.map((l) => l.id)), content = {};
    for (const [id, l] of held) if (!now.has(id)) content[id] = this.grab(l.ctx, this.allTiles(l));
    this.arrange();
    this.record({ ...was, content });
    return true;
  }
  allTiles(l = this.layer) { return Array.from({ length: Math.ceil(l.canvas.width / UNDO) * Math.ceil(l.canvas.height / UNDO) }, (_, i) => i); }
  // Put the layers as a step describes them, and return the step that puts them back.
  // `content` holds the pixels of layers to recreate or overwrite.
  arrangeAs({ layers, active, content }) {
    const back = { ...this.describe(), content: {} }, held = new Map(this.layers.map((l) => [l.id, l])), want = new Set(layers.map((l) => l.id));
    for (const l of this.layers) if (!want.has(l.id) || content[l.id]) back.content[l.id] = this.grab(l.ctx, this.allTiles(l));
    this.layers = layers.map((p) => {
      let l = held.get(p.id);
      if (!l) l = this.makeLayer(p); else Object.assign(l, { name: p.name, visible: p.visible, opacity: p.opacity, blend: p.blend || 'normal', rect: p.rect && { ...p.rect } });
      const c = content[p.id];
      if (c) {
        const w = c.w ?? this.w, h = c.h ?? this.h; // kept before layers had sizes of their own
        if (l.canvas.width !== w || l.canvas.height !== h) { l.canvas.width = w; l.canvas.height = h; } else l.ctx.clearRect(0, 0, w, h);
        this.putBack(c, l.ctx);
      }
      return l;
    });
    this.active = Math.max(0, this.layers.findIndex((l) => l.id === active));
    this.arrange();
    return back;
  }

  // ----- helpers -----
  get octx() {
    const c = this.overlay;
    if (c.width !== this.w || c.height !== this.h) { c.width = this.w; c.height = this.h; }
    return c.getContext('2d');
  }
  wipe() { this.bctx.clearRect(0, 0, this.w, this.h); }
  get before() {
    if (!this._before) this._before = mkCanvas(this.w, this.h);
    return this._before;
  }
  snapshot() {
    const g = this.before.getContext('2d');
    g.clearRect(0, 0, this.w, this.h);
    g.drawImage(this.base, 0, 0);
  }
  getStore() {
    if (!this.store) this.store = mkCanvas(this.w, this.h);
    return this.store;
  }
  copy() { return this.copyOf(this.layer); }
  // a layer as it covers the picture, in pixels the picture's size
  copyOf(l) {
    const c = mkCanvas(this.w, this.h), g = c.getContext('2d');
    g.imageSmoothingQuality = 'high'; this.place(g, l);
    return c;
  }
  // Put up a saved picture, { layers: [{ id, name, visible, opacity, image }], active }, without
  // touching the undo history. `fresh` leaves the canvases there now alone, for whoever holds them.
  load({ layers, active }, fresh = false) {
    const old = fresh ? [] : this.layers;
    this.layers = layers.map((p, i) => {
      const l = this.makeLayer(p, old[i]?.canvas), w = p.rect && p.image ? p.image.width : this.w, h = p.rect && p.image ? p.image.height : this.h;
      if (l.canvas.width !== w || l.canvas.height !== h) { l.canvas.width = w; l.canvas.height = h; } else l.ctx.clearRect(0, 0, w, h);
      if (p.image) l.ctx.drawImage(p.image, 0, 0);
      return l;
    });
    this.active = Math.max(0, this.layers.findIndex((l) => l.id === active));
    this.arrange();
  }
  // The layers as they are, to be put back with `restoreHeld` or made into one step with `replaced`
  hold() { return { layers: this.layers, active: this.active }; }
  restoreHeld(h) { this.layers = h.layers; this.active = h.active; this.arrange(); }
  replaced(h, meta) {
    const content = {};
    for (const l of h.layers) content[l.id] = this.grab(l.ctx, this.allTiles(l));
    this.record({ layers: h.layers.map(({ id, name, visible, opacity, blend, rect }) => ({ id, name, visible, opacity, blend, rect: rect && { ...rect } })), active: h.layers[h.active].id, content }, meta);
  }
  // The picture as seen, on white paper or, with `bare`, on nothing; drawn onto g if given.
  composite(bare = false, g = null, w = this.w, h = this.h) {
    const c = g ? null : mkCanvas(w, h);
    g ||= c.getContext('2d');
    if (!bare) { g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); }
    g.imageSmoothingQuality = 'high';
    for (const l of this.layers) if (l.visible && l.opacity > 0) { g.globalAlpha = l.opacity; g.globalCompositeOperation = blendOp(l.blend); this.place(g, l, w / this.w); }
    g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    return c;
  }
  flatten() { return this.composite(); }
  // Whole-pixel rectangle inside the picture, or null.
  clip([x0, y0, x1, y1]) {
    const x = clamp(Math.floor(x0), 0, this.w), y = clamp(Math.floor(y0), 0, this.h);
    const w = clamp(Math.ceil(x1), 0, this.w) - x, h = clamp(Math.ceil(y1), 0, this.h) - y;
    return w > 0 && h > 0 ? { x, y, w, h } : null;
  }
  grow(x0, y0, x1, y1) {
    for (const b of [this.bbox, this.dirty]) {
      if (x0 < b[0]) b[0] = x0; if (y0 < b[1]) b[1] = y0;
      if (x1 > b[2]) b[2] = x1; if (y1 > b[3]) b[3] = y1;
    }
    if (this.history) this.touch(this.clip([x0, y0, x1, y1]));
  }

  // ----- undo storage -----
  // A step is a list of squares holding what was there before. A square of one colour, bare
  // paper above all, is kept as that one colour, so most of a picture costs next to nothing.
  touch(r) {
    if (!r) return;
    const cols = Math.ceil(this.w / UNDO);
    for (let ty = (r.y / UNDO) | 0; ty * UNDO < r.y + r.h; ty++)
      for (let tx = (r.x / UNDO) | 0; tx * UNDO < r.x + r.w; tx++) this.touched.add(ty * cols + tx);
  }
  // (of the canvas ctx draws on: a placed layer's pixels needn't be the picture's size)
  grab(ctx, tiles) {
    const cw = ctx.canvas.width, ch = ctx.canvas.height;
    if (!tiles.length) return { tiles, px: [], bytes: 0, w: cw, h: ch };
    const cols = Math.ceil(cw / UNDO), at = tiles.map((t) => [(t % cols) * UNDO, Math.floor(t / cols) * UNDO]);
    const x0 = Math.min(...at.map((p) => p[0])), y0 = Math.min(...at.map((p) => p[1]));
    const x1 = Math.min(cw, Math.max(...at.map((p) => p[0])) + UNDO), y1 = Math.min(ch, Math.max(...at.map((p) => p[1])) + UNDO);
    const W = x1 - x0, all = new Uint32Array(ctx.getImageData(x0, y0, W, y1 - y0).data.buffer);
    let bytes = 0;
    const px = at.map(([x, y]) => {
      const w = Math.min(UNDO, cw - x), h = Math.min(UNDO, ch - y), one = all[(y - y0) * W + x - x0];
      const out = new Uint32Array(w * h);
      let flat = true;
      for (let j = 0; j < h; j++) {
        const o = (y - y0 + j) * W + x - x0, row = all.subarray(o, o + w);
        if (flat) for (let i = 0; i < w; i++) if (row[i] !== one) { flat = false; break; }
        out.set(row, j * w);
      }
      bytes += flat ? 8 : out.byteLength;
      return flat ? one : out;
    });
    return { tiles, px, bytes, w: cw, h: ch };
  }
  putBack({ tiles, px }, g = this.bctx) {
    const cw = g.canvas.width, ch = g.canvas.height, cols = Math.ceil(cw / UNDO);
    tiles.forEach((t, i) => {
      const x = (t % cols) * UNDO, y = Math.floor(t / cols) * UNDO, w = Math.min(UNDO, cw - x), h = Math.min(UNDO, ch - y);
      if (px[i] === 0) { g.clearRect(x, y, w, h); return; }
      const data = typeof px[i] === 'number' ? new Uint32Array(w * h).fill(px[i]) : px[i];
      g.putImageData(new ImageData(new Uint8ClampedArray(data.buffer), w, h), x, y);
    });
  }
  // bytes held by undo and redo together
  get undoBytes() { return [...this.undoStack, ...this.redoStack].reduce((n, e) => n + e.bytes, 0); }

  // the colour as seen there, all layers together
  pick(x, y, rad = 1) {
    x = Math.round(x); y = Math.round(y);
    const x0 = clamp(x - rad, 0, this.w - 1), y0 = clamp(y - rad, 0, this.h - 1);
    const x1 = clamp(x + rad, 0, this.w - 1), y1 = clamp(y + rad, 0, this.h - 1), w = x1 - x0 + 1, h = y1 - y0 + 1;
    let d;
    const [only] = this.layers;
    if (this.layers.length === 1 && !only.rect && only.blend === 'normal' && only.visible && only.opacity === 1) d = this.bctx.getImageData(x0, y0, w, h).data;
    else { // as it's seen, on the paper
      const g = mkCanvas(w, h).getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.translate(-x0, -y0);
      for (const l of this.layers) if (l.visible) { g.globalAlpha = l.opacity; g.globalCompositeOperation = blendOp(l.blend); this.place(g, l); }
      d = g.getImageData(0, 0, w, h).data;
    }
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) {
      const a = d[i + 3] / 255, p = 255 * (1 - a);
      r += d[i] * a + p; g += d[i + 1] * a + p; b += d[i + 2] * a + p; n++;
    }
    return { r: Math.round(r / n), g: Math.round(g / n), b: Math.round(b / n) };
  }

  // ----- strokes -----
  // brush: { tool, size, opacity 0–1, softness 0–1, colour, pressureSize, pressureOpacity, pigment }
  // point: { x, y, pressure 0–1 }
  start(brush) {
    if (this.layer.rect) { // brushes need it the picture's size: fix it where it is
      const l = this.layer, was = this.describe();
      this.unbake = { ...was, content: { [l.id]: this.grab(l.ctx, this.allTiles(l)) } };
      this.bake(l); this.arrange();
    }
    this.b = brush;
    this.bbox = [Infinity, Infinity, -Infinity, -Infinity];
    this.dirty = [...this.bbox];
    this.touched = new Set();
    this.snapshot();
    this.pig = !!brush.pigment && PIGMENTED.has(brush.tool);
    this.layered = !this.pig && LAYERED.has(brush.tool);
    if (this.pig) {
      if (!this.cov) this.cov = mkCanvas(this.w, this.h).getContext('2d', { willReadFrequently: true });
      this.load = new Float64Array(PIGMENT.n);
      PIGMENT.to(brush.colour.r, brush.colour.g, brush.colour.b, this.load);
    }
    const g = this.useGpu && brush.tool === 'smudge' && gpu();
    this.chip = g ? (this.gpuSmudge?.g === g ? this.gpuSmudge : (this.gpuSmudge = new GpuSmudge(g, this))) : null;
    if (this.pig || (brush.tool === 'smudge' && !this.chip)) this.openPixels();
  }

  beginStroke(brush, p) {
    this.start(brush);
    const tool = brush.tool, col = brush.colour;
    if (tool === 'airbrush') this.tip = tint(airTip(), col);
    else if (tool === 'chalk') this.tips = chalkTips(brush.softness).map((t) => tint(t, col));
    else if (tool === 'eraser') this.tip = tint(roundTip(brush.softness), PAPER); // looks like paper until it's committed
    else if (tool === 'pencil') this.tip = tint(roundTip(0), col);
    else if (tool === 'restore') {
      this.tip = roundTip(brush.softness);
      if (!this.mask) this.mask = mkCanvas(this.w, this.h);
      this.mask.getContext('2d').clearRect(0, 0, this.w, this.h);
    } else if (tool === 'smudge') this.startSmudge(p);
    else this.tip = tint(roundTip(brush.softness), col);

    // On a layer with others below it, taking paint away is shown as it will be: what's below
    // shows through. On the bottom layer that's white paper, which the stroke layer can show.
    this.cut = this.layered && this.active > 0 && ['eraser', 'restore', 'tint'].includes(tool);
    if (this.cut) {
      const v = (this._view ||= Object.assign(mkCanvas(this.w, this.h), { className: 's-view' }));
      if (v.width !== this.w || v.height !== this.h) { v.width = this.w; v.height = this.h; }
      v.getContext('2d').clearRect(0, 0, this.w, this.h); v.getContext('2d').drawImage(this.base, 0, 0);
      v.style.opacity = this.layer.opacity; v.style.display = '';
      this.arrange(); // puts the view in, just above the layer, which hides till it's done
      this.base.style.visibility = 'hidden'; this.stroke.style.visibility = 'hidden';
    } else if (this.layered) {
      this.stroke.style.opacity = brush.opacity * this.layer.opacity;
      this.stroke.style.mixBlendMode = tool === 'tint' ? 'color' : this.layer.blend === 'normal' ? 'normal' : this.layer.blend;
    }
    this.last = p; this.leftover = 0;
    this.dab(p);
    this.schedule();
  }

  spacing(p) {
    const b = this.b, pr = clamp(p.pressure ?? 1, 0.02, 1);
    if (b.tool === 'smudge') return this.smStep;
    return Math.max(0.5, b.size * (b.pressureSize ? 0.12 + 0.88 * pr : 1) * SPACING[b.tool]);
  }

  strokeTo(p) {
    if (!this.b) return;
    const L = this.last, dx = p.x - L.x, dy = p.y - L.y, dist = Math.hypot(dx, dy);
    if (dist < 1e-3) { this.last = { ...L, pressure: p.pressure }; return; }
    const sp = this.spacing(p);
    let at = Math.max(0, sp - this.leftover);
    while (at <= dist) {
      const t = at / dist;
      this.dab({ x: L.x + dx * t, y: L.y + dy * t, pressure: L.pressure + (p.pressure - L.pressure) * t });
      at += sp;
    }
    this.leftover = dist - (at - sp);
    this.last = p;
    this.schedule();
  }

  dab(p) {
    const b = this.b, pr = clamp(p.pressure ?? 1, 0.02, 1);
    let d = Math.max(1, b.size * (b.pressureSize ? 0.12 + 0.88 * pr : 1));
    const a = b.pressureOpacity ? pr : 1;
    const x = p.x - d / 2, y = p.y - d / 2;
    // in pigment mode the dabs only build up coverage; flush() mixes the paint
    const g = this.pig ? this.cov : this.layered ? this.sctx : this.bctx;
    switch (b.tool) {
      case 'airbrush':
        g.globalAlpha = FLOW * a * b.opacity;
        g.drawImage(this.tip, x, y, d, d);
        g.globalAlpha = 1;
        break;
      case 'smudge':
        d = this.smD;
        if (this.chip) this.chip.dab(p, a); else this.smudgeDab(p, a);
        break;
      case 'restore': {
        const m = this.mask.getContext('2d');
        m.globalAlpha = a; m.drawImage(this.tip, x, y, d, d);
        if (!this.cut) this.refreshRestore(x, y, d);
        break;
      }
      case 'chalk': {
        const t = this.tips[(Math.random() * this.tips.length) | 0];
        g.save(); g.globalAlpha = a; g.translate(p.x, p.y); g.rotate(Math.random() * Math.PI * 2);
        g.drawImage(t, -d / 2, -d / 2, d, d);
        g.restore();
        break;
      }
      default:
        g.globalAlpha = a; g.drawImage(this.tip, x, y, d, d); g.globalAlpha = 1;
    }
    this.grow(p.x - d / 2 - 2, p.y - d / 2 - 2, p.x + d / 2 + 2, p.y + d / 2 + 2);
  }

  // ----- per-pixel work (pigment strokes and smudge) -----
  // `px` is a CPU copy of the picture as it was before the stroke, read a tile at a time as
  // the brush reaches it; reading the whole picture back for every stroke would be slow.
  openPixels() {
    if (!this.px) { this.px = new ImageData(this.w, this.h); this.cols = Math.ceil(this.w / TILE); }
    this.have = new Uint8Array(this.cols * Math.ceil(this.h / TILE));
  }
  ensure({ x, y, w, h }) {
    const src = this.before.getContext('2d'), D = this.px.data, W = this.w;
    for (let ty = (y / TILE) | 0; ty * TILE < y + h; ty++) {
      for (let tx = (x / TILE) | 0; tx * TILE < x + w; tx++) {
        const t = ty * this.cols + tx;
        if (this.have[t]) continue;
        this.have[t] = 1;
        const X = tx * TILE, Y = ty * TILE, tw = Math.min(TILE, W - X), th = Math.min(TILE, this.h - Y);
        const d = src.getImageData(X, Y, tw, th).data;
        for (let j = 0; j < th; j++) D.set(d.subarray(j * tw * 4, (j + 1) * tw * 4), ((Y + j) * W + X) * 4);
      }
    }
  }

  // Show pending per-pixel work once per frame, however many pointer events arrive.
  schedule() {
    if (this.raf || !(this.pig || this.cut || this.b.tool === 'smudge')) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.flush(); });
  }
  flush() {
    cancelAnimationFrame(this.raf); this.raf = 0;
    const r = this.b && this.clip(this.dirty);
    if (!r) return;
    this.dirty = [Infinity, Infinity, -Infinity, -Infinity];
    if (this.chip) this.chip.show(r);
    else if (this.cut) this.showCut(r);
    else if (this.pig) this.mixCoverage(r);
    else if (this.b.tool === 'smudge') {
      this.ensure(r); // the rectangle's margin may touch tiles no dab has read yet
      for (const c of this.cells.values()) if (c.changed) this.writeCell(c);
      this.bctx.putImageData(this.px, 0, 0, r.x, r.y, r.w, r.h);
    }
  }

  // Remix a rectangle from the picture before the stroke and the stroke's coverage so far.
  // On bare paper the paint simply covers; on paint it mixes as pigment.
  mixCoverage(r) {
    this.ensure(r);
    const img = this.cov.getImageData(r.x, r.y, r.w, r.h), C = img.data, O = this.px.data;
    const op = this.b.tool === 'airbrush' ? 1 : this.b.opacity; // the airbrush's opacity is in its flow
    const { r: lr, g: lg, b: lb } = this.b.colour, L = this.load, n = PIGMENT.n;
    const u = new Float64Array(n), v = new Float64Array(n), out = [0, 0, 0];
    let seen = -1, seenW = -1;
    for (let j = 0, q = 0; j < r.h; j++) {
      let k = ((r.y + j) * this.w + r.x) * 4;
      for (let i = 0; i < r.w; i++, q += 4, k += 4) {
        const al = (C[q + 3] / 255) * op, R = O[k], G = O[k + 1], B = O[k + 2];
        if (al === 0) { C[q] = R; C[q + 1] = G; C[q + 2] = B; C[q + 3] = O[k + 3]; continue; }
        const A = O[k + 3] / 255, outA = A + al * (1 - A);
        C[q + 3] = outA * 255;
        if (A === 0) { C[q] = lr; C[q + 1] = lg; C[q + 2] = lb; continue; }
        const w = (al * (1 - A) + al * WETNESS * A) / outA;
        const c = (R << 16) | (G << 8) | B;
        if (c !== seen || w !== seenW) {
          if (c !== seen) PIGMENT.to(R, G, B, u);
          seen = c; seenW = w;
          for (let m = 0; m < n; m++) v[m] = u[m] + (L[m] - u[m]) * w;
          PIGMENT.from(v, out);
        }
        C[q] = out[0]; C[q + 1] = out[1]; C[q + 2] = out[2];
      }
    }
    this.bctx.putImageData(img, r.x, r.y);
  }

  // Smudge: the finger carries a patch of paint (as vectors in the mixing space, with its
  // coverage), lays some down at each dab and picks some up.
  startSmudge(p) {
    const D = (this.smD = Math.max(2, Math.round(this.b.size)));
    // the chip smooths over each step itself, so it needs no shorter ones than this
    this.smStep = this.chip ? clamp(D * 0.04, 2, 10) : Math.max(1, D * 0.03);
    const share = this.smStep / (D * 0.1);
    this.smPickup = 1 - (1 - PICKUP) ** share;
    if (this.chip) { this.chip.start(p, { size: D, soft: Math.max(0.5, this.b.softness), pigment: !!this.b.pigment, smear: SMEAR * this.b.opacity, pickup: this.smPickup, share }); return; }
    this.space = this.b.pigment ? PIGMENT : DIGITAL;
    this.cells = new Map();
    const n = this.space.n, soft = Math.max(0.5, this.b.softness);
    this.smTip = fingertip(D, soft).map((t) => 1 - (1 - t * SMEAR * this.b.opacity) ** share);
    this.carry = new Float32Array(D * D * n);
    this.carryA = new Float32Array(D * D);
    const x0 = Math.round(p.x - D / 2), y0 = Math.round(p.y - D / 2);
    const r = this.clip([x0, y0, x0 + D, y0 + D]);
    if (r) this.ensure(r);
    const P = this.px.data;
    for (let j = 0, i = 0; j < D; j++) {
      for (let k = 0; k < D; k++, i++) {
        if (!r || this.smTip[i] === 0) continue;
        // past the picture's edge, carry the edge pixel
        const o = (clamp(y0 + j, r.y, r.y + r.h - 1) * this.w + clamp(x0 + k, r.x, r.x + r.w - 1)) * 4;
        this.carryA[i] = P[o + 3] / 255;
        this.space.to(P[o], P[o + 1], P[o + 2], this.carry, i * n);
      }
    }
  }

  // A square of the picture as vectors in the mixing space. Converting colours is the slow
  // part of mixing, so it's done once on the way in and, per frame, once on the way out;
  // the dabs in between are plain averages.
  cell(cx, cy) {
    const key = cy * 4096 + cx;
    let c = this.cells.get(key);
    if (c) return c;
    if (this.cells.size >= CELLS) { // let the oldest go
      const [k, old] = this.cells.entries().next().value;
      if (old.changed) this.writeCell(old);
      this.cells.delete(k);
    }
    const x = cx * CELL, y = cy * CELL, w = Math.min(CELL, this.w - x), h = Math.min(CELL, this.h - y), { space } = this, n = space.n;
    this.ensure({ x, y, w, h });
    c = { x, y, w, h, v: new Float32Array(w * h * n), a: new Float32Array(w * h), touched: new Uint8Array(w * h), changed: false };
    const P = this.px.data;
    let seen = -1, at = 0;
    for (let j = 0, q = 0; j < h; j++) {
      for (let i = 0, o = ((y + j) * this.w + x) * 4; i < w; i++, q++, o += 4) {
        if (P[o + 3] === 0) continue;
        c.a[q] = P[o + 3] / 255;
        const rgb = (P[o] << 16) | (P[o + 1] << 8) | P[o + 2];
        if (rgb === seen) c.v.copyWithin(q * n, at, at + n);
        else { space.to(P[o], P[o + 1], P[o + 2], c.v, q * n); seen = rgb; at = q * n; }
      }
    }
    this.cells.set(key, c);
    return c;
  }
  // Put the pixels that dabs have changed back into px.
  writeCell(c) {
    const P = this.px.data, { space } = this, n = space.n, out = [0, 0, 0];
    for (let j = 0, q = 0; j < c.h; j++) {
      for (let i = 0, o = ((c.y + j) * this.w + c.x) * 4; i < c.w; i++, q++, o += 4) {
        if (!c.touched[q]) continue;
        c.touched[q] = 0;
        space.from(c.v, out, q * n);
        P[o] = out[0]; P[o + 1] = out[1]; P[o + 2] = out[2]; P[o + 3] = c.a[q] * 255;
      }
    }
    c.changed = false;
  }

  smudgeDab(p, a) {
    const D = this.smD, x0 = Math.round(p.x - D / 2), y0 = Math.round(p.y - D / 2);
    const r = this.clip([x0, y0, x0 + D, y0 + D]);
    if (!r) return;
    const { carry, carryA, smTip } = this, n = this.space.n, take = this.smPickup;
    for (let cy = (r.y / CELL) | 0; cy * CELL < r.y + r.h; cy++) {
      for (let cx = (r.x / CELL) | 0; cx * CELL < r.x + r.w; cx++) {
        const c = this.cell(cx, cy), { v, a: ca, touched } = c;
        const X0 = Math.max(r.x, c.x), X1 = Math.min(r.x + r.w, c.x + c.w), Y1 = Math.min(r.y + r.h, c.y + c.h);
        c.changed = true;
        for (let Y = Math.max(r.y, c.y); Y < Y1; Y++) {
          let i = (Y - y0) * D + (X0 - x0), q = (Y - c.y) * c.w + (X0 - c.x);
          for (let X = X0; X < X1; X++, i++, q++) {
            const tip = smTip[i];
            if (tip < 0.0005) continue;
            const A = ca[q], cA = carryA[i];
            if (A === 0 && cA === 0) continue;
            const s = tip * a, nA = A + (cA - A) * s, w = nA > 0 ? (cA * s) / nA : 0;
            const pA = cA + (nA - cA) * take, pw = pA > 0 ? (nA * take) / pA : 0;
            for (let m = 0, e = q * n, f = i * n; m < n; m++, e++, f++) {
              const mixed = v[e] + (carry[f] - v[e]) * w;
              v[e] = mixed;
              carry[f] += (mixed - carry[f]) * pw;
            }
            ca[q] = nA; carryA[i] = pA; touched[q] = 1;
          }
        }
      }
    }
  }

  // ----- restore -----
  // While restoring, the stroke layer shows the stored picture on white paper through the mask.
  refreshRestore(x, y, d) {
    const r = this.clip([x - 1, y - 1, x + d + 1, y + d + 1]);
    if (!r) return;
    const t = mkCanvas(r.w, r.h), g = t.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, r.w, r.h);
    g.drawImage(this.getStore(), -r.x, -r.y);
    g.globalCompositeOperation = 'destination-in';
    g.drawImage(this.mask, -r.x, -r.y);
    this.sctx.clearRect(r.x, r.y, r.w, r.h);
    this.sctx.drawImage(t, r.x, r.y);
  }
  // Committing swaps paint for the stored paint, so restored paper is bare paper again.
  commitRestore(r, g = this.bctx) {
    const t = mkCanvas(r.w, r.h), k = t.getContext('2d');
    k.drawImage(this.getStore(), -r.x, -r.y);
    k.globalCompositeOperation = 'destination-in';
    k.drawImage(this.mask, -r.x, -r.y);
    g.save();
    g.beginPath(); g.rect(r.x, r.y, r.w, r.h); g.clip();
    g.globalAlpha = this.b.opacity;
    g.globalCompositeOperation = 'destination-out'; g.drawImage(this.mask, 0, 0);
    g.globalCompositeOperation = 'lighter'; g.drawImage(t, r.x, r.y);
    g.restore();
  }
  // The chosen layer as it will be once the stroke is committed, for this rectangle.
  showCut(r) {
    const v = this._view.getContext('2d');
    v.clearRect(r.x, r.y, r.w, r.h);
    v.drawImage(this.base, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
    if (this.b.tool === 'restore') this.commitRestore(r, v);
    else if (this.b.tool === 'tint') this.commitTint(r, v);
    else { v.save(); v.globalAlpha = this.b.opacity; v.globalCompositeOperation = 'destination-out'; v.drawImage(this.stroke, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h); v.restore(); }
  }

  // ----- tint -----
  // Give the paint the brush's hue and saturation, keeping its own lightness (the W3C
  // "color" blend, as previewed) and its coverage, so bare paper stays bare.
  commitTint(r, g = this.bctx) {
    const img = this.before.getContext('2d').getImageData(r.x, r.y, r.w, r.h), P = img.data;
    const S = this.sctx.getImageData(r.x, r.y, r.w, r.h).data;
    const { r: cr, g: cg, b: cb } = this.b.colour, cl = lum(cr, cg, cb);
    for (let i = 0; i < P.length; i += 4) {
      const s = (S[i + 3] / 255) * this.b.opacity;
      if (s === 0 || P[i + 3] === 0) continue;
      const L = lum(P[i], P[i + 1], P[i + 2]), d = L - cl;
      const c = [cr + d, cg + d, cb + d], lo = Math.min(...c), hi = Math.max(...c);
      for (let k = 0; k < 3; k++) {
        let v = c[k];
        if (lo < 0) v = L + ((v - L) * L) / (L - lo);
        if (hi > 255) v = L + ((v - L) * (255 - L)) / (hi - L);
        P[i + k] += (v - P[i + k]) * s;
      }
    }
    g.putImageData(img, r.x, r.y);
  }

  clearStroke() {
    this.sctx.clearRect(0, 0, this.w, this.h);
    this.stroke.style.opacity = 1;
    this.stroke.style.mixBlendMode = 'normal';
  }

  finish() {
    const r = this.clip(this.bbox);
    if (this.cut) { this.cut = false; this.stroke.style.visibility = ''; this._view.style.display = 'none'; this.arrange(); } // arrange shows the layer again
    if (this.layered) this.clearStroke();
    if (this.pig && r) this.cov.clearRect(r.x, r.y, r.w, r.h);
    cancelAnimationFrame(this.raf); this.raf = 0;
    this.b = this.carry = this.carryA = this.cells = this.chip = null;
  }

  endStroke() {
    const b = this.b;
    if (!b) return;
    const r = this.clip(this.bbox);
    this.flush();
    if (this.chip && !this.chip.end()) { this.cancelStroke(); this.useGpu = false; return; } // carry on without it
    if (this.layered && r) {
      if (b.tool === 'restore') this.commitRestore(r);
      else if (b.tool === 'tint') this.commitTint(r);
      else {
        const g = this.bctx;
        g.save();
        g.globalAlpha = b.opacity;
        if (b.tool === 'eraser') g.globalCompositeOperation = 'destination-out'; // back to bare paper
        g.drawImage(this.stroke, 0, 0);
        g.restore();
      }
    }
    this.finish();
    this.commit();
  }

  cancelStroke() {
    if (!this.b) return;
    this.chip?.end();
    if (!this.layered) {
      const g = this.bctx;
      g.save(); g.globalCompositeOperation = 'copy'; g.drawImage(this.before, 0, 0); g.restore();
    }
    this.finish();
    if (this.unbake) { const s = this.unbake; this.unbake = null; this.apply(s); } // and put it back as it was placed
  }

  // Fill a path with the brush's colour, or with the eraser clear it; path(g) traces it, rect bounds it.
  fillPath(brush, path, rect) {
    this.start({ ...brush, tool: 'paint', pigment: brush.pigment && brush.tool !== 'eraser' });
    const g = this.pig ? this.cov : this.bctx;
    g.save();
    if (!this.pig) g.globalAlpha = brush.opacity;
    if (brush.tool === 'eraser') g.globalCompositeOperation = 'destination-out';
    g.fillStyle = toCss(brush.colour);
    path(g); g.fill();
    g.restore();
    this.layered = false;
    this.grow(...rect);
    this.endStroke();
  }

  // ----- whole-picture edits, history -----
  edit(fn, rect) {
    this.snapshot();
    const g = this.bctx;
    g.save(); fn(g); g.restore();
    this.touched = new Set();
    this.commit(rect || [0, 0, this.w, this.h]);
  }

  // Record a change: the squares its strokes touched, or everything in rect.
  commit(rect, meta = { ...this.meta, dirty: true }) {
    if (this.history) {
      if (rect) { this.touched = new Set(); this.touch(this.clip(rect)); }
      if (this.touched.size) { this.record({ ...this.grab(this.before.getContext('2d'), [...this.touched]), layer: this.layer.id }, meta); return; }
    }
    this.meta = meta; this.seq++;
    this.onchange?.();
  }
  // Steps are the squares of one layer, a change to which layers there are, or a group of steps.
  record(step, meta = { ...this.meta, dirty: true }) {
    if (this.unbake) { step = { group: [step, this.unbake] }; this.unbake = null; } // undone together: the stroke, then the fixing
    if (this.history) {
      this.undoStack.push({ ...step, bytes: weigh(step), meta: this.meta });
      this.redoStack = [];
      let bytes = this.undoBytes;
      while (bytes > this.budget && this.undoStack.length > 1) bytes -= this.undoStack.shift().bytes;
    }
    this.meta = meta; this.seq++;
    this.onchange?.();
  }
  // Do a step, and return the one that undoes it.
  apply(e) {
    if (e.group) return { group: e.group.map((s) => this.apply(s)).reverse() };
    if (e.layers) return this.arrangeAs(e);
    const l = this.layers.find((x) => x.id === e.layer) || this.layer, back = { ...this.grab(l.ctx, e.tiles), layer: l.id };
    this.putBack(e, l.ctx);
    return back;
  }

  swap(from, to) {
    const e = from.pop();
    if (!e) return false;
    const back = this.apply(e);
    to.push({ ...back, bytes: weigh(back), meta: this.meta });
    this.meta = e.meta; this.seq++;
    this.onchange?.();
    return true;
  }
  undo() { return this.swap(this.undoStack, this.redoStack); }
  redo() { return this.swap(this.redoStack, this.undoStack); }

  // Put back a history kept from before. It has to belong to just this picture.
  recall(undo, redo) {
    this.undoStack = undo; this.redoStack = redo;
    this.onchange?.();
  }

  // Start afresh on blank paper, with no history.
  reset(w, h) {
    this.w = Math.round(w); this.h = Math.round(h);
    const c = this.layers[0].canvas;
    c.width = this.w; c.height = this.h; this.stroke.width = this.w; this.stroke.height = this.h;
    this.layers = [this.makeLayer({ id: 'L1', name: 'Layer 1' }, c)]; this.active = 0; this.arrange();
    this.overlay.width = this.overlay.height = 1;
    this._before = this._view = this.mask = this.cov = this.px = null;
    this.stores = new Map();
    this.undoStack = []; this.redoStack = [];
    this.meta = { rev: 0, dirty: false }; this.seq++;
  }
  // Copy content into a new size (used when the mixing area is resized).
  resize(w, h) {
    const old = this.copy();
    this.reset(w, h);
    this.bctx.drawImage(old, 0, 0);
  }
}

// bytes a step holds
function weigh(e) {
  if (e.group) return e.group.reduce((n, s) => n + weigh(s), 0);
  if (e.layers) return 200 + Object.values(e.content).reduce((n, c) => n + c.bytes, 0);
  return e.bytes;
}
// CSS blend modes and canvas compositing share their names, but normal is source-over
const blendOp = (b) => (!b || b === 'normal' ? 'source-over' : b);
