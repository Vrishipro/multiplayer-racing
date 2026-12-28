// Generated art for Blade Quadrants: painted moonlit backdrops, glowing
// effect textures, the palette tables used by the 3D knights, and the pixel
// sprite helpers kept from the 2D prototype.

export const FIGHTER_W = 32;
export const FIGHTER_H = 48;
export const SWORD_W = 38;
export const SWORD_H = 10;

export const ARMORS = [
  { name: 'Crimson', base: 0xc9343f, light: 0xf25d62, dark: 0x7c1a2b },
  { name: 'Azure', base: 0x2f6fe0, light: 0x69a8ff, dark: 0x1a3f94 },
  { name: 'Emerald', base: 0x1f9a6b, light: 0x4edca0, dark: 0x0e5a42 },
  { name: 'Obsidian', base: 0x45415f, light: 0x7b769f, dark: 0x252136 },
  { name: 'Ivory', base: 0xcfc8b8, light: 0xfff8ea, dark: 0x8f8672 },
  { name: 'Amethyst', base: 0x7b3fd1, light: 0xb56bff, dark: 0x45208a },
  { name: 'Solar', base: 0xdd9c1c, light: 0xffd35a, dark: 0x8f5c10 },
  { name: 'Rose', base: 0xd44b7f, light: 0xff86b4, dark: 0x85234f }
];

export const TRIMS = [
  { name: 'Steel', base: 0xb9c2d0, light: 0xf0f5fc, dark: 0x697488 },
  { name: 'Gold', base: 0xe6b33a, light: 0xffe38c, dark: 0x8f6412 },
  { name: 'Bronze', base: 0xb46a3c, light: 0xe99f69, dark: 0x6d371b },
  { name: 'Dusk', base: 0x5a5478, light: 0x8f88b3, dark: 0x2d2945 },
  { name: 'Jade', base: 0x35b58c, light: 0x7ae6c1, dark: 0x17664e }
];

export const CAPES = [
  { name: 'Midnight', base: 0x1b1638, light: 0x382f68, dark: 0x0c091d },
  { name: 'Royal', base: 0x43209a, light: 0x7449d8, dark: 0x220f57 },
  { name: 'Blood', base: 0x7c1322, light: 0xba2438, dark: 0x400811 },
  { name: 'Forest', base: 0x164a32, light: 0x277d57, dark: 0x0a281b },
  { name: 'Sand', base: 0x9a7b46, light: 0xcfae72, dark: 0x5c4726 },
  { name: 'Frost', base: 0xb9c5db, light: 0xf2f7ff, dark: 0x6d7b96 }
];

export const GLOWS = [
  { name: 'Cyan', base: 0x4ff2ff, light: 0xd0fcff },
  { name: 'Ember', base: 0xff7a2f, light: 0xffc98a },
  { name: 'Venom', base: 0x7dff5a, light: 0xdcffd0 },
  { name: 'Violet', base: 0xc05cff, light: 0xefc4ff },
  { name: 'Gold', base: 0xffd44d, light: 0xfff4b8 },
  { name: 'Rose', base: 0xff5fa8, light: 0xffc4de }
];

export const BLADES = [
  { name: 'Steel', base: 0xd7e1ef, light: 0xffffff, dark: 0x7f8ea6 },
  { name: 'Obsidian', base: 0x4c4866, light: 0x928bb5, dark: 0x242136 },
  { name: 'Ember', base: 0xff7a2f, light: 0xffd491, dark: 0x9c3115 },
  { name: 'Frost', base: 0x59d8ff, light: 0xd8f8ff, dark: 0x1f79b5 },
  { name: 'Venom', base: 0x7dff5a, light: 0xe2ffd2, dark: 0x2c7d22 },
  { name: 'Royal', base: 0xb15cff, light: 0xe9c9ff, dark: 0x5c2796 }
];

export const DEFAULT_LOADOUT = { armor: 1, trim: 0, cape: 1, glow: 0, blade: 0 };

export function cloneLoadout(loadout) {
  return normalizeLoadout(loadout);
}

export function normalizeLoadout(loadout) {
  const src = loadout || {};
  const pick = (value, length, fallback) => {
    const n = Number.isInteger(value) ? value : fallback;
    return ((n % length) + length) % length;
  };
  return {
    armor: pick(src.armor, ARMORS.length, DEFAULT_LOADOUT.armor),
    trim: pick(src.trim, TRIMS.length, DEFAULT_LOADOUT.trim),
    cape: pick(src.cape, CAPES.length, DEFAULT_LOADOUT.cape),
    glow: pick(src.glow, GLOWS.length, DEFAULT_LOADOUT.glow),
    blade: pick(src.blade, BLADES.length, DEFAULT_LOADOUT.blade)
  };
}

export function loadoutKey(loadout, kind) {
  const l = normalizeLoadout(loadout);
  return `${kind}-${l.armor}${l.trim}${l.cape}${l.glow}${l.blade}`;
}

export function fighterGlow(loadout) {
  return GLOWS[normalizeLoadout(loadout).glow].base;
}

export function fighterArmor(loadout) {
  return ARMORS[normalizeLoadout(loadout).armor];
}

