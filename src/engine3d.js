// A compact software 3D renderer for the duel: perspective camera, a neon
// cyberpunk city arena, and articulated low-poly cyber fighters built from
// the same colour loadouts the customization screen edits. Polygons are
// depth-sorted and painted into a Phaser Graphics object each frame.

import { ARMORS, TRIMS, CAPES, GLOWS, BLADES, normalizeLoadout } from './art.js?v=20271231a';
import { ARENA_RADIUS, OBSTACLES } from './arena.js?v=20271231a';

export const FLOOR_Y = 0.34;
const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

// Sword poses in fighter-local space (+x toward the rival, +y up, z sideways).
export const STANCE_POSES = [
  { hx: -0.2, hy: 2.02, hz: 0.1, dx: -0.68, dy: 0.72, dz: 0.12 }, // 0 high back
  { hx: 0.12, hy: 2.18, hz: 0.02, dx: 0.16, dy: 0.98, dz: 0.04 }, // 1 high center
  { hx: 0.36, hy: 1.86, hz: -0.04, dx: 0.8, dy: 0.58, dz: -0.06 }, // 2 high forward
  { hx: -0.16, hy: 1.22, hz: 0.12, dx: -0.7, dy: -0.68, dz: 0.1 }, // 3 low back
  { hx: 0.28, hy: 1.28, hz: 0.02, dx: 0.36, dy: -0.92, dz: 0.04 }, // 4 low center
  { hx: 0.44, hy: 1.18, hz: -0.04, dx: 0.94, dy: -0.2, dz: -0.08 } // 5 low forward
];

// --- vector helpers ---------------------------------------------------------

function vec(x = 0, y = 0, z = 0) {
  return { x, y, z };
}

function sub(a, b) {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function dot(a, b) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross(a, b) {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x
  };
}

function norm(a) {
  const l = Math.hypot(a.x, a.y, a.z) || 1;
  return { x: a.x / l, y: a.y / l, z: a.z / l };
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

// --- colour helpers ---------------------------------------------------------

const rgbCache = new Map();

function rgbOf(color) {
  if (Array.isArray(color)) return color;
  let rgb = rgbCache.get(color);
  if (!rgb) {
    rgb = [(color >> 16) & 255, (color >> 8) & 255, color & 255];
    rgbCache.set(color, rgb);
  }
  return rgb;
}

function packRgb(r, g, b) {
  return (clamp(Math.round(r), 0, 255) << 16) | (clamp(Math.round(g), 0, 255) << 8) | clamp(Math.round(b), 0, 255);
}

const LIGHT_MAIN = norm(vec(-0.35, 0.78, 0.52));
const LIGHT_FILL = norm(vec(0.58, 0.22, 0.78));
const LIGHT_RIM = norm(vec(0.08, 0.45, -0.88));
const FOG_RGB = [12, 11, 28];
// Hemispheric ambient: cold neon sky above, faint bounce from the floor.
const AMB_SKY = [0.3, 0.33, 0.47];
const AMB_GROUND = [0.2, 0.16, 0.27];

/// Lights one polygon: hemispheric ambient, the cool key/fill/rim rig, a
/// metallic specular glint and the coloured wash of nearby point lights
/// (glowing blades, arena neon). All of it is per-polygon arithmetic, so the
/// look gets richer without costing low-powered machines a frame rate.
function shadePack(poly, depth, cam, wx, wy, wz, useLights) {
  const rgb = poly.rgb;
  let r;
  let g;
  let b;
  const quality = cam.quality || 0;
  if (poly.emissive) {
    let gain = quality > 1 ? 1.22 : quality ? 1.16 : 1.06;
    let lift = quality > 1 ? 26 : quality ? 20 : 12;
    if (quality > 1 && cam.time !== undefined) {
      // Ultra: the neon breathes and occasionally flickers like real tubes.
      const phase = (poly.nx * 12.9898 + poly.nz * 78.233 + (poly.bias || 0) * 5.1) % 6.2832;
      const breathe = 0.9 + 0.1 * Math.sin(cam.time * 2.3 + phase);
      const flick = Math.sin(cam.time * 13.7 + phase * 3.1) > 0.94 ? 0.82 : 1;
      gain *= breathe * flick;
      lift *= breathe;
    }
    r = rgb[0] * gain + lift;
    g = rgb[1] * gain + lift;
    b = rgb[2] * gain + lift + 4;
  } else {
    const nx = poly.nx;
    const ny = poly.ny;
    const nz = poly.nz;
    const up = ny * 0.5 + 0.5;
    let lr = AMB_GROUND[0] + (AMB_SKY[0] - AMB_GROUND[0]) * up;
    let lg = AMB_GROUND[1] + (AMB_SKY[1] - AMB_GROUND[1]) * up;
    let lb = AMB_GROUND[2] + (AMB_SKY[2] - AMB_GROUND[2]) * up;
    const d1 = nx * LIGHT_MAIN.x + ny * LIGHT_MAIN.y + nz * LIGHT_MAIN.z;
    if (d1 > 0) {
      lr += d1 * 0.56;
      lg += d1 * 0.52;
      lb += d1 * 0.49;
    }
    const d2 = nx * LIGHT_FILL.x + ny * LIGHT_FILL.y + nz * LIGHT_FILL.z;
    if (d2 > 0) {
      lr += d2 * 0.15;
      lg += d2 * 0.19;
      lb += d2 * 0.26;
    }
    const d3 = nx * LIGHT_RIM.x + ny * LIGHT_RIM.y + nz * LIGHT_RIM.z;
    if (d3 > 0) {
      lr += d3 * 0.21;
      lg += d3 * 0.26;
      lb += d3 * 0.35;
    }
    if (useLights && cam.lights) {
      const lights = cam.lights;
      for (let i = 0; i < lights.length; i++) {
        const L = lights[i];
        if (!(L.r > 0)) continue;
        const dx = L.x - wx;
        const dy = L.y - wy;
        const dz = L.z - wz;
        const reach = L.r * 2.6;
        const d2l = dx * dx + dy * dy + dz * dz;
        if (d2l > reach * reach) continue;
        const nl = nx * dx + ny * dy + nz * dz;
        if (nl <= 0) continue;
        const dist = Math.sqrt(d2l) || 0.001;
        let att = 1 - dist / reach;
        att *= att;
        const k = (nl / dist) * att * L.i;
        lr += L.c[0] * k;
        lg += L.c[1] * k;
        lb += L.c[2] * k;
      }
    }
    const ao = poly.ao === undefined ? 1 : poly.ao;
    lr *= ao;
    lg *= ao;
    lb *= ao;
    // Specular glint from the key light: polished trim and blades flash.
    let glint = 0;
    let rimGlint = 0;
    const spec = poly.spec || 0;
    if (spec > 0.02) {
      const vx = cam.pos.x - wx;
      const vy = cam.pos.y - wy;
      const vz = cam.pos.z - wz;
      const vl = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1;
      const hx = LIGHT_MAIN.x + vx / vl;
      const hy = LIGHT_MAIN.y + vy / vl;
      const hz = LIGHT_MAIN.z + vz / vl;
      const hl = Math.sqrt(hx * hx + hy * hy + hz * hz) || 1;
      const ndh = (nx * hx + ny * hy + nz * hz) / hl;
      if (ndh > 0.04) {
        let s = ndh * ndh;
        s *= s;
        s *= s;
        s *= s;
        glint = s * spec * (quality > 1 ? 300 : quality ? 255 : 200);
        if (quality) {
          // High and Ultra add a broad second sheen around the sharp glint.
          let w = ndh * ndh;
          w *= ndh;
          glint += w * spec * (quality > 1 ? 74 : 54);
        }
      }
      if (quality > 1) {
        // Ultra: a cool rim-light reflection along polished edges.
        const hx2 = LIGHT_RIM.x + vx / vl;
        const hy2 = LIGHT_RIM.y + vy / vl;
        const hz2 = LIGHT_RIM.z + vz / vl;
        const hl2 = Math.sqrt(hx2 * hx2 + hy2 * hy2 + hz2 * hz2) || 1;
        const ndh2 = (nx * hx2 + ny * hy2 + nz * hz2) / hl2;
        if (ndh2 > 0.05) {
          let s2 = ndh2 * ndh2;
          s2 *= s2;
          s2 *= s2;
          rimGlint = s2 * spec * 130;
        }
      }
    }
    // Low-key, cold moonlight grade: dim red and green, keep a cool blue lift.
    r = rgb[0] * lr * 0.86 + 3 + glint;
    g = rgb[1] * lg * 0.92 + 5 + glint + rimGlint * 0.75;
    b = rgb[2] * lb * 1.05 + 9 + glint * 1.05 + rimGlint;
  }
  const flash = poly.flash || 0;
  if (flash > 0) {
    r += (255 - r) * flash;
    g += (255 - g) * flash;
    b += (255 - b) * flash;
  }
  if (cam.fog !== false) {
    const fogNear = cam.fogNear ?? 14;
    const fogMax = cam.fogAmount ?? 0.45;
    const fogT = clamp((depth - fogNear) / 30, 0, 1) * fogMax;
    if (fogT > 0) {
      r += (FOG_RGB[0] - r) * fogT;
      g += (FOG_RGB[1] - g) * fogT;
      b += (FOG_RGB[2] - b) * fogT;
    }
  }
  return packRgb(r, g, b);
}

// --- polygon builders -------------------------------------------------------

function addFace(out, verts, nx, ny, nz, color, opts = {}) {
  const rgb = Array.isArray(color) ? color : rgbOf(color);
  let spec = opts.spec;
  if (spec === undefined) {
    if (opts.emissive) {
      spec = 0;
    } else {
      // Brighter, whiter materials (polished trim, blades) are glossier.
      const lum = (rgb[0] * 0.3 + rgb[1] * 0.59 + rgb[2] * 0.11) / 255;
      spec = lum * lum * 0.78 + lum * 0.1;
    }
  }
  out.push({
    v: verts,
    nx,
    ny,
    nz,
    rgb,
    emissive: !!opts.emissive,
    spec,
    ao: opts.ao === undefined ? 1 : opts.ao,
    doubleSided: !!opts.doubleSided,
    bias: opts.bias || 0,
    alpha: opts.alpha ?? 1,
    noFall: !!opts.noFall
  });
}

/// Rectangular prism from a to b. Width is measured along `side` (auto-picked
/// when omitted), thickness along the perpendicular. Faces carry explicit
/// outward normals so back faces can be culled.
function beam(out, a, b, halfW, halfD, color, opts = {}) {
  const ax = b.x - a.x;
  const ay = b.y - a.y;
  const az = b.z - a.z;
  const len = Math.hypot(ax, ay, az);
  if (len < 1e-5) return;
  const ux = ax / len;
  const uy = ay / len;
  const uz = az / len;

  let sx;
  let sy;
  let sz;
  if (opts.side) {
    let px = opts.side.x;
    let py = opts.side.y;
    let pz = opts.side.z;
    const d = px * ux + py * uy + pz * uz;
    px -= ux * d;
    py -= uy * d;
    pz -= uz * d;
    const l = Math.hypot(px, py, pz) || 1;
    sx = px / l;
    sy = py / l;
    sz = pz / l;
  } else {
    let rx = 0;
    let ry = 0;
    let rz = 0;
    if (Math.abs(uy) > 0.92) {
      rz = 1;
    } else {
      ry = 1;
    }
    // side = normalize(cross(axis, ref))
    let cx = uy * rz - uz * ry;
    let cy = uz * rx - ux * rz;
    let cz = ux * ry - uy * rx;
    const l = Math.hypot(cx, cy, cz) || 1;
    sx = cx / l;
    sy = cy / l;
    sz = cz / l;
  }
  // up = cross(side, axis)
  const tx = sy * uz - sz * uy;
  const ty = sz * ux - sx * uz;
  const tz = sx * uy - sy * ux;

  const sw = halfW;
  const td = halfD;
  const mk = (p, sSign, tSign) =>
    vec(p.x + sx * sw * sSign + tx * td * tSign, p.y + sy * sw * sSign + ty * td * tSign, p.z + sz * sw * sSign + tz * td * tSign);

  const app = mk(a, 1, 1);
  const apm = mk(a, 1, -1);
  const amm = mk(a, -1, -1);
  const amp = mk(a, -1, 1);
  const bpp = mk(b, 1, 1);
  const bpm = mk(b, 1, -1);
  const bmm = mk(b, -1, -1);
  const bmp = mk(b, -1, 1);

  // Side faces.
  addFace(out, [app, apm, bpm, bpp], sx, sy, sz, color, opts);
  addFace(out, [amm, amp, bmp, bmm], -sx, -sy, -sz, color, opts);
  // Top / bottom faces relative to the width axis.
  addFace(out, [amp, app, bpp, bmp], tx, ty, tz, color, opts);
  addFace(out, [apm, amm, bmm, bpm], -tx, -ty, -tz, color, opts);
  if (opts.caps !== false) {
    addFace(out, [bpp, bpm, bmm, bmp], ux, uy, uz, color, opts);
    addFace(out, [amp, app, apm, amm], -ux, -uy, -uz, color, opts);
  }
}

function lb(out, ax, ay, az, bx, by, bz, halfW, halfD, color, opts) {
  beam(out, vec(ax, ay, az), vec(bx, by, bz), halfW, halfD, color, opts);
}

// --- static 3D colosseum arena ---------------------------------------------

let arenaCache = null;

function polar(radius, deg, y) {
  const a = deg * DEG;
  return vec(Math.cos(a) * radius, y, Math.sin(a) * radius);
}

function addRing(out, r0, r1, y, colors, segments, opts = {}) {
  const up = vec(0, 1, 0);
  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * TAU;
    const a1 = ((i + 1) / segments) * TAU;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);
    const color = typeof colors === 'function' ? colors(i) : colors[i % colors.length];
    const pts = [
      vec(c0 * r0, y, s0 * r0),
      vec(c0 * r1, y, s0 * r1),
      vec(c1 * r1, y, s1 * r1),
      vec(c1 * r0, y, s1 * r0)
    ];
    addFace(out, pts, up.x, up.y, up.z, color, {
      doubleSided: true,
      bias: opts.bias ?? 0.8,
      emissive: opts.emissive,
      alpha: opts.alpha
    });
  }
}

