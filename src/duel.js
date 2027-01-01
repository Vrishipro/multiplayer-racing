// Arena rules for the cyberpunk 3D sword duel: free movement, jumping,
// sliding, dashing, cover props and quadrant-targeted strikes. Kept free of
// rendering so the same simulation drives AI matches and online matches.

import { ARENA_RADIUS, START_X, resolveObstacles, lineBlocked, obstacleAhead } from './arena.js?v=20271231a';

export const MAX_HP = 100;
// Armour plates soak part of every cut until they break; the exposed body
// underneath then takes extra damage for the rest of the duel.
const ARMOR_HP = 80;
export const COUNTDOWN_MS = 2000;
export const FIGHTER_MIN_DIST = 1.35;
export const MOVE_SPEED = 3.8;
export const AIM_SPEED_MULT = 0.78;
export const WIND_SLOW = 0.82;
export const JUMP_VY = 5.8;
export const GRAVITY = 13.5;
export const SLIDE_TIME = 0.55;
export const SLIDE_SPEED = 6.6;
export const SLIDE_IFRAMES = 0.42;
export const SLIDE_CD = 1.05;
export const DASH_TIME = 0.18;
export const DASH_SPEED = 10.0;
export const DASH_IFRAMES = 0.26;
export const DASH_CD = 0.95;
export const ATTACK_WINDUP = 0.3;
export const ATTACK_COOLDOWN = 0.66;
export const ATTACK_RANGE = 2.45;
export const ATTACK_RANGE_AIM = 0.22;
export const ATTACK_RANGE_FURY = 0.25;
export const ATTACK_HEIGHT = 0.62;
export const DAMAGE = 20;
export const FURY_DAMAGE = 34;
export const HIT_STUN = 0.32;
export const PARRY_TIME = 0.3;
export const PARRY_CD = 0.9;
export const PARRY_STUN = 0.7;
export const PARRY_FURY = 22;
export const PARRY_PUSH = 0.6;
export const RIPOSTE_TIME = 1.1;
export const RIPOSTE_BONUS = 10;
export const CLASH_STUN = 0.5;
export const CLASH_PUSH = 0.7;
export const CLASH_FURY = 10;

// --- blade geometry ---------------------------------------------------------
// Every fighter's sword is a real segment in their own local space (+x toward
// the rival, +y up, +z to their own right). The simulation moves that segment
// and resolves blade-on-blade and blade-on-body contact from the geometry, so
// a cut lands when the edge reaches the body and is turned away when the other
// blade is in its path.

export const BLADE_LEN = 1.62;
const SWORD_REACH = 0.21 + BLADE_LEN;
const SWORD_TURN = 9.5; // rad/s the blade can turn toward its target point
const SWEEP_TIME = 0.16; // duration of a grid-mode cut sweep
const CUT_SPEED = 3.0; // tip speed at which the edge starts to cut
const CUT_CD = 0.4; // one pass of the blade cuts once
const CLASH_CD = 0.28; // blades ring apart for a moment after meeting
const DEFLECT_TIME = 0.42;
const ARM_REACH = 0.95; // how far the sword hand can stretch from the shoulder
const BLADE_TOUCH = 0.22; // how close two blades must come to ring off each other
const BLADE_EDGE = 0.035;
const TORSO = { lo: 0.95, hi: 1.78, r: 0.3 };
const HEAD = { lo: 1.9, hi: 2.24, r: 0.2 };

/// The lane a blade has to be in to meet a cut from lane q: the mirror of the
/// column, because the two fighters face each other.
export function mirrorQ(q) {
  q = (((q | 0) % 4) + 4) % 4;
  return (q & 2) | ((q & 1) ? 0 : 1);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/// Closest points between two segments in 3D.
function closestSegSeg(p1, q1, p2, q2) {
  const d1x = q1.x - p1.x;
  const d1y = q1.y - p1.y;
  const d1z = q1.z - p1.z;
  const d2x = q2.x - p2.x;
  const d2y = q2.y - p2.y;
  const d2z = q2.z - p2.z;
  const rx = p1.x - p2.x;
  const ry = p1.y - p2.y;
  const rz = p1.z - p2.z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;
  const EPS = 1e-6;
  let s = 0;
  let t = 0;
  if (a <= EPS && e <= EPS) {
    s = 0;
    t = 0;
  } else if (a <= EPS) {
    s = 0;
    t = clamp01(f / e);
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= EPS) {
      t = 0;
      s = clamp01(-c / a);
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      s = denom > EPS ? clamp01((b * f - c * e) / denom) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp01(-c / a);
      } else if (t > 1) {
        t = 1;
        s = clamp01((b - c) / a);
      }
    }
  }
  const c1 = { x: p1.x + d1x * s, y: p1.y + d1y * s, z: p1.z + d1z * s };
  const c2 = { x: p2.x + d2x * t, y: p2.y + d2y * t, z: p2.z + d2z * t };
  const dx = c1.x - c2.x;
  const dy = c1.y - c2.y;
  const dz = c1.z - c2.z;
  return { d: Math.hypot(dx, dy, dz), c1, c2 };
}

/// Unit direction from f toward t on the floor plane.
function frameTo(f, t) {
  const dx = t.x - f.x;
  const dz = t.z - f.z;
  const d = Math.hypot(dx, dz);
  if (d < 0.0001) return { x: f.idx === 0 ? 1 : -1, z: 0 };
  return { x: dx / d, z: dz / d };
}

/// A fighter-local point in the shared world space (same mapping as engine3d).
function localToWorldPoint(f, fw, lx, ly, lz) {
  return {
    x: f.x + lx * fw.x - lz * fw.z,
    y: f.y + ly,
    z: f.z + lx * fw.z + lz * fw.x
  };
}

function makeFighter(i, team = 0) {
  return {
    idx: i,
    team,
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    hp: MAX_HP,
    fury: 0,
    dead: false,
    stun: 0,
    cd: 0,
    wind: 0,
    windFury: false,
    windAim: false,
    interrupted: false,
    sliding: 0,
    slideCd: 0,
    slideDirX: 0,
    slideDirZ: 0,
    dashTime: 0,
    dashCd: 0,
    dashDirX: 0,
    dashDirZ: 0,
    invuln: 0,
    parry: 0,
    parryCd: 0,
    riposte: 0,
    guardLock: 0,
    grounded: true,
    windQ: 0,
    deflect: 0,
    cutCd: 0,
    bladeCd: 0,
    // Per-fighter quickness: 1 is the standard speed. The ultra-fast robot
    // raises these to move, turn its blade and dash faster than anyone else.
    speedMul: 1,
    turnMul: 1,
    dashCdMul: 1,
    tipSpeed: 0,
    tipPrev: null,
    tipW: null,
    // The tip's speed in the fighter's own frame: a blade simply carried round
    // by a standing fencer reads as still here, a real swing as fast.
    tipLocalSpeed: 0,
    tipLocalPrev: null,
    fw: null,
    // The live sword: the hand holding it, the direction it points, and its
    // hilt and tip in the fighter's own local space.
    hilt: { x: 0.3, y: 1.55, z: 0.14 },
    dir: { x: 1, y: -0.1, z: 0 },
    blade: { hx: 0.3, hy: 1.56, hz: 0.12, tx: 2.1, ty: 1.4, tz: 0.12 },
    swing: null,
    input: { forward: 0, strafe: 0, tx: 1.1, ty: 1.45, tz: 0, aim: false, aimQ: 0, guard: false }
  };
}

/// True while the fighter is actively holding guard: standing, steady and not
/// mid-swing (an attack drops the guard for its windup).
function isGuarding(f) {
  return !!f.input.guard && !f.dead && f.stun <= 0 && f.wind <= 0 && f.guardLock <= 0 && f.sliding <= 0 && f.dashTime <= 0;
}

function clampToArena(f) {
  const r = Math.hypot(f.x, f.z);
  if (r > ARENA_RADIUS) {
    const k = ARENA_RADIUS / r;
    f.x *= k;
    f.z *= k;
    // Kill velocity pointing out of the ring.
    const nx = f.x / ARENA_RADIUS;
    const nz = f.z / ARENA_RADIUS;
    const out = f.vx * nx + f.vz * nz;
    if (out > 0) {
      f.vx -= nx * out;
      f.vz -= nz * out;
    }
  }
}

function dirTo(f, foe) {
  let dx = foe.x - f.x;
  let dz = foe.z - f.z;
  const d = Math.hypot(dx, dz);
  if (d < 0.0001) {
    return { x: f.idx === 0 ? 1 : -1, z: 0, dist: 0 };
  }
  dx /= d;
  dz /= d;
  return { x: dx, z: dz, dist: d };
}

/// Converts a fighter's camera-relative input (forward toward the rival,
/// strafe right) into a world XZ direction.
function inputDirection(f, foe) {
  const inp = f.input;
  const fwd = inp.forward || 0;
  const str = inp.strafe || 0;
  if (Math.hypot(fwd, str) < 0.12) return null;
  const t = dirTo(f, foe);
  // Camera right for a camera behind the fighter looking at the rival.
  const rx = -t.z;
  const rz = t.x;
  let dx = t.x * fwd + rx * str;
  let dz = t.z * fwd + rz * str;
  const d = Math.hypot(dx, dz) || 1;
  return { x: dx / d, z: dz / d };
}

function round3(v) {
  return Math.round(v * 1000) / 1000;
}

export class DuelSim {
  constructor(teams = [0, 1], swordMode = 'free') {
    this.fighters = [];
    this.swordMode = swordMode === 'grid' ? 'grid' : 'free';
    this.phase = 'idle'; // idle | countdown | fight | over
    this.countdown = 0;
    this.winner = null; // winning team index
    this.paused = false;
    this.clock = 0;
    this.events = [];
    // Training dummies (tutorial mode) never fall: their health refills on every hit.
    this.endless = false;
    this.striking = new Set();
    // Quickness overrides by fighter index (the solo robots): kept across every
    // reset and rematch so Blitz stays fast all match.
    this.quickness = {};
    this.setTeams(teams);
  }

  /// Gives fighter i the quickness of a robot: movement, blade turn and dash
  /// recovery multipliers, where 1 is a standard fighter.
  setQuickness(i, speedMul, turnMul, dashCdMul) {
    this.quickness[i] = {
      speedMul: speedMul || 1,
      turnMul: turnMul || 1,
      dashCdMul: dashCdMul || 1
    };
    const f = this.fighters[i];
    if (f) this.applyQuickness(f);
  }

  applyQuickness(f) {
    const q = this.quickness[f.idx];
    if (!q) return;
    f.speedMul = q.speedMul;
    f.turnMul = q.turnMul;
    f.dashCdMul = q.dashCdMul;
  }

  /// Builds one fighter per team entry (0 = orange, 1 = white) and spreads
  /// each team along the spawn line so every fighter starts with room to move.
  setTeams(teams) {
    const list = Array.isArray(teams) && teams.length >= 2 ? teams : [0, 1];
    this.fighters = list.map((team) => makeFighter(0, team === 1 ? 1 : 0));
    const counts = [0, 0];
    for (const f of this.fighters) counts[f.team]++;
    const placed = [0, 0];
    for (let i = 0; i < this.fighters.length; i++) {
      const f = this.fighters[i];
      f.idx = i;
      this.applyQuickness(f);
      const n = Math.max(1, counts[f.team]);
      const k = placed[f.team]++;
      const offset = (k - (n - 1) / 2) * 1.8;
      f.x = (f.team === 0 ? -1 : 1) * START_X;
      f.z = offset;
    }
    this.winner = null;
    this.clock = 0;
    this.events = [];
    this.striking = new Set();
  }

  resetFighters() {
    const teams = this.fighters.map((f) => f.team);
    this.setTeams(teams.length >= 2 ? teams : [0, 1]);
  }

