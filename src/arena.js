// Layout of the big cyberpunk fight arena: a generous circular platform with
// solid cover props. Shared by the simulation (collision, line of sight) and
// the 3D renderer (geometry), so what you see is exactly what blocks you.

export const ARENA_RADIUS = 8.8;

export const OBSTACLES = [
  // Cargo stacks around the middle ring.
  { x: -3.7, z: -3.1, r: 1.0, h: 1.9, type: 'crate', neon: 0x4ff2ff },
  { x: 3.7, z: 3.1, r: 1.0, h: 1.9, type: 'crate', neon: 0xff4fd8 },
  { x: -3.5, z: 3.3, r: 0.86, h: 1.6, type: 'crate', neon: 0xffd166 },
  { x: 3.5, z: -3.3, r: 0.86, h: 1.6, type: 'crate', neon: 0x8a5cff },
  // Tall energy pylons framing the outer lanes.
  { x: 0, z: -5.9, r: 0.58, h: 4.6, type: 'pylon', neon: 0x4ff2ff },
  { x: 0, z: 5.9, r: 0.58, h: 4.6, type: 'pylon', neon: 0xff4fd8 },
  { x: -6.5, z: 0.5, r: 0.58, h: 4.6, type: 'pylon', neon: 0xffd166 },
  { x: 6.5, z: -0.5, r: 0.58, h: 4.6, type: 'pylon', neon: 0x8a5cff },
  // Low holo barriers — jumpable with a well-timed leap.
  { x: -1.9, z: -4.9, r: 0.95, h: 0.95, type: 'barrier', neon: 0x4ff2ff },
  { x: 1.9, z: 4.9, r: 0.95, h: 0.95, type: 'barrier', neon: 0xff4fd8 },
  { x: -5.5, z: -2.6, r: 0.95, h: 1.05, type: 'barrier', neon: 0xffd166 },
  { x: 5.5, z: 2.6, r: 0.95, h: 1.05, type: 'barrier', neon: 0x4ff2ff }
];

export const START_X = 3.0;

/// Pushes a fighter out of any obstacle it is standing inside. Fighters that
/// are above the top of a prop (mid-jump) pass over it freely.
export function resolveObstacles(f) {
  for (let i = 0; i < OBSTACLES.length; i++) {
    const o = OBSTACLES[i];
    if (f.y > o.h - 0.06) continue;
    const dx = f.x - o.x;
    const dz = f.z - o.z;
    const minD = o.r * 0.82 + 0.34;
    const d = Math.hypot(dx, dz);
    if (d < minD) {
      const nx = d > 0.0001 ? dx / d : 1;
      const nz = d > 0.0001 ? dz / d : 0;
      f.x = o.x + nx * minD;
      f.z = o.z + nz * minD;
      const into = f.vx * nx + f.vz * nz;
      if (into < 0) {
        f.vx -= nx * into;
        f.vz -= nz * into;
      }
    }
  }
}

/// True when a tall prop stands between two fighters at strike height.
export function lineBlocked(ax, az, ay, bx, bz, by) {
  // Jumping high clears the cover.
  if (ay > 0.85 && by > 0.85) return false;
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  if (len2 < 1e-6) return false;
  for (let i = 0; i < OBSTACLES.length; i++) {
    const o = OBSTACLES[i];
    if (o.h < 1.3) continue;
    let t = ((o.x - ax) * dx + (o.z - az) * dz) / len2;
    t = Math.max(0.08, Math.min(0.92, t));
    const px = ax + dx * t;
    const pz = az + dz * t;
    const d = Math.hypot(px - o.x, pz - o.z);
    if (d < o.r * 0.78) return true;
  }
  return false;
}

/// Brief steering probe used by the AI to notice cover ahead.
export function obstacleAhead(x, z, tx, tz, reach = 1.0) {
  const px = x + tx * reach;
  const pz = z + tz * reach;
  for (let i = 0; i < OBSTACLES.length; i++) {
    const o = OBSTACLES[i];
    if (Math.hypot(px - o.x, pz - o.z) < o.r * 0.82 + 0.5) return o;
  }
  return null;
}
