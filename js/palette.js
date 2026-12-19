// The palette strip: stored swatches, a mixing area, brush-size presets, and the colour
// stack (previous / current / next).
//
//   tap a swatch          → take its colour
//   hold a swatch         → store the current colour in it
//   drag in the mix area  → paint with the mixing brush
//   tap in the mix area   → take the colour under your finger
//   prev / next           → step back and forward through the colours you've used
//
// The mixing brush is the picture's brush, with the same size, softness and digital / pigment
// mixing. Wash and restore have nothing to work on here, so they paint instead.

import { Surface } from './brush.js';
import { pannable } from './pan.js';
import { encodePNG, loadMix, saveMix } from './files.js';
import { toCss, isLight, toHex } from './colour.js';

export const SIZES = [3, 8, 20, 48, 120];
const MIXABLE = new Set(['paint', 'airbrush', 'chalk', 'pencil', 'smudge', 'eraser']);

export function defaultSwatches() {
  const greys = [0, 36, 73, 109, 146, 182, 219, 255].map((v) => ({ r: v, g: v, b: v }));
  const hues = [
    [214, 40, 40], [240, 128, 32], [244, 208, 48], [64, 160, 72],
    [40, 176, 192], [40, 72, 200], [120, 56, 168], [216, 64, 152],
  ].map(([r, g, b]) => ({ r, g, b }));
  const earth = [
    [92, 52, 32], [150, 96, 60], [214, 176, 132], [240, 224, 200],
    [40, 56, 40], [24, 36, 72], [180, 40, 32], [250, 244, 232],
  ].map(([r, g, b]) => ({ r, g, b }));
  return [...greys, ...hues, ...earth, ...Array(8).fill(null)];
}

