// The trailer stage: paints the game's own 3D arena and knights onto a plain
// 2D canvas, shot by shot, with sparks, motion trails, HUD callouts and the
// title lockup. Every frame is a pure function of the trailer time (plus a few
// short-lived particles), so playback and recording always look the same.

import {
  FLOOR_Y,
  STANCE_POSES,
  getArenaData,
  cameraLookAt,
  projectArena,
  projectPoint,
  renderWorld,
  paletteFor,
  localToWorld
} from '../engine3d.js?v=20271230c';
import { ARMORS, TRIMS, CAPES, GLOWS, BLADES } from '../art.js?v=20271230c';
import {
  DURATION,
  T,
  CARDS,
  BOSS_CARDS,
  ONLINE_CARDS,
  CUSTOMIZE_LABELS,
  FINALE,
  SHOWCASE,
  HERO,
  RIVAL,
  shotAt
} from './script.js?v=20271230c';

export const DW = 1280;
export const DH = 720;
const FY = FLOOR_Y;
const TAU = Math.PI * 2;
const FONT = '"Avenir Next", "Trebuchet MS", "Segoe UI", Arial, sans-serif';

const P0 = STANCE_POSES[0]; // high back
const P1 = STANCE_POSES[1]; // high center
const P2 = STANCE_POSES[2]; // ready / high forward
const P3 = STANCE_POSES[3]; // low back
const P4 = STANCE_POSES[4]; // low center
const P5 = STANCE_POSES[5]; // low forward
const READY = P2;

// --- small math helpers -------------------------------------------------------

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function mix(a, b, k) {
  return a + (b - a) * k;
}

function easeOut(k) {
  const x = clamp01(k);
  return 1 - (1 - x) * (1 - x);
}

function easeIn(k) {
  const x = clamp01(k);
  return x * x;
}

function easeInOut(k) {
  const x = clamp01(k);
  return x * x * (3 - 2 * x);
}

function easeOutBack(k) {
  const x = clamp01(k);
  const c = 1.7;
  return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2);
}

function mixPose(a, b, k) {
  return {
    hx: a.hx + (b.hx - a.hx) * k,
    hy: a.hy + (b.hy - a.hy) * k,
    hz: a.hz + (b.hz - a.hz) * k,
    dx: a.dx + (b.dx - a.dx) * k,
    dy: a.dy + (b.dy - a.dy) * k,
    dz: a.dz + (b.dz - a.dz) * k
  };
}

/// Piecewise pose/lunge track. Each key is [time, pose, lunge, ease] where the
/// ease shapes the move arriving at that key.
function seq(t, keys) {
  if (t <= keys[0][0]) return { pose: keys[0][1], lunge: keys[0][2] };
  for (let i = 1; i < keys.length; i++) {
    const k = keys[i];
    if (t <= k[0]) {
      const p = keys[i - 1];
      const span = Math.max(0.0001, k[0] - p[0]);
      let x = clamp01((t - p[0]) / span);
      const ease = k[3] || 'smooth';
      if (ease === 'in') x = x * x;
      else if (ease === 'out') x = 1 - (1 - x) * (1 - x);
      else if (ease === 'sharp') x = x * x * x;
      else if (ease === 'smooth') x = x * x * (3 - 2 * x);
      return { pose: mixPose(p[1], k[1], x), lunge: mix(p[2], k[2], x) };
    }
  }
  const last = keys[keys.length - 1];
  return { pose: last[1], lunge: last[2] };
}

/// One attack beat: wind up, strike, recover. `reach` is how far the lunge
/// carries the fighter into the blow.
function attackAt(t, t0, wind, strike, recover, fromPose, windPose, hitPose, reach) {
  if (t <= t0) return { pose: fromPose, lunge: 0 };
  if (t <= t0 + wind) {
    const k = easeOut((t - t0) / wind);
    return { pose: mixPose(fromPose, windPose, k), lunge: -0.1 * k };
  }
  if (t <= t0 + wind + strike) {
    const k = (t - t0 - wind) / strike;
    const e = k * k;
    return { pose: mixPose(windPose, hitPose, e), lunge: reach * e };
  }
  const k = easeInOut((t - t0 - wind - strike) / recover);
  return { pose: mixPose(hitPose, fromPose, k), lunge: reach * (1 - k) };
}

/// Bump that snaps to 1 at tHit and settles back to 0 (hit flashes, recoils).
function bump(t, tHit, len) {
  if (t < tHit) return 0;
  const k = (t - tHit) / len;
  return k >= 1 ? 0 : (1 - k) * (1 - k);
}

/// Knockback that pushes out quickly and stays out.
function knock(t, tHit, len) {
  if (t < tHit) return 0;
  return easeOut(clamp01((t - tHit) / len));
}

function rgbaOf(hex, a) {
  const s = hex.charAt(0) === '#' ? hex.slice(1) : hex;
  const n = parseInt(s, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
}

function rgbTuple(hex) {
  const s = hex.charAt(0) === '#' ? hex.slice(1) : hex;
  const n = parseInt(s, 16);
  return ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255);
}

function hexOf(color) {
  return '#' + Number(color).toString(16).padStart(6, '0');
}

/// Rounded rectangle path, with a manual fallback where roundRect is missing.
function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  const rr = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

// --- paint helpers ------------------------------------------------------------