function addCylinder(out, radius, y0, y1, colors, segments, opts = {}) {
  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * TAU;
    const a1 = ((i + 1) / segments) * TAU;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);
    const color = colors[i % colors.length];
    const pts = [
      vec(c0 * radius, y0, s0 * radius),
      vec(c0 * radius, y1, s0 * radius),
      vec(c1 * radius, y1, s1 * radius),
      vec(c1 * radius, y0, s1 * radius)
    ];
    const am = (a0 + a1) / 2;
    addFace(out, pts, -Math.cos(am), 0, -Math.sin(am), color, {
      doubleSided: true,
      bias: opts.bias ?? 0.3,
      alpha: opts.alpha
    });
  }
}

function buildArena() {
  const out = [];
  const N = 20;
  const R_CORE = 3.5;
  const R_STEP = 4.2;
  const R_FLOOR = 7.65;
  const WALL_R = 7.15;

  // Main duel platform.
  addRing(out, 0.001, R_CORE, FLOOR_Y, [0x1c113a, 0x231647, 0x1f133f, 0x26194d], N, { bias: 0.9 });
  addRing(out, 0.001, 1.25, FLOOR_Y + 0.006, [0x2a1b55, 0x2e1f5b], 16, { bias: 0.84 });
  addRing(out, 1.25, R_CORE, FLOOR_Y + 0.006, [0x211543, 0x25184a], N, { bias: 0.84 });

  // Glowing rune rings inlaid in the floor.
  addRing(out, 2.82, 2.98, FLOOR_Y + 0.012, [0x8a5cff], N, { bias: 0.78, emissive: true });
  addRing(out, 1.66, 1.73, FLOOR_Y + 0.012, [0x3d6fb8], N, { bias: 0.78, emissive: true, alpha: 0.9 });
  addRing(out, 0.98, 1.04, FLOOR_Y + 0.012, [0x4b2c8c], 16, { bias: 0.78 });
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * TAU + 0.39;
    const r0 = 1.3;
    const r1 = 2.72;
    const w = 0.035;
    const p = [
      vec(Math.cos(a) * r0 - Math.sin(a) * w, FLOOR_Y + 0.013, Math.sin(a) * r0 + Math.cos(a) * w),
      vec(Math.cos(a) * r1 - Math.sin(a) * w, FLOOR_Y + 0.013, Math.sin(a) * r1 + Math.cos(a) * w),
      vec(Math.cos(a) * r1 + Math.sin(a) * w, FLOOR_Y + 0.013, Math.sin(a) * r1 - Math.cos(a) * w),
      vec(Math.cos(a) * r0 + Math.sin(a) * w, FLOOR_Y + 0.013, Math.sin(a) * r0 - Math.cos(a) * w)
    ];
    addFace(out, p, 0, 1, 0, 0x5c3bb0, { doubleSided: true, bias: 0.77 });
  }

  // Step down from the platform to the outer floor.
  addCylinder(out, R_CORE, 0.18, FLOOR_Y, [0x140c2c, 0x1a1138], N, { bias: 0.4 });
  addRing(out, R_CORE, R_STEP, 0.18, [0x1a1136, 0x201644], N, { bias: 0.8 });
  addCylinder(out, R_STEP, 0, 0.18, [0x110a26, 0x150d2e], N, { bias: 0.35 });
  addRing(out, R_STEP, R_FLOOR, 0, [0x110a25, 0x170e2f, 0x1b1137, 0x150c2b], N, { bias: 0.86 });
  addCylinder(out, R_FLOOR, -1.4, 0, [0x0c0720, 0x110a27], N, { bias: 0.3 });

  // Outer glow seam where the floor meets the wall.
  addRing(out, 6.15, 6.28, 0.01, [0x6a3bd0], N, { bias: 0.76, emissive: true, alpha: 0.85 });

  // Colosseum wall wrapping the back half.
  const WALL_START = 164;
  const WALL_END = 376;
  const SEGS = 14;
  const span = (WALL_END - WALL_START) / SEGS;
  for (let i = 0; i < SEGS; i++) {
    const a0 = WALL_START + i * span;
    const a1 = a0 + span;
    const am = (a0 + a1) / 2;
    const wallColor = i % 2 === 0 ? 0x1a1038 : 0x211545;

    // Wall face.
    addFace(
      out,
      [polar(WALL_R, a0, 0), polar(WALL_R, a0, 4.55), polar(WALL_R, a1, 4.55), polar(WALL_R, a1, 0)],
      -Math.cos(am * DEG),
      0,
      -Math.sin(am * DEG),
      wallColor,
      { doubleSided: true, bias: 0.02 }
    );
    // Base trim.
    addFace(
      out,
      [polar(WALL_R - 0.08, a0, 0), polar(WALL_R - 0.08, a0, 0.5), polar(WALL_R - 0.08, a1, 0.5), polar(WALL_R - 0.08, a1, 0)],
      -Math.cos(am * DEG),
      0,
      -Math.sin(am * DEG),
      0x2b1b5c,
      { doubleSided: true, bias: 0.04 }
    );
    // Lit cornice along the top.
    addFace(
      out,
      [polar(WALL_R - 0.12, a0, 4.55), polar(WALL_R - 0.12, a0, 4.95), polar(WALL_R - 0.12, a1, 4.95), polar(WALL_R - 0.12, a1, 4.55)],
      -Math.cos(am * DEG),
      0,
      -Math.sin(am * DEG),
      0x35236b,
      { doubleSided: true, bias: 0.05 }
    );
    addFace(
      out,
      [polar(WALL_R - 0.3, a0, 4.95), polar(WALL_R - 0.3, a0, 5.14), polar(WALL_R - 0.3, a1, 5.14), polar(WALL_R - 0.3, a1, 4.95)],
      -Math.cos(am * DEG),
      0,
      -Math.sin(am * DEG),
      0x4a329a,
      { doubleSided: true, bias: 0.05 }
    );

    // Arched gateway inset.
    const half = span * 0.23;
    const ar = WALL_R - 0.16;
    const arch = [
      polar(ar, am - half, 0.55),
      polar(ar, am - half, 2.72),
      polar(ar, am - half * 0.62, 3.12),
      polar(ar, am, 3.3),
      polar(ar, am + half * 0.62, 3.12),
      polar(ar, am + half, 2.72),
      polar(ar, am + half, 0.55)
    ];
    addFace(out, arch, -Math.cos(am * DEG), 0, -Math.sin(am * DEG), 0x070412, {
      doubleSided: true,
      bias: -0.05
    });
    // A faint violet rim inside each gateway.
    const rimColor = i % 2 === 0 ? 0x5b35b8 : 0x3b6db6;
    addFace(
      out,
      [polar(ar - 0.03, am - half, 0.55), polar(ar - 0.03, am - half, 2.72), polar(ar - 0.03, am - half + 0.7, 2.72), polar(ar - 0.03, am - half + 0.7, 0.55)],
      -Math.cos(am * DEG),
      0,
      -Math.sin(am * DEG),
      rimColor,
      { doubleSided: true, bias: -0.08, alpha: 0.55 }
    );
  }

  // Pillars between wall segments.
  for (let j = 0; j <= SEGS; j++) {
    const a = WALL_START + j * span;
    const base = polar(WALL_R + 0.12, a, 0);
    lb(out, base.x, 0.2, base.z, base.x, 5.3, base.z, 0.21, 0.21, 0x2e1e60, { caps: false, bias: 0.03 });
    lb(out, base.x, 4.92, base.z, base.x, 5.42, base.z, 0.34, 0.34, 0x452f8b, { bias: 0.04 });
    lb(out, base.x, 0, base.z, base.x, 0.5, base.z, 0.32, 0.32, 0x241650, { caps: false, bias: 0.04 });
    // Glowing rune band near the capital.
    lb(out, base.x, 4.58, base.z, base.x, 4.7, base.z, 0.235, 0.235, 0x7d55e8, {
      emissive: true,
      caps: false,
      alpha: 0.8,
      bias: 0.02
    });
  }

  // Banners hanging at intervals.
  const bannerAngles = [196, 236, 304, 344];
  bannerAngles.forEach((deg, idx) => {
    const a = deg * DEG;
    const radial = vec(Math.cos(a), 0, Math.sin(a));
    const tangent = vec(-Math.sin(a), 0, Math.cos(a));
    const r = WALL_R - 0.26;
    const cx = radial.x * r + radial.z * 0; // anchor points built from polar below
    void cx;
    const top = 4.15;
    const bottom = 1.5;
    const halfW = 0.34;
    const p = (s, y) => vec(radial.x * r + tangent.x * halfW * s, y, radial.z * r + tangent.z * halfW * s);
    const bannerColor = idx % 2 === 0 ? 0x7a1738 : 0x1d3f8f;
    addFace(out, [p(-1, top), p(1, top), p(1, bottom), vec(radial.x * r, 1.16, radial.z * r), p(-1, bottom)], -radial.x, 0, -radial.z, bannerColor, {
      doubleSided: true,
      bias: -0.1
    });
    // Gold diamond.
    const dy = 2.95;
    const rr = r - 0.03;
    const d = (s, up) => vec(radial.x * rr + tangent.x * 0.18 * s, dy + up, radial.z * rr + tangent.z * 0.18 * s);
    addFace(out, [d(0, 0.34), d(0.8, 0), d(0, -0.34), d(-0.8, 0)], -radial.x, 0, -radial.z, 0xffd166, {
      doubleSided: true,
      bias: -0.13,
      emissive: true,
      alpha: 0.88
    });
  });

  // Fire bowls along the wall.
  const torches = [];
  [200, 247, 293, 340].forEach((deg) => {
    const a = deg * DEG;
    const r = 6.55;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    lb(out, x, 4.1, z, x, 4.42, z, 0.24, 0.24, 0x281747, { bias: -0.02 });
    lb(out, x, 4.42, z, x, 4.58, z, 0.3, 0.3, 0x3a2268, { caps: false, bias: -0.02 });
    // Flame body made of two crossed glowing shapes.
    lb(out, x, 4.55, z, x, 5.2, z, 0.11, 0.11, 0xffb347, { emissive: true, bias: -0.04 });
    lb(out, x, 4.6, z, x, 5.0, z, 0.07, 0.07, 0xfff1ae, { emissive: true, bias: -0.05 });
    torches.push({ x, y: 4.95, z });
  });

  return { polys: out, torches };
}

