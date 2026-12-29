// Which duel is being played, who is on each side, and which fighter index
// this device controls.
//
// mode: 'ai'     — player (index 0) versus the computer (index 1)
//       'host'   — player (index 0) runs the duel, guest is index 1
//       'client' — player (index 1) mirrors the host, who is index 0
//
// tutorial turns an 'ai' duel into a guided training drill with an endless,
// passive dummy. slowmo plays the duel at a fraction of real-time speed —
// solo against the computer, or in an online room when the host turns it on.
//
// Online team rooms: ordered roster [{username, loadout, team}] with the host
// at index 0, which fighter this device controls, and the host's map of each
// connection to its fighter index.
//
// p1 and p2 are public duel profiles: { username, loadout }.

export const session = {
  mode: 'ai',
  code: '',
  p1: null,
  p2: null,
  tutorial: false,
  slowmo: false,
  // Sword fighting style for the next duel: 'free' (the sword follows the
  // cursor) or 'grid' (the original four-quadrant lane duel).
  swordMode: 'free',
  // Solo computer opponent: 'normal' (the default Computer), 'omega' (the very
  // hard robot unlocked by beating the default one) or 'blitz' (the ultra-fast
  // robot unlocked by beating Omega).
  aiLevel: 'normal',
  // Preferred camera for the next duel: 'first' (the fighter's own eyes, the
  // default) or 'third' (over-the-shoulder chase camera).
  view: 'first',
  // Duel renderer preset: 'standard' (fast on low-powered laptops), 'high'
  // (more lights, bloom, sheen and embers) or 'ultra' (everything plus
  // reflections, extra glow layers and rain).
  graphics: 'standard',
  players: null,
  localIndex: 0,
  playerConns: null,
  roomPublic: false
};

export function localIndex() {
  if (session.mode === 'client') {
    return Number.isInteger(session.localIndex) ? session.localIndex : 1;
  }
  return 0;
}

export function resetSession() {
  session.mode = 'ai';
  session.code = '';
  session.p1 = null;
  session.p2 = null;
  session.tutorial = false;
  session.slowmo = false;
  session.swordMode = 'free';
  session.aiLevel = 'normal';
  session.view = 'first';
  session.graphics = 'standard';
  session.players = null;
  session.localIndex = 0;
  session.playerConns = null;
  session.roomPublic = false;
}
