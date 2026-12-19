// Painting on the graphics chip, with WebGL 2.
//
// The general part: one shared context, programs, half-float textures, and "passes" that run a
// shader over a rectangle and write one or more textures at once. Pictures stay ordinary 2D
// canvases: load() takes one in, and show() puts a rectangle back onto one. Undo, saving and
// the other tools needn't know any of this exists.
//
// Textures hold rows top first, like canvases, with colour premultiplied by coverage.

import { GLSL_PIGMENT } from './pigment.js';

const PART = 512;  // pictures are loaded in squares this size, as the brush reaches them
const REST = 15000; // ms without a stroke before the textures are given back
const VIEW = 1024; // results go back to the page in pieces up to this size
let shared;        // undefined until first asked for; null if this browser can't

export function gpu() {
  if (shared !== undefined) return shared;
  try { shared = new Gpu(); } catch { shared = null; }
  return shared;
}

class Gpu {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = VIEW;
    const gl = (this.gl = this.canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, premultipliedAlpha: true, powerPreference: 'high-performance' }));
    if (!gl || !(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))) throw new Error('not supported');
    // iPads take the context away from apps in the background; the next stroke gets a new one
    this.canvas.addEventListener('webglcontextlost', () => { shared = undefined; });
    this.programs = new Map();
    this.fbo = gl.createFramebuffer();
    gl.bindVertexArray(gl.createVertexArray());
    gl.disable(gl.BLEND);
  }

  get lost() { return this.gl.isContextLost(); }

  texture(w, h) {
    const { gl } = this, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    return { t, w, h };
  }
  free(...textures) { for (const x of textures) if (x) this.gl.deleteTexture(x.t); }

  // Copy a rectangle of a 2D canvas into the same place in a texture.
  load(tex, canvas, { x, y, w, h }) {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, tex.t);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, x); gl.pixelStorei(gl.UNPACK_SKIP_ROWS, y);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, w, h, gl.RGBA, gl.HALF_FLOAT, canvas);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0); gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
  }

  program(body) {
    let p = this.programs.get(body);
    if (p) return p;
    const { gl } = this;
    const compile = (type, text) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, '#version 300 es\nprecision highp float;precision highp int;precision highp sampler2D;\n' + text); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const id = gl.createProgram();
    gl.attachShader(id, compile(gl.VERTEX_SHADER, 'void main(){vec2 p=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);gl_Position=vec4(p,0,1);}'));
    gl.attachShader(id, compile(gl.FRAGMENT_SHADER, body));
    gl.linkProgram(id);
    if (!gl.getProgramParameter(id, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(id));
    p = { id, at: new Map() };
    for (let i = 0; i < gl.getProgramParameter(id, gl.ACTIVE_UNIFORMS); i++) {
      const u = gl.getActiveUniform(id, i), name = u.name.replace(/\[0\]$/, '');
      p.at.set(name, { type: u.type, loc: gl.getUniformLocation(id, u.name) });
    }
    this.programs.set(body, p);
    return p;
  }

  // Run a shader over w × h pixels, from 0,0, into the textures in `into` (or the context's own
  // canvas if there are none). Uniforms are numbers, arrays, or textures.
  pass(body, uniforms, into, w, h) {
    const { gl } = this, p = this.program(body);
    gl.useProgram(p.id);
    let unit = 0;
    for (const [name, v] of Object.entries(uniforms)) {
      const u = p.at.get(name);
      if (!u) continue;
      if (v?.t) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, v.t); gl.uniform1i(u.loc, unit++); }
      else if (u.type === gl.FLOAT) gl.uniform1f(u.loc, v);
      else if (u.type === gl.INT || u.type === gl.BOOL) gl.uniform1i(u.loc, v);
      else if (u.type === gl.INT_VEC2) gl.uniform2iv(u.loc, v);
      else if (u.type === gl.FLOAT_VEC4) gl.uniform4fv(u.loc, v);
      else throw new Error('uniform type of ' + name);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, into ? this.fbo : null);
    if (into) this.attach(into);
    gl.viewport(0, 0, w, h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  attach(into) {
    const { gl } = this;
    for (let i = 0; i < Math.max(into.length, this.attached || 0); i++)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, into[i]?.t ?? null, 0);
    gl.drawBuffers(into.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    this.attached = into.length;
  }
  // After a pass: copy part of its first output into another texture.
  copyTo(tex, x, y, fromX, fromY, w, h) {
    const { gl } = this;
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.bindTexture(gl.TEXTURE_2D, tex.t);
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, x, y, fromX, fromY, w, h);
  }

  // Put a rectangle of a texture onto a 2D canvas, replacing what was there.
  show(tex, ctx, { x, y, w, h }) {
    if (this.lost) return; // it would show as bare paper
    for (let Y = y; Y < y + h; Y += VIEW) for (let X = x; X < x + w; X += VIEW) {
      const W = Math.min(VIEW, x + w - X), H = Math.min(VIEW, y + h - Y);
      this.pass(`uniform sampler2D tex;uniform ivec2 at;uniform int high;out vec4 o;
        void main(){ivec2 p=ivec2(gl_FragCoord.xy);o=texelFetch(tex,at+ivec2(p.x,high-1-p.y),0);}`, { tex, at: [X, Y], high: H }, null, W, H);
      ctx.clearRect(X, Y, W, H);
      ctx.drawImage(this.canvas, 0, VIEW - H, W, H, X, Y, W, H);
    }
  }
  // Wait until everything asked for so far has been done (for measuring).
  finish() { const { gl } = this; gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); }
}