function buildCyberArena(ultra) {
  const out = [];
  const glows = [];
  const R = 10.3;
  const N = 24;
  const floorY = FLOOR_Y;

  // Main neon deck.
  addRing(out, 0.001, R, floorY, [0x0f1426, 0x131a30, 0x10172a, 0x162038], N, { bias: 0.9 });
  addRing(out, 0.001, 2.0, floorY + 0.004, [0x1c2440, 0x1a213a], 16, { bias: 0.86 });
  addRing(out, 2.0, 5.2, floorY + 0.004, [0x121a2e, 0x151d34], N, { bias: 0.86 });
  addRing(out, 5.2, 8.2, floorY + 0.004, [0x11182c, 0x141c33], N, { bias: 0.86 });
  addRing(out, 8.2, 9.5, floorY + 0.004, [0x0d1324, 0x10172a], N, { bias: 0.86 });

  // Glowing circuit rings.
  addRing(out, 2.05, 2.22, floorY + 0.01, [0x4ff2ff], N, { bias: 0.78, emissive: true, alpha: 0.85 });
  addRing(out, 5.26, 5.44, floorY + 0.01, [0x8a5cff], N, { bias: 0.78, emissive: true, alpha: 0.8 });
  addRing(out, 8.26, 8.46, floorY + 0.01, [0xff4fd8], N, { bias: 0.78, emissive: true, alpha: 0.8 });
  addRing(out, 9.56, 9.74, floorY + 0.01, [0x4ff2ff], N, { bias: 0.78, emissive: true, alpha: 0.55 });
  addRing(out, 0.86, 1.02, floorY + 0.01, [0xffd166], 16, { bias: 0.78, emissive: true, alpha: 0.75 });
  addRing(out, 0.3, 0.42, floorY + 0.012, [0x4ff2ff], 12, { bias: 0.77, emissive: true, alpha: 0.8 });

  // Radial circuit spokes.
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * TAU + 0.13;
    const r0 = 1.06;
    const r1 = 9.45;
    const w = 0.045;
    const p = [
      vec(Math.cos(a) * r0 - Math.sin(a) * w, floorY + 0.011, Math.sin(a) * r0 + Math.cos(a) * w),
      vec(Math.cos(a) * r1 - Math.sin(a) * w, floorY + 0.011, Math.sin(a) * r1 + Math.cos(a) * w),
      vec(Math.cos(a) * r1 + Math.sin(a) * w, floorY + 0.011, Math.sin(a) * r1 - Math.cos(a) * w),
      vec(Math.cos(a) * r0 + Math.sin(a) * w, floorY + 0.011, Math.sin(a) * r0 - Math.cos(a) * w)
    ];
    const col = k % 3 === 0 ? 0x4ff2ff : k % 3 === 1 ? 0x8a5cff : 0xff4fd8;
    addFace(out, p, 0, 1, 0, col, { doubleSided: true, bias: 0.77, emissive: true, alpha: 0.38 });
  }

  // Deck edge, energy rail and outer apron.
  addCylinder(out, R, -1.6, floorY, [0x0a0f1e, 0x0d1324], N, { bias: 0.4 });
  addCylinder(out, R + 0.02, floorY - 0.17, floorY - 0.06, [0x4ff2ff, 0xff4fd8], N, { bias: 0.3, emissive: true, alpha: 0.82 });
  addCylinder(out, 10.0, floorY, floorY + 0.4, [0x141b31, 0x19213b], N, { bias: 0.32 });
  addCylinder(out, 9.98, floorY + 0.4, floorY + 0.48, [0x4ff2ff, 0xff4fd8, 0x8a5cff], N, { bias: 0.28, emissive: true, alpha: 0.85 });
  addRing(out, R, 14.8, 0, [0x0a0e1c, 0x0c1122, 0x0e1428], N, { bias: 0.92 });
  addCylinder(out, 14.8, -2.4, 0, [0x070a15, 0x090d19], N, { bias: 0.5 });
  addRing(out, 15.0, 36, -1.8, [0x060812], N, { bias: 0.96 });
  addRing(out, 11.4, 11.55, 0.012, [0x4ff2ff], N, { bias: 0.8, emissive: true, alpha: 0.45 });

  // Cover props: cargo crates, holo barriers and energy pylons.
  for (let i = 0; i < OBSTACLES.length; i++) {
    const o = OBSTACLES[i];
    const neon = o.neon;
    const y0 = FLOOR_Y;
    if (o.type === 'crate') {
      const hw = o.r * 0.86;
      lb(out, o.x, y0, o.z, o.x, y0 + o.h, o.z, hw, hw, 0x1a2342, { bias: 0.05 });
      lb(out, o.x, y0 + o.h - 0.12, o.z, o.x, y0 + o.h + 0.04, o.z, hw + 0.04, hw + 0.04, 0x2b3766, { bias: 0.04 });
      lb(out, o.x, y0 + o.h * 0.48, o.z, o.x, y0 + o.h * 0.56, o.z, hw + 0.035, hw + 0.035, neon, {
        caps: false,
        emissive: true,
        alpha: 0.85,
        bias: 0.02
      });
      lb(out, o.x, y0 + 0.16, o.z, o.x, y0 + 0.24, o.z, hw + 0.03, hw + 0.03, 0x8a5cff, {
        caps: false,
        emissive: true,
        alpha: 0.7,
        bias: 0.02
      });
      glows.push({ x: o.x, y: y0 + o.h * 0.62, z: o.z, color: neon, size: 3.0, alpha: 0.26 });
    } else if (o.type === 'barrier') {
      for (const s of [-1, 1]) {
        const px = o.x + s * o.r * 0.78;
        lb(out, px, y0, o.z, px, y0 + o.h, o.z, 0.16, 0.16, 0x263159, { bias: 0.05 });
        lb(out, px, y0 + o.h, o.z, px, y0 + o.h + 0.12, o.z, 0.19, 0.19, neon, { emissive: true, alpha: 0.9, bias: 0.03 });
      }
      lb(out, o.x - o.r * 0.7, y0 + o.h * 0.58, o.z, o.x + o.r * 0.7, y0 + o.h * 0.58, o.z, 0.06, 0.17, neon, {
        caps: false,
        emissive: true,
        alpha: 0.82,
        bias: 0.03
      });
      lb(out, o.x - o.r * 0.7, y0 + 0.2, o.z, o.x + o.r * 0.7, y0 + 0.2, o.z, 0.045, 0.11, 0x4ff2ff, {
        caps: false,
        emissive: true,
        alpha: 0.6,
        bias: 0.03
      });
      glows.push({ x: o.x, y: y0 + o.h * 0.66, z: o.z, color: neon, size: 2.8, alpha: 0.28 });
    } else {
      lb(out, o.x, y0, o.z, o.x, y0 + 0.55, o.z, 0.55, 0.55, 0x1c2748, { bias: 0.05 });
      lb(out, o.x, y0 + 0.5, o.z, o.x, y0 + o.h - 0.9, o.z, 0.27, 0.27, 0x28345c, { caps: false, bias: 0.04 });
      for (const frac of [0.32, 0.6, 0.84]) {
        const by = y0 + o.h * frac;
        lb(out, o.x, by, o.z, o.x, by + 0.09, o.z, 0.31, 0.31, neon, { caps: false, emissive: true, alpha: 0.9, bias: 0.02 });
      }
      lb(out, o.x, y0 + o.h - 0.9, o.z, o.x, y0 + o.h, o.z, 0.42, 0.42, 0x1d2848, { bias: 0.04 });
      lb(out, o.x, y0 + o.h - 0.2, o.z, o.x, y0 + o.h + 0.16, o.z, 0.2, 0.2, neon, { emissive: true, alpha: 0.95, bias: 0.02 });
      glows.push({ x: o.x, y: y0 + o.h + 0.18, z: o.z, color: neon, size: 6.0, alpha: 0.42 });
      glows.push({ x: o.x, y: y0 + o.h * 0.58, z: o.z, color: neon, size: 3.4, alpha: 0.18 });
    }
  }

  // Neon megacity skyline all around the deck.
  const neonPalette = [0x4ff2ff, 0xff4fd8, 0x8a5cff, 0xffd166, 0x35f0b0];
  const buildingColors = [0x0a0f22, 0x0d132b, 0x0f1533, 0x0b1026, 0x12102e];
  const count = 18;
  for (let k = 0; k < count; k++) {
    const ang = (k / count) * TAU + 0.17;
    const rad = 20 + ((k * 7) % 5) * 3.0;
    const w = 2.5 + ((k * 5) % 4) * 0.8;
    const h = 9 + ((k * 11) % 6) * 3.6;
    const cx = Math.cos(ang) * rad;
    const cz = Math.sin(ang) * rad;
    const radX = Math.cos(ang);
    const radZ = Math.sin(ang);
    const tanX = -radZ;
    const tanZ = radX;
    const color = buildingColors[k % buildingColors.length];
    const neon = neonPalette[k % neonPalette.length];
    const neon2 = neonPalette[(k + 2) % neonPalette.length];

    lb(out, cx, -2, cz, cx, h, cz, w / 2, w / 2, color, { caps: false, bias: 0.1 });
    lb(out, cx, h, cz, cx, h + 1.8, cz, w * 0.27, w * 0.27, 0x0e142c, { caps: true, bias: 0.1 });

    // Glowing vertical seams on the two arena-facing corners.
    for (const s of [-1, 1]) {
      const ex = cx - radX * (w / 2) + tanX * s * (w / 2) * 0.94;
      const ez = cz - radZ * (w / 2) + tanZ * s * (w / 2) * 0.94;
      lb(out, ex, 2.5, ez, ex, h - 0.4, ez, 0.075, 0.075, neon, { caps: false, emissive: true, alpha: 0.78, bias: 0.06 });
    }
    // Lit floor bands.
    for (let i = 0; i < 3; i++) {
      const y = h * (0.34 + i * 0.2);
      lb(out, cx, y, cz, cx, y + 0.12, cz, w / 2 + 0.04, w / 2 + 0.04, neon, {
        caps: false,
        emissive: true,
        alpha: 0.34,
        bias: 0.08
      });
    }
    // A glowing sign board on some towers.
    if (k % 3 === 0) {
      const sx = cx - radX * (w / 2 + 0.12);
      const sz = cz - radZ * (w / 2 + 0.12);
      const sy = h * 0.6;
      const hw = w * 0.52;
      const ph = w * 0.42;
      const quad = [
        vec(sx - tanX * hw, sy - ph, sz - tanZ * hw),
        vec(sx - tanX * hw, sy + ph, sz - tanZ * hw),
        vec(sx + tanX * hw, sy + ph, sz + tanZ * hw),
        vec(sx + tanX * hw, sy - ph, sz + tanZ * hw)
      ];
      addFace(out, quad, -radX, 0, -radZ, neon2, { doubleSided: true, bias: 0.04, emissive: true, alpha: 0.72 });
      const quad2 = [
        vec(sx - tanX * hw * 0.72 - radX * 0.12, sy - ph * 0.35, sz - tanZ * hw * 0.72 - radZ * 0.12),
        vec(sx - tanX * hw * 0.72 - radX * 0.12, sy + ph * 0.35, sz - tanZ * hw * 0.72 - radZ * 0.12),
        vec(sx + tanX * hw * 0.72 - radX * 0.12, sy + ph * 0.35, sz + tanZ * hw * 0.72 - radZ * 0.12),
        vec(sx + tanX * hw * 0.72 - radX * 0.12, sy - ph * 0.35, sz + tanZ * hw * 0.72 - radZ * 0.12)
      ];
      addFace(out, quad2, -radX, 0, -radZ, 0xfff1c2, { doubleSided: true, bias: 0.03, emissive: true, alpha: 0.5 });
      glows.push({ x: sx, y: sy, z: sz, color: neon2, size: 6.5, alpha: 0.32 });
    }
  }

  // Flying traffic streaks and rooftop beacons.
  for (let k = 0; k < 6; k++) {
    const ang = k * 1.04 + 0.42;
    const rad = 12.8 + (k % 3) * 4.0;
    const y = 6.4 + (k % 4) * 2.3;
    const cx = Math.cos(ang) * rad;
    const cz = Math.sin(ang) * rad;
    const tanX = -Math.sin(ang);
    const tanZ = Math.cos(ang);
    const col = k % 2 === 0 ? 0xff4fd8 : 0x4ff2ff;
    lb(out, cx - tanX * 0.7, y, cz - tanZ * 0.7, cx + tanX * 0.7, y, cz + tanZ * 0.7, 0.07, 0.07, col, {
      caps: false,
      emissive: true,
      alpha: 0.85
    });
    glows.push({ x: cx, y, z: cz, color: col, size: 2.6, alpha: 0.36 });
  }

  if (ultra) {
    // Ultra graphics: a second, taller skyline behind the first, lit windows
    // on the near towers and a busier stream of flying traffic.
    for (let k = 0; k < 12; k++) {
      const ang = (k / 12) * TAU + 0.31;
      const rad = 44 + (k % 4) * 6;
      const w = 5 + ((k * 3) % 3) * 1.4;
      const h = 20 + ((k * 7) % 5) * 5;
      const cx = Math.cos(ang) * rad;
      const cz = Math.sin(ang) * rad;
      const radX = Math.cos(ang);
      const radZ = Math.sin(ang);
      const color = buildingColors[(k + 2) % buildingColors.length];
      const neon = neonPalette[(k + 1) % neonPalette.length];
      lb(out, cx, -2, cz, cx, h, cz, w / 2, w / 2, color, { caps: false, bias: 0.14 });
      lb(out, cx, h, cz, cx, h + 3.2, cz, w * 0.24, w * 0.24, 0x0e142c, { bias: 0.14 });
      const fx = cx - radX * (w / 2 + 0.04);
      const fz = cz - radZ * (w / 2 + 0.04);
      lb(out, fx, h * 0.25, fz, fx, h * 0.92, fz, 0.11, 0.11, neon, {
        caps: false,
        emissive: true,
        alpha: 0.6,
        bias: 0.1
      });
      glows.push({ x: cx, y: h + 3.4, z: cz, color: neon, size: 5.5, alpha: 0.3 });
    }
    for (let k = 0; k < count; k++) {
      const ang = (k / count) * TAU + 0.17;
      const rad = 20 + ((k * 7) % 5) * 3.0;
      const w = 2.5 + ((k * 5) % 4) * 0.8;
      const h = 9 + ((k * 11) % 6) * 3.6;
      const cx = Math.cos(ang) * rad;
      const cz = Math.sin(ang) * rad;
      const radX = Math.cos(ang);
      const radZ = Math.sin(ang);
      const tanX = -radZ;
      const tanZ = radX;
      const sx = cx - radX * (w / 2 + 0.05);
      const sz = cz - radZ * (w / 2 + 0.05);
      const winColor = k % 2 === 0 ? 0xffe1a8 : 0x9fe8ff;
      for (let row = 0; row < 6; row++) {
        if ((k * 7 + row * 13) % 5 === 0) continue;
        const wy = 2.6 + row * ((h - 3.4) / 6.4);
        const halfW2 = w * (0.16 + ((k + row) % 3) * 0.06);
        const off = (((k * 3 + row * 5) % 5) - 2) * w * 0.13;
        const c0x = sx + tanX * off;
        const c0z = sz + tanZ * off;
        const quad = [
          vec(c0x - tanX * halfW2, wy, c0z - tanZ * halfW2),
          vec(c0x - tanX * halfW2, wy + 0.34, c0z - tanZ * halfW2),
          vec(c0x + tanX * halfW2, wy + 0.34, c0z + tanZ * halfW2),
          vec(c0x + tanX * halfW2, wy, c0z + tanZ * halfW2)
        ];
        addFace(out, quad, -radX, 0, -radZ, winColor, {
          doubleSided: true,
          bias: 0.05,
          emissive: true,
          alpha: 0.55
        });
      }
    }
    for (let k = 6; k < 12; k++) {
      const ang = k * 1.04 + 0.42;
      const rad = 15.5 + (k % 3) * 5.0;
      const y = 8.5 + (k % 4) * 2.6;
      const cx = Math.cos(ang) * rad;
      const cz = Math.sin(ang) * rad;
      const tanX = -Math.sin(ang);
      const tanZ = Math.cos(ang);
      const col = k % 2 === 0 ? 0xff4fd8 : 0x4ff2ff;
      lb(out, cx - tanX * 0.9, y, cz - tanZ * 0.9, cx + tanX * 0.9, y, cz + tanZ * 0.9, 0.07, 0.07, col, {
        caps: false,
        emissive: true,
        alpha: 0.8
      });
      glows.push({ x: cx, y, z: cz, color: col, size: 2.8, alpha: 0.32 });
    }
  }

  glows.push({ x: 0, y: floorY + 0.28, z: 0, color: 0x4ff2ff, size: 5.5, alpha: 0.22 });
  return { polys: out, glows };
}