  /// Armour plates soak part of every blow until they break; once broken the
  /// exposed spot underneath takes extra damage for the rest of the duel.
  hitDamage(d, base) {
    if (!d || this.endless) return base;
    if (d.armor === undefined) d.armor = ARMOR_HP;
    if (d.exposed) return Math.round(base * 1.5);
    d.armor -= base;
    if (d.armor <= 0) {
      d.armor = 0;
      d.exposed = true;
      return Math.round(base * 1.2);
    }
    return Math.round(base * 0.55);
  }

  nearestEnemy(f) {
    let best = null;
    let bestD = Infinity;
    for (const o of this.fighters) {
      if (o === f || o.team === f.team || o.dead) continue;
      const d = Math.hypot(o.x - f.x, o.z - f.z);
      if (d < bestD) {
        bestD = d;
        best = o;
      }
    }
    return best ? { foe: best, dist: bestD } : null;
  }

  teamAlive(team) {
    for (const f of this.fighters) {
      if (f.team === team && !f.dead) return true;
    }
    return false;
  }

  /// Removes a fighter whose player left the match (host side only).
  eliminate(i) {
    const f = this.fighters[i];
    if (!f || f.dead) return;
    f.hp = 0;
    f.dead = true;
    f.wind = 0;
    f.vy = 0;
    f.y = 0;
    this.events.push({ k: 'ko', i, by: -1 });
    if (this.phase === 'fight' && !this.teamAlive(f.team)) {
      const enemy = this.fighters.find((o) => o.team !== f.team);
      if (enemy) {
        this.phase = 'over';
        this.winner = enemy.team;
      }
    }
  }

  startCountdown(ms = COUNTDOWN_MS) {
    this.resetFighters();
    this.phase = 'countdown';
    this.countdown = ms;
    this.paused = false;
  }

  /// Sets a fighter's movement and the point its blade is pointed at, in the
  /// fighter's own frame (+x toward the rival, +y up, +z to its right).
  setInput(i, forward, strafe, tx, ty, tz) {
    const f = this.fighters[i];
    if (!f) return;
    f.input.forward = Math.max(-1, Math.min(1, Number(forward) || 0));
    f.input.strafe = Math.max(-1, Math.min(1, Number(strafe) || 0));
    if (Number.isFinite(tx)) f.input.tx = Math.max(0.1, Math.min(3.4, tx));
    if (Number.isFinite(ty)) f.input.ty = Math.max(0.15, Math.min(2.6, ty));
    if (Number.isFinite(tz)) f.input.tz = Math.max(-1.9, Math.min(1.9, tz));
  }

  canAct(i) {
    const f = this.fighters[i];
    return this.phase === 'fight' && !f.dead && f.stun <= 0;
  }

  tryJump(i) {
    if (!this.canAct(i)) return false;
    const f = this.fighters[i];
    if (f.y > 0.01) return false;
    if (f.sliding > 0) f.sliding = 0;
    f.vy = JUMP_VY;
    f.grounded = false;
    this.events.push({ k: 'jump', i });
    return true;
  }

  trySlide(i) {
    if (!this.canAct(i)) return false;
    const f = this.fighters[i];
    if (f.y > 0.02 || f.slideCd > 0 || f.sliding > 0 || f.dashTime > 0) return false;
    const near = this.nearestEnemy(f);
    if (!near) return false;
    const foe = near.foe;
    const dir = inputDirection(f, foe) || dirTo(f, foe);
    f.sliding = SLIDE_TIME;
    f.slideDirX = dir.x;
    f.slideDirZ = dir.z;
    f.slideCd = SLIDE_CD;
    f.invuln = Math.max(f.invuln, SLIDE_IFRAMES);
    f.vy = 0;
    f.y = 0;
    this.events.push({ k: 'slide', i, dx: round3(dir.x), dz: round3(dir.z) });
    return true;
  }

  tryDash(i) {
    if (!this.canAct(i)) return false;
    const f = this.fighters[i];
    if (f.dashCd > 0 || f.dashTime > 0) return false;
    const near = this.nearestEnemy(f);
    if (!near) return false;
    const foe = near.foe;
    const toward = dirTo(f, foe);
    // Dodge follows the stick if pushed, otherwise it is a quick backstep.
    const dir = inputDirection(f, foe) || { x: -toward.x, z: -toward.z };
    f.dashTime = DASH_TIME;
    f.dashDirX = dir.x;
    f.dashDirZ = dir.z;
    f.dashCd = DASH_CD * (f.dashCdMul || 1);
    f.sliding = 0;
    f.invuln = Math.max(f.invuln, DASH_IFRAMES);
    this.events.push({ k: 'dash', i, dx: round3(dir.x), dz: round3(dir.z) });
    return true;
  }

  update(dt) {
    if (this.paused) return;
    if (this.phase === 'countdown') {
      this.countdown -= dt * 1000;
      if (this.countdown <= 0) {
        this.countdown = 0;
        this.phase = 'fight';
        this.clock = 0;
        this.events.push({ k: 'fight' });
      }
      return;
    }
    if (this.phase !== 'fight') return;

    // If an entire team was wiped out (for example a player left), the other
    // team takes the battle.
    if (!this.endless) {
      for (const f of this.fighters) {
        if (!this.teamAlive(f.team)) {
          const other = this.fighters.find((o) => o.team !== f.team);
          if (other) {
            this.phase = 'over';
            this.winner = other.team;
            return;
          }
        }
      }
    }

    this.clock += dt;
    const step = Math.min(dt, 0.05);

    for (const f of this.fighters) {
      f.cd = Math.max(0, f.cd - step);
      f.stun = Math.max(0, f.stun - step);
      f.invuln = Math.max(0, f.invuln - step);
      f.slideCd = Math.max(0, f.slideCd - step);
      f.dashCd = Math.max(0, f.dashCd - step);
      f.parry = Math.max(0, f.parry - step);
      f.parryCd = Math.max(0, f.parryCd - step);
      f.riposte = Math.max(0, f.riposte - step);
      f.guardLock = Math.max(0, f.guardLock - step);
      f.deflect = Math.max(0, f.deflect - step);
      f.cutCd = Math.max(0, f.cutCd - step);
      f.bladeCd = Math.max(0, f.bladeCd - step);
      f.interrupted = false;
    }

    // Grid mode: the windup finishes into a sweeping cut in the aimed lane.
    if (this.swordMode === 'grid') {
      for (const f of this.fighters) {
        if (f.wind > 0) {
          f.wind -= step;
          if (f.wind <= 0) {
            f.wind = 0;
            if (!f.dead) {
              if (!f.blade) f.blade = this.gridWindBladeFor(f);
              this.gridBeginSweep(f);
            }
          }
        }
      }
    }

    for (let i = 0; i < this.fighters.length; i++) {
      this.stepFighter(this.fighters[i], step);
    }
    this.separate();

    if (this.swordMode === 'grid') {
      for (let i = 0; i < this.fighters.length; i++) {
        const f = this.fighters[i];
        if (f.swing) this.gridStepSwing(f, step);
      }
      if (this.phase !== 'fight') return;
      for (let i = 0; i < this.fighters.length; i++) {
        const f = this.fighters[i];
        if (f.swing || f.dead) continue;
        f.blade = f.wind > 0 ? this.gridWindBladeFor(f) : this.gridAimBladeFor(f);
      }
      return;
    }

    // Freehand mode: the blades move first; then whatever they touched this
    // tick resolves: steel on steel rings, and a fast edge that reaches a body
    // cuts it.
    this.updateSwords(step);
    this.resolveSwords();
  }

  stepFighter(f, dt) {
    if (f.dead) {
      if (f.y > 0) {
        f.vy -= GRAVITY * dt;
        f.y = Math.max(0, f.y + f.vy * dt);
        if (f.y === 0) f.vy = 0;
      }
      f.vx = 0;
      f.vz = 0;
      return;
    }
    const near = this.nearestEnemy(f);
    if (!near) {
      f.vx = 0;
      f.vz = 0;
      return;
    }
    const toward = dirTo(f, near.foe);
    let moving = false;

    if (f.sliding > 0) {
      f.sliding -= dt;
      const t = 1 - Math.max(0, f.sliding) / SLIDE_TIME;
      const sp = SLIDE_SPEED * (1 - 0.48 * t);
      f.vx = f.slideDirX * sp;
      f.vz = f.slideDirZ * sp;
      if (f.sliding <= 0) {
        f.sliding = 0;
        f.vx *= 0.45;
        f.vz *= 0.45;
      }
      moving = true;
    } else if (f.dashTime > 0) {
      f.dashTime -= dt;
      const sp =
        DASH_SPEED * (f.speedMul || 1) * (0.65 + 0.35 * Math.max(0, f.dashTime) / DASH_TIME);
      f.vx = f.dashDirX * sp;
      f.vz = f.dashDirZ * sp;
      if (f.dashTime <= 0) f.dashTime = 0;
      moving = true;
    }

    if (!moving) {
      const inp = f.input;
      const fwd = inp.forward || 0;
      const str = inp.strafe || 0;
      const mag = Math.hypot(fwd, str);
      let speed = MOVE_SPEED * (f.speedMul || 1);
      if (inp.aim) speed *= AIM_SPEED_MULT;
      if (isGuarding(f)) speed *= 0.34;
      if (f.wind > 0) speed *= WIND_SLOW;
      if (f.parry > 0) speed *= 0.5;
      if (f.stun > 0) speed *= 0.22;
      if (f.y > 0.01) speed *= 0.85;
      let tvx = 0;
      let tvz = 0;
      if (mag > 0.08) {
        const rx = -toward.z;
        const rz = toward.x;
        let dx = toward.x * fwd + rx * str;
        let dz = toward.z * fwd + rz * str;
        const d = Math.hypot(dx, dz) || 1;
        dx /= d;
        dz /= d;
        tvx = dx * speed * Math.min(1, mag);
        tvz = dz * speed * Math.min(1, mag);
      }
      const k = f.stun > 0 ? 1 : 1 - Math.exp(-dt * 18);
      f.vx += (tvx - f.vx) * k;
      f.vz += (tvz - f.vz) * k;
    }

    // Gravity and jumping.
    if (f.y > 0 || f.vy > 0) {
      f.vy -= GRAVITY * dt;
      f.y += f.vy * dt;
      if (f.y <= 0) {
        f.y = 0;
        f.vy = 0;
        f.grounded = true;
      } else {
        f.grounded = false;
      }
    } else {
      f.vy = 0;
      f.grounded = true;
    }

    f.x += f.vx * dt;
    f.z += f.vz * dt;
    resolveObstacles(f);
    clampToArena(f);
  }

