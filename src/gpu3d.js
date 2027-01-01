// GPU 3D renderer for the duel view. The arena and the fighters are real
// WebGL meshes drawn by Three.js — physically based materials, dynamic neon
// lights, a shadow-casting key light, an environment map for glossy metal and
// a film-style post chain (bloom, ACES tone mapping, colour grade, chromatic
// aberration, vignette, grain) instead of polygons projected on the CPU.
//
// The rest of the game is untouched: the duel simulation, input, HUD, menus
// and netcode stay where they are. The camera handed to render() is the same
// camera the HUD projects with, so everything lines up pixel for pixel.
//
// Zero build: Three.js is vendored beside Phaser and imported as a module.

import * as THREE from '../vendor/three.module.min.js';
import { buildKnightPolygons, localToWorld } from './engine3d.js?v=20271231s';
import { ARENA_RADIUS } from './arena.js?v=20271231a';

const FLOOR_Y = 0.34;
const MAX_LIGHTS = 6;
const FAR = 420;

// sRGB 0..255 -> linear light, precomputed for every byte.
const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) LIN[i] = Math.pow(i / 255, 2.2);

function linByte(v) {
  const i = v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
  return LIN[i];
}

/// One dynamic vertex buffer for a material family. Polygons are pushed as
/// triangles and the whole batch is uploaded once per frame.
class PolyBucket {
  constructor(material, maxTris, opts = {}) {
    const dynamic = opts.dynamic !== false;
    this.alpha = !!opts.alpha;
    this.maxTris = Math.max(1, maxTris);
    this.tris = 0;
    this.pos = new Float32Array(this.maxTris * 9);
    this.nor = new Float32Array(this.maxTris * 9);
    this.col = new Float32Array(this.maxTris * (this.alpha ? 12 : 9));
    const g = new THREE.BufferGeometry();
    const usage = dynamic ? THREE.DynamicDrawUsage : THREE.StaticDrawUsage;
    this.aPos = new THREE.BufferAttribute(this.pos, 3).setUsage(usage);
    this.aNor = new THREE.BufferAttribute(this.nor, 3).setUsage(usage);
    this.aCol = new THREE.BufferAttribute(this.col, this.alpha ? 4 : 3).setUsage(usage);
    g.setAttribute('position', this.aPos);
    g.setAttribute('normal', this.aNor);
    g.setAttribute('color', this.aCol);
    g.setDrawRange(0, 0);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 2, 0), 600);
    this.geo = g;
    this.mesh = new THREE.Mesh(g, material);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.visible = false;
  }

  reset() {
    this.tris = 0;
  }

  tri(ax, ay, az, bx, by, bz, cx, cy, cz, nx, ny, nz, lr, lg, lb, a) {
    if (this.tris >= this.maxTris) return;
    const i9 = this.tris * 9;
    const p = this.pos;
    p[i9] = ax;
    p[i9 + 1] = ay;
    p[i9 + 2] = az;
    p[i9 + 3] = bx;
    p[i9 + 4] = by;
    p[i9 + 5] = bz;
    p[i9 + 6] = cx;
    p[i9 + 7] = cy;
    p[i9 + 8] = cz;
    const n = this.nor;
    n[i9] = nx;
    n[i9 + 1] = ny;
    n[i9 + 2] = nz;
    n[i9 + 3] = nx;
    n[i9 + 4] = ny;
    n[i9 + 5] = nz;
    n[i9 + 6] = nx;
    n[i9 + 7] = ny;
    n[i9 + 8] = nz;
    const c = this.col;
    if (this.alpha) {
      const i12 = this.tris * 12;
      c[i12] = lr;
      c[i12 + 1] = lg;
      c[i12 + 2] = lb;
      c[i12 + 3] = a;
      c[i12 + 4] = lr;
      c[i12 + 5] = lg;
      c[i12 + 6] = lb;
      c[i12 + 7] = a;
      c[i12 + 8] = lr;
      c[i12 + 9] = lg;
      c[i12 + 10] = lb;
      c[i12 + 11] = a;
    } else {
      c[i9] = lr;
      c[i9 + 1] = lg;
      c[i9 + 2] = lb;
      c[i9 + 3] = lr;
      c[i9 + 4] = lg;
      c[i9 + 5] = lb;
      c[i9 + 6] = lr;
      c[i9 + 7] = lg;
      c[i9 + 8] = lb;
    }
    this.tris++;
  }

  commit() {
    const n = this.tris * 3;
    this.geo.setDrawRange(0, n);
    this.mesh.visible = this.tris > 0;
    if (this.tris > 0) {
      const attrs = [this.aPos, this.aNor, this.aCol];
      for (const a of attrs) {
        if (a.clearUpdateRanges) a.clearUpdateRanges();
        if (a.addUpdateRange) a.addUpdateRange(0, n * a.itemSize);
        a.needsUpdate = true;
      }
    }
  }

  dispose() {
    this.geo.dispose();
  }
}