// --- canvas helpers ---------------------------------------------------------

function css(color) {
  return '#' + color.toString(16).padStart(6, '0');
}

function r(c, x, y, w, h, color) {
  c.fillStyle = color;
  c.fillRect(x, y, w, h);
}

// A filled rectangle with a one-pixel outline: the building block of every
// sprite, which keeps silhouettes readable at any zoom.
function ro(c, x, y, w, h, fill, outline = '#07050d') {
  r(c, x - 1, y - 1, w + 2, h + 2, outline);
  r(c, x, y, w, h, fill);
}

function makeCanvas(w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas;
}

// --- pixel-art fighter ------------------------------------------------------

export function drawFighter(c, rawLoadout) {
  const l = normalizeLoadout(rawLoadout);
  const A = ARMORS[l.armor];
  const T = TRIMS[l.trim];
  const C = CAPES[l.cape];
  const G = GLOWS[l.glow];
  const o = '#07050d';

  const aBase = css(A.base);
  const aLight = css(A.light);
  const aDark = css(A.dark);
  const tBase = css(T.base);
  const tLight = css(T.light);
  const tDark = css(T.dark);
  const cBase = css(C.base);
  const cLight = css(C.light);
  const cDark = css(C.dark);
  const gBase = css(G.base);
  const gLight = css(G.light);
  const boot = '#191527';

  // Cape trailing behind to the left, with a ragged hem.
  for (let y = 15; y <= 43; y++) {
    const t = (y - 15) / 28;
    let left = Math.round(12 - t * 10);
    if (y % 7 === 0 || y % 7 === 1) left += 1;
    r(c, left - 1, y, 16 - left + 2, 1, o);
  }
  for (let y = 15; y <= 43; y++) {
    const t = (y - 15) / 28;
    let left = Math.round(12 - t * 10);
    if (y % 7 === 0 || y % 7 === 1) left += 1;
    const col = y > 39 ? cDark : y < 18 ? cLight : cBase;
    r(c, left, y, 16 - left, 1, col);
    if (y > 20 && y < 40 && y % 4 === 0) r(c, left + 2, y, 1, 2, cDark);
  }
  ro(c, 3, 43, 4, 2, cDark);
  ro(c, 10, 44, 3, 1, cDark);
  ro(c, 14, 43, 3, 2, cDark);

  // Back leg (darker, behind).
  ro(c, 10, 31, 6, 6, aDark);
  ro(c, 10, 36, 6, 3, tDark);
  ro(c, 10, 39, 6, 5, aDark);
  ro(c, 9, 43, 8, 4, boot);
  r(c, 10, 44, 6, 1, aDark);

  // Front leg (forward, leading).
  ro(c, 18, 31, 7, 7, aBase);
  r(c, 19, 32, 2, 4, aLight);
  ro(c, 19, 37, 7, 3, tBase);
  r(c, 20, 38, 4, 1, tLight);
  ro(c, 19, 40, 6, 5, aBase);
  r(c, 20, 41, 2, 3, aLight);
  ro(c, 18, 44, 9, 4, boot);
  r(c, 19, 45, 7, 1, aBase);
  r(c, 25, 45, 2, 1, tLight);

  // Torso.
  ro(c, 10, 17, 15, 15, aBase);
  r(c, 10, 18, 3, 13, aDark);
  r(c, 12, 19, 3, 6, aLight);
  r(c, 20, 19, 2, 4, aLight);
  r(c, 16, 20, 1, 7, aDark);
  r(c, 12, 17, 11, 2, tBase);
  r(c, 13, 17, 3, 1, tLight);

  // Belt, glowing buckle and tabard.
  r(c, 11, 27, 13, 3, tDark);
  r(c, 11, 27, 13, 1, tBase);
  ro(c, 17, 27, 3, 3, gBase);
  r(c, 18, 28, 1, 1, gLight);
  ro(c, 14, 31, 5, 6, cBase);
  r(c, 15, 31, 1, 6, cLight);
  r(c, 14, 36, 5, 1, cDark);

  // Pauldrons.
  ro(c, 5, 15, 8, 6, aDark);
  r(c, 6, 15, 5, 1, aBase);
  r(c, 7, 18, 2, 1, tDark);
  ro(c, 20, 14, 9, 7, aBase);
  r(c, 21, 15, 6, 2, aLight);
  r(c, 22, 18, 6, 2, tBase);
  r(c, 22, 19, 2, 1, tLight);
  r(c, 27, 14, 1, 1, tLight);

  // Neck guard.
  ro(c, 12, 13, 9, 4, tDark);
  r(c, 13, 14, 6, 1, tBase);

  // Plume sweeping back from the helmet crest.
  ro(c, 12, 1, 6, 2, cLight);
  ro(c, 8, 2, 6, 2, cBase);
  ro(c, 5, 3, 5, 2, cBase);
  ro(c, 3, 4, 4, 2, cLight);
  ro(c, 2, 5, 3, 2, cDark);
  ro(c, 1, 6, 3, 1, cDark);

  // Helmet dome.
  ro(c, 9, 4, 15, 12, aBase);
  r(c, 10, 5, 4, 3, aLight);
  r(c, 19, 5, 3, 2, aLight);
  r(c, 22, 6, 2, 6, aDark);
  r(c, 11, 4, 11, 1, tBase);
  r(c, 14, 4, 4, 1, tLight);
  r(c, 12, 5, 2, 2, tBase);
  r(c, 12, 5, 1, 1, gBase);

  // Visor and glowing eye slit.
  r(c, 11, 9, 13, 5, o);
  r(c, 12, 9, 11, 1, aDark);
  r(c, 14, 10, 9, 2, gBase);
  r(c, 19, 10, 3, 1, gLight);
  r(c, 16, 9, 1, 5, o);
  r(c, 20, 9, 1, 5, o);
  r(c, 12, 13, 11, 2, aDark);
  r(c, 21, 12, 3, 3, tDark);
  r(c, 22, 12, 1, 2, tBase);
}