// ----- smudge -----
// The same recipe as the one in brush.js. The finger carries a patch of paint: twelve pigment
// values and a coverage per pixel, in four textures, next to the picture itself.
const CARRY = 'uniform sampler2D c0,c1,c2,c3;';
const OUT = 'layout(location=0) out vec4 paint;layout(location=1) out vec4 o0;layout(location=2) out vec4 o1;layout(location=3) out vec4 o2;layout(location=4) out vec4 o3;';
const SPACE = `${GLSL_PIGMENT}
uniform bool pigment;
void vec(vec3 c,out vec4 a,out vec4 b,out vec4 d){if(pigment)toPigment(c,a,b,d);else{a=vec4(c,0);b=d=vec4(0);}}
vec3 col(vec4 a,vec4 b,vec4 d){return pigment?fromPigment(a,b,d):a.rgb;}
`;
const PICK_UP = `${SPACE}${OUT}uniform sampler2D pic;uniform ivec2 at,size;
void main(){vec4 p=texelFetch(pic,clamp(at+ivec2(gl_FragCoord.xy),ivec2(0),size-1),0);
vec(p.a>0.?p.rgb/p.a:vec3(0),o0,o1,o2);o3=vec4(p.a);paint=p;}`;
// One step of the drag. `went` is how far the finger came since the last one. Over that stretch
// the carried paint slid across each pixel, and the picture slid under the finger, so both are
// averaged along it: that's what keeps separate steps from showing.
const DAB = `${SPACE}${OUT}${CARRY}uniform sampler2D pic;uniform ivec2 at,size,went;uniform float wide,soft,press,pickup,share;
bool within(ivec2 p,ivec2 n){return all(greaterThanEqual(p,ivec2(0)))&&all(lessThan(p,n));}
void main(){ivec2 q=ivec2(gl_FragCoord.xy),P=at+q;
o0=texelFetch(c0,q,0);o1=texelFetch(c1,q,0);o2=texelFetch(c2,q,0);o3=texelFetch(c3,q,0);float had=o3.x;
paint=within(P,size)?texelFetch(pic,P,0):vec4(0);
float t=clamp((distance(gl_FragCoord.xy,vec2(wide*.5))/(wide*.5)-1.+soft)/soft,0.,1.),tip=1.-t*t*(3.-2.*t),s=1.-pow(1.-tip*press,share);
if(!within(P,size)||s<.0002)return;
int n=max(1,max(abs(went.x),abs(went.y)));
vec4 a0=vec4(0),a1=a0,a2=a0,under=a0;float af=0.,nu=0.;
for(int j=0;j<n;j++){ivec2 off=ivec2(round(vec2(went)*float(j)/float(n)));
ivec2 f=clamp(q+off,ivec2(0),ivec2(int(wide)-1));float e=texelFetch(c3,f,0).x;
a0+=texelFetch(c0,f,0)*e;a1+=texelFetch(c1,f,0)*e;a2+=texelFetch(c2,f,0)*e;af+=e;
if(within(P-off,size)){under+=texelFetch(pic,P-off,0);nu+=1.;}}
if(af>0.){a0/=af;a1/=af;a2/=af;}af/=float(n);under/=max(nu,1.);
if(under.a==0.&&af==0.)return;
vec4 a,b,d;
vec(paint.a>0.?paint.rgb/paint.a:vec3(0),a,b,d);
float now=mix(paint.a,af,s),w=now>0.?af*s/now:0.;
paint=vec4(col(mix(a,a0,w),mix(b,a1,w),mix(d,a2,w))*now,now);
if(n>1)vec(under.a>0.?under.rgb/under.a:vec3(0),a,b,d);
float met=mix(under.a,af,s),v=met>0.?af*s/met:0.,keep=mix(had,met,pickup),k=keep>0.?met*pickup/keep:0.;
o0=mix(o0,mix(a,a0,v),k);o1=mix(o1,mix(b,a1,v),k);o2=mix(o2,mix(d,a2,v),k);o3=vec4(keep);}`;

