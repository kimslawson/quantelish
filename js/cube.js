// Visualizations of RGB and CMYK that show one slice of the colour cube at a time, with a slider
// to move the slice. To add one, add it to CUBES: the menu's viz button steps through them all.
//
// Colours here are [red, green, blue] from 0 to 1. The cube is seen from its white corner, blue
// up. Every colour along one line of sight shares p and q, -1 to 1 across and up the box:
// p = green - red, q = blue - the middle of those two. A slice says how far along it to stop.

const see = (p, q, t, to = []) => { to[0] = t; to[1] = t + p; to[2] = t + p / 2 + q; return to; };
const spot = ([r, g, b]) => [g - r, b - (r + g) / 2];
const most = (c) => Math.max(c[0], c[1], c[2]), least = (c) => Math.min(c[0], c[1], c[2]), mean = (c) => (c[0] + c[1] + c[2]) / 3;
const percent = (v) => Math.round(v * 100) + '%';

// level  which slice a colour is in, 0 (black) to 1 (white)
// ray    the colour at (p, q), before `tone`; written into `to`, if given, as it's done for every pixel
// off    how far that is past the edge of the slice; below 0, it's on it
// tone   what the slice does to it: the amount to multiply it by
// spot   where a colour is; `base` is the one it was slid from
// slide  a colour taken to another slice, keeping its character
// label, show   the slider's name and number, for each system
export const CUBES = {
  // The three outer faces come off layer by layer. It's brightness in RGB; in CMYK it's K.
  peeled: {
    level: most,
    ray: (p, q, L, to) => see(p, q, 1 - Math.max(0, p, p / 2 + q), to),
    off: (c) => -least(c),
    tone: (L) => L,
    spot: (c, base) => { const m = most(base); return m ? spot(base.map((v) => v / m)) : [0, 0]; },
    slide: (c, L) => { const m = most(c); return c.map((v) => (m ? (v / m) * L : L)); },
    label: { rgb: 'bright', cmyk: 'K' },
    show: { rgb: percent, cmyk: (L) => percent(1 - L) },
  },
  // Square across the line from black to white: in a slice, the three add up to the same total.
  cut: {
    level: mean,
    ray: (p, q, L, to) => see(p, q, L - p / 2 - q / 3, to),
    off: (c) => Math.max(-least(c), most(c) - 1),
    tone: () => 1,
    spot,
    slide: (c, L) => { // paler if that's what it takes to fit
      const m = mean(c), d = c.map((v) => v - m), k = Math.min(1, ...d.map((v) => (v > 0 ? (1 - L) / v : v < 0 ? L / -v : 1)));
      return d.map((v) => L + v * k);
    },
    label: { rgb: 'light', cmyk: 'ink' },
    show: { rgb: percent, cmyk: (L) => percent((1 - L) * 3) },
  },
};
export const VIZ = ['chart', ...Object.keys(CUBES)];

// The colour at (p, q) of a slice, or the nearest towards the middle. Also what to slide from.
export function atSpot(way, p, q, L) {
  let k = 1;
  if (way.off(way.ray(p, q, L)) > 1e-9) {
    let lo = 0, hi = 1;
    for (let i = 0; i < 16; i++) { const mid = (lo + hi) / 2; if (way.off(way.ray(p * mid, q * mid, L)) > 1e-9) hi = mid; else lo = mid; }
    k = lo;
  }
  const base = way.ray(p * k, q * k, L).map((v) => Math.min(1, Math.max(0, v)));
  return { c: base.map((v) => v * way.tone(L)), base };
}

// Fill a canvas with a slice, or with its shape in one plain grey. The edges are soft.
export function paintCube(canvas, w, h, scale, way, L, plain) {
  const W = (canvas.width = Math.round(w * scale)), H = (canvas.height = Math.round(h * scale));
  const g = canvas.getContext('2d'), img = g.createImageData(W, H), d = img.data, step = 2 / Math.min(W, H), c = [0, 0, 0], tone = way.tone(L) * 255;
  for (let j = 0, k = 0; j < H; j++) for (let i = 0; i < W; i++, k += 4) {
    way.ray(((i + 0.5) / W) * 2 - 1, 1 - ((j + 0.5) / H) * 2, L, c);
    const cover = 0.5 - way.off(c) / step;
    if (cover <= 0) continue;
    // the array rounds these and keeps them from 0 to 255
    if (plain) d[k] = d[k + 1] = d[k + 2] = plain; else { d[k] = c[0] * tone; d[k + 1] = c[1] * tone; d[k + 2] = c[2] * tone; }
    d[k + 3] = cover * 255;
  }
  g.putImageData(img, 0, 0);
}
