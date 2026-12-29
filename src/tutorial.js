// The guided training drill: one short lesson per action, in plain words,
// with every action repeated until it sinks in. A lesson needs at least
// MIN_REPS clean reps; a missed defence asks for one more, up to MAX_REPS, so
// the drill keeps going until the move is understood.

export const MIN_REPS = 3;
export const MAX_REPS = 6;

// Lessons for the freehand duel: the sword follows the pointer and cuts where
// it sweeps.
const FREE_LESSONS = [
  {
    id: 'move',
    title: 'Move around',
    touch: 'Use the stick to walk. Tap the jump button to hop.',
    desk: 'Use W A S D to walk. Press Space to hop.',
    need: MIN_REPS
  },
  {
    id: 'aim',
    title: 'Swing your blade',
    touch: 'Drag your finger on the screen. Your sword follows it.',
    desk: 'Move the mouse. Your sword follows it.',
    need: MIN_REPS
  },
  {
    id: 'strike',
    title: 'Cut the dummy',
    touch: 'Walk up close, then swipe quickly through the dummy.',
    desk: 'Walk up close, then sweep the cursor quickly through the dummy.',
    need: MIN_REPS
  },
  {
    id: 'guard',
    title: 'Parry',
    touch: 'The dummy lunges and cuts from the left or right. Move your sword to meet its blade.',
    desk: 'The dummy lunges and cuts from the left or right. Move your sword to meet its blade.',
    need: MIN_REPS,
    fail: 'You got cut. Move your blade into the swing to parry.'
  },
  {
    id: 'dodge',
    title: 'Dodge',
    touch: 'When the dummy lunges, tap the dodge button to slip clear of the cut.',
    desk: 'When the dummy lunges, press E to slip clear of the cut.',
    need: MIN_REPS,
    fail: 'You got cut. Tap the dodge button as the cut comes in.'
  },
  {
    id: 'read',
    title: 'Finish the drill',
    touch: 'Land clean cuts on the dummy to finish.',
    desk: 'Land clean cuts on the dummy to finish.',
    need: MIN_REPS
  }
];

// Lessons for the grid duel: the original four-quadrant lane sword fight.
const GRID_LESSONS = [
  {
    id: 'move',
    title: 'Move around',
    touch: 'Use the stick to walk. Tap the jump button to hop.',
    desk: 'Use W A S D to walk. Press Space to hop.',
    need: MIN_REPS
  },
  {
    id: 'aim',
    title: 'Point your blade',
    touch: 'Drag across the dummy. The blue lane shows your cut.',
    desk: 'Move the mouse over the dummy. The blue lane shows your cut.',
    need: MIN_REPS
  },
  {
    id: 'strike',
    title: 'Cut',
    touch: 'Walk up close, then tap to cut along the blue lane.',
    desk: 'Walk up close, then click or press J to cut along the blue lane.',
    need: MIN_REPS
  },
  {
    id: 'guard',
    title: 'Parry',
    touch: 'When the red ring fills, point your sword at the RED quarter.',
    desk: 'When the red ring fills, move your sword to the RED quarter.',
    need: MIN_REPS,
    fail: 'You got cut. Point your sword at the RED quarter in time.'
  },
  {
    id: 'dodge',
    title: 'Dodge',
    touch: 'Tap the dodge button to slip past a cut.',
    desk: 'Press E to slip past a cut.',
    need: MIN_REPS,
    fail: 'You got cut. Tap the dodge button as the cut comes in.'
  },
  {
    id: 'read',
    title: 'Finish the drill',
    touch: 'Land clean cuts on the dummy to finish.',
    desk: 'Land clean cuts on the dummy to finish.',
    need: MIN_REPS
  }
];

/// The lessons for a drill: 'free' and 'grid' are the single-style lists used
/// by a normal duel, 'both' is the tutorial and runs free sword then grid.
export function buildTutorialSteps(kind) {
  if (kind === 'free') return FREE_LESSONS.map((lesson) => ({ ...lesson, grid: false, section: '' }));
  if (kind === 'grid') return GRID_LESSONS.map((lesson) => ({ ...lesson, grid: true, section: '' }));
  return [
    ...FREE_LESSONS.map((lesson) => ({ ...lesson, grid: false, section: 'FREE SWORD' })),
    ...GRID_LESSONS.map((lesson) => ({ ...lesson, grid: true, section: 'GRID SWORD' }))
  ];
}

/// Follows the player through the lesson list: which lesson is up, how many
/// clean reps it still needs, and the encouraging word under the card.
export class TutorialCoach {
  constructor(kind) {
    this.steps = buildTutorialSteps(kind);
    this.index = 0;
    this.count = 0;
    this.need = this.step ? this.step.need : MIN_REPS;
    this.done = false;
    this.nudgeText = '';
    this.nudgeGood = false;
    this.nudgeUntil = 0;
  }

  get step() {
    return this.steps[this.index] || null;
  }

  get total() {
    return this.steps.length;
  }

  /// True once the current lesson has all the reps it asks for.
  get complete() {
    return this.count >= this.need;
  }

  /// Puts the current lesson back to zero reps with a clean slate.
  resetLesson() {
    const step = this.step;
    this.count = 0;
    this.need = step ? step.need : MIN_REPS;
    this.nudgeText = '';
    this.nudgeGood = false;
    this.nudgeUntil = 0;
  }

