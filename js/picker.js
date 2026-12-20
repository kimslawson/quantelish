// Drawing for the Colour tab's coloured sliders and its 2D colour areas.
// A colour is a set of named values ({ hue, sat, bri }…); `to` turns one into { r, g, b }.

import { toCss } from './colour.js';

export const EDGE = 5; // px at each end of a slider or area past which the marker doesn't go

// What each system's area shows: two values across and up (or down), and sliders for the rest.
// RGB and CMYK have no one value that stands apart the way hue does, so theirs is a chart of
// every combination, like a printer's tint chart: each tile runs through two values, and the
// tiles step through the others.
export const AREAS = {
  hsb: { x: 'sat', y: 'bri', rest: ['hue'] },
  hwb: { x: 'white', y: 'black', down: true, rest: ['hue'] },
  oklch: { x: 'light', y: 'chroma', rest: ['okhue'], high: 0.33 }, // no screen colour has more chroma than that
  rgb: {
    x: 'red', y: 'green', rest: [], cols: 6, rows: 3, // blue in 18 steps, reading across
    tile: (c, r) => ({ blue: ((r * 6 + c) / 17) * 255 }),
    find: (v) => { const n = Math.round((v.blue / 255) * 17); return [n % 6, Math.floor(n / 6)]; },
  },
  cmyk: {
    x: 'cyan', y: 'magenta', rest: [], cols: 6, rows: 4, // yellow in 6 steps across, black in 4 down
    tile: (c, r) => ({ yellow: c * 20, key: r * 25 }),
    find: (v) => [Math.round(v.yellow / 20), Math.min(3, Math.round(v.key / 25))],
  },
};

// CSS for a slider's body: every colour that moving it would give, the other values staying put.
export function band(to, values, key, max) {
  const n = 18, stops = [];
  for (let i = 0; i <= n; i++) stops.push(`${toCss(to({ ...values, [key]: (max * i) / n }))} calc(${EDGE}px + (100% - ${EDGE * 2}px) * ${(i / n).toFixed(4)})`);
  return `linear-gradient(90deg, ${stops.join(', ')})`;
}

// Where a pointer is along a slider or an area's side, 0 to 1, and the CSS to put a marker there.
export const along = (at, from, length) => Math.min(1, Math.max(0, (at - from - EDGE) / (length - EDGE * 2)));
export const place = (p) => `calc(${EDGE}px + (100% - ${EDGE * 2}px) * ${p.toFixed(4)})`;

// Fill a canvas with an area. If `most` gives a limit to y for each x, what's past it is left
// see-through, with a soft edge.
export function paintArea(canvas, w, h, { x, y, down }, to, values, max, most) {
  const W = (canvas.width = Math.max(2, Math.round(w / 1.5))), H = (canvas.height = Math.max(2, Math.round(h / 1.5)));
  const g = canvas.getContext('2d'), step = (max[y] * 1.5) / (h - EDGE * 2), img = g.createImageData(W, H), d = img.data, v = { ...values };
  const tops = most && Array.from({ length: W }, (_, i) => most(max[x] * along(((i + 0.5) / W) * w, 0, w)));
  for (let j = 0, k = 0; j < H; j++) {
    const up = along(((j + 0.5) / H) * h, 0, h);
    const here = (v[y] = max[y] * (down ? up : 1 - up));
    for (let i = 0; i < W; i++, k += 4) {
      v[x] = max[x] * along(((i + 0.5) / W) * w, 0, w);
      const cover = tops ? Math.min(1, Math.max(0, (tops[i] - here) / step + 0.5)) : 1;
      if (!cover) continue;
      if (tops) v[y] = Math.min(here, tops[i]);
      const c = to(v);
      d[k] = c.r; d[k + 1] = c.g; d[k + 2] = c.b; d[k + 3] = cover * 255;
    }
  }
  g.putImageData(img, 0, 0);
}

// ----- charts -----
const GAP = 2; // px between tiles
// The tile under a point, and how far across and up it the point is. `stay` keeps to one tile.
export function inChart({ cols, rows }, px, py, w, h, stay) {
  const tw = w / cols, th = h / rows, keep = (v, n) => Math.min(n - 1, Math.max(0, v));
  const [c, r] = stay || [keep(Math.floor(px / tw), cols), keep(Math.floor(py / th), rows)];
  const part = (at, size) => Math.min(1, Math.max(0, (at - GAP / 2 - 1) / (size - GAP - 2)));
  return { tile: [c, r], across: part(px - c * tw, tw), up: 1 - part(py - r * th, th) };
}
export function chartSpot({ cols, rows }, [c, r], across, up, w, h) {
  const tw = w / cols, th = h / rows;
  return [c * tw + GAP / 2 + 1 + across * (tw - GAP - 2), r * th + GAP / 2 + 1 + (1 - up) * (th - GAP - 2)];
}
export function paintChart(canvas, w, h, area, to, max, scale) {
  const W = (canvas.width = Math.round(w * scale)), H = (canvas.height = Math.round(h * scale));
  const g = canvas.getContext('2d'), img = g.createImageData(W, H), d = img.data, tw = w / area.cols, th = h / area.rows;
  for (let j = 0, k = 0; j < H; j++) for (let i = 0; i < W; i++, k += 4) {
    const px = (i + 0.5) / scale, py = (j + 0.5) / scale, ix = px % tw, iy = py % th;
    if (ix < GAP / 2 || ix > tw - GAP / 2 || iy < GAP / 2 || iy > th - GAP / 2) continue;
    const { tile, across, up } = inChart(area, px, py, w, h), c = to({ [area.x]: across * max[area.x], [area.y]: up * max[area.y], ...area.tile(...tile) });
    d[k] = c.r; d[k + 1] = c.g; d[k + 2] = c.b; d[k + 3] = 255;
  }
  g.putImageData(img, 0, 0);
}