  separate() {
    const list = this.fighters;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.dead) continue;
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        if (b.dead) continue;
        if (Math.abs(a.y - b.y) > 1.15) continue;
        let dx = b.x - a.x;
        let dz = b.z - a.z;
        let d = Math.hypot(dx, dz);
        if (d < 0.0001) {
          dx = 1;
          dz = 0;
          d = 1;
        }
        if (d < FIGHTER_MIN_DIST) {
          const push = (FIGHTER_MIN_DIST - d) / 2;
          const nx = dx / d;
          const nz = dz / d;
          a.x -= nx * push;
          a.z -= nz * push;
          b.x += nx * push;
          b.z += nz * push;
          clampToArena(a);
          clampToArena(b);
        }
      }
    }
  }

  // --- swords ---------------------------------------------------------------
  // Each blade chases the point its fighter aims at, turning at a real swing
  // speed: flicking that point sweeps the edge through the air. A fast edge
  // that reaches the torso or helmet cuts; two blades that touch ring off each
  // other and knock the swing aside.

  bladeSegWorld(f) {
    const b = f.blade;
    const fw = f.fw || { x: 1, z: 0 };
    return {
      a: localToWorldPoint(
        f,
        fw,
        b.hx + (b.tx - b.hx) * 0.12,
        b.hy + (b.ty - b.hy) * 0.12,
        b.hz + (b.tz - b.hz) * 0.12
      ),
      b: localToWorldPoint(f, fw, b.tx, b.ty, b.tz)
    };
  }

  updateSwords(step) {
    for (const f of this.fighters) {
      if (f.dead) {
        f.tipSpeed = 0;
        f.tipLocalSpeed = 0;
        f.tipPrev = null;
        f.tipLocalPrev = null;
        continue;
      }
      const near = this.nearestEnemy(f);
      const fw = near ? frameTo(f, near.foe) : { x: f.idx === 0 ? 1 : -1, z: 0 };
      f.fw = fw;
      // The whole sword follows the cursor: the hand rides back along the
      // blade so the tip sits right where the cursor points, reaching out as
      // far as the arm stretches, so the blade travels with the mouse instead
      // of only pivoting on the spot.
      const t = f.input;
      const sx = 0.05;
      const sy = 1.52;
      const sz = 0.14;
      let ux = t.tx - sx;
      let uy = t.ty - sy;
      let uz = t.tz - sz;
      const ul = Math.hypot(ux, uy, uz) || 1;
      ux /= ul;
      uy /= ul;
      uz /= ul;
      const handOut = Math.max(0.06, Math.min(ARM_REACH, ul - SWORD_REACH * 0.96));
      const wantX = sx + ux * handOut;
      const wantY = sy + uy * handOut;
      const wantZ = sz + uz * handOut;
      const kh = 1 - Math.exp(-step * 26);
      f.hilt.x += (wantX - f.hilt.x) * kh;
      f.hilt.y += (wantY - f.hilt.y) * kh;
      f.hilt.z += (wantZ - f.hilt.z) * kh;
      const hx = f.hilt.x;
      const hy = f.hilt.y;
      const hz = f.hilt.z;
      let dx = t.tx - hx;
      let dy = t.ty - hy;
      let dz = t.tz - hz;
      let dl = Math.hypot(dx, dy, dz);
      if (dl < 0.12) {
        dx = f.dir.x;
        dy = f.dir.y;
        dz = f.dir.z;
        dl = 1;
      }
      dx /= dl;
      dy /= dl;
      dz /= dl;
      // Turn the blade toward that point at a real swing speed.
      const dot = Math.max(-1, Math.min(1, f.dir.x * dx + f.dir.y * dy + f.dir.z * dz));
      const ang = Math.acos(dot);
      if (ang > 1e-4) {
        const maxStep = SWORD_TURN * (f.turnMul || 1) * step;
        let k = ang <= maxStep ? 1 : maxStep / ang;
        if (f.stun > 0) k *= 0.5;
        if (f.deflect > 0) k *= 0.55;
        f.dir.x += (dx - f.dir.x) * k;
        f.dir.y += (dy - f.dir.y) * k;
        f.dir.z += (dz - f.dir.z) * k;
        const l = Math.hypot(f.dir.x, f.dir.y, f.dir.z) || 1;
        f.dir.x /= l;
        f.dir.y /= l;
        f.dir.z /= l;
      }
      // A blade that was beaten aside swings wide for a moment.
      const out = f.deflect > 0 ? 0.55 * (f.deflect / DEFLECT_TIME) : 0;
      const side = f.dir.z >= 0 ? 1 : -1;
      const hzOut = hz + side * out;
      const tipX = hx + f.dir.x * SWORD_REACH;
      const tipY = hy + f.dir.y * SWORD_REACH;
      const tipZ = hzOut + f.dir.z * SWORD_REACH;
      f.blade = { hx, hy, hz: hzOut, tx: tipX, ty: tipY, tz: tipZ };
      // How fast the edge is travelling decides whether it cuts.
      const tip = localToWorldPoint(f, fw, tipX, tipY, tipZ);
      if (f.tipPrev && step > 0.0001) {
        const sp = Math.hypot(tip.x - f.tipPrev.x, tip.y - f.tipPrev.y, tip.z - f.tipPrev.z) / step;
        f.tipSpeed = f.tipSpeed * 0.5 + sp * 0.5;
      } else {
        f.tipSpeed = 0;
      }
      if (f.tipLocalPrev && step > 0.0001) {
        const lsp = Math.hypot(tipX - f.tipLocalPrev.x, tipY - f.tipLocalPrev.y, tipZ - f.tipLocalPrev.z) / step;
        f.tipLocalSpeed = f.tipLocalSpeed * 0.5 + lsp * 0.5;
      } else {
        f.tipLocalSpeed = 0;
      }
      f.tipLocalPrev = { x: tipX, y: tipY, z: tipZ };
      f.tipPrev = tip;
      f.tipW = tip;
    }
  }

  /// What the blades touched this tick: steel first, then bodies.
  resolveSwords() {
    for (let i = 0; i < this.fighters.length; i++) {
      const a = this.fighters[i];
      if (a.dead) continue;
      for (let j = i + 1; j < this.fighters.length; j++) {
        const b = this.fighters[j];
        if (b.dead || b.team === a.team) continue;
        if (Math.abs(a.y - b.y) > 1.1) continue;
        if (a.bladeCd > 0 || b.bladeCd > 0) continue;
        const sa = this.bladeSegWorld(a);
        const sb = this.bladeSegWorld(b);
        const hit = closestSegSeg(sa.a, sa.b, sb.a, sb.b);
        if (hit.d >= BLADE_TOUCH) continue;
        const pt = {
          x: (hit.c1.x + hit.c2.x) * 0.5,
          y: (hit.c1.y + hit.c2.y) * 0.5,
          z: (hit.c1.z + hit.c2.z) * 0.5
        };
        this.bladeMeet(a, b, pt);
      }
    }

    for (const f of this.fighters) {
      if (this.phase !== 'fight') return;
      if (f.dead || f.cutCd > 0 || (f.tipLocalSpeed ?? f.tipSpeed) < CUT_SPEED) continue;
      const near = this.nearestEnemy(f);
      if (!near) continue;
      const d = near.foe;
      if (Math.abs(d.y - f.y) > 1.1) continue;
      if (d.invuln > 0) continue;
      const sa = this.bladeSegWorld(f);
      const torso = closestSegSeg(
        sa.a,
        sa.b,
        { x: d.x, y: d.y + TORSO.lo, z: d.z },
        { x: d.x, y: d.y + TORSO.hi, z: d.z }
      );
      const head = closestSegSeg(
        sa.a,
        sa.b,
        { x: d.x, y: d.y + HEAD.lo, z: d.z },
        { x: d.x, y: d.y + HEAD.hi, z: d.z }
      );
      let pt = null;
      let gap = Infinity;
      if (torso.d < TORSO.r + BLADE_EDGE && torso.d < gap) {
        gap = torso.d;
        pt = torso.c1;
      }
      if (head.d < HEAD.r + BLADE_EDGE && head.d < gap) {
        gap = head.d;
        pt = head.c1;
      }
      if (pt) this.resolveCut(f, d, pt);
    }
  }

  bladeMeet(a, b, pt) {
    const aCut = a.tipSpeed > CUT_SPEED;
    const bCut = b.tipSpeed > CUT_SPEED;
    const aMove = (a.tipLocalSpeed ?? a.tipSpeed) > 1.5;
    const bMove = (b.tipLocalSpeed ?? b.tipSpeed) > 1.5;
    if (!aMove && !bMove) return; // resting blades simply touch
    // A blade that only grazes the guard (the base, weak end) of the moving
    // blade does not stop it: a cut has to be met with the edge itself.
    // Without this, a sword simply held out in front turned every cut aside.
    if (!aMove || !bMove) {
      const mover = aMove ? a : b;
      const seg = this.bladeSegWorld(mover);
      if (Math.hypot(pt.x - seg.a.x, pt.y - seg.a.y, pt.z - seg.a.z) < 0.42) return;
    }
    // A cutting blade turned away by a blade held in its path is parried.
    if (aCut && !bMove) {
      this.resolveParry(a, b, pt);
      return;
    }
    if (bCut && !aMove) {
      this.resolveParry(b, a, pt);
      return;
    }
    this.resolveClash(a, b, pt);
  }

  resolveParry(a, d, pt) {
    a.stun = Math.max(a.stun, PARRY_STUN * 0.8);
    a.deflect = DEFLECT_TIME;
    a.cutCd = Math.max(a.cutCd, CUT_CD * 0.8);
    a.bladeCd = CLASH_CD;
    d.bladeCd = CLASH_CD;
    const dx = a.x - d.x;
    const dz = a.z - d.z;
    const l = Math.hypot(dx, dz) || 1;
    a.x += (dx / l) * PARRY_PUSH * 0.6;
    a.z += (dz / l) * PARRY_PUSH * 0.6;
    clampToArena(a);
    d.riposte = RIPOSTE_TIME;
    d.fury = Math.min(100, d.fury + 16);
    a.fury = Math.min(100, a.fury + 4);
    this.events.push({
      k: 'parry',
      i: d.idx,
      a: a.idx,
      perfect: false,
      tx: round3(d.x),
      tz: round3(d.z),
      ty: round3(d.y),
      px: round3(pt.x),
      py: round3(pt.y),
      pz: round3(pt.z)
    });
  }

  resolveClash(a, b, pt) {
    a.stun = Math.max(a.stun, CLASH_STUN * 0.45);
    b.stun = Math.max(b.stun, CLASH_STUN * 0.45);
    a.deflect = DEFLECT_TIME;
    b.deflect = DEFLECT_TIME;
    a.bladeCd = CLASH_CD;
    b.bladeCd = CLASH_CD;
    a.cutCd = Math.max(a.cutCd, CUT_CD * 0.6);
    b.cutCd = Math.max(b.cutCd, CUT_CD * 0.6);
    const dx = a.x - b.x;
    const dz = a.z - b.z;
    const l = Math.hypot(dx, dz) || 1;
    a.x += (dx / l) * CLASH_PUSH * 0.5;
    a.z += (dz / l) * CLASH_PUSH * 0.5;
    b.x -= (dx / l) * CLASH_PUSH * 0.5;
    b.z -= (dz / l) * CLASH_PUSH * 0.5;
    clampToArena(a);
    clampToArena(b);
    a.fury = Math.min(100, a.fury + 8);
    b.fury = Math.min(100, b.fury + 8);
    this.events.push({
      k: 'clash',
      i: a.idx,
      t: b.idx,
      tx: round3((a.x + b.x) / 2),
      tz: round3((a.z + b.z) / 2),
      ty: round3((a.y + b.y) / 2),
      px: round3(pt.x),
      py: round3(pt.y),
      pz: round3(pt.z)
    });
  }

  resolveCut(a, d, pt) {
    const riposte = a.riposte > 0;
    const fury = a.fury >= 100;
    const dmg = this.hitDamage(d, (fury ? FURY_DAMAGE : DAMAGE) + (riposte ? RIPOSTE_BONUS : 0));
    if (riposte) a.riposte = 0;
    if (fury) a.fury = 0;
    a.cutCd = CUT_CD / (a.speedMul || 1);
    d.hp = Math.max(0, d.hp - dmg);
    const ko = !this.endless && d.hp <= 0;
    if (this.endless && d.hp <= 0) d.hp = MAX_HP;
    d.stun = Math.max(d.stun, HIT_STUN);
    d.sliding = 0;
    d.dashTime = 0;
    d.invuln = 0;
    d.vy = Math.min(d.vy, 0);
    const fwA = a.fw || { x: 1, z: 0 };
    d.x += fwA.x * 0.3;
    d.z += fwA.z * 0.3;
    clampToArena(d);
    d.fury = Math.min(100, d.fury + (d.hp > 0 ? 10 : 0));
    if (!fury) a.fury = Math.min(100, a.fury + 16);
    const fwB = d.fw || { x: -fwA.x, z: -fwA.z };
    const rx = pt.x - d.x;
    const rz = pt.z - d.z;
    this.events.push({
      k: 'hit',
      i: a.idx,
      t: d.idx,
      dmg,
      fury,
      riposte,
      broke: false,
      q: 0,
      hp: round3(d.hp),
      ko,
      dx: fwA.x,
      dz: fwA.z,
      tx: round3(d.x),
      tz: round3(d.z),
      ty: round3(d.y),
      px: round3(pt.x),
      py: round3(pt.y),
      pz: round3(pt.z),
      wlx: round3(rx * fwB.x + rz * fwB.z),
      wly: round3(pt.y - d.y),
      wlz: round3(-rx * fwB.z + rz * fwB.x)
    });
    if (ko) {
      d.dead = true;
      d.vy = 0;
      this.events.push({ k: 'ko', i: d.idx, by: a.idx });
      if (!this.teamAlive(d.team)) {
        this.phase = 'over';
        this.winner = a.team;
      }
    }
  }

  // --- grid sword fighting ---------------------------------------------------
  // The original lane duel: the rival's body is divided into four quadrants,
  // the blade points at the aimed lane, a cut sweeps that lane, and a blade
  // held in the same lane parries the cut.

  gridSetInput(i, forward, strafe, aimQ) {
    const f = this.fighters[i];
    if (!f) return;
    f.input.forward = Math.max(-1, Math.min(1, Number(forward) || 0));
    f.input.strafe = Math.max(-1, Math.min(1, Number(strafe) || 0));
    if (Number.isFinite(aimQ)) {
      const q = (((Math.trunc(aimQ) % 4) + 4) % 4);
      if (q !== f.input.aimQ) {
        f.input.aimQ = q;
        // A blade that just moved into a new lane is a fresh parry.
        f.parry = Math.max(f.parry, PARRY_TIME);
      }
    }
  }

  gridStrike(i) {
    if (!this.canAct(i)) return false;
    const f = this.fighters[i];
    if (f.cd > 0 || f.wind > 0 || f.swing) return false;
    f.wind = ATTACK_WINDUP;
    f.windFury = f.fury >= 100;
    f.windAim = false;
    f.windQ = f.input.aimQ | 0;
    f.cd = ATTACK_COOLDOWN / (f.speedMul || 1);
    this.events.push({ k: 'wind', i, fury: f.windFury, aimed: f.windAim, q: f.windQ });
    return true;
  }

  gridAimBladeFor(f) {
    const q = (((f.input.aimQ | 0) % 4) + 4) % 4;
    const row = (q >> 1) & 1;
    const col = q & 1;
    const s = col ? 1 : -1;
    const out = f.deflect > 0 ? 0.62 * (f.deflect / 0.7) : 0;
    const hx = 0.34;
    const hy = row ? 1.34 : 1.94;
    const hz = s * (0.26 - out);
    const near = this.nearestEnemy(f);
    const tx = near ? Math.max(0.6, near.dist - 0.3) : hx + 1.3;
    const ty = row ? 1.06 : 1.52;
    const tz = s * (0.2 - out);
    const dx = tx - hx;
    const dy = ty - hy;
    const dz = tz - hz;
    const l = Math.hypot(dx, dy, dz) || 1;
    return {
      hx,
      hy,
      hz,
      tx: hx + (dx / l) * SWORD_REACH,
      ty: hy + (dy / l) * SWORD_REACH,
      tz: hz + (dz / l) * SWORD_REACH
    };
  }

  gridWindBladeFor(f) {
    const q = (((f.windQ | 0) % 4) + 4) % 4;
    const s = q & 1 ? 1 : -1;
    const hx = 0.02;
    const hy = 1.98;
    const hz = s * 0.2;
    const dx = -0.34;
    const dy = 0.86;
    const dz = s * 0.28;
    const l = Math.hypot(dx, dy, dz) || 1;
    return {
      hx,
      hy,
      hz,
      tx: hx + (dx / l) * SWORD_REACH,
      ty: hy + (dy / l) * SWORD_REACH,
      tz: hz + (dz / l) * SWORD_REACH
    };
  }

  gridBeginSweep(f) {
    const fury = f.windFury;
    const aimed = f.windAim;
    const q = (((f.windQ | 0) % 4) + 4) % 4;
    const row = (q >> 1) & 1;
    const s = q & 1 ? 1 : -1;
    f.windFury = false;
    f.windAim = false;
    const near = this.nearestEnemy(f);
    const cur = f.blade || this.gridWindBladeFor(f);
    const fromH = { x: cur.hx, y: cur.hy, z: cur.hz };
    const fromT = { x: cur.tx, y: cur.ty, z: cur.tz };
    const ty = row ? 1.04 : 1.5;
    const toH = { x: 0.62, y: ty + 0.16, z: s * 0.12 };
    const reach = SWORD_REACH + (fury ? 0.14 : 0);
    let toT;
    let ctrl;
    if (near) {
      const d = near.dist;
      const ex = d + 0.22;
      const ey = ty - 0.08;
      const ez = s * 0.14;
      const dx = ex - toH.x;
      const dy = ey - toH.y;
      const dz = ez - toH.z;
      const l = Math.hypot(dx, dy, dz) || 1;
      toT = {
        x: toH.x + (dx / l) * reach,
        y: toH.y + (dy / l) * reach,
        z: toH.z + (dz / l) * reach
      };
      ctrl = {
        x: (fromT.x + toT.x) * 0.5 + 0.18,
        y: Math.max(fromT.y, toT.y) + 0.55,
        z: (fromT.z + toT.z) * 0.5 + s * 0.26
      };
    } else {
      toT = { x: toH.x + reach, y: ty - 0.1, z: s * 0.14 };
      ctrl = { x: 0.8, y: 2.8, z: s * 0.4 };
    }
    f.swing = {
      t: 0,
      dur: SWEEP_TIME / (f.speedMul || 1),
      fromH,
      toH,
      fromT,
      toT,
      ctrl,
      q,
      fury,
      aimed,
      landed: false,
      evaded: false,
      ended: false
    };
    this.events.push({ k: 'swing', i: f.idx, fury, aimed, q });
  }

  gridStepSwing(f, step) {
    const sw = f.swing;
    if (!sw) return;
    const sub = 2;
    for (let k = 0; k < sub; k++) {
      sw.t += step / sub;
      const p = Math.min(1, sw.t / sw.dur);
      const e = p * p * (3 - 2 * p);
      const hx = sw.fromH.x + (sw.toH.x - sw.fromH.x) * e;
      const hy = sw.fromH.y + (sw.toH.y - sw.fromH.y) * e;
      const hz = sw.fromH.z + (sw.toH.z - sw.fromH.z) * e;
      const u = 1 - p;
      const bx = u * u * sw.fromT.x + 2 * u * p * sw.ctrl.x + p * p * sw.toT.x;
      const by = u * u * sw.fromT.y + 2 * u * p * sw.ctrl.y + p * p * sw.toT.y;
      const bz = u * u * sw.fromT.z + 2 * u * p * sw.ctrl.z + p * p * sw.toT.z;
      const dx = bx - hx;
      const dy = by - hy;
      const dz = bz - hz;
      const l = Math.hypot(dx, dy, dz) || 1;
      const reach = SWORD_REACH + (sw.fury ? 0.14 : 0);
      f.blade = {
        hx,
        hy,
        hz,
        tx: hx + (dx / l) * reach,
        ty: hy + (dy / l) * reach,
        tz: hz + (dz / l) * reach
      };
      if (!sw.ended && !f.dead) this.gridSwingContacts(f, sw);
      if (f.swing !== sw) return;
    }
    if (sw.t >= sw.dur) {
      f.swing = null;
      if (!sw.landed && !sw.ended && !f.dead) this.gridReportMiss(f, sw);
    }
  }

  gridSwingContacts(f, sw) {
    if (sw.landed || sw.ended) return;
    const near = this.nearestEnemy(f);
    if (!near) return;
    const d = near.foe;
    const fwA = frameTo(f, d);
    f.fw = fwA;
    const b = f.blade;
    const a0 = localToWorldPoint(
      f,
      fwA,
      b.hx + (b.tx - b.hx) * 0.15,
      b.hy + (b.ty - b.hy) * 0.15,
      b.hz + (b.tz - b.hz) * 0.15
    );
    const a1 = localToWorldPoint(f, fwA, b.tx, b.ty, b.tz);
    const dNear = this.nearestEnemy(d);
    const fwB = dNear ? frameTo(d, dNear.foe) : fwA;
    d.fw = fwB;
    const db = d.blade;
    if (db) {
      const b0 = localToWorldPoint(
        d,
        fwB,
        db.hx + (db.tx - db.hx) * 0.15,
        db.hy + (db.ty - db.hy) * 0.15,
        db.hz + (db.tz - db.hz) * 0.15
      );
      const b1 = localToWorldPoint(d, fwB, db.tx, db.ty, db.tz);
      const hit = closestSegSeg(a0, a1, b0, b1);
      if (hit.d < BLADE_TOUCH) {
        const pt = {
          x: (hit.c1.x + hit.c2.x) * 0.5,
          y: (hit.c1.y + hit.c2.y) * 0.5,
          z: (hit.c1.z + hit.c2.z) * 0.5
        };
        if (d.swing && d.swing !== sw && !d.dead) this.gridResolveClash(f, d, sw, d.swing, pt);
        else this.gridResolveParry(f, d, sw, pt);
        return;
      }
    }
    const torso = closestSegSeg(
      a0,
      a1,
      { x: d.x, y: d.y + TORSO.lo, z: d.z },
      { x: d.x, y: d.y + TORSO.hi, z: d.z }
    );
    const head = closestSegSeg(
      a0,
      a1,
      { x: d.x, y: d.y + HEAD.lo, z: d.z },
      { x: d.x, y: d.y + HEAD.hi, z: d.z }
    );
    let pt = null;
    let gap = Infinity;
    if (torso.d < TORSO.r + BLADE_EDGE && torso.d < gap) {
      gap = torso.d;
      pt = torso.c1;
    }
    if (head.d < HEAD.r + BLADE_EDGE && head.d < gap) {
      gap = head.d;
      pt = head.c1;
    }
    if (!pt) return;
    if (Math.abs(d.y - f.y) > 1.1) return;
    if (d.invuln > 0) {
      sw.evaded = true;
      return;
    }
    this.gridResolveCut(f, d, sw, pt, fwA, fwB);
  }

  gridResolveCut(a, d, sw, pt, fwA, fwB) {
    const riposte = !sw.fury && a.riposte > 0;
    const dmg = this.hitDamage(d, (sw.fury ? FURY_DAMAGE : DAMAGE) + (riposte ? RIPOSTE_BONUS : 0));
    if (sw.fury) a.fury = 0;
    if (riposte) a.riposte = 0;
    sw.landed = true;
    d.hp = Math.max(0, d.hp - dmg);
    const ko = !this.endless && d.hp <= 0;
    if (this.endless && d.hp <= 0) d.hp = MAX_HP;
    d.stun = Math.max(d.stun, HIT_STUN);
    d.wind = 0;
    d.interrupted = true;
    d.swing = null;
    d.sliding = 0;
    d.dashTime = 0;
    d.invuln = 0;
    d.vy = Math.min(d.vy, 0);
    d.x += fwA.x * 0.34;
    d.z += fwA.z * 0.34;
    clampToArena(d);
    d.fury = Math.min(100, d.fury + (d.hp > 0 ? 10 : 0));
    if (!sw.fury) a.fury = Math.min(100, a.fury + 22);
    const rx = pt.x - d.x;
    const rz = pt.z - d.z;
    this.events.push({
      k: 'hit',
      i: a.idx,
      t: d.idx,
      dmg,
      fury: sw.fury,
      riposte,
      broke: false,
      q: sw.q,
      hp: round3(d.hp),
      ko,
      dx: fwA.x,
      dz: fwA.z,
      tx: round3(d.x),
      tz: round3(d.z),
      ty: round3(d.y),
      px: round3(pt.x),
      py: round3(pt.y),
      pz: round3(pt.z),
      wlx: round3(rx * fwB.x + rz * fwB.z),
      wly: round3(pt.y - d.y),
      wlz: round3(-rx * fwB.z + rz * fwB.x)
    });
    if (ko) {
      d.dead = true;
      d.vy = 0;
      this.events.push({ k: 'ko', i: d.idx, by: a.idx });
      if (!this.teamAlive(d.team)) {
        this.phase = 'over';
        this.winner = a.team;
      }
    }
  }

  gridResolveParry(a, d, sw, pt) {
    const perfect = d.parry > PARRY_TIME * 0.45;
    d.parry = 0;
    a.stun = Math.max(a.stun, perfect ? PARRY_STUN * 1.4 : PARRY_STUN * 0.85);
    a.wind = 0;
    a.interrupted = true;
    a.swing = null;
    a.deflect = 0.7;
    a.sliding = 0;
    a.dashTime = 0;
    const nx = a.x - d.x;
    const nz = a.z - d.z;
    const nl = Math.hypot(nx, nz) || 1;
    const push = perfect ? PARRY_PUSH * 1.35 : PARRY_PUSH;
    a.x += (nx / nl) * push;
    a.z += (nz / nl) * push;
    clampToArena(a);
    d.riposte = perfect ? RIPOSTE_TIME + 0.4 : RIPOSTE_TIME;
    d.fury = Math.min(100, d.fury + (perfect ? PARRY_FURY + 12 : PARRY_FURY - 6));
    sw.ended = true;
    this.events.push({
      k: 'parry',
      i: d.idx,
      a: a.idx,
      q: sw.q,
      perfect,
      tx: round3(d.x),
      tz: round3(d.z),
      ty: round3(d.y),
      px: round3(pt.x),
      py: round3(pt.y),
      pz: round3(pt.z)
    });
  }

  gridResolveClash(a, d, swA, swB, pt) {
    a.stun = Math.max(a.stun, CLASH_STUN);
    d.stun = Math.max(d.stun, CLASH_STUN);
    a.wind = 0;
    d.wind = 0;
    a.interrupted = true;
    d.interrupted = true;
    d.parry = 0;
    a.swing = null;
    d.swing = null;
    swA.ended = true;
    swB.ended = true;
    a.deflect = 0.7;
    d.deflect = 0.7;
    a.sliding = 0;
    d.sliding = 0;
    a.dashTime = 0;
    d.dashTime = 0;
    const dx = a.x - d.x;
    const dz = a.z - d.z;
    const dl = Math.hypot(dx, dz) || 1;
    a.x += (dx / dl) * CLASH_PUSH;
    a.z += (dz / dl) * CLASH_PUSH;
    d.x -= (dx / dl) * CLASH_PUSH;
    d.z -= (dz / dl) * CLASH_PUSH;
    clampToArena(a);
    clampToArena(d);
    a.fury = Math.min(100, a.fury + CLASH_FURY);
    d.fury = Math.min(100, d.fury + CLASH_FURY);
    this.events.push({
      k: 'clash',
      i: a.idx,
      t: d.idx,
      q: swA.q,
      tx: round3((a.x + d.x) / 2),
      tz: round3((a.z + d.z) / 2),
      ty: round3((a.y + d.y) / 2),
      px: round3(pt.x),
      py: round3(pt.y),
      pz: round3(pt.z)
    });
  }

  gridReportMiss(f, sw) {
    const near = this.nearestEnemy(f);
    if (!near) {
      this.events.push({ k: 'miss', i: f.idx, far: true, tx: round3(f.x), tz: round3(f.z), ty: 0 });
      return;
    }
    const t = near.foe;
    this.events.push({
      k: 'miss',
      i: f.idx,
      t: t.idx,
      evaded: !!sw.evaded,
      far: near.dist > 2.7,
      high: false,
      blocked: false,
      tx: round3(t.x),
      tz: round3(t.z),
      ty: round3(t.y)
    });
  }

  /* Old lane-based sword code, kept for reference.
  /// The resting guard: the blade points at the aimed lane on the rival.
  aimBladeFor(f) {
    const q = (((f.input.aimQ | 0) % 4) + 4) % 4;
    const row = (q >> 1) & 1;
    const col = q & 1;
    const s = col ? 1 : -1;
    // A blade that was just beaten aside swings wide before it comes back.
    const out = f.deflect > 0 ? 0.62 * (f.deflect / 0.7) : 0;
    const hx = 0.34;
    const hy = row ? 1.34 : 1.94;
    const hz = s * (0.26 - out);
    const near = this.nearestEnemy(f);
    const tx = near ? Math.max(0.6, near.dist - 0.3) : hx + 1.3;
    const ty = row ? 1.06 : 1.52;
    const tz = s * (0.2 - out);
    const dx = tx - hx;
    const dy = ty - hy;
    const dz = tz - hz;
    const l = Math.hypot(dx, dy, dz) || 1;
    return {
      hx,
      hy,
      hz,
      tx: hx + (dx / l) * SWORD_REACH,
      ty: hy + (dy / l) * SWORD_REACH,
      tz: hz + (dz / l) * SWORD_REACH
    };
  }

  /// The raised windup: the blade is drawn up and back before the cut.
  windBladeFor(f) {
    const q = (((f.windQ | 0) % 4) + 4) % 4;
    const s = q & 1 ? 1 : -1;
    const hx = 0.02;
    const hy = 1.98;
    const hz = s * 0.2;
    const dx = -0.34;
    const dy = 0.86;
    const dz = s * 0.28;
    const l = Math.hypot(dx, dy, dz) || 1;
    return {
      hx,
      hy,
      hz,
      tx: hx + (dx / l) * SWORD_REACH,
      ty: hy + (dy / l) * SWORD_REACH,
      tz: hz + (dz / l) * SWORD_REACH
    };
  }

  /// Starts the cut: the blade sweeps down from its raised pose through the
  /// aimed lane and out the far side of where the rival is standing now.
  beginSweep(f) {
    const fury = f.windFury;
    const aimed = f.windAim;
    const q = (((f.windQ | 0) % 4) + 4) % 4;
    const row = (q >> 1) & 1;
    const s = q & 1 ? 1 : -1;
    f.windFury = false;
    f.windAim = false;
    const near = this.nearestEnemy(f);
    const cur = f.blade || this.windBladeFor(f);
    const fromH = { x: cur.hx, y: cur.hy, z: cur.hz };
    const fromT = { x: cur.tx, y: cur.ty, z: cur.tz };
    const ty = row ? 1.04 : 1.5;
    const toH = { x: 0.62, y: ty + 0.16, z: s * 0.12 };
    const reach = SWORD_REACH + (fury ? 0.14 : 0);
    let toT;
    let ctrl;
    if (near) {
      const d = near.dist;
      const ex = d + 0.22;
      const ey = ty - 0.08;
      const ez = s * 0.14;
      const dx = ex - toH.x;
      const dy = ey - toH.y;
      const dz = ez - toH.z;
      const l = Math.hypot(dx, dy, dz) || 1;
      toT = {
        x: toH.x + (dx / l) * reach,
        y: toH.y + (dy / l) * reach,
        z: toH.z + (dz / l) * reach
      };
      ctrl = {
        x: (fromT.x + toT.x) * 0.5 + 0.18,
        y: Math.max(fromT.y, toT.y) + 0.55,
        z: (fromT.z + toT.z) * 0.5 + s * 0.26
      };
    } else {
      toT = { x: toH.x + reach, y: ty - 0.1, z: s * 0.14 };
      ctrl = { x: 0.8, y: 2.8, z: s * 0.4 };
    }
    f.swing = {
      t: 0,
      dur: SWEEP_TIME,
      fromH,
      toH,
      fromT,
      toT,
      ctrl,
      q,
      fury,
      aimed,
      landed: false,
      evaded: false,
      ended: false
    };
    this.events.push({ k: 'swing', i: f.idx, fury, aimed, q });
  }

  stepSwing(f, step) {
    const sw = f.swing;
    if (!sw) return;
    // Two samples per tick so a fast blade cannot jump clean through a guard.
    const sub = 2;
    for (let k = 0; k < sub; k++) {
      sw.t += step / sub;
      const p = Math.min(1, sw.t / sw.dur);
      const e = p * p * (3 - 2 * p);
      const hx = sw.fromH.x + (sw.toH.x - sw.fromH.x) * e;
      const hy = sw.fromH.y + (sw.toH.y - sw.fromH.y) * e;
      const hz = sw.fromH.z + (sw.toH.z - sw.fromH.z) * e;
      const u = 1 - p;
      const bx = u * u * sw.fromT.x + 2 * u * p * sw.ctrl.x + p * p * sw.toT.x;
      const by = u * u * sw.fromT.y + 2 * u * p * sw.ctrl.y + p * p * sw.toT.y;
      const bz = u * u * sw.fromT.z + 2 * u * p * sw.ctrl.z + p * p * sw.toT.z;
      const dx = bx - hx;
      const dy = by - hy;
      const dz = bz - hz;
      const l = Math.hypot(dx, dy, dz) || 1;
      const reach = SWORD_REACH + (sw.fury ? 0.14 : 0);
      f.blade = {
        hx,
        hy,
        hz,
        tx: hx + (dx / l) * reach,
        ty: hy + (dy / l) * reach,
        tz: hz + (dz / l) * reach
      };
      if (!sw.ended && !f.dead) this.swingContacts(f, sw);
      if (f.swing !== sw) return;
    }
    if (sw.t >= sw.dur) {
      f.swing = null;
      if (!sw.landed && !sw.ended && !f.dead) this.reportMiss(f, sw);
    }
  }

  /// Where the sweeping blade is right now, and what it touches.
  swingContacts(f, sw) {
    if (sw.landed || sw.ended) return;
    const near = this.nearestEnemy(f);
    if (!near) return;
    const d = near.foe;
    const fwA = frameTo(f, d);
    const b = f.blade;
    const a0 = localToWorldPoint(
      f,
      fwA,
      b.hx + (b.tx - b.hx) * 0.15,
      b.hy + (b.ty - b.hy) * 0.15,
      b.hz + (b.tz - b.hz) * 0.15
    );
    const a1 = localToWorldPoint(f, fwA, b.tx, b.ty, b.tz);

    // Blade against blade: whatever the other sword is doing, if the two
    // blades meet, metal rings.
    const dNear = this.nearestEnemy(d);
    const fwB = dNear ? frameTo(d, dNear.foe) : fwA;
    const db = d.blade;
    if (db) {
      const b0 = localToWorldPoint(
        d,
        fwB,
        db.hx + (db.tx - db.hx) * 0.15,
        db.hy + (db.ty - db.hy) * 0.15,
        db.hz + (db.tz - db.hz) * 0.15
      );
      const b1 = localToWorldPoint(d, fwB, db.tx, db.ty, db.tz);
      const hit = closestSegSeg(a0, a1, b0, b1);
      if (hit.d < BLADE_TOUCH) {
        const pt = {
          x: (hit.c1.x + hit.c2.x) * 0.5,
          y: (hit.c1.y + hit.c2.y) * 0.5,
          z: (hit.c1.z + hit.c2.z) * 0.5
        };
        if (d.swing && d.swing !== sw && !d.dead) this.resolveClash(f, d, sw, d.swing, pt);
        else this.resolveParry(f, d, sw, pt);
        return;
      }
    }

    // Blade against body: the edge has to reach the torso or the helmet.
    const torso = closestSegSeg(
      a0,
      a1,
      { x: d.x, y: d.y + TORSO.lo, z: d.z },
      { x: d.x, y: d.y + TORSO.hi, z: d.z }
    );
    const head = closestSegSeg(
      a0,
      a1,
      { x: d.x, y: d.y + HEAD.lo, z: d.z },
      { x: d.x, y: d.y + HEAD.hi, z: d.z }
    );
    let pt = null;
    let gap = Infinity;
    if (torso.d < TORSO.r + BLADE_EDGE && torso.d < gap) {
      gap = torso.d;
      pt = torso.c1;
    }
    if (head.d < HEAD.r + BLADE_EDGE && head.d < gap) {
      gap = head.d;
      pt = head.c1;
    }
    if (!pt) return;
    if (Math.abs(d.y - f.y) > 1.1) return;
    if (d.invuln > 0) {
      sw.evaded = true;
      return;
    }
    this.resolveCut(f, d, sw, pt, fwA, fwB);
  }

  resolveCut(a, d, sw, pt, fwA, fwB) {
    const riposte = !sw.fury && a.riposte > 0;
    const dmg = this.hitDamage(d, (sw.fury ? FURY_DAMAGE : DAMAGE) + (riposte ? RIPOSTE_BONUS : 0));
    if (sw.fury) a.fury = 0;
    if (riposte) a.riposte = 0;
    sw.landed = true;
    d.hp = Math.max(0, d.hp - dmg);
    const ko = !this.endless && d.hp <= 0;
    if (this.endless && d.hp <= 0) d.hp = MAX_HP;
    d.stun = Math.max(d.stun, HIT_STUN);
    d.wind = 0;
    d.interrupted = true;
    d.swing = null;
    d.sliding = 0;
    d.dashTime = 0;
    d.invuln = 0;
    d.vy = Math.min(d.vy, 0);
    d.x += fwA.x * 0.34;
    d.z += fwA.z * 0.34;
    clampToArena(d);
    d.fury = Math.min(100, d.fury + (d.hp > 0 ? 10 : 0));
    if (!sw.fury) a.fury = Math.min(100, a.fury + 22);
    // Where on the body the edge landed, in the target's own frame.
    const rx = pt.x - d.x;
    const rz = pt.z - d.z;
    const wlx = rx * fwB.x + rz * fwB.z;
    const wlz = -rx * fwB.z + rz * fwB.x;
    const wly = pt.y - d.y;
    this.events.push({
      k: 'hit',
      i: a.idx,
      t: d.idx,
      dmg,
      fury: sw.fury,
      riposte,
      broke: false,
      q: sw.q,
      hp: round3(d.hp),
      ko,
      dx: fwA.x,
      dz: fwA.z,
      tx: round3(d.x),
      tz: round3(d.z),
      ty: round3(d.y),
      px: round3(pt.x),
      py: round3(pt.y),
      pz: round3(pt.z),
      wlx: round3(wlx),
      wly: round3(wly),
      wlz: round3(wlz)
    });
    if (ko) {
      d.dead = true;
      d.vy = 0;
      this.events.push({ k: 'ko', i: d.idx, by: a.idx });
      if (!this.teamAlive(d.team)) {
        this.phase = 'over';
        this.winner = a.team;
      }
    }
  }

  resolveParry(a, d, sw, pt) {
    const perfect = d.parry > PARRY_TIME * 0.45;
    d.parry = 0;
    a.stun = Math.max(a.stun, perfect ? PARRY_STUN * 1.4 : PARRY_STUN * 0.85);
    a.wind = 0;
    a.interrupted = true;
    a.swing = null;
    a.deflect = 0.7;
    a.sliding = 0;
    a.dashTime = 0;
    const nx = a.x - d.x;
    const nz = a.z - d.z;
    const nl = Math.hypot(nx, nz) || 1;
    const push = perfect ? PARRY_PUSH * 1.35 : PARRY_PUSH;
    a.x += (nx / nl) * push;
    a.z += (nz / nl) * push;
    clampToArena(a);
    d.riposte = perfect ? RIPOSTE_TIME + 0.4 : RIPOSTE_TIME;
    d.fury = Math.min(100, d.fury + (perfect ? PARRY_FURY + 12 : PARRY_FURY - 6));
    sw.ended = true;
    this.events.push({
      k: 'parry',
      i: d.idx,
      a: a.idx,
      q: sw.q,
      perfect,
      tx: round3(d.x),
      tz: round3(d.z),
      ty: round3(d.y),
      px: round3(pt.x),
      py: round3(pt.y),
      pz: round3(pt.z)
    });
  }

  resolveClash(a, d, swA, swB, pt) {
    a.stun = Math.max(a.stun, CLASH_STUN);
    d.stun = Math.max(d.stun, CLASH_STUN);
    a.wind = 0;
    d.wind = 0;
    a.interrupted = true;
    d.interrupted = true;
    d.parry = 0;
    a.swing = null;
    d.swing = null;
    swA.ended = true;
    swB.ended = true;
    a.deflect = 0.7;
    d.deflect = 0.7;
    a.sliding = 0;
    d.sliding = 0;
    a.dashTime = 0;
    d.dashTime = 0;
    const dx = a.x - d.x;
    const dz = a.z - d.z;
    const dl = Math.hypot(dx, dz) || 1;
    a.x += (dx / dl) * CLASH_PUSH;
    a.z += (dz / dl) * CLASH_PUSH;
    d.x -= (dx / dl) * CLASH_PUSH;
    d.z -= (dz / dl) * CLASH_PUSH;
    clampToArena(a);
    clampToArena(d);
    a.fury = Math.min(100, a.fury + CLASH_FURY);
    d.fury = Math.min(100, d.fury + CLASH_FURY);
    this.events.push({
      k: 'clash',
      i: a.idx,
      t: d.idx,
      q: swA.q,
      tx: round3((a.x + d.x) / 2),
      tz: round3((a.z + d.z) / 2),
      ty: round3((a.y + d.y) / 2),
      px: round3(pt.x),
      py: round3(pt.y),
      pz: round3(pt.z)
    });
  }

  reportMiss(f, sw) {
    const near = this.nearestEnemy(f);
    if (!near) {
      this.events.push({ k: 'miss', i: f.idx, far: true, tx: round3(f.x), tz: round3(f.z), ty: 0 });
      return;
    }
    const t = near.foe;
    this.events.push({
      k: 'miss',
      i: f.idx,
      t: t.idx,
      evaded: !!sw.evaded,
      far: near.dist > 2.7,
      high: false,
      blocked: false,
      tx: round3(t.x),
      tz: round3(t.z),
      ty: round3(t.y)
    });
  }

  Legacy quadrant-only resolver, kept for reference.
  resolveStrike(i) {
    const a = this.fighters[i];
    const fury = a.windFury;
    const aimed = a.windAim;
    a.windFury = false;
    a.windAim = false;

    // Every swing gets its visual, whether or not it connects.
    const aimedQuad = a.windQ | 0;
    this.events.push({ k: 'swing', i, fury, aimed, q: aimedQuad });
    if (a.dead) return;

    // Pick the closest living enemy inside sword reach with a clear line.
    const range = ATTACK_RANGE + (aimed ? ATTACK_RANGE_AIM : 0) + (fury ? ATTACK_RANGE_FURY : 0);
    let d = null;
    let dist = Infinity;
    let nearest = null;
    let nearestDist = Infinity;
    for (const o of this.fighters) {
      if (o === a || o.team === a.team || o.dead) continue;
      const dO = Math.hypot(o.x - a.x, o.z - a.z);
      if (dO < nearestDist) {
        nearestDist = dO;
        nearest = o;
      }
      const dyo = Math.abs(o.y - a.y);
      if (o.invuln > 0 || dO > range || dyo > ATTACK_HEIGHT) continue;
      if (lineBlocked(a.x, a.z, a.y, o.x, o.z, o.y)) continue;
      if (dO < dist) {
        dist = dO;
        d = o;
      }
    }
    if (!d) {
      const t = nearest;
      if (!t) {
        this.events.push({ k: 'miss', i, far: true, tx: round3(a.x), tz: round3(a.z), ty: 0 });
        return;
      }
      const dist0 = Math.hypot(t.x - a.x, t.z - a.z);
      const dy0 = Math.abs(t.y - a.y);
      const far0 = dist0 > range;
      const high0 = dy0 > ATTACK_HEIGHT;
      const blocked0 = !far0 && !high0 && t.invuln <= 0 && lineBlocked(a.x, a.z, a.y, t.x, t.z, t.y);
      this.events.push({
        k: 'miss',
        i,
        t: t.idx,
        evaded: t.invuln > 0,
        far: far0,
        high: high0,
        blocked: blocked0,
        tx: round3(t.x),
        tz: round3(t.z),
        ty: round3(t.y)
      });
      return;
    }

    const dx = d.x - a.x;
    const dz = d.z - a.z;
    const nx = dist > 0.0001 ? dx / dist : a.team === 0 ? 1 : -1;
    const nz = dist > 0.0001 ? dz / dist : 0;
    // Answering a parried strike with a quick counter is a riposte: bonus damage.
    const riposte = !fury && a.riposte > 0;
    const dmg = this.hitDamage(d, (fury ? FURY_DAMAGE : DAMAGE) + (riposte ? RIPOSTE_BONUS : 0));
    if (fury) a.fury = 0;

    // Blade clash: both fighters swing at the same quadrant and their blades
    // meet — neither is cut, and both are knocked back off balance. Checked
    // before the parry so that two blades in motion always clash.
    const dAttacking = d.wind > 0 || this.striking.has(d.idx);
    if (dAttacking && (d.windQ | 0) === aimedQuad) {
      a.stun = Math.max(a.stun, CLASH_STUN);
      d.stun = Math.max(d.stun, CLASH_STUN);
      a.wind = 0;
      d.wind = 0;
      a.interrupted = true;
      d.interrupted = true;
      d.parry = 0;
      a.sliding = 0;
      d.sliding = 0;
      a.dashTime = 0;
      d.dashTime = 0;
      a.x -= nx * CLASH_PUSH;
      a.z -= nz * CLASH_PUSH;
      d.x += nx * CLASH_PUSH;
      d.z += nz * CLASH_PUSH;
      clampToArena(a);
      clampToArena(d);
      a.fury = Math.min(100, a.fury + CLASH_FURY);
      d.fury = Math.min(100, d.fury + CLASH_FURY);
      this.events.push({
        k: 'clash',
        i: a.idx,
        t: d.idx,
        q: aimedQuad,
        tx: round3((a.x + d.x) / 2),
        tz: round3((a.z + d.z) / 2),
        ty: round3((a.y + d.y) / 2)
      });
      return;
    }

    // Blade parry: the defender's blade is standing in the incoming line, so
    // the blades meet — no damage, the attacker is staggered and the defender
    // opens a riposte. A blade that only just moved into that line earns a
    // perfect parry; one that is still swinging is not in place in time.
    const dBladeInLine = (d.input.aimQ | 0) === aimedQuad;
    if (dBladeInLine && d.stun <= 0 && d.wind <= 0 && d.sliding <= 0 && d.dashTime <= 0) {
      const perfect = d.parry > PARRY_TIME * 0.45;
      d.parry = 0;
      a.stun = Math.max(a.stun, perfect ? PARRY_STUN * 1.4 : PARRY_STUN * 0.85);
      a.wind = 0;
      a.interrupted = true;
      a.sliding = 0;
      a.dashTime = 0;
      a.x -= nx * (perfect ? PARRY_PUSH * 1.35 : PARRY_PUSH);
      a.z -= nz * (perfect ? PARRY_PUSH * 1.35 : PARRY_PUSH);
      clampToArena(a);
      d.riposte = perfect ? RIPOSTE_TIME + 0.4 : RIPOSTE_TIME;
      d.fury = Math.min(100, d.fury + (perfect ? PARRY_FURY + 12 : PARRY_FURY - 6));
      this.events.push({
        k: 'parry',
        i: d.idx,
        a: a.idx,
        q: aimedQuad,
        perfect,
        tx: round3(d.x),
        tz: round3(d.z),
        ty: round3(d.y)
      });
      return;
    }

    // Raised guard blocks a normal strike: the attacker bounces off the blade,
    // while a fury strike smashes straight through the guard.
    let broke = false;
    if (isGuarding(d)) {
      if (!fury) {
        a.stun = Math.max(a.stun, 0.26);
        a.wind = 0;
        a.interrupted = true;
        a.sliding = 0;
        a.dashTime = 0;
        a.x -= nx * 0.36;
        a.z -= nz * 0.36;
        clampToArena(a);
        d.x += nx * 0.18;
        d.z += nz * 0.18;
        clampToArena(d);
        d.fury = Math.min(100, d.fury + 8);
        this.events.push({
          k: 'block',
          i: a.idx,
          t: d.idx,
          q: aimedQuad,
          tx: round3(d.x),
          tz: round3(d.z),
          ty: round3(d.y)
        });
        return;
      }
      broke = true;
      d.guardLock = 0.85;
      d.parry = 0;
    }

    d.hp = Math.max(0, d.hp - dmg);
    const ko = !this.endless && d.hp <= 0;
    if (this.endless && d.hp <= 0) d.hp = MAX_HP;
    if (riposte) a.riposte = 0;
    d.stun = Math.max(d.stun, HIT_STUN * (broke ? 1.4 : 1));
    d.wind = 0;
    d.interrupted = true;
    d.sliding = 0;
    d.dashTime = 0;
    d.invuln = 0;
    d.vy = Math.min(d.vy, 0);
    d.x += nx * 0.34;
    d.z += nz * 0.34;
    clampToArena(d);
    d.fury = Math.min(100, d.fury + (d.hp > 0 ? 10 : 0));
    if (!fury) a.fury = Math.min(100, a.fury + 22);

    this.events.push({
      k: 'hit',
      i,
      t: d.idx,
      dmg,
      fury,
      riposte,
      broke,
      q: aimedQuad,
      hp: round3(d.hp),
      ko,
      dx: nx,
      dz: nz,
      tx: round3(d.x),
      tz: round3(d.z),
      ty: round3(d.y)
    });
    if (ko) {
      d.dead = true;
      d.vy = 0;
      this.events.push({ k: 'ko', i: d.idx, by: a.idx });
      if (!this.teamAlive(d.team)) {
        this.phase = 'over';
        this.winner = a.team;
      }
    }
  }
  */

  /// Compact wire form of one fighter. Order is shared with FightScene.
  packFighter(f) {
    return [
      round3(f.x),
      round3(f.z),
      round3(f.y),
      round3(f.vy),
      Math.round(f.hp),
      Math.round(f.fury),
      round3(f.wind),
      f.windFury ? 1 : 0,
      f.windAim ? 1 : 0,
      round3(f.stun),
      round3(f.cd),
      f.dead ? 1 : 0,
      round3(f.sliding),
      round3(f.slideCd),
      round3(f.dashTime),
      round3(f.dashCd),
      round3(f.invuln),
      round3(f.vx),
      round3(f.vz),
      f.input.aim ? 1 : 0,
      (f.wind > 0 ? f.windQ : f.input.aimQ) | 0,
      round3(f.parry),
      round3(f.parryCd),
      round3(f.riposte),
      f.input.guard && !f.dead ? 1 : 0,
      // The sword's live hilt and tip in the fighter's own local space.
      round3(f.blade.hx),
      round3(f.blade.hy),
      round3(f.blade.hz),
      round3(f.blade.tx),
      round3(f.blade.ty),
      round3(f.blade.tz)
    ];
  }

  snapshotExtra() {
    return {
      ph: this.phase,
      cd: Math.round(this.countdown),
      w: this.winner === null ? -1 : this.winner,
      ps: this.paused ? 1 : 0
    };
  }
}