export class GpuSmudge {
  constructor(g, surface) { this.g = g; this.s = surface; }
  start(p, { size: D, soft, pigment, smear, pickup, share }) {
    const { g, s } = this;
    if (this.pic?.w !== s.w || this.pic?.h !== s.h) { g.free(this.pic); this.pic = g.texture(s.w, s.h); }
    if (this.D !== D) { this.letGo(); this.D = D; [this.patch, ...this.hold] = Array.from({ length: 9 }, () => g.texture(D, D)); }
    Object.assign(this, { soft, pigment, smear, pickup, share, last: null, turn: 0, have: new Set() });
    clearTimeout(this.resting);
    const x = Math.round(p.x - D / 2), y = Math.round(p.y - D / 2);
    this.reach(s.clip([x, y, x + D, y + D]) || s.clip([p.x - D, p.y - D, p.x + D, p.y + D]) || { x: 0, y: 0, w: s.w, h: s.h });
    g.pass(PICK_UP, { pic: this.pic, at: [x, y], size: [s.w, s.h], pigment }, [this.patch, ...this.hold.slice(0, 4)], D, D);
  }
  reach({ x, y, w, h }) {
    for (let Y = Math.floor(y / PART); Y * PART < y + h; Y++) for (let X = Math.floor(x / PART); X * PART < x + w; X++) {
      const key = Y * 4096 + X;
      if (this.have.has(key)) continue;
      this.have.add(key);
      this.g.load(this.pic, this.s.before, { x: X * PART, y: Y * PART, w: Math.min(PART, this.s.w - X * PART), h: Math.min(PART, this.s.h - Y * PART) });
    }
  }
  dab(p, strength) {
    const { g, s, D, pic, turn, hold } = this, x = Math.round(p.x - D / 2), y = Math.round(p.y - D / 2);
    const r = s.clip([x, y, x + D, y + D]);
    if (!r) return;
    this.reach(r);
    const [c0, c1, c2, c3] = hold.slice(turn, turn + 4);
    const went = this.last ? [x - this.last[0], y - this.last[1]] : [0, 0];
    this.last = [x, y];
    this.turn = 4 - turn;
    g.pass(DAB, { pic, c0, c1, c2, c3, at: [x, y], went, share: this.share, size: [s.w, s.h], wide: D, soft: this.soft, press: this.smear * strength, pickup: this.pickup, pigment: this.pigment }, [this.patch, ...hold.slice(this.turn, this.turn + 4)], D, D);
    g.copyTo(pic, r.x, r.y, r.x - x, r.y - y, r.w, r.h);
  }
  show(r) { this.reach(r); this.g.show(this.pic, this.s.bctx, r); }
  // Returns false if the chip was taken away during the stroke, so it can't be trusted.
  end() {
    clearTimeout(this.resting);
    this.resting = setTimeout(() => { this.letGo(); this.g.free(this.pic); this.pic = null; }, REST);
    return !this.g.lost;
  }
  letGo() { if (this.hold) this.g.free(this.patch, ...this.hold); this.hold = null; this.D = 0; }
}
