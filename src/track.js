// The circuit: a closed loop through a handful of waypoints, sampled into a
// dense polyline the cars can measure themselves against, plus the painter
// that bakes the road surface into a single texture.

export const TRACK = {
  halfWidth: 110,
  waypoints: [
    { x: 640, y: 1420 },
    { x: 430, y: 1090 },
    { x: 520, y: 730 },
    { x: 810, y: 480 },
    { x: 1200, y: 450 },
    { x: 1440, y: 720 },
    { x: 1700, y: 940 },
    { x: 2060, y: 800 },
    { x: 2330, y: 1010 },
    { x: 2280, y: 1370 },
    { x: 1930, y: 1560 },
    { x: 1560, y: 1420 },
    { x: 1220, y: 1580 },
    { x: 890, y: 1650 }
  ]
};

// The world rectangle the track texture covers. Everything outside it shows
// the camera's grass background, which is the same colour, so the edge is
// invisible.
const WORLD = { x: -300, y: -300, width: 3400, height: 2700 };
const PIXEL_SCALE = 0.5;

export function buildTrack(waypoints, step = 14) {
  const n = waypoints.length;
  const points = [];

  // Closed Catmull-Rom through every waypoint, sampled every `step` pixels.
  for (let i = 0; i < n; i++) {
    const p0 = waypoints[(i - 1 + n) % n];
    const p1 = waypoints[i];
    const p2 = waypoints[(i + 1) % n];
    const p3 = waypoints[(i + 2) % n];
    const segLength = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const steps = Math.max(2, Math.round(segLength / step));

    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const t2 = t * t;
      const t3 = t2 * t;
      points.push({
        x:
          0.5 *
          (2 * p1.x +
            (-p0.x + p2.x) * t +
            (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
            (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
        y:
          0.5 *
          (2 * p1.y +
            (-p0.y + p2.y) * t +
            (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
            (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3)
      });
    }
  }

  const count = points.length;
  const angles = new Array(count);
  let length = 0;
  for (let i = 0; i < count; i++) {
    const a = points[i];
    const b = points[(i + 1) % count];
    angles[i] = Math.atan2(b.y - a.y, b.x - a.x);
    length += Math.hypot(b.x - a.x, b.y - a.y);
  }

  const nearest = (x, y) => {
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < count; i++) {
      const p = points[i];
      const dx = x - p.x;
      const dy = y - p.y;
      const d = dx * dx + dy * dy;
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    const p = points[best];
    return {
      index: best,
      x: p.x,
      y: p.y,
      angle: angles[best],
      distance: Math.sqrt(bestDist)
    };
  };

  return { points, angles, count, length, halfWidth: TRACK.halfWidth, nearest };
}

export function addTrackTexture(scene, track) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(WORLD.width * PIXEL_SCALE);
  canvas.height = Math.round(WORLD.height * PIXEL_SCALE);
  const ctx = canvas.getContext('2d');

  // Grass base.
  ctx.fillStyle = '#16382a';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.save();
  ctx.scale(PIXEL_SCALE, PIXEL_SCALE);
  ctx.translate(-WORLD.x, -WORLD.y);

  // Mown patches so the grass has some texture.
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let i = 0; i < 160; i++) {
    const x = WORLD.x + rand() * WORLD.width;
    const y = WORLD.y + rand() * WORLD.height;
    const r = 30 + rand() * 80;
    ctx.fillStyle = i % 2 ? 'rgba(18, 66, 45, 0.55)' : 'rgba(32, 96, 64, 0.45)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const centreline = new Path2D();
  centreline.moveTo(track.points[0].x, track.points[0].y);
  for (let i = 1; i < track.count; i++) {
    centreline.lineTo(track.points[i].x, track.points[i].y);
  }
  centreline.closePath();

  const roadWidth = track.halfWidth * 2;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'butt';

  // Dark shoulder, then white kerb with red stripes, then asphalt.
  ctx.strokeStyle = '#0d2233';
  ctx.lineWidth = roadWidth + 34;
  ctx.stroke(centreline);

  ctx.strokeStyle = '#eef2f6';
  ctx.lineWidth = roadWidth + 20;
  ctx.stroke(centreline);

  ctx.strokeStyle = '#d92b3a';
  ctx.setLineDash([52, 52]);
  ctx.stroke(centreline);
  ctx.setLineDash([]);

  ctx.strokeStyle = '#2c313a';
  ctx.lineWidth = roadWidth;
  ctx.stroke(centreline);

  // Faint centre dashes.
  ctx.strokeStyle = 'rgba(240, 244, 248, 0.3)';
  ctx.lineWidth = 6;
  ctx.setLineDash([28, 44]);
  ctx.stroke(centreline);
  ctx.setLineDash([]);

  // Chequered start/finish line across the road at the first sample.
  const start = track.points[0];
  ctx.save();
  ctx.translate(start.x, start.y);
  ctx.rotate(track.angles[0]);
  const cells = 10;
  const cell = roadWidth / cells;
  for (let row = 0; row < 2; row++) {
    for (let col = 0; col < cells; col++) {
      ctx.fillStyle = (row + col) % 2 === 0 ? '#f4f7fa' : '#14181f';
      ctx.fillRect(-cell + row * cell, -roadWidth / 2 + col * cell, cell, cell);
    }
  }
  ctx.restore();

  ctx.restore();

  if (!scene.textures.exists('track-surface')) {
    scene.textures.addCanvas('track-surface', canvas);
  }
  const image = scene.add
    .image(WORLD.x, WORLD.y, 'track-surface')
    .setOrigin(0, 0)
    .setScale(1 / PIXEL_SCALE)
    .setDepth(-10);
  return image;
}