/// Computer rival for solo play (freehand): a measured fencer. It guards a
/// line, circles at blade range, reads where the player's blade is and cuts
/// for the open line with a wind-up and one committed sweep, and brings its
/// blade across to meet an incoming edge instead of swinging at nothing.
export class DuelAI {
  constructor(level = 'normal') {
    this.index = 1;
    // 'omega' is the very hard robot: quicker hands, tighter footwork, nearly
    // every incoming cut parried, feints, and a riposte the moment it parries.
    // 'blitz' is the ultra-fast robot: the same ruthless head on a body that
    // moves, turns its blade and cuts at a blur.
    this.blitz = level === 'blitz';
    this.hard = level === 'omega' || this.blitz;
    this.reset();
  }

  reset() {
    const hard = this.hard;
    const blitz = this.blitz;
    this.strafeDir = 1;
    this.strafeSwitch = 1.2 + Math.random();
    this.state = 'measure'; // measure | windup | cut | recover
    // Every robot is 40% sharper than it used to be: it thinks faster, tells
    // for less time and recovers sooner.
    this.timer =
      (blitz ? 0.16 : hard ? 0.32 : 0.8) + Math.random() * (blitz ? 0.16 : hard ? 0.3 : 0.6);
    this.tx = 0.92;
    this.ty = 1.45;
    this.tz = 0.3;
    this.guardSide = Math.random() < 0.5 ? -1 : 1;
    this.cutSide = 1;
    this.cutY = 1.4;
    this.cutHigh = Math.random() < 0.5;
    this.think =
      (blitz ? 0.18 : hard ? 0.34 : 0.9) + Math.random() * (blitz ? 0.2 : hard ? 0.32 : 0.7);
    this.react = 0;
    this.wasCutting = false;
    this.willParry = true;
    this.willDodge = false;
    this.feinted = false;
    this.lastFoeX = null;
    this.lastFoeZ = null;
    this.foeStill = 0;
  }