export class Palette {
  constructor(el, app) {
    this.el = el; this.app = app;
    this.dpr = Math.min(window.devicePixelRatio || 1, 3);
    el.innerHTML = `
      <div class="pal-swatches"></div>
      <div class="pal-mix"><div class="pal-mix-view"><div class="pal-mix-stage"></div></div><button class="pal-clean" type="button">clean</button></div>
      <div class="pal-sizes">${SIZES.map((s) => `<button type="button" data-size="${s}"><i style="--d:${Math.max(3, Math.round(Math.sqrt(s) * 3.2))}px"></i></button>`).join('')}</div>
      <div class="pal-current">
        <button type="button" class="pal-step" data-step="-1"><span>‹ prev</span></button>
        <div class="pal-cur"><span></span></div>
        <button type="button" class="pal-step" data-step="1"><span>next ›</span></button>
      </div>`;
    // the strip lives inside the picture viewport: keep its touches to itself
    for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'wheel'])
      el.addEventListener(t, (e) => e.stopPropagation());
    this.swEl = el.querySelector('.pal-swatches');
    this.mixView = el.querySelector('.pal-mix-view');
    this.mixEl = el.querySelector('.pal-mix-stage');
    this.renderSwatches();
    this.bindSwatches();
    this.bindMix();
    el.querySelector('.pal-sizes').addEventListener('click', (e) => {
      const b = e.target.closest('[data-size]');
      if (b) app.set({ size: +b.dataset.size });
    });
    el.querySelector('.pal-current').addEventListener('click', (e) => {
      const b = e.target.closest('[data-step]');
      if (b) app.stepColour(+b.dataset.step);
    });
    el.querySelector('.pal-clean').addEventListener('click', async () => {
      const ok = await app.confirm({
        title: 'Clean the mixing area?',
        body: 'All the paint in the mixing area will be wiped. This can\'t be undone.',
        ok: 'Clean',
      });
      if (ok) this.clean();
    });
  }

  get open() { return this.el.classList.contains('open'); }

  toggle(force) {
    const open = force ?? !this.open;
    this.el.classList.toggle('open', open);
    if (open) this.ensureMix();
    this.app.refresh();
  }

  // ----- swatches -----
  renderSwatches() {
    const sw = this.app.state.swatches;
    this.swEl.innerHTML = sw.map((c, i) =>
      `<button type="button" data-i="${i}" class="${c ? '' : 'empty'}" style="${c ? `background:${toCss(c)}` : ''}"></button>`).join('');
  }

  bindSwatches() {
    let timer = null, target = null, stored = false;
    this.swEl.addEventListener('contextmenu', (e) => e.preventDefault());
    this.swEl.addEventListener('pointerdown', (e) => {
      target = e.target.closest('[data-i]');
      if (!target) return;
      stored = false;
      clearTimeout(timer);
      timer = setTimeout(() => {
        const i = +target.dataset.i;
        this.app.state.swatches[i] = { ...this.app.state.colour };
        this.app.save();
        this.renderSwatches();
        const b = this.swEl.querySelector(`[data-i="${i}"]`);
        b.classList.add('stored');
        setTimeout(() => b.classList.remove('stored'), 500);
        stored = true;
      }, 450);
    });
    const cancel = () => clearTimeout(timer);
    this.swEl.addEventListener('pointerleave', cancel);
    this.swEl.addEventListener('pointercancel', cancel);
    this.swEl.addEventListener('pointerup', (e) => {
      clearTimeout(timer);
      if (stored || !target) return;
      const c = this.app.state.swatches[+target.dataset.i];
      if (c) this.app.setColour(c, true);
      target = null;
    });
  }

  // ----- mixing area -----
  // The mixing area is a sheet of paper behind a window. The paper grows to fill a bigger
  // window but never shrinks, so nothing painted on it is lost: a small window pans over it.
  ensureMix() {
    const r = this.mixView.getBoundingClientRect();
    const w = Math.round(r.width * this.dpr), h = Math.round(r.height * this.dpr);
    if (w < 2 || h < 2) return;
    if (!this.mix) {
      this.mix = new Surface(this.mixEl, w, h, { history: false });
      this.restoreMix();
    }
    this.growMix(w, h);
  }
  async restoreMix() {
    try {
      const blob = await loadMix();
      if (!blob) return;
      const img = await createImageBitmap(blob), g = this.mix.bctx;
      this.growMix(img.width, img.height);
      g.save(); g.globalCompositeOperation = 'destination-over'; // under anything painted meanwhile
      g.drawImage(img, 0, 0); g.restore();
      img.close();
    } catch { /* storage unavailable: start clean */ }
  }
  growMix(w, h) {
    const m = this.mix;
    if (w > m.w || h > m.h) { m.cancelStroke(); m.resize(Math.max(w, m.w), Math.max(h, m.h)); }
    this.mixEl.style.width = m.w / this.dpr + 'px';
    this.mixEl.style.height = m.h / this.dpr + 'px';
    this.pan.edges();
  }

  clean() {
    if (!this.mix) return;
    this.mix.wipe();
    clearTimeout(this.saveT);
    saveMix(null).catch(() => {});
  }

  persistMix() {
    clearTimeout(this.saveT);
    this.saveT = setTimeout(async () => {
      try { await saveMix(await encodePNG(this.mix.base)); } catch { /* storage unavailable or full */ }
    }, 600);
  }

  bindMix() {
    const el = this.mixEl;
    let active = null;
    this.pan = pannable(this.mixView, {
      cancel: () => { if (active) { this.mix.cancelStroke(); active = null; } },
    });
    const pt = (e) => {
      const r = el.getBoundingClientRect();
      return {
        x: (e.clientX - r.left) * this.dpr,
        y: (e.clientY - r.top) * this.dpr,
        pressure: e.pointerType === 'pen' ? Math.max(0.05, e.pressure || 0.5) : 1,
      };
    };
    el.addEventListener('pointerdown', (e) => {
      if (active || !this.mix) return;
      el.setPointerCapture(e.pointerId);
      const p = pt(e);
      active = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), moved: false };
      this.mix.beginStroke(this.brush(), p);
    });
    el.addEventListener('pointermove', (e) => {
      if (!active || e.pointerId !== active.id) return;
      if (Math.hypot(e.clientX - active.x, e.clientY - active.y) > 6) active.moved = true;
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ev of evs.length ? evs : [e]) this.mix.strokeTo(pt(ev));
    });
    const up = (e) => {
      if (!active || e.pointerId !== active.id) return;
      const quick = !active.moved && performance.now() - active.t < 350;
      if (quick || e.type === 'pointercancel') {
        // a tap picks rather than paints
        this.mix.cancelStroke();
        if (quick) { const p = pt(e); this.app.setColour(this.mix.pick(p.x, p.y, 2), true); }
      } else {
        this.mix.endStroke();
        this.persistMix();
      }
      active = null;
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  }

  brush() {
    const b = this.app.brush();
    return MIXABLE.has(b.tool) ? b : { ...b, tool: 'paint' };
  }

  refresh() {
    const { colour, size, stack, si } = this.app.state;
    const cur = this.el.querySelector('.pal-cur');
    cur.style.background = toCss(colour);
    cur.querySelector('span').textContent = toHex(colour);
    cur.classList.toggle('light', isLight(colour));
    for (const b of this.el.querySelectorAll('[data-step]')) {
      const c = stack[si + +b.dataset.step];
      b.classList.toggle('none', !c);
      b.classList.toggle('light', !!c && isLight(c));
      b.style.background = c ? toCss(c) : '';
    }
    for (const b of this.el.querySelectorAll('[data-size]')) b.classList.toggle('on', +b.dataset.size === Math.round(size));
  }
}