let arenaUltraCache = null;

export function getArenaData(ultra) {
  if (ultra) {
    if (!arenaUltraCache) arenaUltraCache = buildCyberArena(true);
    return arenaUltraCache;
  }
  if (!arenaCache) arenaCache = buildCyberArena(false);
  return arenaCache;
}

// --- camera -----------------------------------------------------------------

function makeLookAt(pos, target) {
  const fwd = norm(sub(target, pos));
  const right = norm(cross(fwd, vec(0, 1, 0)));
  const up = cross(right, fwd);
  return { pos, fwd, right, up };
}

export function createCamera(W, H, view, localIndex) {
  const aspect = W / H;
  const t = clamp((aspect - 0.5) / (1.6 - 0.5), 0, 1);
  const yawAbs = lerp(0.86, 0.33, t);
  const yaw = (localIndex === 1 ? 1 : -1) * yawAbs;
  const pitch = 0.235;
  const dist = 11.5;
  const target = vec(0, 1.62, 0);
  const cosP = Math.cos(pitch);
  const pos = vec(
    target.x + Math.sin(yaw) * dist * cosP,
    target.y + Math.sin(pitch) * dist,
    target.z + Math.cos(yaw) * dist * cosP
  );
  const base = makeLookAt(pos, target);
  const cam = {
    ...base,
    W,
    H,
    cx: W / 2,
    cy: view.arenaTop + view.arenaH * 0.54,
    focal: 1,
    near: 0.6,
    fog: true
  };

  // Fit the duel (both fighters, their raised blades and a little breathing
  // room) comfortably inside the arena area, whatever the screen shape.
  const minX = -2.85;
  const maxX = 2.85;
  const minY = FLOOR_Y - 0.05;
  const maxY = FLOOR_Y + 3.95;
  const minZ = -1.0;
  const maxZ = 1.0;
  let minNx = Infinity;
  let maxNx = -Infinity;
  let minNy = Infinity;
  let maxNy = -Infinity;
  for (const x of [minX, maxX]) {
    for (const y of [minY, maxY]) {
      for (const z of [minZ, maxZ]) {
        const d = sub(vec(x, y, z), cam.pos);
        const depth = dot(d, cam.fwd);
        if (depth < cam.near) continue;
        const nx = dot(d, cam.right) / depth;
        const ny = -dot(d, cam.up) / depth;
        if (nx < minNx) minNx = nx;
        if (nx > maxNx) maxNx = nx;
        if (ny < minNy) minNy = ny;
        if (ny > maxNy) maxNy = ny;
      }
    }
  }
  const spanX = Math.max(0.001, maxNx - minNx);
  const spanY = Math.max(0.001, maxNy - minNy);
  const fWidth = (W * 0.9) / spanX;
  const fHeight = (view.arenaH * 0.84) / spanY;
  const focal = Math.min(fWidth, fHeight);
  cam.focal = focal;
  cam.cx = W / 2 - ((minNx + maxNx) / 2) * focal;
  cam.cy = view.arenaTop + (view.arenaH - spanY * focal) / 2 - minNy * focal;
  return cam;
}