  update(dt, sim) {
    if (sim.phase !== 'fight') return;
    const hard = this.hard;
    const blitz = this.blitz;
    const me = sim.fighters[this.index];
    const foe = sim.fighters[1 - this.index];
    if (me.dead || foe.dead) {
      sim.setInput(this.index, 0, 0, 0.92, 1.45, 0.2);
      return;
    }
    const dx = foe.x - me.x;
    const dz = foe.z - me.z;
    const dist = Math.hypot(dx, dz) || 0.001;
    const ux = dx / dist;
    const uz = dz / dist;
    const rx = -uz;
    const rz = ux;

    // Watch whether the player is just standing there: a fencer punishes a
    // static guard instead of dancing around it.
    if (this.lastFoeX !== null) {
      const pace = Math.hypot(foe.x - this.lastFoeX, foe.z - this.lastFoeZ) / Math.max(dt, 0.001);
      this.foeStill =
        pace < 1.2 && (foe.tipLocalSpeed ?? foe.tipSpeed ?? 0) < 1.2 ? this.foeStill + dt : 0;
    }
    this.lastFoeX = foe.x;
    this.lastFoeZ = foe.z;
    const foePassive = this.foeStill > 0.5;

    this.strafeSwitch -= dt;
    if (this.strafeSwitch <= 0) {
      this.strafeDir = Math.random() < 0.5 ? -1 : 1;
      this.strafeSwitch = 1.0 + Math.random() * 1.4;
    }
    this.timer -= dt;
    this.think -= dt;
    this.react = Math.max(0, this.react - dt);

    // Where the player's blade is, in my own frame (x toward them, z my right).
    const blade = this.bladeInLocal(me, foe);
    const foeCutting =
      (foe.tipLocalSpeed ?? foe.tipSpeed) > (blitz ? 0.78 : hard ? 0.92 : 1.2) &&
      dist < (blitz ? 3.6 : hard ? 3.4 : 3.1);
    if (foeCutting && !this.wasCutting) {
      // One reaction per incoming cut: meet the edge, or step away from it.
      this.willParry = Math.random() < (blitz ? 0.97 : hard ? 0.94 : 0.84);
      this.willDodge =
        !this.willParry && me.dashCd <= 0 && Math.random() < (blitz ? 0.85 : hard ? 0.8 : 0.62);
      this.react = blitz ? 0.42 : hard ? 0.36 : 0.3;
    }
    if (foeCutting) this.react = Math.max(this.react, blitz ? 0.28 : hard ? 0.24 : 0.19);
    this.wasCutting = foeCutting;
    if (this.willDodge && foeCutting && me.dashCd <= 0 && dist < 2.3) {
      this.willDodge = false;
      sim.tryDash(this.index);
    }

    // --- footwork: keep blade measure, circle, and step in on a cut --------
    let forward = 0;
    let strafe = this.strafeDir * 0.7;
    if (hard) {
      // Omega holds a tighter measure, just inside its own cut reach.
      if (dist > 2.1) forward = 1;
      else if (dist > 1.92) forward = 0.45;
      else if (dist < 1.56) forward = -0.95;
      else if (dist < 1.78) forward = -0.35;
    } else if (dist > 2.2) forward = 1;
    else if (dist > 1.98) forward = 0.4;
    else if (dist < 1.6) forward = -0.9;
    else if (dist < 1.85) forward = -0.3;

    const cover = obstacleAhead(me.x, me.z, ux, uz, 1.15);
    if (cover) {
      strafe = this.strafeDir;
      forward = Math.min(forward, cover.h > 1.4 ? 0.2 : 0.5);
    }
    const radius = Math.hypot(me.x, me.z);
    if (radius > ARENA_RADIUS - 1.5) {
      const cX = -me.x / radius;
      const cZ = -me.z / radius;
      const fIn = cX * ux + cZ * uz;
      const sIn = cX * rx + cZ * rz;
      forward = forward * 0.3 + fIn;
      strafe = strafe * 0.3 + sIn;
      if (radius > ARENA_RADIUS - 0.5) {
        forward = fIn;
        strafe = sIn;
      }
    }

    const blocked = lineBlocked(me.x, me.z, me.y, foe.x, foe.z, foe.y);
    const sameLevel = Math.abs(me.y - foe.y) < 0.45;
    const inRange = !blocked && sameLevel && dist > 1.35 && dist < 2.4;
    const canStart = me.stun <= 0 && foe.invuln <= 0 && inRange;

    // Is the player open? Their blade is off the centre line, low or high,
    // they are recovering from their own cut, or they are staggered.
    const bladeOffLine =
      Math.abs(blade.z) > (blitz ? 0.1 : hard ? 0.13 : 0.19) ||
      blade.y > (blitz ? 1.86 : hard ? 1.9 : 1.96) ||
      blade.y < (blitz ? 1.1 : hard ? 1.04 : 0.98);
    const playerOpen =
      bladeOffLine || foe.cutCd > 0.1 || foe.stun > 0 || me.riposte > 0 || foePassive;

    // Where to meet an incoming edge: in front of my body, on the player's line.
    const meet = {
      x: Math.max(hard ? 0.52 : 0.48, Math.min(1.15, blade.x * (blitz ? 0.62 : hard ? 0.58 : 0.55))),
      y: Math.max(0.85, Math.min(2.0, blade.y)),
      z: Math.max(-0.88, Math.min(0.88, blade.z * (blitz ? 0.99 : hard ? 0.96 : 0.9)))
    };

    if (me.stun > 0) {
      // Staggered: the blade sags back to a plain guard.
      this.state = 'measure';
      this.timer = Math.max(this.timer, blitz ? 0.07 : hard ? 0.11 : 0.18);
      this.tx = 0.9;
      this.ty = 1.42;
      this.tz = this.guardSide * 0.25;
    } else if (this.state === 'measure') {
      if (this.react > 0 && this.willParry) {
        // Bring the blade across to meet the edge.
        const k = blitz ? 0.98 : hard ? 0.9 : 0.72;
        this.tx += (meet.x - this.tx) * k;
        this.ty += (meet.y - this.ty) * k;
        this.tz += (meet.z - this.tz) * k;
      } else {
        // Hold an en-garde line between the player and my body.
        const gx = 0.92;
        const gy = 1.45;
        const gz = this.guardSide * 0.32;
        const k = blitz ? 0.5 : hard ? 0.4 : 0.3;
        this.tx += (gx - this.tx) * k;
        this.ty += (gy - this.ty) * k;
        this.tz += (gz - this.tz) * k;
      }
      if (canStart && (playerOpen || this.think <= 0)) {
        // Pick the open line: away from the player's blade, high if it is low.
        const edge = blitz ? 0.07 : hard ? 0.1 : 0.12;
        const side = blade.z > edge ? -1 : blade.z < -edge ? 1 : this.guardSide > 0 ? -1 : 1;
        this.cutSide = side;
        if (blade.y > 1.6) this.cutY = 1.15;
        else if (blade.y < 1.2) this.cutY = 1.58;
        else {
          // The blade sits on the centre line: cut above it or below it, taking
          // turns so a still guard never knows where the next edge comes from.
          this.cutHigh = !this.cutHigh;
          this.cutY = this.cutHigh ? 1.72 : 1.08;
        }
        this.state = 'windup';
        this.feinted = false;
        this.timer =
          (blitz ? 0.055 : hard ? 0.105 : 0.19) + Math.random() * (blitz ? 0.025 : hard ? 0.03 : 0.045);
      }
    } else if (this.state === 'windup') {
      // Draw the blade back on the far side of the intended cut, stepping in.
      const wx = 0.44;
      const wy = this.cutY + 0.52;
      const wz = -this.cutSide * 1.05;
      const k = blitz ? 0.75 : hard ? 0.55 : 0.35;
      this.tx += (wx - this.tx) * k;
      this.ty += (wy - this.ty) * k;
      this.tz += (wz - this.tz) * k;
      forward += blitz ? 0.6 : hard ? 0.45 : 0.3;
      if (this.timer <= 0) {
        if (!this.feinted && Math.random() < (blitz ? 0.55 : hard ? 0.42 : 0.18)) {
          // Feint: draw back to the other side once before the real sweep.
          this.feinted = true;
          this.cutSide = -this.cutSide;
          this.timer = blitz ? 0.06 : hard ? 0.09 : 0.14;
          this.ty = this.cutY + 0.3;
        } else {
          this.state = 'cut';
          this.timer = blitz ? 0.08 : hard ? 0.11 : 0.15;
          // One committed sweep through the open point on the player's body.
          this.tx = Math.max(1.0, Math.min(2.3, dist - 0.05));
          this.ty = this.cutY;
          this.tz = this.cutSide * (blitz ? 0.78 : hard ? 0.7 : 0.62);
        }
      }
    } else if (this.state === 'cut') {
      // Committed: the edge travels through the target and stops there.
      forward += blitz ? 1.0 : hard ? 0.9 : 0.78;
      if (this.timer <= 0) {
        this.state = 'recover';
        let rec = blitz ? 0.07 : hard ? 0.16 : 0.28;
        // No need to gather the blade when the rival cannot answer.
        if (foePassive || foe.stun > 0) rec *= 0.65;
        this.timer = rec;
      }
    } else {
      // Recover: bring the blade back to guard and reset the measure.
      const gx = 0.92;
      const gy = 1.45;
      const gz = this.guardSide * 0.32;
      const k = blitz ? 0.7 : hard ? 0.52 : 0.36;
      this.tx += (gx - this.tx) * k;
      this.ty += (gy - this.ty) * k;
      this.tz += (gz - this.tz) * k;
      forward = Math.min(forward, blitz ? -0.05 : hard ? -0.1 : -0.25);
      if (this.timer <= 0) {
        this.state = 'measure';
        this.think =
          (blitz ? 0.08 : hard ? 0.3 : 0.8) + Math.random() * (blitz ? 0.2 : hard ? 0.4 : 0.9);
        if (foe.stun > 0) this.think = Math.min(this.think, blitz ? 0.05 : hard ? 0.1 : 0.2);
        this.guardSide = Math.random() < 0.5 ? -1 : 1;
      }
    }

    sim.setInput(this.index, forward, strafe, this.tx, this.ty, this.tz);
  }

