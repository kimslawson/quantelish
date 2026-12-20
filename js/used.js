// Which colours a picture uses, and finding one near where a finger is.
//
// Colours are sorted into boxes 8 levels wide in red, green and blue. Each box that's used
// stands for one colour, the commonest in it, so everything offered is really in the picture.
//
// Thin paint is stored less exactly, the more so for being built up from many faint dabs. So
// solid paint is counted first, and thinner paint only adds colours that aren't just a poor
// reading of one already found.

const FEW = 4; // a box needs this many pixels, at the reduced size, to count
// How strong the paint is, of 255, and the most its colour was measured to be out by.
const STRENGTHS = [[250, 3], [160, 6], [80, 16], [40, 34]]; // anything thinner is ignored

export function coloursIn(canvas) {
  const k = Math.min(1, Math.sqrt(1.2e6 / (canvas.width * canvas.height))), c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(canvas.width * k)); c.height = Math.max(1, Math.round(canvas.height * k));
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingEnabled = false; // pick pixels out; averaging them would invent colours
  g.drawImage(canvas, 0, 0, c.width, c.height);
  const px = new Uint32Array(g.getImageData(0, 0, c.width, c.height).data.buffer), found = [];
  STRENGTHS.forEach(([from, off], tier) => {
    const to = tier ? STRENGTHS[tier - 1][0] : 256, count = new Uint32Array(32768), pick = new Uint32Array(32768), votes = new Int32Array(32768);
    for (const p of px) {
      const a = p >>> 24;
      if (a < from || a >= to) continue;
      const rgb = p & 0xffffff, box = ((p & 0xf8) << 7) | ((p >> 6) & 0x3e0) | ((p >> 19) & 0x1f);
      count[box]++;
      if (votes[box] === 0) { pick[box] = rgb; votes[box] = 1; } else votes[box] += pick[box] === rgb ? 1 : -1;
    }
    const boxes = [];
    for (let i = 0; i < 32768; i++) if (count[i] >= FEW) boxes.push(i);
    for (const i of boxes.sort((a, b) => count[b] - count[a])) {
      const r = pick[i] & 255, g = (pick[i] >> 8) & 255, b = pick[i] >> 16;
      if (!found.some((f) => Math.abs(f.r - r) <= off && Math.abs(f.g - g) <= off && Math.abs(f.b - b) <= off)) found.push({ r, g, b });
    }
  });
  return found;
}

const apart = (a, b) => (a.r - b.r) ** 2 + (a.g - b.g) ** 2 + (a.b - b.b) ** 2;

// A slider cut into slots. Each holds the used colour with that value that's most like the
// current one, or nothing.
export const SLOTS = 52;
export function slotsFor(colours, values, key, max, current) {
  const slots = Array(SLOTS).fill(null), best = Array(SLOTS).fill(Infinity);
  colours.forEach((c, i) => {
    const s = Math.min(SLOTS - 1, Math.max(0, Math.floor((values[i][key] / max) * SLOTS))), d = apart(c, current);
    if (d < best[s]) { best[s] = d; slots[s] = c; }
  });
  return slots;
}
// The nearest used slot to p (0 to 1), no more than `within` of the slider away; or, with
// `step`, the next one that way.
export function slotNear(slots, p, within = 1, step = 0) {
  const at = Math.min(SLOTS - 1, Math.max(0, Math.floor(p * SLOTS)));
  if (step) { for (let s = at + step; s >= 0 && s < SLOTS; s += step) if (slots[s]) return slots[s]; return null; }
  for (let d = 0; d / SLOTS <= within && d < SLOTS; d++) { if (slots[at - d]) return slots[at - d]; if (slots[at + d]) return slots[at + d]; }
  return null;
}