// --- pixel-art blade --------------------------------------------------------

export function drawSword(c, rawLoadout) {
  const l = normalizeLoadout(rawLoadout);
  const T = TRIMS[l.trim];
  const B = BLADES[l.blade];
  const G = GLOWS[l.glow];
  const o = '#07050d';
  const tBase = css(T.base);
  const tLight = css(T.light);
  const tDark = css(T.dark);
  const bBase = css(B.base);
  const bLight = css(B.light);
  const bDark = css(B.dark);

  // Grip and pommel.
  r(c, 3, 3, 7, 4, o);
  r(c, 4, 4, 5, 2, '#2a1e2e');
  r(c, 5, 4, 1, 2, tDark);
  r(c, 7, 4, 1, 2, tDark);
  r(c, 1, 3, 3, 4, o);
  r(c, 2, 4, 1, 2, tLight);

  // Crossguard.
  r(c, 9, 1, 4, 8, o);
  r(c, 10, 2, 2, 6, tBase);
  r(c, 10, 2, 2, 1, tLight);
  r(c, 10, 7, 2, 1, tDark);

  // Blade: dark casing, bright upper edge, deep lower edge, energy fuller.
  r(c, 11, 1, 22, 7, o);
  r(c, 33, 2, 3, 5, o);
  r(c, 36, 4, 2, 2, o);
  r(c, 12, 2, 21, 5, bBase);
  r(c, 12, 2, 21, 1, bLight);
  r(c, 12, 6, 21, 1, bDark);
  r(c, 13, 4, 19, 1, css(G.base));
  r(c, 15, 4, 5, 1, css(G.light));
  r(c, 33, 3, 2, 2, bLight);
  r(c, 35, 4, 1, 1, bLight);
}

// --- textures for Phaser ----------------------------------------------------

export function ensureFighterTexture(scene, loadout) {
  const key = loadoutKey(loadout, 'fighter');
  if (scene.textures.exists(key)) return key;
  const canvas = makeCanvas(FIGHTER_W, FIGHTER_H);
  drawFighter(canvas.getContext('2d'), loadout);
  scene.textures.addCanvas(key, canvas);
  return key;
}

export function ensureSwordTexture(scene, loadout) {
  const key = loadoutKey(loadout, 'sword');
  if (scene.textures.exists(key)) return key;
  const canvas = makeCanvas(SWORD_W, SWORD_H);
  drawSword(canvas.getContext('2d'), loadout);
  scene.textures.addCanvas(key, canvas);
  return key;
}

// --- customization preview (DOM canvas) -------------------------------------