  /// The player's blade tip in my own frame (x toward them, z to my right).
  bladeInLocal(me, foe) {
    const fx = foe.x - me.x;
    const fz = foe.z - me.z;
    const d = Math.hypot(fx, fz) || 0.001;
    const ux = fx / d;
    const uz = fz / d;
    const tip = foe.tipW;
    if (!tip) return { x: d, y: 1.4, z: 0 };
    const ox = tip.x - me.x;
    const oz = tip.z - me.z;
    return {
      x: ox * ux + oz * uz,
      y: tip.y - me.y,
      z: -ox * uz + oz * ux
    };
  }
}

/// Computer rival for the grid duel: it orbits at sword range, slides its
/// blade into the player's lane to parry, dodges aside, and telegraphs its own
/// cuts by pointing the blade at a lane before it swings.
export class DuelAIGrid {
  constructor(level = 'normal') {
    this.index = 1;
    // 'omega' cuts the lane the player is not covering, parries almost every
    // strike, tells for far less time and counters the instant it parries.
    // 'blitz' does all that at a blur: faster cuts, shorter tells, quicker
    // footwork and a sweeping blade that crosses the lane in a flash.
    this.blitz = level === 'blitz';
    this.hard = level === 'omega' || this.blitz;
    this.reset();
  }