function seeded(seed) {
  let s = seed >>> 0;
  return function next() {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/// The neon night sky the game paints behind the arena.
function paintSky(W, H) {
  const canvas = makeCanvas(W, H);
  const c = canvas.getContext('2d');
  const rnd = seeded(20771);

  const sky = c.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, '#03040f');
  sky.addColorStop(0.32, '#0a0c28');
  sky.addColorStop(0.56, '#1d1042');
  sky.addColorStop(0.74, '#3a1556');
  sky.addColorStop(0.88, '#0f2c52');
  sky.addColorStop(1, '#05060f');
  c.fillStyle = sky;
  c.fillRect(0, 0, W, H);

  const nebulas = [
    [0.21 * W, 0.39 * H, 0.36 * W, 'rgba(255,60,210,0.2)'],
    [0.78 * W, 0.34 * H, 0.34 * W, 'rgba(60,220,255,0.16)'],
    [0.51 * W, 0.56 * H, 0.42 * W, 'rgba(130,80,255,0.16)']
  ];
  for (const nb of nebulas) {
    const neb = c.createRadialGradient(nb[0], nb[1], 10, nb[0], nb[1], nb[2]);
    neb.addColorStop(0, nb[3]);
    neb.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = neb;
    c.fillRect(0, 0, W, H);
  }

  for (let i = 0; i < 220; i++) {
    const x = rnd() * W;
    const y = rnd() * H * 0.55;
    const size = rnd() < 0.88 ? 1 : 2;
    c.fillStyle = 'rgba(220,235,255,' + (0.2 + rnd() * 0.65).toFixed(2) + ')';
    c.fillRect(Math.floor(x), Math.floor(y), size, size);
  }

  // Holographic halo ring in the sky.
  const hx = W * 0.5;
  const hy = H * 0.32;
  const halo = c.createRadialGradient(hx, hy, 30, hx, hy, W * 0.3);
  halo.addColorStop(0, 'rgba(255,90,220,0.26)');
  halo.addColorStop(0.45, 'rgba(110,80,255,0.15)');
  halo.addColorStop(1, 'rgba(40,40,120,0)');
  c.fillStyle = halo;
  c.fillRect(0, 0, W, H);
  c.lineCap = 'butt';
  const ringCols = ['#4ff2ff', '#ff4fd8', '#ffd166', '#8a5cff'];
  for (let r = 0; r < 4; r++) {
    const radius = W * (0.108 + r * 0.029);
    c.strokeStyle = ringCols[r];
    c.globalAlpha = 0.7 - r * 0.1;
    c.lineWidth = r === 0 ? 8 : 4;
    const segments = 7 + r * 2;
    for (let s = 0; s < segments; s++) {
      const a0 = (s / segments) * TAU + r * 0.4;
      const a1 = a0 + ((TAU / segments) * (0.62 + rnd() * 0.2));
      c.beginPath();
      c.arc(hx, hy, radius, a0, a1);
      c.stroke();
    }
  }
  c.globalAlpha = 1;
  const core = c.createRadialGradient(hx, hy, 2, hx, hy, W * 0.08);
  core.addColorStop(0, 'rgba(255,245,255,0.9)');
  core.addColorStop(0.35, 'rgba(255,110,230,0.5)');
  core.addColorStop(1, 'rgba(120,60,255,0)');
  c.fillStyle = core;
  c.beginPath();
  c.arc(hx, hy, W * 0.08, 0, TAU);
  c.fill();

  // Flying traffic trails.
  for (let i = 0; i < 9; i++) {
    const x = rnd() * W;
    const y = H * (0.16 + rnd() * 0.36);
    const len = 50 + rnd() * 90;
    const col = i % 2 === 0 ? '255,79,216' : '79,242,255';
    const g = c.createLinearGradient(x - len, y, x + len, y - len * 0.12);
    g.addColorStop(0, 'rgba(' + col + ',0)');
    g.addColorStop(0.7, 'rgba(' + col + ',0.8)');
    g.addColorStop(1, 'rgba(255,255,255,0.95)');
    c.strokeStyle = g;
    c.lineWidth = 2.5;
    c.beginPath();
    c.moveTo(x - len, y);
    c.lineTo(x + len, y - len * 0.12);
    c.stroke();
  }

  // Megacity skyline across the horizon.
  const skyline = c.createLinearGradient(0, H * 0.62, 0, H * 0.9);
  skyline.addColorStop(0, 'rgba(20,12,54,0)');
  skyline.addColorStop(1, 'rgba(8,8,28,0.95)');
  c.fillStyle = skyline;
  c.fillRect(0, H * 0.62, W, H * 0.28);
  for (let layer = 0; layer < 2; layer++) {
    let x = -20;
    while (x < W + 40) {
      const bw = 34 + rnd() * (layer === 0 ? 46 : 26);
      const bh = (layer === 0 ? 70 : 120) + rnd() * (layer === 0 ? 90 : 150);
      const top = H * 0.84 - bh * 0.75 + (layer === 0 ? 40 : 0);
      c.fillStyle = layer === 0 ? '#141233' : '#0a0b22';
      c.fillRect(x, top, bw, bh + 180);
      if (rnd() < 0.45) {
        c.fillStyle = layer === 0 ? '#1a1940' : '#0f1130';
        c.fillRect(x + bw * 0.48, top - 18, 2, 18);
        c.fillStyle = rnd() < 0.5 ? '#ff4fd8' : '#4ff2ff';
        c.fillRect(x + bw * 0.48 - 1, top - 21, 4, 4);
      }
      const cols = ['rgba(79,242,255,0.75)', 'rgba(255,79,216,0.7)', 'rgba(255,209,102,0.65)'];
      for (let wy = top + 6; wy < top + bh; wy += 8) {
        for (let wx = x + 4; wx < x + bw - 4; wx += 7) {
          if (rnd() < 0.28) {
            c.fillStyle = cols[Math.floor(rnd() * cols.length)];
            c.fillRect(wx, wy, 3, 3);
          }
        }
      }
      x += bw + 4 + rnd() * 18;
    }
  }

  const haze = c.createLinearGradient(0, H * 0.74, 0, H);
  haze.addColorStop(0, 'rgba(14,10,40,0)');
  haze.addColorStop(1, 'rgba(4,5,14,0.96)');
  c.fillStyle = haze;
  c.fillRect(0, H * 0.74, W, H * 0.26);

  c.fillStyle = 'rgba(3, 4, 12, 0.34)';
  c.fillRect(0, 0, W, H);
  return canvas;
}

function paintVignette() {
  const canvas = makeCanvas(512, 512);
  const c = canvas.getContext('2d');
  const g = c.createRadialGradient(256, 256, 132, 256, 256, 356);
  g.addColorStop(0, 'rgba(4,3,12,0)');
  g.addColorStop(0.55, 'rgba(4,3,12,0.3)');
  g.addColorStop(1, 'rgba(4,3,12,0.86)');
  c.fillStyle = g;
  c.fillRect(0, 0, 512, 512);
  return canvas;
}

const glowCache = new Map();

/// Soft radial glow in any colour, drawn additively for neon bloom.
function glowSprite(hex) {
  let canvas = glowCache.get(hex);
  if (canvas) return canvas;
  canvas = makeCanvas(128, 128);
  const c = canvas.getContext('2d');
  const g = c.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.32, 'rgba(255,255,255,0.52)');
  g.addColorStop(0.66, 'rgba(255,255,255,0.14)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = g;
  c.fillRect(0, 0, 128, 128);
  c.globalCompositeOperation = 'source-in';
  c.fillStyle = hex;
  c.fillRect(0, 0, 128, 128);
  glowCache.set(hex, canvas);
  return canvas;
}

/// Canvas adapter so engine3d's polygon renderer can paint into a 2D context.
function makePolyPainter(ctx) {
  let fill = '#ffffff';
  return {
    fillStyle(color, alpha) {
      const a = alpha === undefined ? 1 : alpha;
      fill = 'rgba(' + ((color >> 16) & 255) + ',' + ((color >> 8) & 255) + ',' + (color & 255) + ',' + a + ')';
    },
    fillPoints(pts) {
      if (!pts || !pts.length) return;
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.closePath();
      ctx.fill();
    }
  };
}

function spacedText(ctx, text, x, y, spacing, align) {
  const chars = Array.from(String(text));
  let total = 0;
  const widths = [];
  for (let i = 0; i < chars.length; i++) {
    const w = ctx.measureText(chars[i]).width;
    widths.push(w);
    total += w + spacing;
  }
  total -= spacing;
  let cx = align === 'left' ? x : align === 'right' ? x - total : x - total / 2;
  const prevAlign = ctx.textAlign;
  ctx.textAlign = 'left';
  for (let i = 0; i < chars.length; i++) {
    ctx.fillText(chars[i], cx, y);
    cx += widths[i] + spacing;
  }
  ctx.textAlign = prevAlign;
  return total;
}

/// The game's crossed-swords logo mark, drawn as vectors so it stays crisp.
function drawSwordsMark(ctx, cx, cy, scale, alpha) {
  if (alpha <= 0.001 || scale <= 0.001) return;
  scale = Math.max(0.03, scale);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.globalAlpha = alpha;

  // Halo ring behind the crossed blades.
  ctx.lineWidth = 3 * scale;
  ctx.strokeStyle = 'rgba(255,157,61,0.28)';
  ctx.beginPath();
  ctx.arc(0, 0, 96 * scale, 0, TAU);
  ctx.stroke();
  ctx.fillStyle = 'rgba(18,10,48,0.82)';
  ctx.beginPath();
  ctx.arc(0, 0, 80 * scale, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.3)';
  ctx.lineWidth = 2.5 * scale;
  ctx.stroke();

  const blade = function (dir, grad) {
    ctx.save();
    ctx.rotate((43 * dir * Math.PI) / 180);
    ctx.translate(0, -22 * scale);
    ctx.scale(scale, scale);
    ctx.fillStyle = grad;
    ctx.shadowColor = dir < 0 ? '#ff9d3d' : '#dfe9ff';
    ctx.shadowBlur = 26;
    ctx.beginPath();
    ctx.moveTo(0, -120);
    ctx.lineTo(13, -94);
    ctx.lineTo(13, 10);
    ctx.lineTo(0, 24);
    ctx.lineTo(-13, 10);
    ctx.lineTo(-13, -94);
    ctx.closePath();
    ctx.fill();
    roundRectPath(ctx, -30, 12, 60, 11, 4);
    ctx.fill();
    roundRectPath(ctx, -7, 23, 14, 34, 3);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(0, 64, 9, 0, TAU);
    ctx.fill();
    ctx.restore();
  };

  const org = ctx.createLinearGradient(0, -140 * scale, 0, 90 * scale);
  org.addColorStop(0, '#fff3dc');
  org.addColorStop(0.45, '#ff9d3d');
  org.addColorStop(1, '#c9571a');
  const wht = ctx.createLinearGradient(0, -140 * scale, 0, 90 * scale);
  wht.addColorStop(0, '#ffffff');
  wht.addColorStop(0.5, '#e9edff');
  wht.addColorStop(1, '#9fb2da');
    blade(-1, org);
    blade(1, wht);

  // Clash spark at the crossing point.
  ctx.fillStyle = '#fff6d8';
  ctx.shadowColor = '#ffd166';
  ctx.shadowBlur = 28;
  ctx.beginPath();
  const s = scale;
  ctx.moveTo(0, -18 * s);
  ctx.lineTo(6 * s, -6 * s);
  ctx.lineTo(19 * s, 0);
  ctx.lineTo(6 * s, 6 * s);
  ctx.lineTo(0, 18 * s);
  ctx.lineTo(-6 * s, 6 * s);
  ctx.lineTo(-19 * s, 0);
  ctx.lineTo(-6 * s, -6 * s);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

// --- cue sheet: what each impact looks and feels like ---------------------------

function buildCues() {
  const mid = (a, b) => ({ kind: 'mid', a, b });
  const chest = (who) => ({ kind: 'chest', who });
  const world = (x, y, z) => ({ kind: 'world', x, y, z });
  const screen = (x, y) => ({ kind: 'screen', x, y });
  return [
    { at: T.parry1, pos: mid('a', 'b'), colors: ['#9fe8ff', '#d8fbff', '#ffffff', '#4ff2ff'], count: 58, power: 1.05, ring: '#9fe8ff', ringSize: 190, shake: 0.5, flash: 0.3, flashColor: '#bff4ff' },
    { at: T.clash1, pos: mid('a', 'b'), colors: ['#ffe08a', '#ffffff', '#ff9d3d'], count: 64, power: 1.15, ring: '#ffd166', ringSize: 210, shake: 0.8, flash: 0.34, flashColor: '#fff2d0' },
    { at: T.hit1, pos: chest('b'), colors: ['#ff9d3d', '#ffd166', '#ffffff'], count: 54, power: 1.05, ring: '#ff9d3d', ringSize: 150, shake: 0.8, flash: 0.26, flashColor: '#ffd9b0' },
    { at: T.fury1, pos: chest('b'), colors: ['#ffe08a', '#ffb347', '#ffffff', '#ff7a2f'], count: 96, power: 1.55, ring: '#ffe08a', ringSize: 280, shake: 1.2, flash: 0.46, flashColor: '#fff0c4', burst: 0.7 },
    { at: T.leapLand, pos: world(-0.7, 0.06, -4.9), colors: ['#8aa0c8', '#cfd9ef', '#6e7aa0'], count: 24, power: 0.6, shake: 0.22, flash: 0.08, gravity: 200, life: 0.5, speed: 0.7 },
    { at: T.evade1, pos: world(0.25, 1.15, 0.55), colors: ['#bfeaff', '#ffffff', '#4ff2ff'], count: 24, power: 0.75, ring: '#bfeaff', ringSize: 120, shake: 0.16, flash: 0.12, flashColor: '#cfefff' },
    { at: T.hit2, pos: chest('b'), colors: ['#bfeaff', '#ffe08a', '#ffffff'], count: 52, power: 1.05, ring: '#ffe08a', ringSize: 160, shake: 0.8, flash: 0.28, flashColor: '#fff0c4' },
    { at: T.clash2, pos: mid('a', 'b'), colors: ['#ffe08a', '#ffffff', '#ff9d3d'], count: 54, power: 1.0, ring: '#ffd166', ringSize: 190, shake: 0.7, flash: 0.3, flashColor: '#fff2d0' },
    { at: T.clash3, pos: mid('a', 'b'), colors: ['#9fe8ff', '#ffffff', '#ff9d3d'], count: 58, power: 1.1, ring: '#9fe8ff', ringSize: 200, shake: 0.8, flash: 0.32, flashColor: '#e8f8ff' },
    { at: T.snap, pos: chest('b'), colors: ['#ffe08a', '#ffb347', '#ffffff', '#ff7a2f'], count: 120, power: 1.7, ring: '#ffe08a', ringSize: 320, shake: 1.45, flash: 0.55, flashColor: '#fff3cf', burst: 1.0 },
    { at: T.koThud, pos: world(2.15, 0.06, -0.1), colors: ['#8aa0c8', '#cfd9ef', '#77809f'], count: 30, power: 0.7, shake: 0.3, flash: 0.06, gravity: 220, life: 0.6, speed: 0.8 },
    { at: T.bossCuts[0], pos: screen(880, 340), colors: ['#ff9d4d', '#ffd166', '#ffffff'], count: 26, power: 0.8, ring: '#ff9d4d', ringSize: 170, shake: 0.3, flash: 0.2, flashColor: '#ffd9b0' },
    { at: T.bossCuts[1], pos: screen(880, 340), colors: ['#b56bff', '#efc4ff', '#ffffff'], count: 30, power: 0.9, ring: '#b56bff', ringSize: 190, shake: 0.35, flash: 0.2, flashColor: '#e6d2ff' },
    { at: T.bossCuts[2], pos: screen(760, 360), colors: ['#4ff2ff', '#d0fcff', '#ffffff'], count: 34, power: 0.95, ring: '#4ff2ff', ringSize: 200, shake: 0.35, flash: 0.22, flashColor: '#d6f8ff' },
    { at: T.blitzDash, pos: world(-0.6, 1.4, 0), colors: ['#4ff2ff', '#d0fcff', '#ffffff'], count: 28, power: 0.9, ring: '#4ff2ff', ringSize: 150, shake: 0.3, flash: 0.16, flashColor: '#d6f8ff' },
    { at: T.onlineClashes[0], pos: mid('a', 'c'), colors: ['#ffe08a', '#ffffff', '#ff9d3d'], count: 48, power: 1.0, ring: '#ffd166', ringSize: 170, shake: 0.55, flash: 0.22, flashColor: '#fff2d0' },
    { at: T.onlineClashes[1], pos: mid('b', 'd'), colors: ['#9fe8ff', '#ffffff', '#4ff2ff'], count: 48, power: 1.0, ring: '#9fe8ff', ringSize: 170, shake: 0.55, flash: 0.22, flashColor: '#dff6ff' },
    { at: T.onlineClashes[2], pos: mid('a', 'c'), colors: ['#ff9d3d', '#ffe08a', '#ffffff'], count: 52, power: 1.05, ring: '#ff9d3d', ringSize: 180, shake: 0.6, flash: 0.24, flashColor: '#ffe3c4' },
    { at: T.onlineBig, pos: world(0, 1.5, 0), colors: ['#ffe08a', '#9fe8ff', '#ffffff', '#ff9d3d'], count: 120, power: 1.55, ring: '#ffffff', ringSize: 300, shake: 1.2, flash: 0.46, flashColor: '#ffffff', burst: 0.6 },
    { at: T.finalClash, pos: mid('a', 'b'), colors: ['#ffe08a', '#9fe8ff', '#ffffff', '#ff9d3d'], count: 130, power: 1.65, ring: '#ffe08a', ringSize: 340, shake: 1.4, flash: 0.58, flashColor: '#fff4d6', burst: 0.85 },
    { at: T.title, pos: screen(640, 400), colors: ['#ffe08a', '#ffb347', '#ffffff'], count: 70, power: 1.3, ring: '#ffd166', ringSize: 420, shake: 0.5, flash: 0.3, flashColor: '#fff0c4' }
  ];
}

// --- the stage ------------------------------------------------------------------

export class Stage {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.sky = paintSky(DW, DH);
    this.vignette = paintVignette();
    const arenaData = getArenaData(false);
    this.arenaPolys = arenaData.polys;
    this.arenaGlows = arenaData.glows;
    this.staticLights = arenaData.glows
      .filter((g) => g.size >= 3.5)
      .sort((a, b) => b.size - a.size)
      .slice(0, 2)
      .map((g) => ({ x: g.x, y: g.y, z: g.z, color: g.color }));
    this.g = makePolyPainter(this.ctx);
    this.lights = [0, 1, 2, 3, 4, 5, 6].map(() => ({ x: 0, y: 0, z: 0, r: 0, i: 0, c: [1, 1, 1] }));
    this.scratch = {
      baseX: 0,
      baseY: FY,
      baseZ: 0,
      fx: 1,
      fz: 0,
      fall: 0,
      fallen: false,
      rig: { lunge: 0, crouch: 0 }
    };
    this.a = this.makeFighter(0, HERO);
    this.b = this.makeFighter(1, RIVAL);
    this.c = this.makeFighter(2, HERO);
    this.d = this.makeFighter(3, RIVAL);
    this.cues = buildCues();
    this.particles = [];
    this.rings = [];
    this.embers = [];
    const rnd = seeded(9917);
    for (let i = 0; i < 64; i++) {
      this.embers.push({
        x: rnd() * DW,
        y: rnd() * DH,
        vy: 14 + rnd() * 34,
        vx: (rnd() - 0.5) * 16,
        size: 1 + rnd() * 2.4,
        phase: rnd() * TAU,
        color: ['#4ff2ff', '#ff5fa8', '#ffd166', '#8a5cff'][i % 4]
      });
    }
    this.prevT = null;
    this.shake = 0;
    this.flash = 0;
    this.flashColor = '#ffffff';
    this.burst = 0;
    this.ov = {};
    this.time = 0;
    this.busy = false;
  }

  resize(w, h) {
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  reset() {
    this.particles.length = 0;
    this.rings.length = 0;
    this.prevT = null;
    this.shake = 0;
    this.flash = 0;
    this.burst = 0;
  }

  makeFighter(idx, loadout) {
    const palette = paletteFor(loadout);
    return {
      idx,
      palette,
      glowColor: palette.glow.base,
      baseX: 0,
      baseY: FY,
      baseZ: 0,
      fx: 1,
      fz: 0,
      pose: { ...READY },
      rig: { lunge: 0, crouch: 0 },
      fall: 0,
      fallen: false,
      hitFlash: 0,
      furyBlade: false,
      fpMode: false,
      hidden: false
    };
  }

  resetFighter(f) {
    f.baseX = 0;
    f.baseY = FY;
    f.baseZ = 0;
    f.fx = 1;
    f.fz = 0;
    f.fall = 0;
    f.fallen = false;
    f.hitFlash = 0;
    f.furyBlade = false;
    f.rig.lunge = 0;
    f.rig.crouch = 0;
    f.hidden = false;
    f.pose.hx = READY.hx;
    f.pose.hy = READY.hy;
    f.pose.hz = READY.hz;
    f.pose.dx = READY.dx;
    f.pose.dy = READY.dy;
    f.pose.dz = READY.dz;
  }

  setLoadout(f, loadout) {
    const p = paletteFor(loadout);
    f.palette = p;
    f.glowColor = p.glow.base;
  }

  place(f, x, z, fx) {
    f.baseX = x;
    f.baseZ = z;
    f.baseY = FY;
    f.fx = fx >= 0 ? 1 : -1;
    f.fz = 0;
  }

  apply(f, st) {
    const p = f.pose;
    p.hx = st.pose.hx;
    p.hy = st.pose.hy;
    p.hz = st.pose.hz;
    p.dx = st.pose.dx;
    p.dy = st.pose.dy;
    p.dz = st.pose.dz;
    f.rig.lunge = st.lunge;
  }

  /// Relaxed ready pose with a slow breath so standing fighters feel alive.
  idle(f, t, phase) {
    const b = 0.5 + 0.5 * Math.sin(t * 1.6 + phase);
    const st = { pose: mixPose(READY, P1, 0.08 + 0.1 * b), lunge: 0.02 * b };
    this.apply(f, st);
  }

  // --- helpers for trails and impact points -----------------------------------

  tipAt(f, pose, lunge, along) {
    const s = this.scratch;
    s.baseX = f.baseX;
    s.baseY = f.baseY;
    s.baseZ = f.baseZ;
    s.fx = f.fx;
    s.fz = f.fz;
    s.fall = 0;
    s.fallen = false;
    s.rig.lunge = lunge;
    s.rig.crouch = f.rig.crouch;
    const d = along === undefined ? 1.15 : along;
    return localToWorld(s, pose.hx + pose.dx * d, pose.hy + pose.dy * d, pose.hz + pose.dz * d);
  }

  drawTrail(cam, f, samples, rgb, width, alpha) {
    const ctx = this.ctx;
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    let prev = null;
    const n = samples.length;
    for (let i = 0; i < n; i++) {
      const w = this.tipAt(f, samples[i].pose, samples[i].lunge);
      const p = projectPoint(cam, w.x, w.y, w.z);
      if (p && prev) {
        const k = (i + 1) / n;
        ctx.strokeStyle = 'rgba(' + rgb + ',' + (k * k * alpha).toFixed(3) + ')';
        ctx.lineWidth = width * (0.35 + 0.85 * k);
        ctx.beginPath();
        ctx.moveTo(prev.x, prev.y);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
      }
      prev = p;
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  /// Screen point where a cue's sparks should burst.
  cuePoint(pos, cam) {
    const fallback = { x: DW * 0.5, y: DH * 0.45 };
    if (!cam || !pos) return fallback;
    if (pos.kind === 'screen') return { x: pos.x, y: pos.y };
    let w = null;
    if (pos.kind === 'world') {
      w = { x: pos.x, y: FY + pos.y, z: pos.z };
    } else if (pos.kind === 'chest') {
      const f = this[pos.who];
      if (f) w = { x: f.baseX, y: f.baseY + 1.32, z: f.baseZ };
      if (f && f.baseY > FY + 0.2) w.y = f.baseY + 1.1;
    } else if (pos.kind === 'mid') {
      const fa = this[pos.a];
      const fb = this[pos.b];
      if (fa && fb) {
        const ta = localToWorld(fa, fa.pose.hx + fa.pose.dx * 1.05, fa.pose.hy + fa.pose.dy * 1.05, fa.pose.hz + fa.pose.dz * 1.05);
        const tb = localToWorld(fb, fb.pose.hx + fb.pose.dx * 1.05, fb.pose.hy + fb.pose.dy * 1.05, fb.pose.hz + fb.pose.dz * 1.05);
        w = { x: (ta.x + tb.x) * 0.5, y: (ta.y + tb.y) * 0.5, z: (ta.z + tb.z) * 0.5 };
        const d = Math.hypot(w.x - (fa.baseX + fb.baseX) * 0.5, w.z - (fa.baseZ + fb.baseZ) * 0.5);
        if (d > 2.4) {
          // Blades are too far apart to plausibly touch: burst between chests.
          w = {
            x: (fa.baseX + fb.baseX) * 0.5,
            y: FY + 1.5,
            z: (fa.baseZ + fb.baseZ) * 0.5
          };
        }
      }
    }
    if (!w) return fallback;
    const p = projectPoint(cam, w.x, w.y, w.z);
    if (!p) return fallback;
    return { x: p.x, y: p.y };
  }

  fireCue(cue, cam) {
    const p = this.cuePoint(cue.pos, cam);
    if (cue.count) {
      this.spawnBurst(p.x, p.y, cue.count, cue.colors, cue.power || 1, {
        gravity: cue.gravity === undefined ? 520 : cue.gravity,
        life: cue.life === undefined ? 0.75 : cue.life,
        speed: cue.speed === undefined ? 1 : cue.speed
      });
    }
    if (cue.ring) {
      this.rings.push({ x: p.x, y: p.y, age: 0, life: 0.55, size: cue.ringSize || 170, color: cue.ring, width: 5 });
    }
    if (cue.shake) this.shake = Math.max(this.shake, cue.shake);
    if (cue.flash) {
      this.flash = Math.max(this.flash, cue.flash);
      this.flashColor = cue.flashColor || '#ffffff';
    }
    if (cue.burst) this.burst = Math.max(this.burst, cue.burst);
    if (cue.ring2) this.rings.push({ x: p.x, y: p.y, age: 0, life: 0.8, size: (cue.ringSize || 170) * 1.7, color: '#ffffff', width: 2.5 });
  }

  // --- particles ----------------------------------------------------------------

  spawnBurst(x, y, count, colors, power, opts) {
    const gravity = opts.gravity === undefined ? 520 : opts.gravity;
    const life = opts.life === undefined ? 0.75 : opts.life;
    const speed = opts.speed === undefined ? 1 : opts.speed;
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * TAU;
      const v = (90 + Math.random() * 520) * power * speed;
      this.particles.push({
        x,
        y,
        vx: Math.cos(ang) * v,
        vy: Math.sin(ang) * v - 60 * power,
        life: life * (0.45 + Math.random() * 0.75),
        max: life,
        size: 1.2 + Math.random() * 2.2,
        color: colors[Math.floor(Math.random() * colors.length)],
        gravity
      });
    }
    if (this.particles.length > 520) this.particles.splice(0, this.particles.length - 520);
  }

  /// A soft spray of sparks from a moving source (the held blade lock).
  emitSpray(x, y, count, colors, power) {
    for (let i = 0; i < count; i++) {
      const ang = -Math.PI * (0.15 + Math.random() * 0.7);
      const v = (120 + Math.random() * 420) * power;
      this.particles.push({
        x: x + (Math.random() - 0.5) * 18,
        y: y + (Math.random() - 0.5) * 12,
        vx: Math.cos(ang) * v + (Math.random() - 0.5) * 120,
        vy: Math.sin(ang) * v,
        life: 0.35 + Math.random() * 0.5,
        max: 0.8,
        size: 1 + Math.random() * 1.8,
        color: colors[Math.floor(Math.random() * colors.length)],
        gravity: 620
      });
    }
  }

  updateParticles(dt) {
    const list = this.particles;
    let w = 0;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      p.life -= dt;
      if (p.life <= 0) continue;
      p.vy += p.gravity * dt;
      const drag = Math.exp(-2.1 * dt);
      p.vx *= drag;
      p.vy *= drag;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      list[w++] = p;
    }
    list.length = w;
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.age += dt;
      if (r.age >= r.life) this.rings.splice(i, 1);
    }
    for (let i = 0; i < this.embers.length; i++) {
      const e = this.embers[i];
      e.y -= e.vy * dt;
      e.x += e.vx * dt;
      if (e.y < -10) {
        e.y = DH + 10;
        e.x = Math.random() * DW;
      }
      if (e.x < -10) e.x = DW + 10;
      if (e.x > DW + 10) e.x = -10;
    }
  }

  drawParticles() {
    const ctx = this.ctx;
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < this.embers.length; i++) {
      const e = this.embers[i];
      const pulse = 0.35 + 0.35 * Math.sin(this.time * 1.4 + e.phase);
      const a = 0.16 + 0.26 * pulse;
      ctx.fillStyle = rgbaOf(e.color, a.toFixed(3));
      ctx.beginPath();
      ctx.arc(e.x, e.y, e.size, 0, TAU);
      ctx.fill();
    }
    ctx.lineCap = 'round';
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      const k = clamp01(p.life / p.max);
      const a = 0.25 + 0.75 * k;
      ctx.strokeStyle = rgbaOf(p.color, a.toFixed(3));
      ctx.lineWidth = p.size * (0.6 + 0.7 * k);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - p.vx * 0.028, p.y - p.vy * 0.028);
      ctx.stroke();
      ctx.fillStyle = rgbaOf(p.color, (a * 0.7).toFixed(3));
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * 0.75, 0, TAU);
      ctx.fill();
    }
    for (let i = 0; i < this.rings.length; i++) {
      const r = this.rings[i];
      const k = clamp01(r.age / r.life);
      const rad = r.size * (0.2 + 0.8 * easeOut(k));
      ctx.strokeStyle = rgbaOf(r.color, ((1 - k) * 0.85).toFixed(3));
      ctx.lineWidth = r.width * (1 - k * 0.7);
      ctx.beginPath();
      ctx.arc(r.x, r.y, rad, 0, TAU);
      ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  // --- frame --------------------------------------------------------------------

  render(t, dt) {
    const ctx = this.ctx;
    this.time = t;
    ctx.setTransform(this.canvas.width / DW, 0, 0, this.canvas.height / DH, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;

    this.shake = Math.max(0, this.shake - dt * 3.4);
    this.flash = Math.max(0, this.flash - dt * 3.8);
    this.burst = Math.max(0, this.burst - dt * 2.6);

    const all = [this.a, this.b, this.c, this.d];
    for (let i = 0; i < all.length; i++) {
      this.resetFighter(all[i]);
      if (i >= 2) all[i].hidden = true;
    }

    const shot = shotAt(t);
    const u = clamp01((t - shot.start) / (shot.end - shot.start));
    this.ov = { fade: 0, scrim: 0, panel: null };

    // Sky, then the shot decides where the camera and fighters are.
    ctx.drawImage(this.sky, 0, 0, DW, DH);
    const spec = this['shot_' + shot.id](t, u);
    const cam = this.buildCamera(spec, t);
    this.lastCam = cam;
    const active = [];
    for (let i = 0; i < all.length; i++) {
      if (!all[i].hidden) active.push(all[i]);
    }
    this.updateLights(active);
    cam.lights = this.lights;
    cam.quality = 2;
    cam.ultra = true;
    cam.time = t;

    // Impacts fire on the frame their time is crossed.
    if (this.prevT !== null && t > this.prevT) {
      for (let i = 0; i < this.cues.length; i++) {
        const cue = this.cues[i];
        if (cue.at > this.prevT && cue.at <= t) this.fireCue(cue, cam);
      }
    }
    this.prevT = t;

    // Horizon bloom behind the arena.
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.2 + 0.04 * Math.sin(t * 0.9);
    const hg = glowSprite('#6a4cff');
    ctx.drawImage(hg, DW * 0.5 - DW * 1.05, DH * 0.44 - DH * 0.62, DW * 2.1, DH * 1.25);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    // World polygons (arena + fighters).
    const arenaProj = projectArena(this.arenaPolys, cam, true);
    renderWorld(this.g, cam, arenaProj, active, t);

    // Contact shadows, neon glows and blade bloom.
    this.drawGlowLayer(cam, active, t);
    // Motion trails requested by the shot.
    if (this.ov.trail) {
      const tr = this.ov.trail;
      this.drawTrail(cam, tr.fighter, tr.samples, tr.rgb, tr.width, tr.alpha);
    }
    // Speed streaks for the Blitz dash.
    if (this.ov.streaks) {
      const st = this.ov.streaks;
      const sp = projectPoint(cam, st.wx, st.wy, st.wz);
      if (sp) this.drawStreaks({ x: sp.x, y: sp.y, age: st.age, life: st.life });
    }

    this.updateParticles(dt);
    this.drawParticles();

    // Screen flash and radial burst lines.
    if (this.flash > 0.01) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = rgbaOf(this.flashColor, (this.flash * 0.55).toFixed(3));
      ctx.fillRect(0, 0, DW, DH);
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = rgbaOf('#ffffff', (this.flash * 0.16).toFixed(3));
      ctx.fillRect(0, 0, DW, DH);
    }
    if (this.burst > 0.02) this.drawBurst(this.burst);

    // Vignette before overlays, so titles sit on top of it.
    ctx.drawImage(this.vignette, 0, 0, DW, DH);

    // Overlays: callouts, captions, panels, name tags, the title lockup.
    this.drawCallouts(t);
    this.drawPanels(t, shot, u);
    if (this.ov.scrim > 0.001) {
      const g = ctx.createRadialGradient(DW * 0.5, DH * 0.46, 60, DW * 0.5, DH * 0.5, DW * 0.72);
      g.addColorStop(0, 'rgba(5,4,16,' + (this.ov.scrim * 0.82).toFixed(3) + ')');
      g.addColorStop(0.7, 'rgba(5,4,16,' + (this.ov.scrim * 0.95).toFixed(3) + ')');
      g.addColorStop(1, 'rgba(3,2,10,' + Math.min(1, this.ov.scrim * 1.08).toFixed(3) + ')');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, DW, DH);
    }
    if (shot.id === 'finale') this.drawFinale(t, u);

    // Fade from and to black.
    let black = 0;
    if (t < T.openCut) black = 1;
    else if (t < T.openCut + 0.8) black = 1 - easeOut((t - T.openCut) / 0.8);
    if (t > T.fadeStart) black = Math.max(black, clamp01((t - T.fadeStart) / (DURATION - 0.08 - T.fadeStart)));
    if (this.ov.fade > 0) black = Math.max(black, this.ov.fade);
    if (black > 0.002) {
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = '#03030a';
      ctx.globalAlpha = clamp01(black);
      ctx.fillRect(0, 0, DW, DH);
      ctx.globalAlpha = 1;
    }
  }

  buildCamera(spec, t) {
    const sh = this.shake * this.shake;
    const jx = Math.sin(t * 97.3) * 0.055 * sh;
    const jy = Math.sin(t * 83.1 + 1.7) * 0.05 * sh;
    const cx = (spec.cxMul === undefined ? 0.5 : spec.cxMul) * DW + Math.sin(t * 71.7) * 14 * sh;
    const cy = (spec.cyMul === undefined ? 0.5 : spec.cyMul) * DH + Math.sin(t * 67.9 + 0.6) * 12 * sh;
    return cameraLookAt(
      { x: spec.px + jx, y: spec.py + jy * 0.4, z: spec.pz + jx * 0.5 },
      { x: spec.lx + jx * 0.3, y: spec.ly + jy * 0.3, z: spec.lz },
      {
        W: DW,
        H: DH,
        cx,
        cy,
        focal: spec.focal * DH * (1 + 0.035 * this.flash),
        near: 0.09,
        fog: true,
        fogNear: 17,
        fogAmount: 0.26
      }
    );
  }

  updateLights(active) {
    const L = this.lights;
    let n = 0;
    const put = (x, y, z, color, r, i) => {
      if (n >= L.length) return;
      const l = L[n++];
      l.x = x;
      l.y = y;
      l.z = z;
      l.r = r;
      l.i = i;
      l.c[0] = ((color >> 16) & 255) / 255;
      l.c[1] = ((color >> 8) & 255) / 255;
      l.c[2] = (color & 255) / 255;
    };
    for (let k = 0; k < active.length; k++) {
      const f = active[k];
      if (f.fallen) continue;
      const color = f.furyBlade ? 0xffd166 : f.glowColor;
      const p = localToWorld(f, f.pose.hx + f.pose.dx * 0.85, f.pose.hy + f.pose.dy * 0.85, f.pose.hz + f.pose.dz * 0.85);
      put(p.x, p.y, p.z, color, 2.7, 1.15);
    }
    put(0, FY + 0.3, 0, 0x4ff2ff, 6.2, 0.46);
    for (let k = 0; k < this.staticLights.length; k++) {
      const s = this.staticLights[k];
      put(s.x, s.y, s.z, s.color, 3.3, 0.55);
    }
  }

  drawGlowLayer(cam, active, t) {
    const ctx = this.ctx;
    ctx.globalCompositeOperation = 'lighter';

    // Arena neon halos.
    for (let i = 0; i < this.arenaGlows.length; i++) {
      const glow = this.arenaGlows[i];
      const p = projectPoint(cam, glow.x, glow.y, glow.z);
      if (!p) continue;
      const unit = cam.focal / p.depth;
      const size = unit * glow.size * 0.78 * (0.94 + 0.06 * Math.sin(t * 2.1 + i * 1.7));
      if (size < 6) continue;
      ctx.globalAlpha = clamp01((glow.alpha || 0.3) * 1.5 * (0.86 + 0.14 * Math.sin(t * 2.4 + i * 1.3)));
      ctx.drawImage(glowSprite(hexOf(glow.color)), p.x - size * 0.5, p.y - size * 0.5, size, size);
    }

    // Deck sheen from the circuit rings.
    const center = projectPoint(cam, 0, FY + 0.02, 0);
    if (center) {
      const unit = cam.focal / center.depth;
      ctx.globalAlpha = 0.15;
      ctx.drawImage(glowSprite('#8f6cff'), center.x - unit * 7.5, center.y - unit * 2.7, unit * 15, unit * 5.4);
    }
    ctx.globalAlpha = 1;

    // Per-fighter: contact shadow, aura and blade bloom.
    for (let i = 0; i < active.length; i++) {
      const f = active[i];
      const foot = projectPoint(cam, f.baseX, FY + 0.02, f.baseZ);
      if (!foot) continue;
      const unit = cam.focal / foot.depth;
      const height = Math.max(0, f.baseY - FY);
      const shrink = 1 / (1 + height * 0.55);
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = 'rgba(4,2,12,' + ((f.fallen ? 0.34 : 0.5) * shrink).toFixed(3) + ')';
      ctx.beginPath();
      ctx.ellipse(
        foot.x,
        foot.y + unit * 0.03,
        unit * (f.fallen ? 1.5 : 1.15) * shrink,
        unit * 0.34 * shrink,
        0,
        0,
        TAU
      );
      ctx.fill();
      if (!f.fallen) {
        ctx.strokeStyle = rgbaOf(f.glowColor ? hexOf(f.glowColor) : '#4ff2ff', (0.34 * shrink).toFixed(3));
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.ellipse(foot.x, foot.y, unit * 0.72 * shrink, unit * 0.22 * shrink, 0, 0, TAU);
        ctx.stroke();
      }
      ctx.globalCompositeOperation = 'lighter';
      if (!f.fallen) {
        const body = projectPoint(cam, f.baseX, f.baseY + 1.15, f.baseZ);
        if (body) {
          const bu = cam.focal / body.depth;
          const auraSize = bu * 3.4 * (0.92 + 0.08 * Math.sin(t * 1.9 + i));
          ctx.globalAlpha = 0.15;
          ctx.drawImage(glowSprite(hexOf(f.furyBlade ? 0xffd166 : f.glowColor)), body.x - auraSize * 0.5, body.y - auraSize * 0.5, auraSize, auraSize);
        }
        const mid = localToWorld(f, f.pose.hx + f.pose.dx * 0.9, f.pose.hy + f.pose.dy * 0.9, f.pose.hz + f.pose.dz * 0.9);
        const bp = projectPoint(cam, mid.x, mid.y, mid.z);
        if (bp) {
          const tu = cam.focal / bp.depth;
          const bs = tu * 1.25 * (0.92 + 0.08 * Math.sin(t * 2.5 + i * 2.1));
          ctx.globalAlpha = 0.34;
          ctx.drawImage(glowSprite(hexOf(f.furyBlade ? 0xffd166 : f.glowColor)), bp.x - bs * 0.5, bp.y - bs * 0.5, bs, bs);
        }
      }
      ctx.globalAlpha = 1;
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  drawBurst(power) {
    const ctx = this.ctx;
    const cx = DW * 0.5;
    const cy = DH * 0.46;
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    for (let i = 0; i < 26; i++) {
      const ang = (i / 26) * TAU + 0.11;
      const r0 = 120 + (i % 5) * 46 + (1 - power) * 130;
      const r1 = r0 + 90 + (i % 3) * 70;
      ctx.strokeStyle = 'rgba(255,240,205,' + (power * 0.5).toFixed(3) + ')';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0 * 0.62);
      ctx.lineTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1 * 0.62);
      ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  drawStreaks(st) {
    const ctx = this.ctx;
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    const k = clamp01(st.age / st.life);
    for (let i = 0; i < 12; i++) {
      const y = st.y + (i - 5.5) * 22 + Math.sin(i * 3.1) * 8;
      const len = (220 + (i % 4) * 80) * (0.4 + k);
      const x0 = st.x - len;
      const g = ctx.createLinearGradient(x0, y, st.x, y);
      g.addColorStop(0, 'rgba(79,242,255,0)');
      g.addColorStop(1, 'rgba(160,245,255,' + ((1 - k) * 0.5).toFixed(3) + ')');
      ctx.strokeStyle = g;
      ctx.lineWidth = 2 + (i % 3);
      ctx.beginPath();
      ctx.moveTo(x0, y);
      ctx.lineTo(st.x, y);
      ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  // --- shots --------------------------------------------------------------------

  shot_open(t, u) {
    this.setLoadout(this.a, HERO);
    this.setLoadout(this.b, RIVAL);
    this.place(this.a, -2.6, 0.35, 1);
    this.place(this.b, 2.6, -0.35, -1);
    this.idle(this.a, t, 0);
    this.idle(this.b, t, 1.6);
    const ck = easeInOut(clamp01((t - T.openCut) / (6 - T.openCut)));
    return {
      px: mix(-1.2, 2.4, ck),
      py: mix(13.4, 5.4, ck),
      pz: mix(17.6, 12.0, ck),
      lx: 0,
      ly: FY + mix(0.8, 1.2, ck),
      lz: 0,
      focal: mix(0.95, 1.1, ck)
    };
  }

  shot_closeup(t, u) {
    this.setLoadout(this.a, HERO);
    this.b.hidden = true;
    this.place(this.a, 0, 0, 1);
    this.idle(this.a, t, 0.4);
    const lift = easeInOut(clamp01((t - 7.2) / 0.55));
    if (lift > 0) {
      this.apply(this.a, { pose: mixPose(this.a.pose, P1, lift * 0.5), lunge: 0.06 * lift });
    }
    const k = easeOut(u);
    return {
      px: mix(2.1, 1.52, k),
      py: FY + mix(1.44, 1.72, k),
      pz: mix(-1.78, -1.3, k),
      lx: 0.12,
      ly: FY + mix(1.84, 1.98, k),
      lz: 0,
      focal: mix(0.98, 1.18, k)
    };
  }

  shot_duel1(t, u) {
    this.setLoadout(this.a, HERO);
    this.setLoadout(this.b, RIVAL);
    this.place(this.a, -1.45, 0.35, 1);
    this.idle(this.b, t, 1.1);
    // The rival is knocked back by the second hit and the fury strike.
    const push = knock(t, T.hit1, 0.26) * 0.32 + knock(t, T.fury1, 0.34) * 0.62;
    this.place(this.b, 1.35 + push, -0.25, -1);

    const trackA = [
      [8.0, READY, 0],
      [8.06, READY, 0],
      [8.3, P0, -0.1, 'out'],
      [8.97, P5, 0.55, 'in'],
      [9.2, P0, -0.06, 'out'],
      [9.72, READY, 0],
      [10.38, READY, 0],
      [10.63, P0, -0.1, 'out'],
      [10.95, P5, 0.52, 'in'],
      [11.38, READY, 0],
      [11.7, READY, 0],
      [11.99, P0, -0.12, 'out'],
      [12.1, P5, 0.78, 'sharp'],
      [12.5, P5, 0.7, 'out'],
      [12.95, READY, 0, 'smooth']
    ];
    this.apply(this.a, seq(t, trackA));

    const trackB = [
      [8.0, READY, 0],
      [8.5, READY, 0],
      [8.88, P1, 0.1, 'out'],
      [9.03, P1, 0.1],
      [9.26, P0, -0.1, 'out'],
      [9.88, P5, 0.5, 'in'],
      [10.14, P1, 0.12, 'out'],
      [10.42, READY, 0],
      [10.84, READY, 0],
      [10.96, P0, -0.22, 'out'],
      [11.32, P4, -0.1, 'smooth'],
      [11.66, READY, 0],
      [12.02, P1, 0.06, 'out'],
      [12.1, P0, -0.36, 'out'],
      [12.62, P4, -0.22, 'smooth'],
      [13.0, READY, 0, 'smooth']
    ];
    this.apply(this.b, seq(t, trackB));

    // Reactions.
    const hb = bump(t, T.hit1, 0.26) * 0.7 + bump(t, T.fury1, 0.34) * 0.9;
    this.b.hitFlash = clamp01(hb);
    this.b.rig.crouch = clamp01(bump(t, T.hit1, 0.3) * 0.5 + bump(t, T.fury1, 0.42) * 0.7);
    this.a.hitFlash = clamp01(bump(t, T.parry1, 0.2) * 0.28 + bump(t, T.clash1, 0.2) * 0.24);
    this.a.furyBlade = t >= 11.62 && t < 12.9;
    this.b.furyBlade = t >= 9.3 && t < 9.95;

    // Blade glow trail on the fast swings.
    if ((t > 8.3 && t < 9.02) || (t > 10.63 && t < 11.0) || (t > 11.99 && t < 12.4)) {
      const samples = [];
      for (let i = 6; i >= 0; i--) samples.push(seq(t - i * 0.018, trackA));
      this.ov.trail = {
        fighter: this.a,
        samples,
        rgb: t > 11.99 ? '255,225,140' : '190,235,255',
        width: 9,
        alpha: 0.55
      };
    }

    // Over-the-shoulder duel camera behind the hero.
    const dirX = 0.975;
    const dirZ = -0.22;
    const sway = mix(-0.14, 0.12, easeInOut(u));
    const cs = Math.cos(sway);
    const sn = Math.sin(sway);
    const dx = dirX * cs - dirZ * sn;
    const dz = dirX * sn + dirZ * cs;
    const rx = -dz;
    const rz = dx;
    const ax = this.a.baseX;
    const az = this.a.baseZ;
    const bx = this.b.baseX;
    const bz = this.b.baseZ;
    return {
      px: ax - dx * 3.05 + rx * 1.12,
      py: FY + 2.72,
      pz: az - dz * 3.05 + rz * 1.12,
      lx: bx * 0.55 + ax * 0.45 + rx * 0.24,
      ly: FY + 1.32,
      lz: bz * 0.55 + az * 0.45 + rz * 0.24,
      focal: 0.74
    };
  }

  shot_duel2(t, u) {
    void u;
    this.setLoadout(this.a, HERO);
    this.setLoadout(this.b, RIVAL);

    // Beat A (13.0–13.65): the leap over a low holo barrier.
    if (t < 13.65) {
      const jump = clamp01((t - 13.03) / 0.55);
      const y = FY + Math.sin(Math.PI * jump) * 1.62;
      this.place(this.a, mix(-3.0, -0.65, easeInOut(jump)), -4.9, 1);
      this.a.baseY = y;
      this.apply(this.a, { pose: mixPose(P4, P2, 0.5), lunge: 0.25 * Math.sin(Math.PI * jump) });
      this.a.rig.crouch = t < 13.1 ? (1 - clamp01((t - 13.02) / 0.08)) * 0.5 : clamp01(bump(t, T.leapLand, 0.16)) * 0.45;
      this.place(this.b, 1.05, -4.95, -1);
      this.idle(this.b, t, 0.8);
      const cx = this.a.baseX;
      return {
        px: -2.1,
        py: FY + 2.05,
        pz: -0.55 + cx * 0.12,
        lx: cx + 0.55,
        ly: FY + 1.35 + (y - FY) * 0.35,
        lz: -4.9,
        focal: 0.98
      };
    }

    // Beat B (13.65–14.42): the dash under a swing, then the counter cut.
    if (t < 14.42) {
      this.place(this.b, 0.95 + knock(t, T.hit2, 0.24) * 0.4, 0.45, -1);
      this.apply(
        this.b,
        seq(t, [
          [13.62, READY, 0],
          [13.72, P0, -0.1, 'out'],
          [13.92, P5, 0.55, 'in'],
          [14.1, P4, 0.05, 'out'],
          [14.16, P0, -0.3, 'out'],
          [14.36, P4, -0.05, 'smooth']
        ])
      );
      this.b.hitFlash = clamp01(bump(t, T.hit2, 0.24));
      const dashK = easeOut(clamp01((t - 13.78) / 0.2));
      const hx = mix(-1.35, 0.1, dashK) + knock(t, T.hit2, 0.3) * -0.15;
      const hz = mix(0.12, 1.08, dashK);
      this.place(this.a, hx, hz, 1);
      this.apply(
        this.a,
        seq(t, [
          [13.74, READY, 0],
          [13.86, P4, 0.1, 'out'],
          [13.95, P4, 0.3, 'out'],
          [14.02, P0, -0.08, 'out'],
          [14.15, P5, 0.55, 'in'],
          [14.32, P4, 0.3, 'smooth'],
          [14.42, READY, 0, 'smooth']
        ])
      );
      if (t > 14.02 && t < 14.3) {
        const q = clamp01((t - 14.02) / 0.14);
        const trailSamples = [];
        for (let i = 6; i >= 0; i--) {
          const qt = Math.max(0, q - i * 0.09);
          trailSamples.push({ pose: mixPose(P0, P5, qt * qt), lunge: 0.55 * qt * qt });
        }
        this.ov.trail = { fighter: this.a, samples: trailSamples, rgb: '180,235,255', width: 8, alpha: 0.5 };
      }
      return {
        px: -1.35,
        py: FY + 1.95,
        pz: 4.25,
        lx: 0.1,
        ly: FY + 1.3,
        lz: 0.45,
        focal: 1.0
      };
    }

    // Beat C (14.42–15.25): two lightning blade clashes.
    if (t < T.slowStart) {
      this.place(this.a, -1.62, 0.2, 1);
      this.place(this.b, 1.62, 0.05, -1);
      this.apply(
        this.a,
        seq(t, [
          [14.42, READY, 0],
          [14.52, P1, 0.16, 'out'],
          [14.67, P1, 0.12],
          [14.8, P3, -0.02, 'smooth'],
          [14.95, P5, 0.2, 'in'],
          [15.1, P4, 0.05, 'out'],
          [15.25, READY, 0, 'smooth']
        ])
      );
      this.apply(
        this.b,
        seq(t, [
          [14.42, READY, 0],
          [14.52, P1, 0.16, 'out'],
          [14.67, P1, 0.12],
          [14.8, P1, 0.06, 'smooth'],
          [14.95, P5, 0.2, 'in'],
          [15.1, P3, 0.02, 'out'],
          [15.25, READY, 0, 'smooth']
        ])
      );
      this.a.hitFlash = clamp01(bump(t, T.clash2, 0.16) * 0.35 + bump(t, T.clash3, 0.16) * 0.35);
      this.b.hitFlash = this.a.hitFlash;
      const ang = mix(2.55, 2.02, easeOut((t - 14.42) / 0.83));
      const rad = 4.4;
      return {
        px: Math.sin(ang) * rad,
        py: FY + 1.42,
        pz: Math.cos(ang) * rad,
        lx: 0,
        ly: FY + 1.5,
        lz: 0.1,
        focal: 1.1
      };
    }

    // Beat D (15.25–18.0): the slow-motion finisher and the knockout.
    this.place(this.a, -1.55, 0.15, 1);
    const fallen = clamp01((t - 17.32) / 0.56);
    this.place(this.b, 1.45 + knock(t, T.snap, 0.3) * 0.72, -0.1, -1);
    this.b.fall = easeIn(fallen);
    this.b.fallen = fallen >= 0.999;
    this.b.hitFlash = clamp01(bump(t, T.snap, 0.26));
    this.a.furyBlade = true;

    const span = T.snap - T.slowStart;
    let p = clamp01((t - T.slowStart) / span);
    if (t >= T.snap) p = 1;
    const windEnd = 0.45;
    if (p < windEnd) {
      const k = easeInOut(p / windEnd);
      this.apply(this.a, { pose: mixPose(READY, P0, k), lunge: -0.12 * k });
    } else {
      const k = (p - windEnd) / (1 - windEnd);
      const e = Math.pow(k, 2.2);
      this.apply(this.a, { pose: mixPose(P0, P5, e), lunge: 0.82 * e });
    }
    // Rival's too-late guard, then the fall.
    if (t < T.snap) {
      const g = easeOut(clamp01((t - 15.25) / 1.4));
      this.apply(this.b, { pose: mixPose(READY, P1, 0.15 + 0.3 * g), lunge: 0.05 * g });
    } else {
      this.b.rig.crouch = 0;
    }

    // The gold blade arcs through the air.
    if (p > windEnd) {
      const samples = [];
      for (let i = 7; i >= 0; i--) {
        const pp = Math.max(windEnd, p - i * 0.045);
        const kk = (pp - windEnd) / (1 - windEnd);
        const ee = Math.pow(Math.max(0, kk), 2.2);
        samples.push({ pose: mixPose(P0, P5, ee), lunge: 0.82 * ee });
      }
      this.ov.trail = {
        fighter: this.a,
        samples,
        rgb: '255,220,130',
        width: t >= T.snap ? 16 : 11,
        alpha: t >= T.snap ? 0.75 : 0.5
      };
    }

    const orbit = easeInOut(clamp01((t - T.slowStart) / span));
    const ang = mix(1.95, 0.72, orbit);
    const rad = mix(4.5, 3.5, orbit);
    const punch = t >= T.snap ? 1 + 0.09 * Math.exp(-(t - T.snap) * 6) : 1;
    return {
      px: Math.sin(ang) * rad,
      py: FY + mix(1.75, 1.35, orbit),
      pz: Math.cos(ang) * rad + 0.05,
      lx: 0.05,
      ly: FY + 1.42,
      lz: 0.02,
      focal: mix(1.02, 1.22, orbit) * punch
    };
  }

  shot_custom(t, u) {
    void u;
    const span = 0.9;
    let idx = Math.floor((t - 18) / span);
    if (idx < 0) idx = 0;
    if (idx > SHOWCASE.length - 1) idx = SHOWCASE.length - 1;
    const ct = t - (18 + idx * span);
    const cut = ct / span;

    this.setLoadout(this.a, SHOWCASE[idx]);
    this.place(this.a, 0, 0, 1);
    this.b.hidden = true;
    this.c.hidden = true;
    this.d.hidden = true;

    this.apply(
      this.a,
      seq(ct, [
        [0.0, READY, 0],
        [0.06, READY, 0],
        [0.3, P0, -0.1, 'out'],
        [0.52, P5, 0.5, 'in'],
        [0.62, P5, 0.45],
        [0.88, READY, 0, 'smooth']
      ])
    );
    // A quick POP of light when each loadout swaps in.
    this.a.hitFlash = clamp01(Math.exp(-ct * 16) * 0.45);
    if (ct < 0.14) {
      this.flash = Math.max(this.flash, (1 - ct / 0.14) * 0.34);
      this.flashColor = '#dff3ff';
    }
    if (ct > 0.32 && ct < 0.62) {
      const samples = [];
      for (let i = 6; i >= 0; i--) {
        samples.push(seq(ct - i * 0.016, [[0.06, READY, 0], [0.3, P0, -0.1, 'out'], [0.52, P5, 0.5, 'in'], [0.62, P5, 0.45]]));
      }
      this.ov.trail = {
        fighter: this.a,
        samples,
        rgb: rgbTuple(hexOf(this.a.palette.glow.base)),
        width: 9,
        alpha: 0.5
      };
    }
    this.ov.panel = { kind: 'custom', idx, ct };

    const az = mix(-0.42, 0.24, cut);
    return {
      px: Math.cos(az) * 2.55 * 0.92,
      py: FY + mix(1.72, 1.6, cut),
      pz: Math.sin(az) * 1.7 + 1.25,
      lx: 0.12,
      ly: FY + 1.36,
      lz: 0,
      focal: mix(1.02, 1.1, cut),
      cxMul: 0.655,
      cyMul: 0.53
    };
  }

  shot_rivals(t, u) {
    void u;
    let card = BOSS_CARDS[2];
    for (let i = 0; i < BOSS_CARDS.length; i++) {
      if (t >= BOSS_CARDS[i].t0 && t < BOSS_CARDS[i].t1) card = BOSS_CARDS[i];
    }
    const idx = BOSS_CARDS.indexOf(card);
    const ct = t - card.t0;
    const cd = card.t1 - card.t0;
    const k = clamp01(ct / cd);

    this.setLoadout(this.a, card.loadout);
    this.b.hidden = true;
    this.c.hidden = true;
    this.d.hidden = true;
    this.ov.panel = { kind: 'boss', idx, ct, cd };

    if (idx === 0) {
      // The Computer: steady, menacing guard.
      this.place(this.a, 0, 0, 1);
      this.apply(this.a, seq(ct, [[0, READY, 0], [0.3, P1, 0.12, 'out'], [cd, P1, 0.12]]));
      const push = easeOut(k);
      return {
        px: mix(2.35, 1.88, push),
        py: FY + mix(1.68, 1.62, push),
        pz: mix(1.95, 1.55, push),
        lx: 0.12,
        ly: FY + 1.4,
        lz: 0,
        focal: mix(1.0, 1.08, push),
        cxMul: 0.64
      };
    }
    if (idx === 1) {
      // Omega: low hero angle, blade raised high.
      this.place(this.a, 0, 0, 1);
      this.apply(
        this.a,
        seq(ct, [
          [0, READY, 0],
          [0.24, P0, -0.1, 'out'],
          [0.6, mixPose(P0, P1, 0.45), 0.05, 'smooth'],
          [cd, mixPose(P0, P1, 0.45), 0.05]
        ])
      );
      const push = easeOut(k);
      return {
        px: mix(2.0, 1.55, push),
        py: FY + mix(0.72, 1.02, push),
        pz: mix(1.62, 1.3, push),
        lx: 0.06,
        ly: FY + 1.62,
        lz: 0,
        focal: mix(1.06, 1.16, push),
        cxMul: 0.64,
        cyMul: 0.54
      };
    }
    // Blitz: a cyan blur across the arena, then the pose.
    const dashK = easeOut(clamp01((ct - 0.2) / 0.34));
    const hx = mix(-2.5, 0.55, dashK);
    this.place(this.a, hx, 0, 1);
    this.apply(
      this.a,
      seq(ct, [
        [0, P4, 0.3],
        [0.24, P0, -0.1, 'out'],
        [0.54, P5, 0.6, 'in'],
        [0.8, P5, 0.35, 'out'],
        [1.0, P2, 0.05, 'smooth']
      ])
    );
    if (ct > 0.16 && ct < 0.6) {
      this.ov.streaks = { wx: hx, wy: FY + 1.3, wz: 0, age: ct - 0.16, life: 0.42 };
      const samples = [];
      for (let i = 6; i >= 0; i--) {
        const qt = clamp01((ct - 0.2 - i * 0.03) / 0.34);
        samples.push(seq(0.2 + qt * 0.34, [[0, P4, 0.3], [0.24, P0, -0.1, 'out'], [0.54, P5, 0.6, 'in']]));
      }
      this.ov.trail = { fighter: this.a, samples, rgb: '120,230,255', width: 10, alpha: 0.55 };
    }
    return {
      px: mix(0.85, 0.45, k),
      py: FY + mix(1.62, 1.52, k),
      pz: mix(3.55, 3.25, k),
      lx: -0.25,
      ly: FY + 1.32,
      lz: 0,
      focal: 1.0,
      cxMul: 0.6
    };
  }

  shot_online(t, u) {
    this.setLoadout(this.a, HERO);
    this.setLoadout(this.b, { armor: 1, trim: 0, cape: 5, glow: 0, blade: 3 });
    this.setLoadout(this.c, RIVAL);
    this.setLoadout(this.d, { armor: 5, trim: 1, cape: 0, glow: 3, blade: 5 });
    this.c.hidden = false;
    this.d.hidden = false;

    // Pair positions, with the final converge to the centre at 31.2.
    const conv = easeIn(clamp01((t - 30.9) / 0.26));
    this.place(this.a, mix(-1.3, -0.92, conv), mix(1.08, 0.5, conv), 1);
    this.place(this.c, mix(1.3, 0.92, conv), mix(1.18, 0.58, conv), -1);
    this.place(this.b, mix(-1.3, -0.92, conv), mix(-1.08, -0.5, conv), 1);
    this.place(this.d, mix(1.3, 0.92, conv), mix(-1.18, -0.58, conv), -1);

    this.apply(
      this.a,
      seq(t, [
        [26.0, READY, 0],
        [26.95, READY, 0],
        [27.13, P0, -0.1, 'out'],
        [27.3, P5, 0.5, 'in'],
        [27.55, P4, 0.1, 'out'],
        [27.9, READY, 0],
        [29.72, READY, 0],
        [29.9, P0, -0.08, 'out'],
        [30.1, P5, 0.45, 'in'],
        [30.4, READY, 0],
        [31.06, P1, 0.05, 'out'],
        [31.2, P2, 0.52, 'sharp'],
        [31.6, P2, 0.48],
        [32.0, READY, 0, 'smooth']
      ])
    );
    this.apply(
      this.c,
      seq(t, [
        [26.0, READY, 0],
        [26.95, READY, 0],
        [27.12, P1, 0.14, 'out'],
        [27.33, P1, 0.1],
        [27.62, P0, -0.08, 'out'],
        [27.86, P5, 0.48, 'in'],
        [28.12, P4, 0.08, 'out'],
        [28.5, READY, 0],
        [29.86, READY, 0],
        [29.98, P1, 0.12, 'out'],
        [30.12, P1, 0.1],
        [30.4, READY, 0],
        [31.06, P1, 0.05, 'out'],
        [31.2, P2, 0.52, 'sharp'],
        [31.6, P2, 0.48],
        [32.0, READY, 0, 'smooth']
      ])
    );
    this.apply(
      this.b,
      seq(t, [
        [26.0, READY, 0],
        [28.35, READY, 0],
        [28.53, P0, -0.1, 'out'],
        [28.7, P5, 0.5, 'in'],
        [28.96, P4, 0.1, 'out'],
        [29.3, READY, 0],
        [31.06, P1, 0.05, 'out'],
        [31.2, P2, 0.52, 'sharp'],
        [31.6, P2, 0.48],
        [32.0, READY, 0, 'smooth']
      ])
    );
    this.apply(
      this.d,
      seq(t, [
        [26.0, READY, 0],
        [28.35, READY, 0],
        [28.52, P1, 0.14, 'out'],
        [28.72, P1, 0.1],
        [28.96, P0, -0.08, 'out'],
        [29.3, P4, 0.08, 'out'],
        [29.6, READY, 0],
        [30.7, READY, 0],
        [30.86, P0, -0.08, 'out'],
        [31.06, P5, 0.44, 'in'],
        [31.2, P2, 0.52, 'sharp'],
        [31.6, P2, 0.48],
        [32.0, READY, 0, 'smooth']
      ])
    );
    // Hit flashes.
    this.a.hitFlash = clamp01(bump(t, T.onlineClashes[0], 0.16) * 0.4 + bump(t, T.onlineClashes[2], 0.16) * 0.4 + bump(t, T.onlineBig, 0.22) * 0.6);
    this.c.hitFlash = clamp01(bump(t, T.onlineClashes[1], 0.16) * 0.4 + bump(t, T.onlineClashes[2], 0.16) * 0.3 + bump(t, T.onlineBig, 0.22) * 0.6);
    this.b.hitFlash = clamp01(bump(t, T.onlineClashes[1], 0.16) * 0.4 + bump(t, T.onlineBig, 0.22) * 0.6);
    this.d.hitFlash = clamp01(bump(t, T.onlineClashes[0], 0.16) * 0.3 + bump(t, T.onlineClashes[1], 0.16) * 0.3 + bump(t, T.onlineBig, 0.22) * 0.6);

    this.ov.nameTags = [
      { f: this.a, name: 'You', team: '#ff9d4d' },
      { f: this.b, name: 'Nova', team: '#ff9d4d' },
      { f: this.c, name: 'Vex', team: '#ffffff' },
      { f: this.d, name: 'Kite', team: '#ffffff' }
    ];

    const orbit = clamp01((t - 26) / 6);
    const ang = mix(0.5, 2.05, easeInOut(orbit));
    const rad = mix(9.4, 7.6, easeInOut(orbit));
    return {
      px: Math.sin(ang) * rad,
      py: FY + mix(3.7, 2.35, easeInOut(orbit)),
      pz: Math.cos(ang) * rad,
      lx: 0,
      ly: FY + 1.28,
      lz: 0,
      focal: mix(0.9, 1.02, orbit)
    };
  }

  shot_finale(t, u) {
    void u;
    this.setLoadout(this.a, HERO);
    this.setLoadout(this.b, RIVAL);

    // 32.0–33.3 standoff, 33.3–34.0 dash, 34.0 blade lock.
    const dashK = easeOut(clamp01((t - T.finalDash) / (T.finalClash - T.finalDash)));
    const stand = 2.62;
    const lock = 1.78;
    const x = mix(stand, lock, dashK);
    this.place(this.a, -x, 0.3, 1);
    this.place(this.b, x, -0.3, -1);

    const windK = easeOut(clamp01((t - T.finalWind) / 0.45));
    this.apply(
      this.a,
      seq(t, [
        [32.0, READY, 0],
        [T.finalWind, READY, 0],
        [T.finalWind + 0.45, P0, -0.12, 'out'],
        [T.finalDash, P0, -0.12],
        [T.finalClash - 0.12, P1, 0.2, 'in'],
        [T.finalClash, P2, 0.16, 'out'],
        [40.0, P2, 0.16]
      ])
    );
    this.apply(
      this.b,
      seq(t, [
        [32.0, READY, 0],
        [T.finalWind, READY, 0],
        [T.finalWind + 0.45, P0, -0.12, 'out'],
        [T.finalDash, P0, -0.12],
        [T.finalClash - 0.12, P1, 0.2, 'in'],
        [T.finalClash, P2, 0.16, 'out'],
        [40.0, P2, 0.16]
      ])
    );
    this.a.rig.crouch = clamp01(windK * (1 - dashK)) * 0.42;
    this.b.rig.crouch = this.a.rig.crouch;
    this.a.furyBlade = t >= T.finalClash;
    this.b.furyBlade = t >= T.finalClash;
    const lockPulse = t >= T.finalClash ? 0.5 + 0.5 * Math.sin((t - T.finalClash) * 16) : 0;
    if (t >= T.finalClash) {
      this.a.rig.lunge = 0.16 + 0.02 * lockPulse;
      this.b.rig.lunge = 0.16 + 0.02 * lockPulse;
      this.a.hitFlash = clamp01(bump(t, T.finalClash, 0.2) * 0.5 + lockPulse * 0.06);
      this.b.hitFlash = this.a.hitFlash;
    }

    // Sparks keep fountaining from the locked blades.
    if (t >= T.finalClash && t < 39.6) {
      const tip = this.tipAt(this.a, this.a.pose, this.a.rig.lunge, 1.05);
      const p = this.screenFromWorld(tip);
      if (p && Math.random() < 0.9) {
        this.emitSpray(p.x, p.y, 3, ['#ffe08a', '#ffb347', '#9fe8ff', '#ffffff'], 0.9);
      }
    }

    // Scrim under the title lockup.
    this.ov.scrim = easeInOut(clamp01((t - T.title + 0.1) / 0.5)) * 0.78;

    // Camera: low between them, then a fast pull-back over the arena.
    if (t < T.finalClash + 0.12) {
      const k = easeInOut(clamp01((t - 32) / 2.0));
      const sh = 0.9 * Math.exp(-Math.max(0, t - T.finalClash) * 8);
      return {
        px: mix(0.55, -0.32, k) + (Math.random() - 0.5) * 0.02 * sh,
        py: FY + mix(0.88, 1.16, k),
        pz: mix(5.35, 4.2, k),
        lx: 0,
        ly: FY + 1.5,
        lz: 0,
        focal: mix(1.02, 1.1, k)
      };
    }
    const pb = easeInOut(clamp01((t - (T.finalClash + 0.12)) / 0.46));
    const drift = clamp01((t - T.title) / 5.0);
    return {
      px: mix(-0.32, 1.1, pb) + drift * 0.8,
      py: FY + mix(1.16, 4.7, pb) + drift * 0.5,
      pz: mix(4.2, 11.2, pb) + drift * 1.2,
      lx: 0,
      ly: FY + mix(1.5, 1.35, pb),
      lz: 0,
      focal: mix(1.1, 0.9, pb)
    };
  }

  screenFromWorld(w) {
    if (!this.lastCam) return null;
    return projectPoint(this.lastCam, w.x, w.y, w.z);
  }

  // --- overlays -----------------------------------------------------------------

  drawCallouts(t) {
    const ctx = this.ctx;
    for (let i = 0; i < CARDS.length; i++) {
      const card = CARDS[i];
      if (t < card.t0 || t > card.t1) continue;
      const age = t - card.t0;
      const left = card.t1 - t;
      const a = clamp01(age / 0.14) * clamp01(left / 0.24);
      if (a <= 0.001) continue;
      if (card.kind === 'callout') {
        const s = 1 + 0.18 * Math.exp(-age * 11) * Math.cos(age * 26);
        const size = 68;
        ctx.save();
        ctx.translate(DW * 0.5, 150);
        ctx.scale(s, s);
        ctx.globalAlpha = a;
        ctx.font = 'italic 900 ' + size + 'px ' + FONT;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = 'rgba(10,6,24,0.86)';
        ctx.lineWidth = 12;
        ctx.strokeText(card.text, 0, 0);
        ctx.shadowColor = card.color;
        ctx.shadowBlur = 26;
        ctx.fillStyle = card.color;
        ctx.fillText(card.text, 0, 0);
        ctx.restore();
      } else if (card.kind === 'ko') {
        const s = 1.25 + 0.2 * Math.exp(-age * 8);
        ctx.save();
        ctx.translate(DW * 0.5, DH * 0.4);
        ctx.scale(s, s);
        ctx.globalAlpha = a;
        ctx.font = 'italic 900 150px ' + FONT;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = 'rgba(10,6,24,0.9)';
        ctx.lineWidth = 18;
        ctx.strokeText(card.text, 0, 0);
        ctx.shadowColor = '#ffb347';
        ctx.shadowBlur = 44;
        ctx.fillStyle = card.color;
        ctx.fillText(card.text, 0, 0);
        ctx.restore();
      } else if (card.kind === 'mid') {
        const rise = (1 - easeOut(age / 0.3)) * 16;
        ctx.save();
        ctx.globalAlpha = a;
        ctx.font = '800 26px ' + FONT;
        ctx.textBaseline = 'middle';
        ctx.shadowColor = '#4ff2ff';
        ctx.shadowBlur = 22;
        ctx.fillStyle = '#eaf6ff';
        const w = spacedText(ctx, card.text, DW * 0.5, 352 + rise, 11, 'center');
        ctx.shadowBlur = 0;
        ctx.fillStyle = 'rgba(159,232,255,0.75)';
        ctx.fillRect(DW * 0.5 - w * 0.5, 380 + rise, w, 2);
        ctx.restore();
      } else if (card.kind === 'huge') {
        const rise = (1 - easeOut(age / 0.35)) * 22;
        ctx.save();
        ctx.globalAlpha = a;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineJoin = 'round';
        const lines = card.lines;
        for (let l = 0; l < lines.length; l++) {
          const ln = lines[l];
          const y = 318 + l * 98 + rise;
          ctx.font = 'italic 900 86px ' + FONT;
          ctx.strokeStyle = 'rgba(8,5,20,0.85)';
          ctx.lineWidth = 14;
          ctx.strokeText(ln.text, DW * 0.5, y);
          ctx.shadowColor = l === 1 ? '#ff9d3d' : '#9fe8ff';
          ctx.shadowBlur = 30;
          ctx.fillStyle = ln.color;
          ctx.fillText(ln.text, DW * 0.5, y);
          ctx.shadowBlur = 0;
        }
        ctx.restore();
      }
    }
  }

  drawPanels(t, shot, u) {
    const ctx = this.ctx;
    void u;
    if (this.ov.nameTags) this.drawNameTags(this.lastCam);
    if (this.ov.panel && this.ov.panel.kind === 'custom') {
      this.drawCustomPanel(this.ov.panel.idx, this.ov.panel.ct);
    }
    if (this.ov.panel && this.ov.panel.kind === 'boss') {
      this.drawBossCard(this.ov.panel.idx, this.ov.panel.ct, this.ov.panel.cd);
    }
    if (shot.id === 'online') {
      for (let i = 0; i < ONLINE_CARDS.length; i++) {
        const card = ONLINE_CARDS[i];
        if (t < card.t0 || t > card.t1) continue;
        const age = t - card.t0;
        const left = card.t1 - t;
        const a = clamp01(age / 0.3) * clamp01(left / 0.35);
        if (a <= 0.001) continue;
        const rise = (1 - easeOut(age / 0.35)) * 18;
        ctx.save();
        ctx.globalAlpha = a;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = 'italic 900 62px ' + FONT;
        ctx.lineJoin = 'round';
        ctx.strokeStyle = 'rgba(8,5,20,0.85)';
        ctx.lineWidth = 12;
        ctx.strokeText(card.title, DW * 0.5, 108 + rise);
        ctx.shadowColor = '#9fe8ff';
        ctx.shadowBlur = 26;
        ctx.fillStyle = '#f6f8ff';
        ctx.fillText(card.title, DW * 0.5, 108 + rise);
        ctx.shadowBlur = 0;
        ctx.font = '700 22px ' + FONT;
        ctx.fillStyle = '#cfe2ff';
        spacedText(ctx, card.sub, DW * 0.5, 156 + rise, 2, 'center');
        ctx.restore();
      }
    }
  }

  drawNameTags(cam) {
    if (!cam) return;
    const ctx = this.ctx;
    const list = this.ov.nameTags || [];
    for (let i = 0; i < list.length; i++) {
      const tag = list[i];
      const p = projectPoint(cam, tag.f.baseX, tag.f.baseY + 2.62, tag.f.baseZ);
      if (!p) continue;
      const x = p.x;
      const y = p.y - 14;
      ctx.save();
      ctx.font = '800 15px ' + FONT;
      const tw = ctx.measureText(tag.name).width;
      const w = tw + 34;
      ctx.globalAlpha = 0.9;
      ctx.fillStyle = 'rgba(10,7,26,0.78)';
      roundRectPath(ctx, x - w / 2, y - 15, w, 26, 13);
      ctx.fill();
      ctx.strokeStyle = rgbaOf(tag.team, 0.6);
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = tag.team;
      ctx.beginPath();
      ctx.arc(x - w / 2 + 13, y - 2, 4, 0, TAU);
      ctx.fill();
      ctx.fillStyle = '#f4f0ff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(tag.name, x - w / 2 + 23, y - 1);
      ctx.restore();
    }
  }

  drawCustomPanel(idx, ct) {
    const ctx = this.ctx;
    const loadout = SHOWCASE[idx];
    const prev = idx > 0 ? SHOWCASE[idx - 1] : null;
    const tables = [ARMORS, TRIMS, CAPES, GLOWS, BLADES];
    const keys = ['armor', 'trim', 'cape', 'glow', 'blade'];

    const x = 74;
    const slide = (1 - easeOut(clamp01(ct / 0.22))) * -26;
    ctx.save();
    ctx.translate(slide, 0);

    // Panel backdrop strip.
    const grad = ctx.createLinearGradient(x - 40, 0, 620, 0);
    grad.addColorStop(0, 'rgba(6,5,18,0.72)');
    grad.addColorStop(0.72, 'rgba(6,5,18,0.46)');
    grad.addColorStop(1, 'rgba(6,5,18,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(x - 40, 88, 620, 560);

    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = '800 17px ' + FONT;
    ctx.fillStyle = '#9fe8ff';
    spacedText(ctx, 'CUSTOMIZE FIGHTER', x, 118, 4, 'left');
    ctx.fillStyle = 'rgba(159,232,255,0.5)';
    ctx.fillRect(x, 136, 240, 2);

    for (let r = 0; r < 5; r++) {
      const y = 190 + r * 92;
      const cur = loadout[keys[r]];
      const changed = prev === null ? r === 0 : prev[keys[r]] !== cur;
      const flash = changed ? Math.exp(-ct * 7) : 0;
      const pop = changed ? 1 + 0.12 * Math.exp(-ct * 9) : 1;
      const opt = tables[r][cur];
      ctx.font = '700 13px ' + FONT;
      ctx.fillStyle = 'rgba(168,162,200,0.95)';
      ctx.fillText(CUSTOMIZE_LABELS[r], x, y - 16);

      ctx.save();
      ctx.translate(x, y + 12);
      ctx.scale(pop, pop);
      ctx.font = 'italic 800 30px ' + FONT;
      ctx.shadowColor = hexOf(opt.base || opt.light || 0xffffff);
      ctx.shadowBlur = 12 + flash * 22;
      ctx.fillStyle = flash > 0.05 ? '#ffffff' : '#f2f4ff';
      ctx.fillText(opt.name, 0, 0);
      ctx.restore();

      // Swatch dots for the whole category.
      const opts = tables[r];
      for (let s = 0; s < opts.length; s++) {
        const sx = x + 4 + s * 26;
        const sy = y + 44;
        ctx.beginPath();
        ctx.arc(sx, sy, s === cur ? 9 : 6.5, 0, TAU);
        ctx.fillStyle = hexOf(opts[s].base || opts[s].light || 0x888888);
        ctx.fill();
        if (s === cur) {
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  drawBossCard(idx, ct, cd) {
    const ctx = this.ctx;
    const card = BOSS_CARDS[idx];
    const accents = ['#ff9d4d', '#b56bff', '#4ff2ff'];
    const accent = accents[idx % accents.length];
    const a = clamp01(ct / 0.16) * clamp01((cd - ct) / 0.2);
    if (a <= 0.001) return;
    const slide = (1 - easeOut(clamp01(ct / 0.26))) * -34;

    ctx.save();
    ctx.translate(slide, 0);
    const grad = ctx.createLinearGradient(30, 0, 760, 0);
    grad.addColorStop(0, 'rgba(6,5,18,' + (0.74 * a).toFixed(3) + ')');
    grad.addColorStop(0.7, 'rgba(6,5,18,' + (0.44 * a).toFixed(3) + ')');
    grad.addColorStop(1, 'rgba(6,5,18,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(30, 150, 740, 330);

    ctx.globalAlpha = a;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = '800 15px ' + FONT;
    ctx.fillStyle = accent;
    spacedText(ctx, card.tag, 74, 216, 4, 'left');

    const pop = 1 + 0.08 * Math.exp(-ct * 10);
    ctx.save();
    ctx.translate(74, 286);
    ctx.scale(pop, pop);
    ctx.font = 'italic 900 68px ' + FONT;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(8,5,20,0.8)';
    ctx.lineWidth = 10;
    ctx.strokeText(card.name, 0, 0);
    ctx.shadowColor = accent;
    ctx.shadowBlur = 28;
    ctx.fillStyle = '#f7f8ff';
    ctx.fillText(card.name, 0, 0);
    ctx.restore();

    ctx.fillStyle = accent;
    const barW = 120 * easeOut(clamp01(ct / 0.35));
    ctx.fillRect(74, 334, barW, 3);

    ctx.font = '600 22px ' + FONT;
    ctx.fillStyle = '#d7dcf2';
    ctx.fillText(card.line, 74, 376);
    ctx.restore();
  }

  drawFinale(t, u) {
    void u;
    const ctx = this.ctx;
    if (t < T.title - 0.06) return;
    const age = t - T.title;

    // The arena recedes behind the logo: a faint blue haze band.
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = clamp01(age / 0.5) * 0.5;
    const glow = glowSprite('#5a3cff');
    ctx.drawImage(glow, DW * 0.5 - 520, 250 - 260, 1040, 520);
    ctx.restore();

    // Crossed swords mark.
    const markK = easeOutBack(clamp01((age + 0.04) / 0.5));
    const markA = clamp01((age + 0.06) / 0.22);
    drawSwordsMark(ctx, DW * 0.5, 222, 0.52 * markK, markA);

    // Title: SWORD in white, CLASH in orange.
    const titleAge = age - 0.1;
    if (titleAge > 0) {
      const k = easeOut(clamp01(titleAge / 0.42));
      const a = clamp01(titleAge / 0.2);
      const spacing = mix(22, 3, k);
      const y = 408;
      ctx.save();
      ctx.globalAlpha = a;
      ctx.textBaseline = 'middle';
      ctx.font = 'italic 900 104px ' + FONT;
      // measure both halves so the lockup centres as one line
      const s1 = 'SWORD';
      const s2 = ' CLASH';
      ctx.font = 'italic 900 104px ' + FONT;
      const w1 = this.wordWidth(s1, spacing);
      const w2 = this.wordWidth(s2, spacing);
      const x0 = DW * 0.5 - (w1 + w2) / 2;
      const lift = (1 - k) * 16;
      ctx.shadowColor = '#4ff2ff';
      ctx.shadowBlur = 26;
      ctx.fillStyle = '#f6f8ff';
      this.wordAt(s1, x0, y + lift, spacing);
      ctx.shadowColor = '#ff9d3d';
      ctx.shadowBlur = 34;
      ctx.fillStyle = '#ff9d3d';
      this.wordAt(s2, x0 + w1, y + lift, spacing);
      ctx.shadowBlur = 0;

      // Light streak under the title.
      const streak = clamp01(titleAge / 0.5);
      const sw = 430 * easeOut(streak);
      const g = ctx.createLinearGradient(DW * 0.5 - sw, 0, DW * 0.5 + sw, 0);
      g.addColorStop(0, 'rgba(255,157,61,0)');
      g.addColorStop(0.5, 'rgba(255,225,170,' + (0.9 * a).toFixed(3) + ')');
      g.addColorStop(1, 'rgba(255,157,61,0)');
      ctx.fillStyle = g;
      ctx.fillRect(DW * 0.5 - sw, 470, sw * 2, 3);
      ctx.restore();
    }

    // Tagline.
    if (t >= T.tagline && t <= T.cta + 0.6) {
      const ta = t - T.tagline;
      const a = clamp01(ta / 0.4) * clamp01((T.cta + 0.6 - t) / 0.4);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.textBaseline = 'middle';
      ctx.font = '700 21px ' + FONT;
      ctx.fillStyle = '#dbe6ff';
      ctx.shadowColor = '#6a8cff';
      ctx.shadowBlur = 16;
      spacedText(ctx, FINALE.tagline, DW * 0.5, 512, 6, 'center');
      ctx.restore();
    }

    // Call to action.
    if (t >= T.cta) {
      const ca = t - T.cta;
      const k = easeOutBack(clamp01(ca / 0.4));
      const a = clamp01(ca / 0.2);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.translate(DW * 0.5, 578);
      ctx.scale(0.82 + 0.18 * k, 0.82 + 0.18 * k);
      ctx.font = '900 26px ' + FONT;
      const label = FINALE.cta;
      const tw = this.wordWidth(label, 5);
      const bw = tw + 84;
      const grad = ctx.createLinearGradient(0, -28, 0, 28);
      grad.addColorStop(0, '#ffc46b');
      grad.addColorStop(1, '#ff8a2a');
      ctx.fillStyle = grad;
      ctx.shadowColor = 'rgba(255,150,50,0.65)';
      ctx.shadowBlur = 28;
      roundRectPath(ctx, -bw / 2, -29, bw, 58, 29);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#201203';
      ctx.textBaseline = 'middle';
      this.wordAt(label, -tw / 2, 0, 5);
      ctx.restore();

      // Feature line.
      ctx.save();
      ctx.globalAlpha = a * 0.92;
      ctx.font = '700 17px ' + FONT;
      ctx.fillStyle = '#c7d2ee';
      ctx.textBaseline = 'middle';
      spacedText(ctx, FINALE.features, DW * 0.5, 634, 2, 'center');
      ctx.restore();
    }
  }

  wordWidth(text, spacing) {
    const ctx = this.ctx;
    let total = 0;
    for (let i = 0; i < text.length; i++) total += ctx.measureText(text.charAt(i)).width + spacing;
    return total - spacing;
  }

  wordAt(text, x, y, spacing) {
    const ctx = this.ctx;
    const prevAlign = ctx.textAlign;
    ctx.textAlign = 'left';
    let cx = x;
    for (let i = 0; i < text.length; i++) {
      const ch = text.charAt(i);
      ctx.fillText(ch, cx, y);
      cx += ctx.measureText(ch).width + spacing;
    }
    ctx.textAlign = prevAlign;
  }
}
