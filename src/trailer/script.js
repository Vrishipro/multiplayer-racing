// The trailer's shared script: shot boundaries, impact timings, loadouts and
// on-screen copy. Both the stage renderer and the Web Audio score read from
// here, so every clash, spark and sound lands on the same frame.

export const DURATION = 40;

export const SHOTS = [
  { id: 'open', start: 0, end: 6 },
  { id: 'closeup', start: 6, end: 8 },
  { id: 'duel1', start: 8, end: 13 },
  { id: 'duel2', start: 13, end: 18 },
  { id: 'custom', start: 18, end: 22.5 },
  { id: 'rivals', start: 22.5, end: 26 },
  { id: 'online', start: 26, end: 32 },
  { id: 'finale', start: 32, end: 40 }
];

// Loadouts (indices into the same tables the Customize screen uses).
export const HERO = { armor: 4, trim: 1, cape: 1, glow: 0, blade: 0 };
export const RIVAL = { armor: 0, trim: 1, cape: 2, glow: 5, blade: 2 };
export const CPU = { armor: 0, trim: 1, cape: 2, glow: 1, blade: 2 };
export const OMEGA = { armor: 5, trim: 1, cape: 0, glow: 3, blade: 5 };
export const BLITZ = { armor: 1, trim: 0, cape: 5, glow: 0, blade: 3 };
export const SHOWCASE = [
  { armor: 0, trim: 1, cape: 2, glow: 1, blade: 2 },
  { armor: 1, trim: 0, cape: 5, glow: 0, blade: 3 },
  { armor: 2, trim: 4, cape: 3, glow: 2, blade: 4 },
  { armor: 5, trim: 1, cape: 1, glow: 3, blade: 5 },
  { armor: 6, trim: 1, cape: 4, glow: 4, blade: 2 }
];

// Shared impact times.
export const T = {
  openCut: 2.0,
  parry1: 9.0,
  clash1: 9.92,
  hit1: 10.95,
  fury1: 12.1,
  leapLand: 13.6,
  evade1: 13.87,
  hit2: 14.15,
  clash2: 14.6,
  clash3: 14.95,
  slowStart: 15.25,
  snap: 17.3,
  koThud: 17.85,
  customCuts: [18.0, 18.9, 19.8, 20.7, 21.6],
  bossCuts: [22.5, 23.65, 24.8],
  blitzDash: 25.0,
  onlineClashes: [27.3, 28.7, 30.1],
  onlineBig: 31.2,
  finalWind: 32.5,
  finalDash: 33.3,
  finalClash: 34.0,
  title: 34.6,
  tagline: 36.2,
  cta: 38.5,
  fadeStart: 39.3
};

// Narrative cards drawn over the action.
export const CARDS = [
  { t0: 0.45, t1: 1.85, kind: 'mid', text: 'THE ARENA IS OPEN' },
  {
    t0: 3.0,
    t1: 5.5,
    kind: 'huge',
    lines: [
      { text: 'TWO BLADES.', color: '#f6f8ff' },
      { text: 'ONE RIVAL.', color: '#ff9d3d' }
    ]
  },
  { t0: 9.12, t1: 9.72, kind: 'callout', text: 'PARRY!', color: '#9fe8ff' },
  { t0: 9.98, t1: 10.58, kind: 'callout', text: 'CLASH!', color: '#ffffff' },
  { t0: 12.12, t1: 13.0, kind: 'callout', text: 'FURY STRIKE!', color: '#ffe08a' },
  { t0: 13.9, t1: 14.42, kind: 'callout', text: 'EVADED', color: '#bfeaff' },
  { t0: 17.32, t1: 18.0, kind: 'ko', text: 'K.O.', color: '#ffe08a' }
];

// Cards for the three robots.
export const BOSS_CARDS = [
  {
    t0: 22.5,
    t1: 23.65,
    loadout: CPU,
    name: 'THE COMPUTER',
    tag: 'ROBOT · REGULAR',
    line: 'A regular robot to fight.'
  },
  {
    t0: 23.65,
    t1: 24.8,
    loadout: OMEGA,
    name: 'OMEGA',
    tag: 'ROBOT · VERY HARD',
    line: 'Feints and ripostes. Bring your best.'
  },
  {
    t0: 24.8,
    t1: 26.0,
    loadout: BLITZ,
    name: 'BLITZ',
    tag: 'ROBOT · ULTRA-FAST',
    line: 'The fastest blade in the arena.'
  }
];

export const ONLINE_CARDS = [
  {
    t0: 26.25,
    t1: 29.0,
    title: 'DUEL FRIENDS ONLINE',
    sub: 'Public rooms · Private rooms · Join with a code'
  },
  {
    t0: 29.25,
    t1: 31.8,
    title: 'PLAY FROM ANY DEVICE',
    sub: 'Your fighter, friends and record sync across devices'
  }
];

export const CUSTOMIZE_LABELS = ['SUIT', 'CHROME', 'HOLO COAT', 'NEON GLOW', 'ENERGY BLADE'];

export const FINALE = {
  tagline: 'A 3D SWORD DUEL IN A NEON ARENA',
  cta: 'PLAY FREE IN YOUR BROWSER',
  features: 'Play vs Computer · Online Duels · Customize · Tutorial'
};

export function shotAt(t) {
  for (let i = 0; i < SHOTS.length; i++) {
    const s = SHOTS[i];
    if (t >= s.start && t < s.end) return s;
  }
  return SHOTS[SHOTS.length - 1];
}