/// The local player's own blade in first person: a real 3D sword built from
/// the simulated hilt and tip, so it meets the rival's blade in the world.
function fpBlade(out, f, cam) {
  const p = f.pose;
  if (!p || !cam) return;
  const P = f.palette || {};
  const blade = P.blade || { base: [214, 222, 236], light: [255, 255, 255] };
  const glow = P.glow || { base: [120, 230, 255] };
  // Aim in the camera's own frame: where the cursor points decides which way
  // the blade swings, like a sword held in your own hand across the view.
  let lx = p.dx;
  let ly = p.dy;
  let lz = p.dz;
  const ll = Math.hypot(lx, ly, lz) || 1;
  lx /= ll;
  ly /= ll;
  lz /= ll;
  const fx = f.fx === undefined ? 1 : f.fx;
  const fz = f.fz || 0;
  const wx = fx * lx - fz * lz;
  const wy = ly;
  const wz = fz * lx + fx * lz;
  const cx = wx * cam.right.x + wy * cam.right.y + wz * cam.right.z;
  const cy = wx * cam.up.x + wy * cam.up.y + wz * cam.up.z;
  let ax = cx;
  let ay = cy;
  const al = Math.hypot(ax, ay);
  if (al < 0.35) {
    // Aiming straight at the rival: hold the blade ready, up across the view.
    ax = -0.26;
    ay = 0.96;
  } else {
    // Swing left and right with the aim, but always keep the blade rising
    // through the view so it can never swing out of sight.
    ax = Math.max(-0.85, Math.min(0.85, ax / al));
    ay = Math.max(0.6, ay / al);
    const an = Math.hypot(ax, ay) || 1;
    ax /= an;
    ay /= an;
  }
  let dx = cam.right.x * ax + cam.up.x * ay + cam.fwd.x * 0.18;
  let dy = cam.right.y * ax + cam.up.y * ay + cam.fwd.y * 0.18;
  let dz = cam.right.z * ax + cam.up.z * ay + cam.fwd.z * 0.18;
  const dl = Math.hypot(dx, dy, dz) || 1;
  dx /= dl;
  dy /= dl;
  dz /= dl;
  // Held lower right, like a blade in your own hand.
  const L = 1.45;
  const A = {
    x: cam.pos.x + cam.right.x * 0.36 - cam.up.x * 0.5 + cam.fwd.x * 1.0,
    y: cam.pos.y + cam.right.y * 0.36 - cam.up.y * 0.5 + cam.fwd.y * 1.0,
    z: cam.pos.z + cam.right.z * 0.36 - cam.up.z * 0.5 + cam.fwd.z * 1.0
  };
  // Perpendicular frame around the blade axis.
  let sx = -dz;
  let sy = 0;
  let sz = dx;
  let sl = Math.hypot(sx, sy, sz);
  if (sl < 0.01) {
    sx = 1;
    sy = 0;
    sz = 0;
    sl = 1;
  }
  sx /= sl;
  sz /= sl;
  const ux = dy * sz - dz * sy;
  const uy = dz * sx - dx * sz;
  const uz = dx * sy - dy * sx;
  const at = (base, s, u, along) => ({
    x: A.x + dx * L * along + sx * s + ux * u,
    y: A.y + dy * L * along + sy * s + uy * u,
    z: A.z + dz * L * along + sz * s + uz * u
  });
  const face = (p0, p1, p2, p3, rgb, emissive) => {
    const ax = p1.x - p0.x;
    const ay = p1.y - p0.y;
    const az = p1.z - p0.z;
    const bx = p2.x - p0.x;
    const by = p2.y - p0.y;
    const bz = p2.z - p0.z;
    let nx = ay * bz - az * by;
    let ny = az * bx - ax * bz;
    let nz = ax * by - ay * bx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl;
    ny /= nl;
    nz /= nl;
    out.push({
      v: [p0, p1, p2, p3],
      nx,
      ny,
      nz,
      rgb,
      emissive: !!emissive,
      spec: 0.8,
      doubleSided: false,
      alpha: 1
    });
  };
  // A slender blade in the player's own colours: grip, pommel, guard, steel.
  const gCol = f.furyBlade ? [255, 209, 102] : glow.base;
  const steel = [44, 48, 66];
  const trim = P.trim && P.trim.light ? P.trim.light : [255, 205, 110];
  const white = [248, 250, 255];
  const bright = [
    Math.min(255, Math.round((blade.light[0] + 255) / 2)),
    Math.min(255, Math.round((blade.light[1] + 255) / 2)),
    Math.min(255, Math.round((blade.light[2] + 255) / 2))
  ];
  // Grip.
  face(at(0, 0.022, 0.022, -0.14), at(0, -0.022, 0.022, -0.14), at(0, -0.022, 0.022, 0.03), at(0, 0.022, 0.022, 0.03), steel);
  face(at(0, 0.022, -0.022, -0.14), at(0, -0.022, -0.022, -0.14), at(0, -0.022, -0.022, 0.03), at(0, 0.022, -0.022, 0.03), steel);
  face(at(0, 0.022, 0.022, -0.14), at(0, 0.022, -0.022, -0.14), at(0, 0.022, -0.022, 0.03), at(0, 0.022, 0.022, 0.03), steel);
  face(at(0, -0.022, 0.022, -0.14), at(0, -0.022, -0.022, -0.14), at(0, -0.022, -0.022, 0.03), at(0, -0.022, 0.022, 0.03), steel);
  // Pommel.
  face(at(0, 0.045, 0.045, -0.2), at(0, -0.045, 0.045, -0.2), at(0, -0.045, 0.045, -0.14), at(0, 0.045, 0.045, -0.14), trim);
  face(at(0, 0.045, -0.045, -0.2), at(0, -0.045, -0.045, -0.2), at(0, -0.045, -0.045, -0.14), at(0, 0.045, -0.045, -0.14), trim);
  face(at(0, 0.045, 0.045, -0.2), at(0, 0.045, -0.045, -0.2), at(0, 0.045, -0.045, -0.14), at(0, 0.045, 0.045, -0.14), trim);
  face(at(0, -0.045, 0.045, -0.2), at(0, -0.045, -0.045, -0.2), at(0, -0.045, -0.045, -0.14), at(0, -0.045, 0.045, -0.14), trim);
  // Crossguard: a short bright bar with a glowing inlay.
  const gc = [255, 190, 80];
  face(at(0, 0.13, 0.024, 0.03), at(0, -0.13, 0.024, 0.03), at(0, -0.13, 0.024, 0.065), at(0, 0.13, 0.024, 0.065), gc);
  face(at(0, 0.13, -0.024, 0.03), at(0, -0.13, -0.024, 0.03), at(0, -0.13, -0.024, 0.065), at(0, 0.13, -0.024, 0.065), gc);
  face(at(0, 0.13, 0.03, 0.045), at(0, -0.13, 0.03, 0.045), at(0, -0.13, 0.03, 0.058), at(0, 0.13, 0.03, 0.058), gCol, true);
  face(at(0, 0.13, -0.03, 0.045), at(0, -0.13, -0.03, 0.045), at(0, -0.13, -0.03, 0.058), at(0, 0.13, -0.03, 0.058), gCol, true);
  // Slender two-tone blade: bright upper facet, darker lower facet, needle tip.
  const w0 = 0.052;
  const w1 = 0.03;
  const t0 = 0.013;
  const t1 = 0.007;
  const s0 = at(0, w0, 0, 0.065);
  const s1 = at(0, -w0, 0, 0.065);
  const s2 = at(0, -w1, 0, 0.9);
  const s3 = at(0, w1, 0, 0.9);
  const u0 = at(0, 0.004, t0, 0.065);
  const u1 = at(0, -0.004, -t0, 0.065);
  const u2 = at(0, -0.002, -t1, 0.9);
  const u3 = at(0, 0.002, t1, 0.9);
  const tipP = at(0, 0, 0, 0.995);
  const darkC = blade.dark || blade.base;
  face(u0, s0, s3, u3, blade.light);
  face(s0, u1, u2, s3, darkC);
  face(u1, s1, s2, u2, darkC);
  face(s1, u0, u3, s2, blade.light);
  face(s3, u3, tipP, tipP, white);
  face(u3, s2, tipP, tipP, darkC);
  face(s2, u2, tipP, tipP, darkC);
  face(u2, s3, tipP, tipP, darkC);
  // Glowing fuller and a hot cutting edge in the fighter's glow colour.
  face(at(0, 0.018, t0 + 0.003, 0.09), at(0, -0.018, t0 + 0.003, 0.09), at(0, -0.01, t1 + 0.003, 0.86), at(0, 0.01, t1 + 0.003, 0.86), gCol, true);
  face(at(0, 0.018, -t0 - 0.003, 0.09), at(0, -0.018, -t0 - 0.003, 0.09), at(0, -0.01, -t1 - 0.003, 0.86), at(0, 0.01, -t1 - 0.003, 0.86), gCol, true);
  face(at(0, w0 + 0.008, 0.008, 0.075), at(0, w0 + 0.008, -0.008, 0.075), at(0, w1 + 0.008, -0.008, 0.89), at(0, w1 + 0.008, 0.008, 0.89), gCol, true);
  face(at(0, -w0 - 0.008, 0.008, 0.075), at(0, -w0 - 0.008, -0.008, 0.075), at(0, -w1 - 0.008, -0.008, 0.89), at(0, -w1 - 0.008, 0.008, 0.89), gCol, true);
}