export function drawFighterPreview(canvas, rawLoadout) {
  const l = normalizeLoadout(rawLoadout);
  const W = 480;
  const H = 600;
  if (canvas.width !== W) canvas.width = W;
  if (canvas.height !== H) canvas.height = H;
  const c = canvas.getContext('2d');
  if (!c) return;
  c.imageSmoothingEnabled = false;

  // Backdrop: deep indigo spotlight with the fighter's own colours.
  const bg = c.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#120a2e');
  bg.addColorStop(0.6, '#221044');
  bg.addColorStop(1, '#0a0618');
  c.fillStyle = bg;
  c.fillRect(0, 0, W, H);

  const glow = GLOWS[l.glow];
  const halo = c.createRadialGradient(240, 280, 20, 240, 280, 250);
  halo.addColorStop(0, css(glow.base) + '55');
  halo.addColorStop(0.5, css(ARMORS[l.armor].base) + '2e');
  halo.addColorStop(1, 'rgba(0,0,0,0)');
  c.fillStyle = halo;
  c.fillRect(0, 0, W, H);

  // Rune rings and dais.
  c.strokeStyle = css(glow.base) + '40';
  c.lineWidth = 2;
  for (const radius of [150, 110]) {
    c.beginPath();
    c.ellipse(240, 450, radius, radius * 0.28, 0, 0, Math.PI * 2);
    c.stroke();
  }
  c.fillStyle = '#0d0820';
  c.beginPath();
  c.ellipse(240, 452, 138, 32, 0, 0, Math.PI * 2);
  c.fill();
  c.strokeStyle = css(glow.base) + '88';
  c.lineWidth = 3;
  c.beginPath();
  c.ellipse(240, 448, 126, 26, 0, 0, Math.PI * 2);
  c.stroke();

  // Fighter, eight times life size so every pixel reads clearly.
  const fCanvas = makeCanvas(FIGHTER_W, FIGHTER_H);
  drawFighter(fCanvas.getContext('2d'), l);
  const scale = 7;
  const fx = 240 - (FIGHTER_W * scale) / 2;
  const fy = 452 - 44 * scale;
  c.drawImage(fCanvas, fx, fy, FIGHTER_W * scale, FIGHTER_H * scale);

  // Sword in the high-forward guard.
  const sCanvas = makeCanvas(SWORD_W, SWORD_H);
  drawSword(sCanvas.getContext('2d'), l);
  const baseX = fx + 16 * scale;
  const baseY = fy + 24 * scale;
  const hx = baseX + 4 * scale;
  const hy = baseY - 14 * scale;
  c.save();
  c.translate(hx, hy);
  c.rotate(-0.75);
  c.drawImage(sCanvas, -7 * scale, -5 * scale, SWORD_W * scale, SWORD_H * scale);
  c.restore();

  // Hilt glow.
  const hg = c.createRadialGradient(hx, hy, 0, hx, hy, 36);
  hg.addColorStop(0, css(glow.light) + 'cc');
  hg.addColorStop(0.4, css(glow.base) + '55');
  hg.addColorStop(1, 'rgba(0,0,0,0)');
  c.fillStyle = hg;
  c.fillRect(hx - 40, hy - 40, 80, 80);

  // Corner label chips.
  c.font = '700 18px "Trebuchet MS", system-ui, sans-serif';
  c.fillStyle = 'rgba(255,255,255,0.72)';
  c.textAlign = 'left';
  c.fillText(ARMORS[l.armor].name + ' armor', 18, 30);
  c.textAlign = 'right';
  c.fillText(BLADES[l.blade].name + ' blade', W - 18, 30);
}

// --- painted sky, moon and colosseum ---------------------------------------