export function projectPoint(cam, x, y, z) {
  const dx = x - cam.pos.x;
  const dy = y - cam.pos.y;
  const dz = z - cam.pos.z;
  const depth = dx * cam.fwd.x + dy * cam.fwd.y + dz * cam.fwd.z;
  if (depth < cam.near) return null;
  const sx = cam.cx + (cam.focal * (dx * cam.right.x + dy * cam.right.y + dz * cam.right.z)) / depth;
  const sy = cam.cy - (cam.focal * (dx * cam.up.x + dy * cam.up.y + dz * cam.up.z)) / depth;
  return { x: sx, y: sy, depth };
}

function projectPolys(polys, cam, useLights) {
  const out = [];
  const px = cam.pos.x;
  const py = cam.pos.y;
  const pz = cam.pos.z;
  const fwd = cam.fwd;
  const right = cam.right;
  const up = cam.up;
  const focal = cam.focal;
  const cx = cam.cx;
  const cy = cam.cy;
  const near = cam.near;
  const maxX = cam.W + 90;
  const maxY = cam.H + 90;
  for (let k = 0; k < polys.length; k++) {
    const poly = polys[k];
    const v = poly.v;
    const n = v.length;

    let mx = 0;
    let my = 0;
    let mz = 0;
    for (let i = 0; i < n; i++) {
      mx += v[i].x;
      my += v[i].y;
      mz += v[i].z;
    }
    mx /= n;
    my /= n;
    mz /= n;
    if (!poly.doubleSided) {
      const facing = poly.nx * (px - mx) + poly.ny * (py - my) + poly.nz * (pz - mz);
      if (facing <= 0) continue;
    }

    const pts = new Array(n);
    let depthSum = 0;
    let minSX = Infinity;
    let maxSX = -Infinity;
    let minSY = Infinity;
    let maxSY = -Infinity;
    let clipped = false;
    for (let i = 0; i < n; i++) {
      const p = v[i];
      const dx = p.x - px;
      const dy = p.y - py;
      const dz = p.z - pz;
      const depth = dx * fwd.x + dy * fwd.y + dz * fwd.z;
      if (depth < near) {
        clipped = true;
        break;
      }
      const sx = cx + (focal * (dx * right.x + dy * right.y + dz * right.z)) / depth;
      const sy = cy - (focal * (dx * up.x + dy * up.y + dz * up.z)) / depth;
      if (sx < minSX) minSX = sx;
      if (sx > maxSX) maxSX = sx;
      if (sy < minSY) minSY = sy;
      if (sy > maxSY) maxSY = sy;
      pts[i] = { x: sx, y: sy };
      depthSum += depth;
    }
    if (clipped) continue;
    if (maxSX < -90 || minSX > maxX || maxSY < -90 || minSY > maxY) continue;
    const avgDepth = depthSum / n;
    out.push({
      pts,
      depth: avgDepth + (poly.bias || 0),
      color: shadePack(poly, avgDepth, cam, mx, my, mz, !!useLights),
      alpha: poly.alpha ?? 1
    });
  }
  return out;
}

export function projectArena(polys, cam, useLights) {
  return projectPolys(polys, cam, useLights);
}

/// Assembles a camera looking from pos at target with an explicit projection
/// setup. Used by the live action camera every frame.
export function cameraLookAt(pos, target, opts) {
  const basis = makeLookAt(pos, target);
  return {
    ...basis,
    W: opts.W,
    H: opts.H,
    cx: opts.cx,
    cy: opts.cy,
    focal: opts.focal,
    near: opts.near ?? 0.12,
    fog: opts.fog !== false,
    fogNear: opts.fogNear ?? 17,
    fogAmount: opts.fogAmount ?? 0.4
  };
}

/// Builds fighter polygons, projects them, merges them with the cached arena,
/// sorts far-to-near and paints the result into a Phaser Graphics object.
/// A fighter flagged fpMode contributes a first-person sword instead of a body.
export function renderWorld(g, cam, arenaProjected, fighters, time) {
  const out = arenaProjected.slice();
  const worldPolys = [];
  const reflPolys = cam.ultra ? [] : null;
  for (let i = 0; i < fighters.length; i++) {
    const f = fighters[i];
    // The first-person weapon is drawn by the HUD layer; skip the local body.
    if (f.fpMode) continue;
    f.ultra = !!cam.ultra;
    if (!reflPolys) {
      buildKnightPolygons(worldPolys, f, time);
      continue;
    }
    // Ultra graphics: build the knight once, then mirror it under the deck as
    // a dim wet-stone reflection that fades out with height.
    const tmp = [];
    buildKnightPolygons(tmp, f, time);
    for (let k = 0; k < tmp.length; k++) {
      const p = tmp[k];
      worldPolys.push(p);
      const n = p.v.length;
      const verts = new Array(n);
      let height = 0;
      for (let j = 0; j < n; j++) {
        const v = p.v[j];
        height += v.y - FLOOR_Y;
        verts[j] = { x: v.x, y: FLOOR_Y * 2 - v.y, z: v.z };
      }
      height /= n;
      if (height < -0.05) continue;
      const fade = clamp(1 - height / 2.4, 0.06, 1);
      const rgb = p.rgb;
      reflPolys.push({
        v: verts,
        nx: p.nx,
        ny: -p.ny,
        nz: p.nz,
        rgb: p.emissive
          ? rgb
          : [Math.min(255, rgb[0] * 0.7 + 6), Math.min(255, rgb[1] * 0.72 + 8), Math.min(255, rgb[2] * 0.8 + 20)],
        emissive: !!p.emissive,
        spec: (p.spec || 0) * 0.5,
        ao: 1,
        doubleSided: p.doubleSided,
        bias: (p.bias || 0) - 0.55,
        alpha: (p.alpha === undefined ? 1 : p.alpha) * 0.34 * fade,
        flash: p.flash || 0
      });
    }
  }
  if (worldPolys.length) {
    const dyn = projectPolys(worldPolys, cam, true);
    for (let i = 0; i < dyn.length; i++) out.push(dyn[i]);
  }
  if (reflPolys && reflPolys.length) {
    const refl = projectPolys(reflPolys, cam, true);
    for (let i = 0; i < refl.length; i++) out.push(refl[i]);
  }
  out.sort((a, b) => b.depth - a.depth);
  for (let i = 0; i < out.length; i++) {
    const e = out[i];
    g.fillStyle(e.color, e.alpha);
    g.fillPoints(e.pts, true, true);
  }
}

/// First-person sword drawn in camera space: rests lower-right, pulls back on
/// wind-up and sweeps across the view on a slash.
function buildFirstPersonSword(out, cam, f, time) {
  const P = f.palette;
  const trim = P.trim;
  const glow = P.glow;
  const blade = P.blade;
  const wind = clamp(f.fpWind || 0, 0, 1);
  const swing = clamp(f.fpSwing || 0, 0, 1);
  const bob = Math.sin((time || 0) * 2.1 + (f.idx || 0)) * 0.012;

  const camPos = (r, u, fw) => ({
    x: cam.pos.x + cam.right.x * r + cam.up.x * u + cam.fwd.x * fw,
    y: cam.pos.y + cam.right.y * r + cam.up.y * u + cam.fwd.y * fw,
    z: cam.pos.z + cam.right.z * r + cam.up.z * u + cam.fwd.z * fw
  });
  const camDir = (r, u, fw) => ({
    x: cam.right.x * r + cam.up.x * u + cam.fwd.x * fw,
    y: cam.right.y * r + cam.up.y * u + cam.fwd.y * fw,
    z: cam.right.z * r + cam.up.z * u + cam.fwd.z * fw
  });

  const restH = { r: 0.45, u: -0.36 + bob, f: 0.84 };
  const restD = { r: 0.2, u: 0.72, f: 0.66 };
  const windH = { r: 0.63, u: -0.02 + bob, f: 0.8 };
  const windD = { r: 0.52, u: 0.8, f: 0.25 };
  const slashStartH = { r: 0.58, u: -0.05, f: 0.82 };
  const slashStartD = { r: 0.55, u: 0.74, f: 0.38 };
  const slashEndH = { r: -0.34, u: -0.4, f: 0.9 };
  const slashEndD = { r: -0.74, u: 0.2, f: 0.64 };

  let h;
  let d;
  if (swing > 0.001) {
    const e = swing;
    h = {
      r: lerp(slashStartH.r, slashEndH.r, e),
      u: lerp(slashStartH.u, slashEndH.u, e),
      f: lerp(slashStartH.f, slashEndH.f, e)
    };
    d = {
      r: lerp(slashStartD.r, slashEndD.r, e),
      u: lerp(slashStartD.u, slashEndD.u, e),
      f: lerp(slashStartD.f, slashEndD.f, e)
    };
  } else {
    h = {
      r: lerp(restH.r, windH.r, wind),
      u: lerp(restH.u, windH.u, wind),
      f: lerp(restH.f, windH.f, wind)
    };
    d = {
      r: lerp(restD.r, windD.r, wind),
      u: lerp(restD.u, windD.u, wind),
      f: lerp(restD.f, windD.f, wind)
    };
  }

  const hilt = camPos(h.r, h.u, h.f);
  const dir = norm(camDir(d.r, d.u, d.f));
  let side = cross(dir, cam.fwd);
  if (Math.hypot(side.x, side.y, side.z) < 0.05) side = cam.right;
  side = norm(side);

  const along = (base, dist, sOff = 0) => ({
    x: base.x + dir.x * dist + side.x * sOff,
    y: base.y + dir.y * dist + side.y * sOff,
    z: base.z + dir.z * dist + side.z * sOff
  });

  // Gauntlet, grip, pommel, crossguard.
  beam(out, along(hilt, -0.1), along(hilt, 0.02), 0.1, 0.1, trim.base, { side });
  beam(out, along(hilt, -0.22), along(hilt, 0.12), 0.05, 0.05, 0x281c2c);
  beam(out, along(hilt, -0.28), along(hilt, -0.16), 0.07, 0.07, trim.light);
  const guardC = along(hilt, 0.15);
  beam(
    out,
    { x: guardC.x - side.x * 0.27, y: guardC.y - side.y * 0.27, z: guardC.z - side.z * 0.27 },
    { x: guardC.x + side.x * 0.27, y: guardC.y + side.y * 0.27, z: guardC.z + side.z * 0.27 },
    0.05,
    0.06,
    trim.base
  );

  // Blade with glowing fuller.
  const bladeBase = along(hilt, 0.2);
  const mid = along(bladeBase, 0.95);
  const tip = along(bladeBase, 1.44);
  const tip2 = along(bladeBase, 1.58);
  beam(out, bladeBase, mid, 0.085, 0.024, blade.base, { side });
  beam(out, mid, tip, 0.05, 0.025, blade.light, { side });
  beam(out, tip, tip2, 0.024, 0.016, blade.light, { side });
  const fuller = f.furyBlade ? 0xffd166 : glow.base;
  beam(out, along(bladeBase, 0.04), along(bladeBase, 1.24), 0.025, 0.032, fuller, {
    side,
    emissive: true,
    bias: -0.002
  });
  if (f.furyBlade) {
    beam(out, along(bladeBase, 0.04), along(bladeBase, 1.24), 0.042, 0.038, 0xffa63d, {
      side,
      emissive: true,
      alpha: 0.5,
      bias: -0.001
    });
  }
}