function bucketOf(b, alpha, poly) {
  if (alpha < 0.995) return b.glass;
  if (poly.emissive) return b.glow;
  if ((poly.spec || 0) > 0.46) return b.metal;
  return b.matte;
}

/// Triangulates a list of flat convex polygons straight into the buckets.
function emitPolys(polys, b) {
  for (let k = 0; k < polys.length; k++) {
    const p = polys[k];
    const v = p.v;
    const n = v.length;
    if (!v || n < 3) continue;
    const alpha = p.alpha === undefined ? 1 : p.alpha;
    if (alpha <= 0.004) continue;
    const tgt = bucketOf(b, alpha, p);
    const rgb = p.rgb || [128, 128, 128];
    // Contact ambient occlusion from the shared polygon builder: parts close
    // to the deck sit in shadow, emissive strips stay bright.
    const ao = p.emissive ? 1 : p.ao === undefined ? 1 : p.ao;
    let lr = linByte(rgb[0]) * ao;
    let lg = linByte(rgb[1]) * ao;
    let lb = linByte(rgb[2]) * ao;
    // A fresh hit flashes the struck body white, as the shared builder marks.
    const fl = p.flash > 0 ? Math.min(1, p.flash) * 0.9 : 0;
    if (fl > 0) {
      lr += (1 - lr) * fl;
      lg += (1 - lg) * fl;
      lb += (1 - lb) * fl;
    }
    const nx = p.nx || 0;
    const ny = p.ny || 1;
    const nz = p.nz || 0;
    const v0 = v[0];
    for (let i = 1; i < n - 1; i++) {
      const v1 = v[i];
      const v2 = v[i + 1];
      tgt.tri(
        v0.x, v0.y, v0.z, v1.x, v1.y, v1.z, v2.x, v2.y, v2.z,
        nx, ny, nz, lr, lg, lb, alpha
      );
    }
  }
}