function seededRandom(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function paintSky(scene) {
  const W = 1024;
  const H = 768;
  const canvas = makeCanvas(W, H);
  const c = canvas.getContext('2d');
  const rnd = seededRandom(20260420);

  const sky = c.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, '#05020e');
  sky.addColorStop(0.38, '#130829');
  sky.addColorStop(0.68, '#3a1050');
  sky.addColorStop(0.86, '#2a0c42');
  sky.addColorStop(1, '#0b0620');
  c.fillStyle = sky;
  c.fillRect(0, 0, W, H);

  // Stars.
  for (let i = 0; i < 180; i++) {
    const x = rnd() * W;
    const y = rnd() * 430;
    const size = rnd() < 0.86 ? 1 : 2;
    c.fillStyle = `rgba(255,255,255,${0.25 + rnd() * 0.6})`;
    c.fillRect(Math.floor(x), Math.floor(y), size, size);
  }

  // Moon: layered halo, glowing disc and soft craters.
  const mx = 512;
  const my = 188;
  for (const [radius, alpha] of [
    [310, 0.1],
    [230, 0.16],
    [170, 0.25]
  ]) {
    const halo = c.createRadialGradient(mx, my, 60, mx, my, radius);
    halo.addColorStop(0, `rgba(190,120,255,${alpha * 1.6})`);
    halo.addColorStop(1, 'rgba(120,60,255,0)');
    c.fillStyle = halo;
    c.beginPath();
    c.arc(mx, my, radius, 0, Math.PI * 2);
    c.fill();
  }
  const disc = c.createRadialGradient(mx - 30, my - 32, 10, mx, my, 112);
  disc.addColorStop(0, '#fff8e6');
  disc.addColorStop(0.55, '#ffd7e6');
  disc.addColorStop(0.85, '#ff9dc4');
  disc.addColorStop(1, '#e46bd8');
  c.fillStyle = disc;
  c.beginPath();
  c.arc(mx, my, 108, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = 'rgba(140,80,200,0.18)';
  for (const [cx, cy, cr] of [
    [-36, -24, 22],
    [28, 16, 30],
    [-12, 44, 15],
    [46, -38, 14],
    [-56, 26, 12]
  ]) {
    c.beginPath();
    c.arc(mx + cx, my + cy, cr, 0, Math.PI * 2);
    c.fill();
  }
  c.strokeStyle = 'rgba(255,220,255,0.35)';
  c.lineWidth = 2;
  c.beginPath();
  c.arc(mx, my, 128, 0, Math.PI * 2);
  c.stroke();

  // Distant winged silhouette crossing the moon.
  c.fillStyle = 'rgba(8,4,20,0.82)';
  c.beginPath();
  c.moveTo(430, 150);
  c.quadraticCurveTo(455, 128, 470, 150);
  c.quadraticCurveTo(490, 138, 520, 132);
  c.quadraticCurveTo(500, 146, 492, 154);
  c.quadraticCurveTo(478, 160, 470, 154);
  c.quadraticCurveTo(455, 165, 430, 150);
  c.fill();

  // Cloud bands.
  for (let i = 0; i < 7; i++) {
    const x = rnd() * W;
    const y = 300 + rnd() * 150;
    const w = 180 + rnd() * 260;
    const h = 18 + rnd() * 26;
    const cloud = c.createRadialGradient(x, y, 4, x, y, w / 2);
    cloud.addColorStop(0, 'rgba(120,70,190,0.22)');
    cloud.addColorStop(1, 'rgba(60,30,120,0)');
    c.fillStyle = cloud;
    c.beginPath();
    c.ellipse(x, y, w / 2, h, 0, 0, Math.PI * 2);
    c.fill();
  }

  // Distant floating spires.
  c.fillStyle = '#160b34';
  for (const [bx, bw, bh] of [
    [70, 110, 160],
    [200, 70, 90],
    [760, 90, 120],
    [880, 130, 180]
  ]) {
    c.beginPath();
    c.moveTo(bx, 600);
    c.lineTo(bx + bw * 0.2, 600 - bh * 0.55);
    c.lineTo(bx + bw * 0.5, 600 - bh);
    c.lineTo(bx + bw * 0.8, 600 - bh * 0.45);
    c.lineTo(bx + bw, 600);
    c.closePath();
    c.fill();
  }

  // Colosseum side walls with glowing arch rims.
  const drawWall = (side) => {
    const wallW = 252;
    const x0 = side === 'left' ? 0 : W - wallW;
    c.fillStyle = '#0b0720';
    for (let tier = 0; tier < 3; tier++) {
      const top = 386 + tier * 112;
      c.fillRect(x0, top, wallW, 112);
      c.fillStyle = '#1c1040';
      c.fillRect(x0, top, wallW, 8);
      c.fillStyle = '#3b1d7c';
      c.fillRect(x0, top, wallW, 2);
      const archCount = 3;
      for (let i = 0; i < archCount; i++) {
        const ax = x0 + 18 + i * 78;
        c.fillStyle = '#05030f';
        c.beginPath();
        c.moveTo(ax, top + 112);
        c.lineTo(ax, top + 50);
        c.arc(ax + 26, top + 50, 26, Math.PI, 0);
        c.lineTo(ax + 52, top + 112);
        c.closePath();
        c.fill();
        c.strokeStyle = 'rgba(132,74,255,0.45)';
        c.lineWidth = 2;
        c.beginPath();
        c.arc(ax + 26, top + 50, 26, Math.PI, 0);
        c.stroke();
      }
      c.fillStyle = '#0b0720';
    }
    // Pillar edges framing the arena.
    const px = side === 'left' ? wallW - 14 : W - wallW;
    c.fillStyle = '#0e0828';
    c.fillRect(px, 340, 14, 428);
    c.fillStyle = '#4a2694';
    c.fillRect(px + (side === 'left' ? 10 : 0), 340, 4, 428);
    c.fillStyle = '#2a155c';
    c.fillRect(px - 8, 322, 30, 22);
    c.fillStyle = '#5d32b4';
    c.fillRect(px - 8, 322, 30, 4);
  };
  drawWall('left');
  drawWall('right');

  // Banners hanging between arches.
  for (const bx of [96, 928]) {
    c.fillStyle = '#7a1535';
    c.beginPath();
    c.moveTo(bx - 20, 404);
    c.lineTo(bx + 20, 404);
    c.lineTo(bx + 20, 500);
    c.lineTo(bx, 482);
    c.lineTo(bx - 20, 500);
    c.closePath();
    c.fill();
    c.fillStyle = '#ffd166';
    c.beginPath();
    c.moveTo(bx, 424);
    c.lineTo(bx + 10, 444);
    c.lineTo(bx, 464);
    c.lineTo(bx - 10, 444);
    c.closePath();
    c.fill();
  }

  // Braziers with warm halos.
  for (const [bx, by] of [
    [238, 404],
    [786, 404]
  ]) {
    const fire = c.createRadialGradient(bx, by, 2, bx, by, 78);
    fire.addColorStop(0, 'rgba(255,220,140,0.95)');
    fire.addColorStop(0.25, 'rgba(255,140,60,0.6)');
    fire.addColorStop(1, 'rgba(255,80,40,0)');
    c.fillStyle = fire;
    c.beginPath();
    c.arc(bx, by, 78, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = '#1a0d33';
    c.fillRect(bx - 14, by + 4, 28, 10);
    c.fillStyle = '#ffca6a';
    c.beginPath();
    c.moveTo(bx - 10, by + 6);
    c.quadraticCurveTo(bx - 4, by - 22, bx, by - 8);
    c.quadraticCurveTo(bx + 6, by - 28, bx + 10, by + 6);
    c.closePath();
    c.fill();
  }

  // Haze gathering near the horizon.
  const haze = c.createLinearGradient(0, 500, 0, H);
  haze.addColorStop(0, 'rgba(20,8,44,0)');
  haze.addColorStop(1, 'rgba(7,4,16,0.95)');
  c.fillStyle = haze;
  c.fillRect(0, 500, W, H - 500);

  // Gloom grade: sink the painted sky into a darker, colder night.
  c.fillStyle = 'rgba(3, 4, 12, 0.36)';
  c.fillRect(0, 0, W, H);
  scene.textures.addCanvas('bg-sky', canvas);
}

function paintSky3D(scene) {
  const W = 1024;
  const H = 768;
  const canvas = makeCanvas(W, H);
  const c = canvas.getContext('2d');
  const rnd = seededRandom(9917);

  const sky = c.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, '#04020c');
  sky.addColorStop(0.35, '#100727');
  sky.addColorStop(0.62, '#2c0f4d');
  sky.addColorStop(0.82, '#431457');
  sky.addColorStop(1, '#120828');
  c.fillStyle = sky;
  c.fillRect(0, 0, W, H);

  // Coloured nebula clouds.
  for (const [nx, ny, nr, color] of [
    [250, 330, 320, 'rgba(120,60,230,0.22)'],
    [800, 280, 300, 'rgba(255,70,150,0.16)'],
    [520, 520, 380, 'rgba(60,180,255,0.10)']
  ]) {
    const neb = c.createRadialGradient(nx, ny, 10, nx, ny, nr);
    neb.addColorStop(0, color);
    neb.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = neb;
    c.fillRect(0, 0, W, H);
  }

  // Stars.
  for (let i = 0; i < 280; i++) {
    const x = rnd() * W;
    const y = rnd() * H * 0.78;
    const size = rnd() < 0.88 ? 1 : 2;
    c.fillStyle = `rgba(255,255,255,${0.2 + rnd() * 0.7})`;
    c.fillRect(Math.floor(x), Math.floor(y), size, size);
  }

  // The moon, with a huge soft halo.
  const mx = 512;
  const my = 205;
  for (const [radius, alpha] of [
    [360, 0.08],
    [260, 0.14],
    [190, 0.24]
  ]) {
    const halo = c.createRadialGradient(mx, my, 70, mx, my, radius);
    halo.addColorStop(0, `rgba(200,130,255,${alpha * 1.6})`);
    halo.addColorStop(1, 'rgba(110,60,255,0)');
    c.fillStyle = halo;
    c.beginPath();
    c.arc(mx, my, radius, 0, Math.PI * 2);
    c.fill();
  }
  const disc = c.createRadialGradient(mx - 34, my - 36, 10, mx, my, 126);
  disc.addColorStop(0, '#fff9ea');
  disc.addColorStop(0.5, '#ffd9e8');
  disc.addColorStop(0.84, '#ff9ac6');
  disc.addColorStop(1, '#dd69dc');
  c.fillStyle = disc;
  c.beginPath();
  c.arc(mx, my, 122, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = 'rgba(135,75,200,0.18)';
  for (const [dx, dy, r] of [
    [-40, -26, 24],
    [30, 22, 34],
    [-12, 48, 17],
    [52, -44, 16],
    [-64, 30, 14],
    [12, -58, 10]
  ]) {
    c.beginPath();
    c.arc(mx + dx, my + dy, r, 0, Math.PI * 2);
    c.fill();
  }
  c.strokeStyle = 'rgba(255,220,255,0.32)';
  c.lineWidth = 2;
  c.beginPath();
  c.arc(mx, my, 146, 0, Math.PI * 2);
  c.stroke();

  // Cloud wisps drifting past the moon.
  for (let i = 0; i < 9; i++) {
    const x = rnd() * W;
    const y = 250 + rnd() * 240;
    const w = 220 + rnd() * 300;
    const h = 16 + rnd() * 26;
    const cloud = c.createRadialGradient(x, y, 4, x, y, w / 2);
    cloud.addColorStop(0, 'rgba(130,75,200,0.22)');
    cloud.addColorStop(1, 'rgba(60,30,120,0)');
    c.fillStyle = cloud;
    c.beginPath();
    c.ellipse(x, y, w / 2, h, 0, 0, Math.PI * 2);
    c.fill();
  }

  // Distant floating islands, tiny at the edge of the arena.
  c.fillStyle = 'rgba(16,8,40,0.92)';
  for (const [bx, by, bw, bh] of [
    [110, 520, 120, 46],
    [860, 470, 150, 54],
    [700, 580, 90, 32]
  ]) {
    c.beginPath();
    c.moveTo(bx - bw / 2, by);
    c.lineTo(bx + bw / 2, by);
    c.lineTo(bx + bw * 0.28, by + bh);
    c.lineTo(bx - bw * 0.2, by + bh * 0.82);
    c.closePath();
    c.fill();
    c.fillStyle = 'rgba(110,70,220,0.5)';
    c.fillRect(bx - bw / 2, by - 2, bw, 3);
    c.fillStyle = 'rgba(16,8,40,0.92)';
  }

  const haze = c.createLinearGradient(0, 520, 0, H);
  haze.addColorStop(0, 'rgba(18,8,40,0)');
  haze.addColorStop(1, 'rgba(7,4,18,0.92)');
  c.fillStyle = haze;
  c.fillRect(0, 520, W, H - 520);

  scene.textures.addCanvas('bg-sky3d', canvas);
}

function paintCyberSky(scene) {
  const W = 1024;
  const H = 768;
  const canvas = makeCanvas(W, H);
  const c = canvas.getContext('2d');
  const rnd = seededRandom(20771);

  const sky = c.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, '#03040f');
  sky.addColorStop(0.32, '#0a0c28');
  sky.addColorStop(0.56, '#1d1042');
  sky.addColorStop(0.74, '#3a1556');
  sky.addColorStop(0.88, '#0f2c52');
  sky.addColorStop(1, '#05060f');
  c.fillStyle = sky;
  c.fillRect(0, 0, W, H);

  // Neon nebula haze.
  for (const [nx, ny, nr, color] of [
    [220, 300, 360, 'rgba(255,60,210,0.2)'],
    [800, 260, 340, 'rgba(60,220,255,0.16)'],
    [520, 430, 420, 'rgba(130,80,255,0.16)']
  ]) {
    const neb = c.createRadialGradient(nx, ny, 10, nx, ny, nr);
    neb.addColorStop(0, color);
    neb.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = neb;
    c.fillRect(0, 0, W, H);
  }

  for (let i = 0; i < 220; i++) {
    const x = rnd() * W;
    const y = rnd() * H * 0.55;
    const size = rnd() < 0.88 ? 1 : 2;
    c.fillStyle = `rgba(220,235,255,${0.2 + rnd() * 0.65})`;
    c.fillRect(Math.floor(x), Math.floor(y), size, size);
  }

  // Giant holographic halo ring in the sky.
  const hx = 512;
  const hy = 248;
  const halo = c.createRadialGradient(hx, hy, 30, hx, hy, 300);
  halo.addColorStop(0, 'rgba(255,90,220,0.28)');
  halo.addColorStop(0.45, 'rgba(110,80,255,0.16)');
  halo.addColorStop(1, 'rgba(40,40,120,0)');
  c.fillStyle = halo;
  c.fillRect(0, 0, W, H);
  c.lineCap = 'butt';
  const ringCols = ['#4ff2ff', '#ff4fd8', '#ffd166', '#8a5cff'];
  for (let r = 0; r < 4; r++) {
    const radius = 110 + r * 30;
    c.strokeStyle = ringCols[r];
    c.globalAlpha = 0.75 - r * 0.1;
    c.lineWidth = r === 0 ? 10 : 5;
    const segments = 7 + r * 2;
    for (let s = 0; s < segments; s++) {
      const a0 = (s / segments) * Math.PI * 2 + r * 0.4;
      const a1 = a0 + (Math.PI * 2) / segments * (0.62 + rnd() * 0.2);
      c.beginPath();
      c.arc(hx, hy, radius, a0, a1);
      c.stroke();
    }
  }
  c.globalAlpha = 1;
  const core = c.createRadialGradient(hx, hy, 2, hx, hy, 82);
  core.addColorStop(0, 'rgba(255,245,255,0.95)');
  core.addColorStop(0.35, 'rgba(255,110,230,0.55)');
  core.addColorStop(1, 'rgba(120,60,255,0)');
  c.fillStyle = core;
  c.beginPath();
  c.arc(hx, hy, 82, 0, Math.PI * 2);
  c.fill();

  // Flying traffic light trails.
  for (let i = 0; i < 9; i++) {
    const x = rnd() * W;
    const y = 120 + rnd() * 280;
    const len = 50 + rnd() * 90;
    const col = i % 2 === 0 ? '255,79,216' : '79,242,255';
    const g = c.createLinearGradient(x - len, y, x + len, y - len * 0.12);
    g.addColorStop(0, `rgba(${col},0)`);
    g.addColorStop(0.7, `rgba(${col},0.8)`);
    g.addColorStop(1, 'rgba(255,255,255,0.95)');
    c.strokeStyle = g;
    c.lineWidth = 2.5;
    c.beginPath();
    c.moveTo(x - len, y);
    c.lineTo(x + len, y - len * 0.12);
    c.stroke();
  }

  // Megacity skyline across the horizon.
  const skyline = c.createLinearGradient(0, 470, 0, 680);
  skyline.addColorStop(0, 'rgba(20,12,54,0)');
  skyline.addColorStop(1, 'rgba(8,8,28,0.95)');
  c.fillStyle = skyline;
  c.fillRect(0, 470, W, 210);
  for (let layer = 0; layer < 2; layer++) {
    let x = -20;
    while (x < W + 40) {
      const bw = 34 + rnd() * (layer === 0 ? 46 : 26);
      const bh = (layer === 0 ? 70 : 120) + rnd() * (layer === 0 ? 90 : 150);
      const top = 640 - bh + (layer === 0 ? 40 : 0);
      c.fillStyle = layer === 0 ? '#141233' : '#0a0b22';
      c.fillRect(x, top, bw, bh + 140);
      // Antenna and neon roof light.
      if (rnd() < 0.45) {
        c.fillStyle = layer === 0 ? '#1a1940' : '#0f1130';
        c.fillRect(x + bw * 0.48, top - 18, 2, 18);
        c.fillStyle = rnd() < 0.5 ? '#ff4fd8' : '#4ff2ff';
        c.fillRect(x + bw * 0.48 - 1, top - 21, 4, 4);
      }
      // Window lights.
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

  const haze = c.createLinearGradient(0, 560, 0, H);
  haze.addColorStop(0, 'rgba(14,10,40,0)');
  haze.addColorStop(1, 'rgba(4,5,14,0.96)');
  c.fillStyle = haze;
  c.fillRect(0, 560, W, H - 560);

  // Gloom grade: the whole arena sky sits in a cold, dim night.
  c.fillStyle = 'rgba(3, 4, 12, 0.38)';
  c.fillRect(0, 0, W, H);

  scene.textures.addCanvas('bg-sky3d', canvas);
}

function paintVignette(scene) {
  const canvas = makeCanvas(256, 256);
  const c = canvas.getContext('2d');
  const g = c.createRadialGradient(128, 128, 66, 128, 128, 168);
  g.addColorStop(0, 'rgba(4,3,12,0)');
  g.addColorStop(0.55, 'rgba(4,3,12,0.3)');
  g.addColorStop(1, 'rgba(4,3,12,0.86)');
  c.fillStyle = g;
  c.fillRect(0, 0, 256, 256);
  scene.textures.addCanvas('fx-vignette', canvas);
}

function paintCoreTextures(scene) {
  paintSky(scene);
  paintCyberSky(scene);
  paintVignette(scene);

  // Soft round glow, tinted everywhere an aura or light is needed.
  {
    const canvas = makeCanvas(64, 64);
    const c = canvas.getContext('2d');
    const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.35, 'rgba(255,255,255,0.55)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, 64, 64);
    scene.textures.addCanvas('px-glow', canvas);
  }

  // Four-point spark for clashes, blade hits and ambient embers.
  {
    const canvas = makeCanvas(16, 16);
    const c = canvas.getContext('2d');
    const g = c.createRadialGradient(8, 8, 0, 8, 8, 8);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.3, 'rgba(255,255,255,0.75)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, 16, 16);
    c.fillStyle = 'rgba(255,255,255,0.95)';
    c.beginPath();
    c.moveTo(8, 0);
    c.lineTo(9.5, 6.5);
    c.lineTo(16, 8);
    c.lineTo(9.5, 9.5);
    c.lineTo(8, 16);
    c.lineTo(6.5, 9.5);
    c.lineTo(0, 8);
    c.lineTo(6.5, 6.5);
    c.closePath();
    c.fill();
    scene.textures.addCanvas('px-spark', canvas);
  }

  // Tiny dust mote.
  {
    const canvas = makeCanvas(8, 8);
    const c = canvas.getContext('2d');
    const g = c.createRadialGradient(4, 4, 0, 4, 4, 4);
    g.addColorStop(0, 'rgba(255,255,255,0.95)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, 8, 8);
    scene.textures.addCanvas('px-dust', canvas);
  }

  // Slash arc: a white crescent-fan, tinted per fighter when swung.
  {
    const canvas = makeCanvas(256, 256);
    const c = canvas.getContext('2d');
    c.translate(128, 128);
    const g = c.createRadialGradient(0, 0, 54, 0, 0, 126);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.3, 'rgba(255,255,255,0.06)');
    g.addColorStop(0.58, 'rgba(255,255,255,0.88)');
    g.addColorStop(0.8, 'rgba(255,255,255,0.95)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g;
    c.beginPath();
    c.moveTo(0, 0);
    c.arc(0, 0, 128, -1.05, 1.05);
    c.closePath();
    c.fill();
    c.strokeStyle = 'rgba(255,255,255,0.9)';
    c.lineCap = 'round';
    for (const [radius, width] of [
      [70, 2],
      [86, 4],
      [102, 2]
    ]) {
      c.lineWidth = width;
      c.beginPath();
      c.arc(0, 0, radius, -0.92, 0.92);
      c.stroke();
    }
    scene.textures.addCanvas('slash-arc', canvas);
  }

  // Expanding shock ring for parries, fury and knockouts.
  {
    const canvas = makeCanvas(128, 128);
    const c = canvas.getContext('2d');
    c.strokeStyle = 'rgba(255,255,255,0.95)';
    c.shadowColor = 'rgba(255,255,255,0.9)';
    c.shadowBlur = 14;
    c.lineWidth = 7;
    c.beginPath();
    c.arc(64, 64, 46, 0, Math.PI * 2);
    c.stroke();
    c.lineWidth = 2;
    c.beginPath();
    c.arc(64, 64, 56, 0, Math.PI * 2);
    c.stroke();
    scene.textures.addCanvas('ring-glow', canvas);
  }
}

export function ensureCoreTextures(scene) {
  if (!scene.textures.exists('bg-sky') || !scene.textures.exists('bg-sky3d') || !scene.textures.exists('px-glow')) {
    // paintCoreTextures adds every key once; only call it when it is missing.
    if (!scene.textures.exists('px-glow')) {
      paintCoreTextures(scene);
    } else {
      if (!scene.textures.exists('bg-sky')) paintSky(scene);
      if (!scene.textures.exists('bg-sky3d')) paintCyberSky(scene);
      if (!scene.textures.exists('fx-vignette')) paintVignette(scene);
    }
  }
}

const ALL_CORE = ['bg-sky', 'bg-sky3d', 'fx-vignette', 'px-glow', 'px-spark', 'px-dust', 'slash-arc', 'ring-glow'];

export function coreTexturesReady(scene) {
  return ALL_CORE.every((key) => scene.textures.exists(key));
}