// --- low-poly knight --------------------------------------------------------

export function paletteFor(rawLoadout) {
  const l = normalizeLoadout(rawLoadout);
  return {
    armor: ARMORS[l.armor],
    trim: TRIMS[l.trim],
    cape: CAPES[l.cape],
    glow: GLOWS[l.glow],
    blade: BLADES[l.blade]
  };
}

/// Local-space knight: +x toward the rival, +y up from the feet, z sideways.
export function buildKnightLocal(f, time) {
  const out = [];
  const P = f.palette;
  const armor = P.armor;
  const trim = P.trim;
  const cape = P.cape;
  const glow = P.glow;
  const blade = P.blade;
  const idx = f.idx || 0;
  const sway = Math.sin(time * 2.15 + idx * 1.7) * 0.05;
  const sway2 = Math.sin(time * 2.65 + 1.2 + idx * 0.9) * 0.04;
  const boot = 0x171226;
  const dark = 0x0a0715;

  // Legs in a wide duelling stance: one foot forward, one braced behind.
  // Back leg.
  lb(out, -0.03, 0.95, -0.17, -0.22, 0.56, -0.19, 0.115, 0.13, armor.dark);
  lb(out, -0.22, 0.56, -0.19, -0.35, 0.14, -0.2, 0.095, 0.105, armor.base);
  lb(out, -0.3, 0.58, -0.19, -0.23, 0.5, -0.19, 0.12, 0.135, trim.dark);
  lb(out, -0.47, 0.1, -0.2, -0.24, 0.1, -0.2, 0.1, 0.085, boot);
  lb(out, -0.26, 0.115, -0.2, -0.13, 0.105, -0.19, 0.09, 0.07, armor.dark);
  // Front leg.
  lb(out, 0.03, 0.95, 0.17, 0.25, 0.58, 0.19, 0.115, 0.13, armor.base);
  lb(out, 0.25, 0.58, 0.19, 0.38, 0.14, 0.2, 0.1, 0.115, armor.base);
  lb(out, 0.24, 0.64, 0.19, 0.3, 0.5, 0.19, 0.128, 0.142, trim.base);
  lb(out, 0.27, 0.62, 0.19, 0.285, 0.58, 0.19, 0.131, 0.145, trim.light);
  lb(out, 0.32, 0.1, 0.2, 0.56, 0.1, 0.2, 0.105, 0.09, boot);
  lb(out, 0.52, 0.11, 0.2, 0.64, 0.11, 0.2, 0.08, 0.075, trim.base);

  // Hips, belt and tabard.
  lb(out, 0, 0.88, 0, 0.01, 1.07, 0, 0.2, 0.215, armor.dark);
  lb(out, 0.01, 1.05, 0, 0.015, 1.14, 0, 0.228, 0.242, trim.dark);
  lb(out, 0.015, 1.115, 0, 0.02, 1.165, 0, 0.236, 0.25, trim.base);
  lb(out, 0.25, 1.065, 0, 0.255, 1.125, 0, 0.02, 0.06, glow.base, { emissive: true, bias: -0.05 });
  lb(out, 0.21, 1.06, 0, 0.255, 0.6, 0, 0.018, 0.125, cape.base, { bias: -0.03 });
  lb(out, 0.252, 0.76, 0, 0.259, 0.61, 0, 0.022, 0.09, trim.base, { bias: -0.04 });

  // Torso and chest plate.
  lb(out, 0.02, 1.13, 0, 0.035, 1.62, 0, 0.245, 0.265, armor.base);
  lb(out, 0.255, 1.3, 0, 0.27, 1.61, 0, 0.045, 0.21, armor.light);
  lb(out, 0.245, 1.15, 0, 0.252, 1.3, 0, 0.035, 0.185, armor.dark);
  lb(out, -0.225, 1.25, 0, -0.24, 1.6, 0, 0.04, 0.22, armor.dark);
  lb(out, 0.03, 1.6, 0, 0.04, 1.72, 0, 0.205, 0.215, trim.base);
  lb(out, 0.23, 1.615, 0, 0.24, 1.685, 0, 0.035, 0.11, trim.light);

  // Armoured shoulders with neon strips.
  for (const s of [-1, 1]) {
    const z = s;
    lb(out, 0.02, 1.56, z * 0.29, 0.02, 1.56, z * 0.54, 0.21, 0.125, armor.base);
    lb(out, 0.03, 1.68, z * 0.33, 0.03, 1.67, z * 0.5, 0.155, 0.05, armor.light);
    lb(out, 0.02, 1.56, z * 0.53, 0.02, 1.56, z * 0.61, 0.11, 0.085, trim.base);
    lb(out, 0.03, 1.65, z * 0.44, 0.03, 1.66, z * 0.47, 0.175, 0.03, trim.base);
    lb(out, 0.03, 1.728, z * 0.33, 0.03, 1.718, z * 0.5, 0.085, 0.022, glow.base, {
      emissive: true,
      alpha: 0.9,
      bias: -0.025
    });
    lb(out, 0.02, 1.62, z * 0.56, 0.02, 1.62, z * 0.625, 0.05, 0.03, glow.light, {
      emissive: true,
      alpha: 0.8,
      bias: -0.025
    });
  }

  // Chest reactor core, collar light and back spine strip.
  lb(out, 0.298, 1.4, 0, 0.305, 1.52, 0, 0.028, 0.072, glow.base, { emissive: true, bias: -0.06 });
  lb(out, 0.308, 1.44, 0, 0.31, 1.485, 0, 0.02, 0.034, glow.light, { emissive: true, bias: -0.07 });
  lb(out, 0.245, 1.635, -0.14, 0.245, 1.635, 0.14, 0.018, 0.025, glow.base, { emissive: true, alpha: 0.85, bias: -0.03 });
  lb(out, -0.272, 1.22, 0, -0.28, 1.58, 0, 0.022, 0.06, glow.base, { emissive: true, alpha: 0.8, bias: -0.03 });

  // Neon-lined holo coat tails.
  for (const s of [-1, 1]) {
    const ax = -0.24;
    const ay = 1.57;
    const az = s * 0.17;
    const mx = -0.42;
    const my = 1.08;
    const mz = s * (0.2 + sway * 0.3);
    const bx = -0.58 - sway * 0.7;
    const by = 0.42 + sway2 * 0.1;
    const bz = s * (0.25 + sway * 0.55);
    lb(out, ax, ay, az, mx, my, mz, 0.185, 0.026, cape.base, { side: vec(0, 0, 1), bias: 0.35 });
    lb(out, mx, my, mz, bx, by, bz, 0.2, 0.024, cape.dark, { side: vec(0, 0, 1), bias: 0.35 });
    lb(out, -0.19, 1.6, s * 0.2, -0.33, 1.47, s * 0.21, 0.055, 0.035, trim.base);
    lb(out, ax - 0.02, ay - 0.2, az + s * 0.18, mx - 0.02, my - 0.02, mz + s * 0.19, 0.022, 0.02, glow.base, {
      side: vec(0, 0, 1),
      emissive: true,
      alpha: 0.65,
      bias: 0.34
    });
    lb(out, mx - 0.02, my - 0.02, mz + s * 0.19, bx, by, bz + s * 0.2, 0.022, 0.02, glow.base, {
      side: vec(0, 0, 1),
      emissive: true,
      alpha: 0.65,
      bias: 0.34
    });
  }

  // Helmet and cyber visor.
  lb(out, 0.04, 1.7, 0, 0.04, 1.84, 0, 0.1, 0.11, trim.dark);
  lb(out, 0.05, 1.8, 0, 0.06, 2.16, 0, 0.2, 0.2, armor.base);
  lb(out, 0.05, 2.08, 0, 0.06, 2.29, 0, 0.165, 0.165, armor.light);
  lb(out, 0.055, 1.99, 0, 0.058, 2.08, 0, 0.207, 0.207, armor.dark);
  // Dark visor recess and glowing eye slit.
  lb(out, 0.255, 1.97, 0, 0.255, 2.075, 0, 0.025, 0.17, dark);
  lb(out, 0.288, 2.015, -0.125, 0.288, 2.015, 0.125, 0.018, 0.028, glow.base, { emissive: true, bias: -0.06 });
  lb(out, 0.288, 2.015, 0.035, 0.288, 2.015, 0.085, 0.021, 0.035, glow.light, { emissive: true, bias: -0.07 });
  for (const s of [-1, 1]) {
    lb(out, 0.14, 1.86, s * 0.205, 0.17, 2.1, s * 0.2, 0.06, 0.045, armor.dark);
  }
  // Side comm pods, scanner halo, antenna and forehead sensor.
  for (const s of [-1, 1]) {
    lb(out, 0.02, 2.04, s * 0.235, 0.04, 2.0, s * 0.235, 0.085, 0.055, trim.dark);
    lb(out, 0.04, 2.0, s * 0.282, 0.04, 2.0, s * 0.288, 0.035, 0.035, glow.base, { emissive: true, alpha: 0.9, bias: -0.04 });
  }
  lb(out, -0.1, 2.22, 0.19, -0.2, 2.62, 0.24, 0.022, 0.022, trim.base);
  lb(out, -0.2, 2.6, 0.24, -0.22, 2.72, 0.25, 0.04, 0.04, glow.base, { emissive: true, bias: -0.03 });
  lb(out, 0.245, 2.19, 0, 0.255, 2.22, 0, 0.02, 0.09, glow.base, { emissive: true, alpha: 0.85, bias: -0.05 });
  lb(out, 0.222, 2.012, -0.185, 0.222, 2.012, 0.185, 0.02, 0.034, glow.base, { emissive: true, alpha: 0.55, bias: -0.055 });

  // Stage 3 detail pass: armour break-up, straps, vents and guards.
  lb(out, 0.27, 1.48, -0.16, 0.275, 1.58, 0.05, 0.022, 0.028, trim.base);
  lb(out, 0.27, 1.42, 0.16, 0.275, 1.52, -0.05, 0.022, 0.028, trim.base);
  for (const s of [-1, 1]) {
    // Glowing rib vents under the chest plate.
    lb(out, 0.262, 1.26, s * 0.1, 0.266, 1.34, s * 0.13, 0.016, 0.03, glow.light, { emissive: true, alpha: 0.85, bias: -0.05 });
    // Knee guard light.
    lb(out, 0.27, 0.55, s * 0.19, 0.31, 0.44, s * 0.195, 0.034, 0.04, glow.base, { emissive: true, alpha: 0.8, bias: -0.04 });
  }
  // Shoulder caps, a back power pack with vents and glowing boot strips.
  for (const s of [-1, 1]) {
    lb(out, 0.03, 1.74, s * 0.3, 0.03, 1.72, s * 0.58, 0.12, 0.05, armor.light);
    lb(out, 0.03, 1.79, s * 0.36, 0.03, 1.79, s * 0.5, 0.05, 0.02, glow.light, { emissive: true, alpha: 0.9, bias: -0.03 });
    lb(out, 0.38, 0.2, s * 0.2, 0.5, 0.2, s * 0.2, 0.022, 0.05, glow.base, { emissive: true, alpha: 0.7, bias: -0.03 });
  }
  lb(out, -0.24, 1.5, 0, -0.34, 1.42, 0, 0.14, 0.17, armor.dark);
  lb(out, -0.35, 1.44, -0.07, -0.355, 1.5, -0.03, 0.022, 0.03, glow.base, { emissive: true, alpha: 0.85, bias: -0.04 });
  lb(out, -0.35, 1.44, 0.07, -0.355, 1.5, 0.03, 0.022, 0.03, glow.light, { emissive: true, alpha: 0.85, bias: -0.04 });

  if (f.fallen) {
    // Dropped blade lying beside the fallen knight.
    const h = vec(-0.52, 0.075, 0.42);
    const d = norm(vec(0.34, 0, 0.94));
    const g = vec(h.x + d.x * 0.18, h.y, h.z + d.z * 0.18);
    lb(out, h.x, h.y, h.z, g.x, g.y, g.z, 0.045, 0.045, 0x281c2c, { noFall: true });
    lb(out, h.x - d.x * 0.06, h.y, h.z - d.z * 0.06, h.x + d.x * 0.02, h.y, h.z + d.z * 0.02, 0.06, 0.06, trim.light, { noFall: true });
    lb(out, g.x - d.z * 0.24, g.y, g.z + d.x * 0.24, g.x + d.z * 0.24, g.y, g.z - d.x * 0.24, 0.045, 0.05, trim.base, { noFall: true });
    const b0 = vec(g.x + d.x * 0.08, 0.075, g.z + d.z * 0.08);
    const b1 = vec(b0.x + d.x * 0.95, 0.075, b0.z + d.z * 0.95);
    const b2 = vec(b0.x + d.x * 1.38, 0.075, b0.z + d.z * 1.38);
    lb(out, b0.x, b0.y, b0.z, b1.x, b1.y, b1.z, 0.08, 0.02, blade.base, { noFall: true });
    lb(out, b1.x, b1.y, b1.z, b2.x, b2.y, b2.z, 0.045, 0.02, blade.light, { noFall: true });
    lb(out, b0.x + d.x * 0.05, 0.095, b0.z + d.z * 0.05, b1.x, 0.095, b1.z, 0.02, 0.018, glow.base, {
      noFall: true,
      emissive: true
    });
    return out;
  }

  // Sword pose.
  const pose = f.pose;
  const hilt = vec(pose.hx, pose.hy, pose.hz);
  let dir = norm(vec(pose.dx, pose.dy, pose.dz));
  let sideAxis = cross(dir, vec(0, 0, 1));
  if (Math.hypot(sideAxis.x, sideAxis.y, sideAxis.z) < 0.05) sideAxis = vec(1, 0, 0);
  sideAxis = norm(sideAxis);

  // Arms bend from both shoulders to grip the hilt.
  const hands = [
    { s: 1, pos: vec(hilt.x - dir.x * 0.02, hilt.y - dir.y * 0.02, hilt.z - dir.z * 0.02) },
    { s: -1, pos: vec(hilt.x - dir.x * 0.17, hilt.y - dir.y * 0.17, hilt.z - dir.z * 0.17) }
  ];
  for (const hand of hands) {
    const s = hand.s;
    const sx = 0.03;
    const sy = 1.51;
    const sz = s * 0.38;
    const hx = hand.pos.x;
    const hy = hand.pos.y;
    const hz = hand.pos.z;
    const ex = (sx + hx) / 2 - 0.02;
    const ey = (sy + hy) / 2 - 0.2;
    const ez = (sz + hz) / 2 + s * 0.13;
    lb(out, sx, sy, sz, ex, ey, ez, 0.1, 0.1, armor.base);
    lb(out, ex, ey, ez, hx, hy, hz, 0.088, 0.092, armor.base);
    lb(out, hx - dir.x * 0.06, hy - dir.y * 0.06, hz - dir.z * 0.06, hx + dir.x * 0.05, hy + dir.y * 0.05, hz + dir.z * 0.05, 0.105, 0.105, trim.base);
    lb(out, ex, ey, ez, ex + 0.06, ey - 0.02, ez + s * 0.02, 0.115, 0.11, armor.light);
  }

  // Sword: grip, pommel, crossguard, two-stage blade, glowing fuller.
  const h0 = vec(hilt.x - dir.x * 0.2, hilt.y - dir.y * 0.2, hilt.z - dir.z * 0.2);
  const h1 = vec(hilt.x + dir.x * 0.1, hilt.y + dir.y * 0.1, hilt.z + dir.z * 0.1);
  lb(out, h0.x, h0.y, h0.z, h0.x + dir.x * 0.07, h0.y + dir.y * 0.07, h0.z + dir.z * 0.07, 0.06, 0.06, trim.light);
  lb(out, h0.x + dir.x * 0.06, h0.y + dir.y * 0.06, h0.z + dir.z * 0.06, h1.x, h1.y, h1.z, 0.045, 0.045, 0x281c2c);
  const guard = vec(hilt.x + dir.x * 0.14, hilt.y + dir.y * 0.14, hilt.z + dir.z * 0.14);
  lb(
    out,
    guard.x - sideAxis.x * 0.25,
    guard.y - sideAxis.y * 0.25,
    guard.z - sideAxis.z * 0.25,
    guard.x + sideAxis.x * 0.25,
    guard.y + sideAxis.y * 0.25,
    guard.z + sideAxis.z * 0.25,
    0.045,
    0.052,
    trim.base
  );
  lb(
    out,
    guard.x - sideAxis.x * 0.16,
    guard.y - sideAxis.y * 0.16,
    guard.z - sideAxis.z * 0.16,
    guard.x + sideAxis.x * 0.16,
    guard.y + sideAxis.y * 0.16,
    guard.z + sideAxis.z * 0.16,
    0.062,
    0.062,
    trim.light
  );
  const baseS = vec(guard.x + dir.x * 0.07, guard.y + dir.y * 0.07, guard.z + dir.z * 0.07);
  const midS = vec(baseS.x + dir.x * 0.95, baseS.y + dir.y * 0.95, baseS.z + dir.z * 0.95);
  const tipS = vec(baseS.x + dir.x * 1.44, baseS.y + dir.y * 1.44, baseS.z + dir.z * 1.44);
  const tip2 = vec(tipS.x + dir.x * 0.13, tipS.y + dir.y * 0.13, tipS.z + dir.z * 0.13);
  lb(out, baseS.x, baseS.y, baseS.z, midS.x, midS.y, midS.z, 0.078, 0.021, blade.base, { side: sideAxis });
  lb(out, midS.x, midS.y, midS.z, tipS.x, tipS.y, tipS.z, 0.044, 0.022, blade.light, { side: sideAxis });
  lb(out, tipS.x, tipS.y, tipS.z, tip2.x, tip2.y, tip2.z, 0.02, 0.014, blade.light, { side: sideAxis });
  // Fuller: glowing strip on both faces.
  const f0 = vec(baseS.x + dir.x * 0.04, baseS.y + dir.y * 0.04, baseS.z + dir.z * 0.04);
  const f1 = vec(baseS.x + dir.x * 1.24, baseS.y + dir.y * 1.24, baseS.z + dir.z * 1.24);
  lb(out, f0.x, f0.y, f0.z, f1.x, f1.y, f1.z, 0.022, 0.028, f.furyBlade ? 0xffd166 : glow.base, {
    side: sideAxis,
    emissive: true,
    bias: -0.02
  });
  if (f.furyBlade) {
    lb(out, f0.x, f0.y, f0.z, f1.x, f1.y, f1.z, 0.038, 0.034, 0xffa63d, { side: sideAxis, emissive: true, alpha: 0.55, bias: -0.015 });
  }
  // Neon cutting edge along one side of the blade.
  const e0 = vec(
    baseS.x + dir.x * 0.05 + sideAxis.x * 0.072,
    baseS.y + dir.y * 0.05 + sideAxis.y * 0.072,
    baseS.z + dir.z * 0.05 + sideAxis.z * 0.072
  );
  const e1 = vec(midS.x + sideAxis.x * 0.04, midS.y + sideAxis.y * 0.04, midS.z + sideAxis.z * 0.04);
  lb(out, e0.x, e0.y, e0.z, e1.x, e1.y, e1.z, 0.016, 0.026, f.furyBlade ? 0xffffff : glow.light, {
    side: sideAxis,
    emissive: true,
    alpha: 0.9,
    bias: -0.025
  });
  if (f.ultra) {
    // Ultra graphics: extra plating, glow strips and deeper cape folds so the
    // fighters carry noticeably more detail than on the lower settings.
    lb(out, 0.274, 1.3, -0.16, 0.274, 1.3, 0.16, 0.022, 0.024, trim.light, { bias: -0.05 });
    lb(out, 0.262, 1.56, -0.15, 0.262, 1.56, 0.15, 0.02, 0.022, trim.base, { bias: -0.05 });
    for (const s of [-1, 1]) {
      lb(out, 0.02, 1.2, s * 0.262, 0.03, 1.52, s * 0.262, 0.016, 0.016, glow.base, {
        emissive: true,
        alpha: 0.6,
        bias: -0.035
      });
      lb(out, -0.29, 1.36, s * 0.08, -0.29, 1.6, s * 0.08, 0.014, 0.014, glow.light, {
        emissive: true,
        alpha: 0.65,
        bias: -0.035
      });
      lb(out, 0.02, 1.63, s * 0.59, 0.02, 1.63, s * 0.53, 0.045, 0.02, glow.light, {
        emissive: true,
        alpha: 0.6,
        bias: -0.03
      });
      lb(out, -0.2, 1.5, s * 0.11, -0.46 - sway * 0.4, 0.72, s * (0.13 + sway * 0.25), 0.13, 0.018, cape.dark, {
        side: vec(0, 0, 1),
        bias: 0.42
      });
    }
    // Helmet brow trim above the visor and a pale cheek guard each side.
    lb(out, 0.245, 2.125, -0.12, 0.245, 2.125, 0.12, 0.02, 0.022, trim.light, { bias: -0.045 });
    // Slit visor lights, a glowing chest core and shoulder seam lights.
    for (const s of [-1, 1]) {
      lb(out, 0.3, 2.0, s * 0.03, 0.3, 2.0, s * 0.1, 0.022, 0.02, glow.light, {
        emissive: true,
        alpha: 0.9,
        bias: -0.05
      });
      lb(out, 0.06, 1.7, s * 0.16, 0.24, 1.7, s * 0.12, 0.02, 0.018, glow.base, {
        emissive: true,
        alpha: 0.7,
        bias: -0.05
      });
      lb(out, 0.28, 1.06, s * 0.1, 0.28, 1.3, s * 0.06, 0.018, 0.016, trim.light, { bias: -0.05 });
    }
    lb(out, 0.3, 1.26, 0, 0.3, 1.44, 0, 0.036, 0.03, glow.base, {
      emissive: true,
      alpha: 0.8,
      bias: -0.055
    });
    for (const s of [-1, 1]) {
      lb(out, 0.15, 1.9, s * 0.19, 0.2, 1.87, s * 0.175, 0.038, 0.032, armor.light, { bias: -0.035 });
      lb(out, 0.3, 0.6, s * 0.19, 0.31, 0.55, s * 0.19, 0.026, 0.024, glow.base, {
        emissive: true,
        alpha: 0.55,
        bias: -0.03
      });
    }
    lb(out, 0.36, 0.208, 0.2, 0.52, 0.208, 0.2, 0.018, 0.018, trim.base, { bias: -0.04 });
  }
  return out;
}

