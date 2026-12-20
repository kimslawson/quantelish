// Colour helpers. Colours are {r,g,b} 0–255; HSB is {h 0–360, s 0–100, v 0–100}.

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function rgbToHsv({ r, g, b }) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max ? (d / max) * 100 : 0, v: max * 100 };
}

export function hsvToRgb({ h, s, v }) {
  h = ((h % 360) + 360) % 360; s /= 100; v /= 100;
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  const [r, g, b] =
    h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] :
    h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return { r: Math.round((r + m) * 255), g: Math.round((g + m) * 255), b: Math.round((b + m) * 255) };
}

export const toCss = ({ r, g, b }) => `rgb(${r},${g},${b})`;

export const toHex = ({ r, g, b }) =>
  '#' + [r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('').toUpperCase();

export function fromHex(hex) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  let s = m[1];
  if (s.length === 3) s = [...s].map((c) => c + c).join('');
  const n = parseInt(s, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

export const sameColour = (a, b) => a && b && a.r === b.r && a.g === b.g && a.b === b.b;

// Relative luminance, for choosing legible text over a colour chip.
export const isLight = ({ r, g, b }) => 0.2126 * r + 0.7152 * g + 0.0722 * b > 150;

// ----- HWB (hue, whiteness, blackness; 0–100) -----
export function rgbToHwb(c) {
  const { h, s, v } = rgbToHsv(c);
  return { h, w: ((100 - s) * v) / 100, b: 100 - v };
}
export function hwbToRgb({ h, w, b }) {
  w /= 100; b /= 100;
  if (w + b >= 1) { const g = Math.round((w / (w + b)) * 255); return { r: g, g, b: g }; }
  const v = 1 - b, s = 1 - w / v;
  return hsvToRgb({ h, s: s * 100, v: v * 100 });
}

// ----- CMYK (naive device-independent; 0–100) -----
export function rgbToCmyk({ r, g, b }) {
  r /= 255; g /= 255; b /= 255;
  const k = 1 - Math.max(r, g, b);
  if (k >= 1) return { c: 0, m: 0, y: 0, k: 100 };
  return { c: ((1 - r - k) / (1 - k)) * 100, m: ((1 - g - k) / (1 - k)) * 100, y: ((1 - b - k) / (1 - k)) * 100, k: k * 100 };
}
export function cmykToRgb({ c, m, y, k }) {
  const K = 1 - k / 100;
  return { r: Math.round(255 * (1 - c / 100) * K), g: Math.round(255 * (1 - m / 100) * K), b: Math.round(255 * (1 - y / 100) * K) };
}

// ----- OKLCH (Björn Ottosson's OKLab; l 0–100, c 0–~0.37, h 0–360) -----
const toLin = (c) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (x) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);

export function rgbToOklch({ r, g, b }) {
  r = toLin(r); g = toLin(g); b = toLin(b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  let h = (Math.atan2(B, A) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { l: L * 100, c: Math.hypot(A, B), h };
}

function oklchToLinear(L, C, H) {
  const a = C * Math.cos((H * Math.PI) / 180), b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}
const inGamut = (rgb) => rgb.every((v) => v >= -1e-4 && v <= 1 + 1e-4);

// The most chroma a colour of this lightness and hue can have on an ordinary screen.
export function oklchMost(l, h) {
  const L = clamp(l / 100, 0, 1), fits = (c) => oklchToLinear(L, c, h).every((v) => v >= -1e-7 && v <= 1 + 1e-7);
  let lo = 0, hi = 0.4;
  for (let i = 0; i < 18; i++) { const mid = (lo + hi) / 2; if (fits(mid)) lo = mid; else hi = mid; }
  return lo;
}

// Colours outside sRGB keep their lightness and hue and lose chroma until they fit.
export function oklchToRgb({ l, c, h }) {
  const L = clamp(l / 100, 0, 1);
  let rgb = oklchToLinear(L, c, h);
  if (!inGamut(rgb)) {
    let lo = 0, hi = c;
    for (let i = 0; i < 20; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(oklchToLinear(L, mid, h))) lo = mid; else hi = mid;
    }
    rgb = oklchToLinear(L, lo, h);
  }
  const [r, g, b] = rgb.map((v) => Math.round(255 * toSrgb(clamp(v, 0, 1))));
  return { r, g, b };
}