  reset() {
    const hard = this.hard;
    const blitz = this.blitz;
    this.strafeDir = 1;
    this.strafeSwitch = 1.1 + Math.random();
    this.attackThink = blitz ? 0.14 : hard ? 0.28 : 0.55;
    this.dodgeAt = null;
    this.dodgePlan = null;
    this.parryLine = 0;
    this.seenWind = false;
    this.tellTimer = 0;
    this.aimQ = 0;
    this.aimThink = blitz ? 0.14 : hard ? 0.2 : 0.34;
  }

  /// Which lane to hold or cut. Every robot now prefers the lane the player is
  /// not guarding; the easier ones still take the guarded lane now and then.
  pickLine(foe) {
    const guard = (((foe.input.aimQ | 0) % 4) + 4) % 4;
    const covered = mirrorQ(guard);
    const open = [0, 1, 2, 3].filter((q) => q !== covered);
    if (!this.hard && Math.random() < 0.5) return Math.floor(Math.random() * 4);
    return open[Math.floor(Math.random() * open.length)];
  }

  update(dt, sim) {
    if (sim.phase !== 'fight') return;
    const hard = this.hard;
    const blitz = this.blitz;
    const me = sim.fighters[this.index];
    const foe = sim.fighters[1 - this.index];
    if (me.dead || foe.dead) {
      sim.gridSetInput(this.index, 0, 0, this.aimQ);
      return;
    }
    const dx = foe.x - me.x;
    const dz = foe.z - me.z;
    const dist = Math.hypot(dx, dz) || 0.001;
    const tx = dx / dist;
    const tz = dz / dist;
    const rx = -tz;
    const rz = tx;
    const setIn = (fwd, str) => sim.gridSetInput(this.index, fwd, str, this.aimQ);

    this.strafeSwitch -= dt;
    if (this.strafeSwitch <= 0) {
      this.strafeDir = Math.random() < 0.5 ? -1 : 1;
      this.strafeSwitch = 0.9 + Math.random() * 1.3;
    }
    this.attackThink -= dt;
    this.aimThink -= dt;
    let tellDone = false;
    if (this.tellTimer > 0) {
      this.tellTimer -= dt;
      if (this.tellTimer <= 0) {
        this.tellTimer = 0;
        tellDone = true;
      }
    }

    // Rest the blade on a new line now and then; the rival sees it as red.
    // Never abandon the line while the player's cut is already on its way.
    const busy = foe.wind > 0 || !!foe.swing;
    if (!tellDone && !busy && this.tellTimer <= 0 && this.aimThink <= 0) {
      this.aimThink = blitz
        ? 0.26 + Math.random() * 0.08
        : hard
          ? 0.5 + Math.random() * 0.1
          : 1.0 + Math.random() * 0.15;
      this.aimQ = this.pickLine(foe);
    }

    // Read the player's windup: slide the blade into their lane to parry, or evade.
    if (foe.wind > 0 && !this.seenWind) {
      this.seenWind = true;
      if (dist < (blitz ? 3.4 : hard ? 3.2 : 2.95) && Math.random() < (blitz ? 0.98 : hard ? 0.95 : 0.68)) {
        if (Math.random() < (blitz ? 0.95 : hard ? 0.9 : 0.78)) {
          this.dodgePlan = 'parry';
          // Sometimes wait late for a perfect parry, usually come in good time.
          this.dodgeAt =
            ATTACK_WINDUP * (Math.random() < (blitz ? 0.7 : hard ? 0.6 : 0.45) ? 0.74 : 0.3);
          // To meet the player's cut, the AI's own lane is the mirror of it.
          this.parryLine = mirrorQ(foe.windQ | 0);
        } else if (me.dashCd <= 0 && dist < 2.7) {
          this.dodgePlan = 'dash';
          this.dodgeAt = Math.max(0.05, ATTACK_WINDUP * 0.42);
        }
      }
    }
    if (foe.wind <= 0) this.seenWind = false;

    if (this.dodgeAt !== null) {
      this.dodgeAt -= dt;
      if (this.dodgeAt <= 0) {
        this.dodgeAt = null;
        if (this.dodgePlan === 'parry') {
          // Drop the blade into the incoming lane; that is what parries it.
          this.aimQ = this.parryLine;
          this.aimThink = Math.max(this.aimThink, blitz ? 0.55 : hard ? 0.9 : 0.9);
          this.attackThink = blitz ? 0.04 : hard ? 0.08 : 0.18;
        } else if (this.dodgePlan === 'dash') {
          sim.gridSetInput(this.index, -0.75, this.strafeDir, this.aimQ);
          sim.tryDash(this.index);
        }
      }
    }

    // Keep sword range while orbiting, never hugging the player.
    let forward = 0;
    let strafe = this.strafeDir * 0.82;
    if (dist > 2.35) forward = 1;
    else if (dist > 2.08) forward = 0.5;
    else if (dist < 1.65) forward = -0.95;
    else if (dist < 1.88) forward = -0.35;
    else forward = 0;

    // Notice cover ahead: circle around props rather than running into them.
    const cover = obstacleAhead(me.x, me.z, tx, tz, 1.15);
    if (cover) {
      strafe = this.strafeDir;
      forward = Math.min(forward, cover.h > 1.4 ? 0.2 : 0.5);
    }

    // Stay inside the big arena: steer back toward the centre near the rail.
    const radius = Math.hypot(me.x, me.z);
    if (radius > ARENA_RADIUS - 1.5) {
      const cX = -me.x / radius;
      const cZ = -me.z / radius;
      const fIn = cX * tx + cZ * tz;
      const sIn = cX * rx + cZ * rz;
      forward = forward * 0.3 + fIn * 1.0;
      strafe = strafe * 0.3 + sIn * 1.0;
      if (radius > ARENA_RADIUS - 0.5) {
        forward = fIn;
        strafe = sIn;
      }
    }

    const sameLevel = Math.abs(me.y - foe.y) < 0.45;
    const blocked = lineBlocked(me.x, me.z, me.y, foe.x, foe.z, foe.y);
    const canCut =
      me.stun <= 0 &&
      me.wind <= 0 &&
      me.cd <= 0 &&
      foe.invuln <= 0 &&
      dist > 1.05 &&
      sameLevel &&
      !blocked;
    if (this.tellTimer <= 0) {
      if (tellDone) {
        // The tell is over: the cut lands now if the rival is still in reach.
        if (canCut && dist < (hard ? 2.55 : 2.5)) {
          setIn(forward, strafe);
          sim.gridStrike(this.index);
          this.attackThink = Math.max(
            this.attackThink,
            blitz ? 0.1 + Math.random() * 0.14 : hard ? 0.28 + Math.random() * 0.32 : 0.75 + Math.random() * 0.6
          );
        }
      } else if (this.attackThink <= 0 && canCut && dist < 2.35 && !busy) {
        // Telegraph: the blade swings to the chosen lane first, then cuts.
        this.aimQ = this.pickLine(foe);
        this.aimThink = Math.max(this.aimThink, blitz ? 0.45 : hard ? 0.65 : 0.85);
        this.tellTimer = blitz ? 0.1 : hard ? 0.16 : 0.34;
      }
    }

    if (blocked && dist < 3.2) {
      // Circle around cover toward the rival.
      strafe = this.strafeDir;
      forward = 0.55;
    }

    setIn(forward, strafe);
  }
}