function forwardOf(f) {
  if (typeof f.fx === 'number' && typeof f.fz === 'number') {
    const l = Math.hypot(f.fx, f.fz);
    if (l > 0.0001) return { x: f.fx / l, z: f.fz / l };
  }
  return { x: f.facing === -1 || f.facing === 1 ? (f.facing === -1 ? -1 : 1) : 1, z: 0 };
}

export function localToWorld(f, lx, ly, lz) {
  let x = lx;
  let y = ly;
  let z = lz;
  const fall = f.fall || 0;
  if (fall > 0) {
    const ang = fall * 1.38;
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const nx = x * c - y * s;
    const ny = x * s + y * c + 0.06 * fall;
    x = nx;
    y = ny;
  }
  if (!f.fallen && f.rig) {
    if (f.rig.crouch) y -= 0.34 * f.rig.crouch;
    x += f.rig.lunge || 0;
  }
  const fw = forwardOf(f);
  return {
    x: f.baseX + x * fw.x - z * fw.z,
    y: f.baseY + y,
    z: f.baseZ + x * fw.z + z * fw.x
  };
}

export function buildKnightPolygons(out, f, time) {
  const local = buildKnightLocal(f, time);
  const fall = f.fall || 0;
  const ang = fall * 1.38;
  const cosA = Math.cos(ang);
  const sinA = Math.sin(ang);
  const fw = forwardOf(f);
  const flash = f.hitFlash || 0;
  const lunge = f.rig ? f.rig.lunge || 0 : 0;
  const crouch = f.rig ? f.rig.crouch || 0 : 0;

  for (let k = 0; k < local.length; k++) {
    const p = local[k];
    const n = p.v.length;
    const verts = new Array(n);
    let localY = 0;
    for (let i = 0; i < n; i++) {
      const v = p.v[i];
      localY += v.y;
      let x = v.x;
      let y = v.y;
      let z = v.z;
      if (!p.noFall) {
        if (ang !== 0) {
          const nx = x * cosA - y * sinA;
          const ny = x * sinA + y * cosA;
          x = nx;
          y = ny;
        }
        x += lunge;
        if (crouch > 0.001) y -= 0.34 * crouch;
      }
      verts[i] = {
        x: f.baseX + x * fw.x - z * fw.z,
        y: f.baseY + y,
        z: f.baseZ + x * fw.z + z * fw.x
      };
    }
    let nx = p.nx;
    let ny = p.ny;
    let nz = p.nz;
    if (!p.noFall && ang !== 0) {
      const t = nx * cosA - ny * sinA;
      ny = nx * sinA + ny * cosA;
      nx = t;
    }
    const wnx = nx * fw.x - nz * fw.z;
    const wnz = nx * fw.z + nz * fw.x;
    // Contact darkening: parts of the body close to the floor sit in shadow.
    const ao = p.emissive ? 1 : 0.66 + 0.34 * clamp(localY / n / 1.15, 0, 1);
    out.push({
      v: verts,
      nx: wnx,
      ny,
      nz: wnz,
      rgb: p.rgb,
      emissive: p.emissive,
      spec: p.spec,
      ao,
      doubleSided: p.doubleSided,
      bias: p.bias,
      alpha: p.alpha,
      flash
    });
  }
}

