// The unlockable robots: Omega, the very hard blade AI that unlocks once the
// player has beaten the default Computer in a solo duel, and Blitz, the
// ultra-fast robot that unlocks once the player has beaten Omega.

const OMEGA_KEY = 'bladequad.omegaUnlocked';
const BLITZ_KEY = 'bladequad.blitzUnlocked';
let omegaRemembered = false;
let blitzRemembered = false;

function isStored(key) {
  try {
    return localStorage.getItem(key) === '1';
  } catch (error) {
    // Storage unavailable: only this visit counts.
    return false;
  }
}

function store(key) {
  try {
    localStorage.setItem(key, '1');
  } catch (error) {
    // The unlock still holds for this visit.
  }
}

export function omegaUnlocked() {
  if (omegaRemembered) return true;
  if (isStored(OMEGA_KEY)) omegaRemembered = true;
  return omegaRemembered;
}

/// Unlocks Omega and reports whether this was the first time.
export function unlockOmega() {
  const first = !omegaUnlocked();
  omegaRemembered = true;
  store(OMEGA_KEY);
  return first;
}

export function blitzUnlocked() {
  if (blitzRemembered) return true;
  if (isStored(BLITZ_KEY)) blitzRemembered = true;
  return blitzRemembered;
}

/// Unlocks Blitz and reports whether this was the first time.
export function unlockBlitz() {
  const first = !blitzUnlocked();
  blitzRemembered = true;
  store(BLITZ_KEY);
  return first;
}
