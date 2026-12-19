// "Pigment mix": colours mixed the way paint mixes, so blue + yellow makes green.
//
// Each colour is turned into a smooth reflectance curve over 12 bands of the spectrum
// (short → long wavelengths), built from three overlapping curves, one per linear-RGB
// primary, that add up to 1 (so white reflects everything and black nothing).
// Mixing takes the weighted geometric mean of the two curves, as subtractive pigments do,
// and the result is projected back onto the three curves to get RGB.
// Because the curves overlap, blue's and yellow's reflectances meet in the green bands.

const B = [1, 1, 0.97, 0.85, 0.55, 0.25, 0.08, 0.02, 0, 0, 0, 0];
const G = [0, 0, 0.03, 0.15, 0.45, 0.73, 0.87, 0.78, 0.4, 0.12, 0.03, 0];
const R = B.map((b, i) => 1 - b - G[i]);
const N = B.length;
const BASIS = [R, G, B];
const EPS = 1e-3;

// inverse Gram matrix, to project a reflectance curve back onto the basis
const GINV = (() => {
  const m = BASIS.map((p) => BASIS.map((q) => p.reduce((s, v, i) => s + v * q[i], 0)));
  const [[a, b, c], [d, e, f], [g, h, k]] = m;
  const A = e * k - f * h, Bc = -(d * k - f * g), C = d * h - e * g;
  const det = a * A + b * Bc + c * C;
  return [
    [A / det, -(b * k - c * h) / det, (b * f - c * e) / det],
    [Bc / det, (a * k - c * g) / det, -(a * f - c * d) / det],
    [C / det, -(a * h - b * g) / det, (a * e - b * d) / det],
  ];
})();

const LIN = new Float64Array(256).map((_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
// linear → sRGB 0–255, looked up on sqrt(x) so the darks keep their precision
const ENC = new Float64Array(4097).map((_, i) => {
  const x = (i / 4096) ** 2;
  return 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
});
const enc = (x) => (x <= 0 ? 0 : x >= 1 ? 255 : ENC[(Math.sqrt(x) * 4096 + 0.5) | 0]);

// e^x for the logs used here, which run from log(EPS) up to 0, from a table
const EXP_N = 16384, EXP_K = EXP_N / -Math.log(EPS);
const EXP = new Float32Array(EXP_N + 2).map((_, i) => Math.exp(-i / EXP_K));

// A mixing space turns a colour into a vector whose plain weighted average is the mix.
// Pigment averages log-reflectance (a geometric mean of reflectances); digital averages RGB.
export const PIGMENT = {
  n: N,
  to(r, g, b, out, o = 0) {
    const lr = LIN[r], lg = LIN[g], lb = LIN[b];
    for (let i = 0; i < N; i++) out[o + i] = Math.log(Math.max(EPS, lr * R[i] + lg * G[i] + lb * B[i]));
  },
  from(v, out, o = 0) {
    let p0 = 0, p1 = 0, p2 = 0;
    for (let i = 0; i < N; i++) {
      const e = EXP[(v[o + i] * -EXP_K + 0.5) | 0];
      p0 += e * R[i]; p1 += e * G[i]; p2 += e * B[i];
    }
    for (let i = 0; i < 3; i++) out[i] = enc(GINV[i][0] * p0 + GINV[i][1] * p1 + GINV[i][2] * p2);
  },
};
// The same two conversions for the graphics chip; the twelve bands travel as three vec4s.
const glsl = (a) => [0, 4, 8].map((i) => `vec4(${a.slice(i, i + 4).map((v) => v.toFixed(6)).join()})`);
const [R3, G3, B3] = BASIS.map(glsl);
export const GLSL_PIGMENT = `
vec3 toLin(vec3 c){return mix(c/12.92,pow((c+.055)/1.055,vec3(2.4)),step(.04045,c));}
vec3 toSrgb(vec3 c){c=clamp(c,0.,1.);return mix(c*12.92,1.055*pow(c,vec3(1./2.4))-.055,step(.0031308,c));}
void toPigment(vec3 c,out vec4 a,out vec4 b,out vec4 d){c=toLin(clamp(c,0.,1.));
${['a', 'b', 'd'].map((v, i) => `${v}=log(max(vec4(${EPS}),c.r*${R3[i]}+c.g*${G3[i]}+c.b*${B3[i]}));`).join('')}}
vec3 fromPigment(vec4 a,vec4 b,vec4 d){a=exp(a);b=exp(b);d=exp(d);
vec3 p=vec3(${[R3, G3, B3].map((V) => `dot(a,${V[0]})+dot(b,${V[1]})+dot(d,${V[2]})`).join(',')});
return toSrgb(vec3(${GINV.map((r) => `dot(p,vec3(${r.map((v) => v.toFixed(6)).join()}))`).join(',')}));}`;
export const DIGITAL = {
  n: 3,
  to(r, g, b, out, o = 0) { out[o] = r; out[o + 1] = g; out[o + 2] = b; },
  from(v, out, o = 0) { out[0] = v[o]; out[1] = v[o + 1]; out[2] = v[o + 2]; },
};

// Mix `{r,g,b}` colours: t = 0 gives a, t = 1 gives b.
export function pigmentMix(a, b, t) {
  const A = new Float64Array(N), Z = new Float64Array(N), out = [0, 0, 0];
  PIGMENT.to(a.r, a.g, a.b, A); PIGMENT.to(b.r, b.g, b.b, Z);
  PIGMENT.from(A.map((v, i) => v + (Z[i] - v) * t), out);
  const [r, g, bl] = out.map(Math.round);
  return { r, g, b: bl };
}