// --- customization preview (2D canvas) --------------------------------------

export function drawKnightPreview(canvas, rawLoadout) {
  const W = 480;
  const H = 600;
  if (canvas.width !== W) canvas.width = W;
  if (canvas.height !== H) canvas.height = H;
  const c = canvas.getContext('2d');
  if (!c) return;
  c.imageSmoothingEnabled = true;

  const P = paletteFor(rawLoadout);
  const rgb = (hex) => '#' + Number(hex).toString(16).padStart(6, '0');

  // Painted backdrop with a glow in the fighter's own colours.
  const bg = c.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#100a2b');
  bg.addColorStop(0.55, '#1f1042');
  bg.addColorStop(1, '#090516');
  c.fillStyle = bg;
  c.fillRect(0, 0, W, H);
  const halo = c.createRadialGradient(240, 300, 20, 240, 300, 260);
  halo.addColorStop(0, rgb(P.glow.base) + '66');
  halo.addColorStop(0.55, rgb(P.armor.base) + '33');
  halo.addColorStop(1, 'rgba(0,0,0,0)');
  c.fillStyle = halo;
  c.fillRect(0, 0, W, H);
  // Floor rune rings.
  c.strokeStyle = rgb(P.glow.base) + '55';
  c.lineWidth = 3;
  for (const radius of [165, 122]) {
    c.beginPath();
    c.ellipse(240, 492, radius, radius * 0.27, 0, 0, Math.PI * 2);
    c.stroke();
  }
  c.fillStyle = '#0b071c';
  c.beginPath();
  c.ellipse(240, 494, 150, 34, 0, 0, Math.PI * 2);
  c.fill();
  c.strokeStyle = rgb(P.glow.base) + '99';
  c.lineWidth = 3;
  c.beginPath();
  c.ellipse(240, 490, 140, 29, 0, 0, Math.PI * 2);
  c.stroke();

  // Dummy knight in a heroic high-forward guard.
  const dummy = {
    idx: 0,
    palette: P,
    pose: { ...STANCE_POSES[2] },
    rig: { lunge: 0 },
    fall: 0,
    hitFlash: 0,
    fallen: false,
    windFury: false
  };
  const polys = buildKnightLocal(dummy, 1.3);

  // Three-quarter camera.
  const target = vec(0.12, 1.38, 0);
  const yaw = -0.62;
  const pitch = 0.11;
  const dist = 6.4;
  const pos = vec(
    target.x + Math.sin(yaw) * dist * Math.cos(pitch),
    target.y + Math.sin(pitch) * dist,
    target.z + Math.cos(yaw) * dist * Math.cos(pitch)
  );
  const basis = makeLookAt(pos, target);
  const cam = { ...basis, W, H, cx: 0, cy: 0, focal: 1, near: 0.2, fog: false };

  let minNx = Infinity;
  let maxNx = -Infinity;
  let minNy = Infinity;
  let maxNy = -Infinity;
  for (const p of polys) {
    for (const v of p.v) {
      const d = sub(v, cam.pos);
      const depth = dot(d, cam.fwd);
      if (depth < 0.2) continue;
      const nx = dot(d, cam.right) / depth;
      const ny = -dot(d, cam.up) / depth;
      if (nx < minNx) minNx = nx;
      if (nx > maxNx) maxNx = nx;
      if (ny < minNy) minNy = ny;
      if (ny > maxNy) maxNy = ny;
    }
  }
  const spanX = Math.max(0.001, maxNx - minNx);
  const spanY = Math.max(0.001, maxNy - minNy);
  const focal = Math.min((W * 0.86) / spanX, (H * 0.82) / spanY);
  cam.focal = focal;
  cam.cx = W / 2 - ((minNx + maxNx) / 2) * focal;
  cam.cy = H * 0.53 - ((minNy + maxNy) / 2) * focal;

  const entries = projectPolys(polys, cam);
  entries.sort((a, b) => b.depth - a.depth);
  for (const e of entries) {
    const pts = e.pts;
    if (!pts.length) continue;
    c.beginPath();
    c.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) c.lineTo(pts[i].x, pts[i].y);
    c.closePath();
    c.fillStyle = '#' + e.color.toString(16).padStart(6, '0');
    c.globalAlpha = e.alpha;
    c.fill();
    if (e.alpha > 0.9) {
      c.strokeStyle = 'rgba(7,5,18,0.32)';
      c.lineWidth = 1;
      c.stroke();
    }
  }
  c.globalAlpha = 1;

  // Labels.
  c.font = '700 18px "Trebuchet MS", system-ui, sans-serif';
  c.fillStyle = 'rgba(255,255,255,0.76)';
  c.textAlign = 'left';
  c.fillText(P.armor.name + ' suit', 18, 30);
  c.textAlign = 'right';
  c.fillText(P.blade.name + ' blade', W - 18, 30);
}