function countBuckets(polys) {
  const c = { matte: 0, metal: 0, glow: 0, glass: 0 };
  for (let k = 0; k < polys.length; k++) {
    const p = polys[k];
    const n = p.v ? p.v.length : 0;
    if (n < 3) continue;
    const alpha = p.alpha === undefined ? 1 : p.alpha;
    if (alpha <= 0.004) continue;
    if (alpha < 0.995) c.glass += n - 2;
    else if (p.emissive) c.glow += n - 2;
    else if ((p.spec || 0) > 0.46) c.metal += n - 2;
    else c.matte += n - 2;
  }
  return c;
}

const QUAD_VS = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const BRIGHT_FS = `
uniform sampler2D tDiffuse;
uniform vec2 uTexel;
uniform float uThreshold;
uniform float uKnee;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tDiffuse, vUv + uTexel * vec2(-0.5, -0.5)).rgb
         + texture2D(tDiffuse, vUv + uTexel * vec2( 0.5, -0.5)).rgb
         + texture2D(tDiffuse, vUv + uTexel * vec2(-0.5,  0.5)).rgb
         + texture2D(tDiffuse, vUv + uTexel * vec2( 0.5,  0.5)).rgb;
  c *= 0.25;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float k = smoothstep(uThreshold, uThreshold + uKnee, l);
  gl_FragColor = vec4(c * k, 1.0);
}
`;

const BLUR_FS = `
uniform sampler2D tDiffuse;
uniform vec2 uDir;
varying vec2 vUv;
void main() {
  vec3 s = texture2D(tDiffuse, vUv).rgb * 0.227027;
  s += (texture2D(tDiffuse, vUv + uDir * 1.384615).rgb + texture2D(tDiffuse, vUv - uDir * 1.384615).rgb) * 0.316216;
  s += (texture2D(tDiffuse, vUv + uDir * 3.230769).rgb + texture2D(tDiffuse, vUv - uDir * 3.230769).rgb) * 0.070270;
  gl_FragColor = vec4(s, 1.0);
}
`;

const COMPOSITE_FS = `
uniform sampler2D tScene;
uniform sampler2D tBloom;
uniform vec2 uRes;
uniform float uTime;
uniform float uBloom;
uniform float uExposure;
uniform float uVignette;
uniform float uGrain;
uniform float uAberr;
uniform float uSat;
varying vec2 vUv;
vec3 aces(vec3 x) {
  const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}
void main() {
  vec2 uv = vUv;
  vec2 c = uv - 0.5;
  float r2 = dot(c, c);
  vec2 off = c * r2 * uAberr;
  vec3 col;
  col.r = texture2D(tScene, uv + off).r;
  col.g = texture2D(tScene, uv).g;
  col.b = texture2D(tScene, uv - off).b;
  col += texture2D(tBloom, uv).rgb * uBloom;
  col *= uExposure;
  col = aces(col);
  float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(l), col, uSat);
  col += vec3(-0.012, 0.003, 0.028) * (1.0 - smoothstep(0.0, 0.45, l));
  col *= mix(vec3(1.0), vec3(1.05, 1.0, 0.97), smoothstep(0.5, 1.0, l));
  float v = smoothstep(0.95, 0.28, length(c));
  col *= mix(1.0, v, uVignette);
  float n = fract(sin(dot(uv * uRes + fract(uTime) * 91.7, vec2(12.9898, 78.233))) * 43758.5453);
  col += (n - 0.5) * uGrain;
  gl_FragColor = vec4(pow(max(col, 0.0), vec3(1.0 / 2.2)), 1.0);
}
`;