  /// Sets the reps done so far (never lowers them) and praises progress.
  setCount(value, now) {
    const n = Math.min(this.need, Math.floor(value));
    if (n <= this.count) return;
    this.count = n;
    if (this.count < this.need) this.praise(`Good — ${this.count} of ${this.need}`, now);
  }

  /// One clean rep of the current lesson.
  rep(now) {
    if (this.done) return;
    this.setCount(this.count + 1, now);
  }

  /// A missed defence: ask for one extra rep to practise, up to MAX_REPS, and
  /// tell the player how to get it right next time.
  missingDefence(text, now) {
    const step = this.step;
    if (!step) return;
    if (this.count < this.need) {
      const cap = Math.max(step.need, MAX_REPS);
      if (this.need < cap) this.need += 1;
    }
    this.warn(text || 'You got cut — try again.', now);
  }

  praise(text, now) {
    this.say(text, true, now);
  }

  warn(text, now) {
    this.say(text, false, now);
  }

  say(text, good, now) {
    this.nudgeText = text;
    this.nudgeGood = !!good;
    this.nudgeUntil = (now || 0) + 1900;
  }

  /// Moves on to the next lesson; returns false when the whole drill is done.
  advance() {
    if (this.done) return false;
    this.index += 1;
    if (this.index >= this.steps.length) {
      this.done = true;
      this.nudgeText = '';
      this.nudgeGood = false;
      this.nudgeUntil = 0;
      return false;
    }
    return true;
  }
}

/// Sparring partner for the freehand tutorial. While the player practises
/// swinging and cutting it simply holds its guard. On the defence lessons it
/// keeps sword measure with the player, then lunges and throws slow,
/// telegraphed cuts from alternating sides and heights — so the player has to
/// move the blade into the swing to parry it, or dash clear of it.
export class SparringDummy {
  constructor(index = 1) {
    this.index = index;
    this.reset();
  }

  reset() {
    this.state = 'guard';
    this.timer = 1.0;
    this.side = Math.random() < 0.5 ? -1 : 1;
    this.high = false;
    this.cutY = 1.45;
  }

  /// Resting guard point, in the dummy's own frame (+x toward the rival).
  guardPoint() {
    return { tx: 0.9, ty: 1.45, tz: 0.32 };
  }

  /// Drives the dummy for one frame. `attack` turns its cuts on for the
  /// lessons where the player is practising defence.
  update(dt, sim, attack) {
    const me = sim.fighters[this.index];
    const foe = sim.fighters[1 - this.index];
    if (!me || !foe || me.dead || foe.dead || sim.phase !== 'fight') {
      sim.setInput(this.index, 0, 0, 0.9, 1.45, 0.32);
      return;
    }
    if (!attack) {
      // Passing drill: stand still and hold guard while the player practises
      // swinging and cutting.
      this.state = 'guard';
      this.timer = 1.0;
      sim.setInput(this.index, 0, 0, 0.9, 1.45, 0.32);
      return;
    }
    const dx = foe.x - me.x;
    const dz = foe.z - me.z;
    const dist = Math.hypot(dx, dz) || 0.001;

    // Hold sword measure so every cut can reach the player.
    let forward = 0;
    if (dist > 1.95) forward = Math.min(1, 0.35 + (dist - 1.95) * 2);
    else if (dist < 1.65) forward = Math.max(-0.85, -(1.65 - dist) * 2.2);

    // A blade beaten aside or a body staggered drops the dummy back to guard.
    if (me.stun > 0 && this.state !== 'guard') {
      this.state = 'guard';
      this.timer = 0.5;
    }

    if (this.state === 'guard') {
      this.timer -= dt;
      if (this.timer <= 0 && me.stun <= 0 && dist > 1.45 && dist < 2.5) {
        // Telegraph the cut: alternate the side and height every time, so
        // the player has to bring the blade to a different spot to parry.
        this.side = -this.side;
        this.high = !this.high;
        this.cutY = this.high ? 1.76 : 1.12;
        this.state = 'windup';
        this.timer = 0.62;
        sim.setInput(this.index, forward, 0, 0.5, Math.min(2.35, this.cutY + 0.5), -this.side * 1.05);
        return;
      }
      const g = this.guardPoint();
      sim.setInput(this.index, forward, 0, g.tx, g.ty, g.tz);
      return;
    }

    if (this.state === 'windup') {
      // Draw the blade back on the far side of the coming cut, stepping in.
      this.timer -= dt;
      forward = Math.max(forward, 0.35);
      sim.setInput(this.index, forward, 0, 0.5, Math.min(2.35, this.cutY + 0.5), -this.side * 1.05);
      if (this.timer <= 0) {
        this.state = 'cut';
        this.timer = 0.26;
      }
      return;
    }

    if (this.state === 'cut') {
      // Lunge in and sweep the edge across the player's body.
      this.timer -= dt;
      const cx = Math.max(1.05, Math.min(2.35, dist - 0.03));
      sim.setInput(this.index, 0.8, 0, cx, this.cutY, this.side * 0.62);
      if (this.timer <= 0) {
        this.state = 'recover';
        this.timer = 0.55;
      }
      return;
    }

    // Recover: bring the blade back to guard, ease off, then ready the next.
    this.timer -= dt;
    const g = this.guardPoint();
    sim.setInput(this.index, Math.min(forward, -0.25), 0, g.tx, g.ty, g.tz);
    if (this.timer <= 0) {
      this.state = 'guard';
      this.timer = 0.85 + Math.random() * 0.5;
    }
  }
}