const SKY_VS = `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SKY_FS = `
uniform float uTime;
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  float h = d.y;
  vec3 top = vec3(0.006, 0.008, 0.03);
  vec3 mid = vec3(0.035, 0.018, 0.09);
  vec3 hor = vec3(0.16, 0.045, 0.22);
  vec3 col = mix(mid, top, smoothstep(0.08, 0.75, h));
  col = mix(hor, col, smoothstep(-0.04, 0.26, h));
  float band = pow(max(0.0, 1.0 - abs(h + 0.02)), 10.0);
  float breathe = 0.85 + 0.15 * sin(uTime * 0.7 + d.x * 3.0);
  col += vec3(0.32, 0.08, 0.42) * band * breathe;
  // City haze and a scatter of cold stars high above the clouds.
  vec2 sp = d.xz / max(0.2, d.y + 0.4) * 46.0;
  vec2 cell = floor(sp);
  float s = fract(sin(dot(cell, vec2(12.9898, 78.233))) * 43758.5453);
  float tw = 0.75 + 0.25 * sin(uTime * 2.0 + s * 40.0);
  col += vec3(0.65, 0.8, 1.0) * smoothstep(0.9965, 1.0, s) * smoothstep(0.12, 0.5, h) * tw;
  gl_FragColor = vec4(col, 1.0);
}
`;

/// Builds the whole GPU renderer. Returns null when WebGL 2 is unavailable so
/// the caller can fall back to the software renderer.
export function createGpu3D(parent) {
  if (!parent) return null;
  let renderer;
  try {
    const canvas = document.createElement('canvas');
    canvas.className = 'gl-stage';
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      stencil: false,
      powerPreference: 'high-performance'
    });
  } catch (err) {
    return null;
  }
  const canvas = renderer.domElement;
  canvas.style.cssText =
    'position:absolute;left:0;top:0;width:100%;height:100%;z-index:0;pointer-events:none;display:none;';
  if (getComputedStyle(parent).position === 'static') parent.style.position = 'relative';
  const phaserCanvas = parent.querySelector('canvas');
  if (phaserCanvas) {
    phaserCanvas.style.position = 'relative';
    phaserCanvas.style.zIndex = '1';
  }
  parent.insertBefore(canvas, parent.firstChild);
  renderer.setClearColor(0x05040d, 1);
  renderer.autoClear = true;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  // --- scene, lights and sky ------------------------------------------------
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x0a0818, 18, 100);

  const hemi = new THREE.HemisphereLight(0x93a2ff, 0x2a1a3a, 0.62);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xdfe8ff, 1.25);
  sun.position.set(-6, 13, 7);
  sun.target.position.set(0, 1, 0);
  scene.add(sun);
  scene.add(sun.target);
  const rim = new THREE.DirectionalLight(0x8b5cff, 0.55);
  rim.position.set(6, 5, -9);
  scene.add(rim);

  const pool = [];
  for (let i = 0; i < MAX_LIGHTS; i++) {
    const pl = new THREE.PointLight(0xffffff, 0, 8, 2);
    pl.position.set(0, -40, 0);
    scene.add(pl);
    pool.push(pl);
  }

  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: { uTime: { value: 0 } },
    vertexShader: SKY_VS,
    fragmentShader: SKY_FS
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(280, 24, 16), skyMat);
  sky.frustumCulled = false;
  scene.add(sky);

  // --- materials ------------------------------------------------------------
  const matteMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.86,
    metalness: 0.06,
    side: THREE.DoubleSide,
    envMapIntensity: 0.55
  });
  const metalMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.24,
    metalness: 0.92,
    side: THREE.DoubleSide,
    envMapIntensity: 1.45
  });
  const glowMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.DoubleSide
  });
  const glassMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide
  });

  const dyn = {
    matte: new PolyBucket(matteMat, 10000),
    metal: new PolyBucket(metalMat, 10000),
    glow: new PolyBucket(glowMat, 10000),
    glass: new PolyBucket(glassMat, 3000, { alpha: true })
  };
  for (const key in dyn) scene.add(dyn[key].mesh);

  // First-person sword bucket: drawn on top of the whole scene, like a weapon
  // view model in a shooter, so the player's own blade is always visible.
  const fpMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.35,
    metalness: 0.4,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    envMapIntensity: 1.1
  });
  const fpBucket = new PolyBucket(fpMat, 600);
  fpBucket.mesh.renderOrder = 30;
  scene.add(fpBucket.mesh);
  const fpB = { matte: fpBucket, metal: fpBucket, glow: fpBucket, glass: fpBucket };

  let arenaBuckets = null;

  // --- wet-floor reflection --------------------------------------------------
  // The scene is rendered again from a camera mirrored under the deck and the
  // result is laid on the floor as a rippling additive sheen.
  const reflCam = new THREE.PerspectiveCamera(50, 1, 0.1, FAR);
  const reflTexMatrix = new THREE.Matrix4();
  const reflClip = [new THREE.Plane(new THREE.Vector3(0, 1, 0), -FLOOR_Y + 0.02)];
  const reflMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      tRefl: { value: null },
      uTexMatrix: { value: new THREE.Matrix4() },
      uTime: { value: 0 },
      uStrength: { value: 0.42 }
    },
    vertexShader: `
      uniform mat4 uTexMatrix;
      varying vec4 vUv;
      varying vec3 vWorld;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        vUv = uTexMatrix * wp;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform sampler2D tRefl;
      uniform float uTime;
      uniform float uStrength;
      varying vec4 vUv;
      varying vec3 vWorld;
      void main() {
        vec2 uv = vUv.xy / max(0.0001, vUv.w);
        // Ripples: the neon smears and wobbles like light on wet stone.
        float w1 = sin(vWorld.x * 3.4 + uTime * 1.6) * 0.0038 + sin(vWorld.z * 6.3 - uTime * 1.2) * 0.0032;
        float w2 = sin(vWorld.z * 4.1 + uTime * 1.3) * 0.003 + sin(vWorld.x * 7.1 + uTime * 0.9) * 0.0024;
        uv = clamp(uv + vec2(w1, w2), 0.002, 0.998);
        vec3 refl = texture2D(tRefl, uv).rgb;
        float r = length(vWorld.xz);
        float fade = 1.0 - smoothstep(${(ARENA_RADIUS * 0.55).toFixed(2)}, ${(ARENA_RADIUS * 1.02).toFixed(2)}, r);
        float puddle = 0.72 + 0.28 * sin(vWorld.x * 0.85 + vWorld.z * 0.6 + uTime * 0.2);
        gl_FragColor = vec4(refl * uStrength * fade * puddle, 1.0);
      }
    `
  });
  const reflFloor = new THREE.Mesh(new THREE.CircleGeometry(ARENA_RADIUS * 1.04, 56), reflMat);
  reflFloor.rotation.x = -Math.PI / 2;
  reflFloor.position.y = FLOOR_Y + 0.02;
  reflFloor.renderOrder = 1;
  reflFloor.visible = false;
  scene.add(reflFloor);

  function renderReflection(cam, time) {
    reflFloor.visible = false;
    const my = 2 * FLOOR_Y - cam.pos.y;
    reflCam.position.set(cam.pos.x, my, cam.pos.z);
    reflCam.up.set(0, 1, 0);
    reflCam.lookAt(cam.pos.x + cam.fwd.x, my + -cam.fwd.y, cam.pos.z + cam.fwd.z);
    reflCam.projectionMatrix.copy(camera.projectionMatrix);
    reflCam.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
    reflCam.updateMatrixWorld(true);
    reflCam.matrixWorldInverse.copy(reflCam.matrixWorld).invert();
    reflTexMatrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    reflTexMatrix.multiply(reflCam.projectionMatrix);
    reflTexMatrix.multiply(reflCam.matrixWorldInverse);
    reflMat.uniforms.uTexMatrix.value.copy(reflTexMatrix);
    reflMat.uniforms.uTime.value = time;
    const prev = renderer.clippingPlanes;
    renderer.clippingPlanes = reflClip;
    renderer.setRenderTarget(rtRefl);
    renderer.render(scene, reflCam);
    renderer.clippingPlanes = prev;
    reflFloor.visible = true;
  }

  // --- environment map (glossy neon reflections on metal) -------------------
  let envTex = null;
  function buildEnv() {
    if (envTex) return envTex;
    try {
      const pmrem = new THREE.PMREMGenerator(renderer);
      const es = new THREE.Scene();
      const panel = (color, x, y, z, w, h, d) => {
        const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial({ color }));
        m.position.set(x, y, z);
        es.add(m);
      };
      panel(0x1a1c3a, 0, 30, 0, 60, 1, 60);
      panel(0xff2d8a, -24, 8, -6, 2, 26, 34);
      panel(0x22e6ff, 24, 8, 6, 2, 26, 34);
      panel(0x6b3cff, 0, 6, -28, 36, 22, 2);
      panel(0x0a0818, 0, -8, 0, 60, 1, 60);
      const rt = pmrem.fromScene(es, 0.06);
      pmrem.dispose();
      es.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
      });
      envTex = rt.texture;
    } catch (err) {
      envTex = null;
    }
    return envTex;
  }

  // --- camera ---------------------------------------------------------------
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, FAR);
  const _m = new THREE.Matrix4();
  const _r = new THREE.Vector3();
  const _u = new THREE.Vector3();
  const _f = new THREE.Vector3();
  function setCamera(cam) {
    _r.set(cam.right.x, cam.right.y, cam.right.z);
    _u.set(cam.up.x, cam.up.y, cam.up.z);
    _f.set(-cam.fwd.x, -cam.fwd.y, -cam.fwd.z);
    _m.makeBasis(_r, _u, _f);
    camera.quaternion.setFromRotationMatrix(_m);
    camera.position.set(cam.pos.x, cam.pos.y, cam.pos.z);
    camera.updateMatrixWorld(true);
    const W = cam.W;
    const H = cam.H;
    const f = cam.focal;
    const cx = cam.cx;
    const cy = cam.cy;
    const near = cam.near || 0.1;
    const far = FAR;
    camera.projectionMatrix.set(
      (2 * f) / W, 0, 1 - (2 * cx) / W, 0,
      0, (2 * f) / H, (2 * cy) / H - 1, 0,
      0, 0, -(far + near) / (far - near), (-2 * far * near) / (far - near),
      0, 0, -1, 0
    );
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  }

  // --- post-processing ------------------------------------------------------
  const quadScene = new THREE.Scene();
  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), null);
  quad.frustumCulled = false;
  quadScene.add(quad);
  const passOpts = { depthTest: false, depthWrite: false };
  const brightMat = new THREE.ShaderMaterial({
    ...passOpts,
    uniforms: {
      tDiffuse: { value: null },
      uTexel: { value: new THREE.Vector2(1, 1) },
      uThreshold: { value: 0.78 },
      uKnee: { value: 0.5 }
    },
    vertexShader: QUAD_VS,
    fragmentShader: BRIGHT_FS
  });
  const blurMat = new THREE.ShaderMaterial({
    ...passOpts,
    uniforms: { tDiffuse: { value: null }, uDir: { value: new THREE.Vector2(1, 0) } },
    vertexShader: QUAD_VS,
    fragmentShader: BLUR_FS
  });
  const compositeMat = new THREE.ShaderMaterial({
    ...passOpts,
    uniforms: {
      tScene: { value: null },
      tBloom: { value: null },
      uRes: { value: new THREE.Vector2(1, 1) },
      uTime: { value: 0 },
      uBloom: { value: 0.9 },
      uExposure: { value: 1.06 },
      uVignette: { value: 0.42 },
      uGrain: { value: 0.028 },
      uAberr: { value: 0.012 },
      uSat: { value: 1.1 }
    },
    vertexShader: QUAD_VS,
    fragmentShader: COMPOSITE_FS
  });

  let rtScene = null;
  let rtBright = null;
  let rtBlurA = null;
  let rtBlurB = null;
  let rtRefl = null;
  let rtW = 0;
  let rtH = 0;

  function disposeTargets() {
    for (const rt of [rtScene, rtBright, rtBlurA, rtBlurB, rtRefl]) if (rt) rt.dispose();
    rtScene = rtBright = rtBlurA = rtBlurB = rtRefl = null;
  }

  function makeTargets(w, h, q) {
    disposeTargets();
    rtW = w;
    rtH = h;
    const samples = q >= 2 ? 4 : q >= 1 ? 2 : 0;
    rtScene = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      depthBuffer: true,
      samples
    });
    const bw = Math.max(32, w >> 2);
    const bh = Math.max(32, h >> 2);
    const bopts = { type: THREE.HalfFloatType, depthBuffer: false };
    rtBright = new THREE.WebGLRenderTarget(bw, bh, bopts);
    rtBlurA = new THREE.WebGLRenderTarget(bw, bh, bopts);
    rtBlurB = new THREE.WebGLRenderTarget(bw, bh, bopts);
    rtRefl = new THREE.WebGLRenderTarget(Math.max(2, w >> 1), Math.max(2, h >> 1), {
      type: THREE.HalfFloatType,
      depthBuffer: true
    });
  }

  // --- state ----------------------------------------------------------------
  let quality = 1;
  let width = 1;
  let height = 1;
  let visible = false;
  let lightsRef = null;

  function applyQuality() {
    const q = quality;
    renderer.shadowMap.enabled = q >= 1;
    sun.castShadow = q >= 1;
    if (q >= 1) {
      const size = q >= 2 ? 2048 : 1024;
      if (sun.shadow.mapSize.x !== size) {
        sun.shadow.mapSize.set(size, size);
        if (sun.shadow.map) {
          sun.shadow.map.dispose();
          sun.shadow.map = null;
        }
      }
      sun.shadow.camera.left = -9;
      sun.shadow.camera.right = 9;
      sun.shadow.camera.top = 9;
      sun.shadow.camera.bottom = -9;
      sun.shadow.camera.near = 1;
      sun.shadow.camera.far = 40;
      sun.shadow.bias = -0.0006;
      sun.shadow.normalBias = 0.035;
    }
    dyn.matte.mesh.castShadow = q >= 1;
    dyn.metal.mesh.castShadow = q >= 1;
    glowMat.color.setScalar(q >= 2 ? 2.1 : q >= 1 ? 1.75 : 1.3);
    glassMat.color.setScalar(q >= 2 ? 1.3 : 1.15);
    metalMat.envMapIntensity = q >= 1 ? 1.45 : 0.9;
    matteMat.envMapIntensity = q >= 1 ? 0.55 : 0.35;
    if (envTex) scene.environment = q >= 1 ? envTex : null;
    compositeMat.uniforms.uBloom.value = q >= 2 ? 0.72 : 0.6;
    compositeMat.uniforms.uGrain.value = q >= 2 ? 0.026 : 0.02;
    compositeMat.uniforms.uExposure.value = 1.0;
    brightMat.uniforms.uThreshold.value = q >= 2 ? 0.85 : 0.9;
    reflFloor.visible = q >= 1;
    if (arenaBuckets) {
      for (const k in arenaBuckets) {
        const m = arenaBuckets[k].mesh;
        m.material.needsUpdate = true;
      }
    }
    for (const k in dyn) dyn[k].mesh.material.needsUpdate = true;
  }

  function setSize(w, h) {
    width = Math.max(2, Math.floor(w));
    height = Math.max(2, Math.floor(h));
    const dpr = Math.min(window.devicePixelRatio || 1, quality >= 2 ? 2 : quality >= 1 ? 1.5 : 1);
    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height, false);
    makeTargets(Math.max(2, Math.floor(width * dpr)), Math.max(2, Math.floor(height * dpr)), quality);
    compositeMat.uniforms.uRes.value.set(rtW, rtH);
  }

  function setQuality(mode) {
    const q = mode === 'ultra' ? 2 : mode === 'high' ? 1 : 0;
    if (q === quality && renderer.shadowMap.enabled === (q >= 1)) {
      applyQuality();
      return;
    }
    quality = q;
    if (q >= 1) buildEnv();
    applyQuality();
    setSize(width, height);
  }

  function setArena(polys) {
    if (arenaBuckets) {
      for (const k in arenaBuckets) {
        scene.remove(arenaBuckets[k].mesh);
        arenaBuckets[k].dispose();
      }
      arenaBuckets = null;
    }
    if (!polys || !polys.length) return;
    const c = countBuckets(polys);
    arenaBuckets = {
      matte: new PolyBucket(matteMat, Math.max(1, c.matte), { dynamic: false }),
      metal: new PolyBucket(metalMat, Math.max(1, c.metal), { dynamic: false }),
      glow: new PolyBucket(glowMat, Math.max(1, c.glow), { dynamic: false }),
      glass: new PolyBucket(glassMat, Math.max(1, c.glass), { dynamic: false, alpha: true })
    };
    emitPolys(polys, arenaBuckets);
    for (const k in arenaBuckets) {
      const b = arenaBuckets[k];
      b.commit();
      b.mesh.matrixAutoUpdate = false;
      b.mesh.receiveShadow = k === 'matte' || k === 'metal' || k === 'glass';
      b.mesh.renderOrder = k === 'glass' ? 2 : 0;
      scene.add(b.mesh);
    }
  }

  function setLights(lights) {
    lightsRef = lights;
  }

  function applyLights() {
    const lights = lightsRef;
    const cap = quality >= 2 ? MAX_LIGHTS : quality >= 1 ? 4 : 2;
    let n = 0;
    if (lights) {
      for (let i = 0; i < lights.length && n < cap; i++) {
        const L = lights[i];
        if (!L || !(L.r > 0)) continue;
        const pl = pool[n++];
        pl.position.set(L.x, L.y, L.z);
        pl.color.setRGB(L.c[0], L.c[1], L.c[2], THREE.SRGBColorSpace);
        pl.intensity = L.i * 5.2;
        pl.distance = L.r * 2.4;
        pl.decay = 2;
      }
    }
    for (let i = n; i < pool.length; i++) pool[i].intensity = 0;
  }

  function render(cam, fighters, time, fpExtra) {
    if (!visible || !rtScene) return;
    // Fighters: world-space polygons straight from the shared knight builder.
    const polys = [];
    const fpPolys = [];
    for (let i = 0; i < fighters.length; i++) {
      const f = fighters[i];
      if (!f) continue;
      if (f.fpMode) continue;
      // High and Ultra fighters carry the extra armour detail; Standard does not.
      f.ultra = quality >= 1;
      buildKnightPolygons(polys, f, time);
    }
    if (fpExtra && fpExtra.length) {
      for (let i = 0; i < fpExtra.length; i++) fpPolys.push(fpExtra[i]);
    }
    fpBucket.reset();
    emitPolys(fpPolys, fpB);
    fpBucket.commit();
    for (const k in dyn) dyn[k].reset();
    emitPolys(polys, dyn);
    for (const k in dyn) dyn[k].commit();

    setCamera(cam);
    applyLights();
    skyMat.uniforms.uTime.value = time;
    sky.position.set(cam.pos.x, 0, cam.pos.z);

    if (quality <= 0) {
      reflFloor.visible = false;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
      return;
    }

    // Wet deck: mirror the scene under the floor for the reflective sheen.
    renderer.toneMapping = THREE.NoToneMapping;
    reflFloor.visible = false;
    reflMat.uniforms.tRefl.value = rtRefl.texture;
    renderReflection(cam, time);

    renderer.setRenderTarget(rtScene);
    renderer.render(scene, camera);

    // Bloom: threshold + downsample, separable blur, then composite.
    quad.material = brightMat;
    brightMat.uniforms.tDiffuse.value = rtScene.texture;
    brightMat.uniforms.uTexel.value.set(1 / rtScene.width, 1 / rtScene.height);
    renderer.setRenderTarget(rtBright);
    renderer.render(quadScene, quadCam);

    const spread = quality >= 2 ? 1.7 : 1.15;
    quad.material = blurMat;
    blurMat.uniforms.tDiffuse.value = rtBright.texture;
    blurMat.uniforms.uDir.value.set(spread / rtBright.width, 0);
    renderer.setRenderTarget(rtBlurA);
    renderer.render(quadScene, quadCam);

    blurMat.uniforms.tDiffuse.value = rtBlurA.texture;
    blurMat.uniforms.uDir.value.set(0, spread / rtBright.height);
    renderer.setRenderTarget(rtBlurB);
    renderer.render(quadScene, quadCam);

    if (quality >= 2) {
      // Ultra: a second, wider bloom pass for a soft neon haze.
      blurMat.uniforms.tDiffuse.value = rtBlurB.texture;
      blurMat.uniforms.uDir.value.set((spread * 2.1) / rtBright.width, 0);
      renderer.setRenderTarget(rtBlurA);
      renderer.render(quadScene, quadCam);
      blurMat.uniforms.tDiffuse.value = rtBlurA.texture;
      blurMat.uniforms.uDir.value.set(0, (spread * 2.1) / rtBright.height);
      renderer.setRenderTarget(rtBlurB);
      renderer.render(quadScene, quadCam);
    }

    quad.material = compositeMat;
    compositeMat.uniforms.tScene.value = rtScene.texture;
    compositeMat.uniforms.tBloom.value = rtBlurB.texture;
    compositeMat.uniforms.uTime.value = time;
    renderer.setRenderTarget(null);
    renderer.render(quadScene, quadCam);
  }

  function show(on) {
    visible = !!on;
    canvas.style.display = visible ? 'block' : 'none';
  }

  setSize(width, height);

  return {
    canvas,
    renderer,
    scene,
    camera,
    setArena,
    setQuality,
    setLights,
    resize: setSize,
    render,
    show,
    hide() {
      show(false);
    },
    get visible() {
      return visible;
    },
    get quality() {
      return quality;
    }
  };
}

/// One GPU renderer is shared by every duel so a WebGL context is opened once.
let sharedGpu = null;

export function getGpu3D(parent) {
  if (!sharedGpu) sharedGpu = createGpu3D(parent);
  return sharedGpu;
}
