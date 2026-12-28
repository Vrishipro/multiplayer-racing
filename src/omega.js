// The Omega robot: a far harder blade AI that unlocks once the player has
// beaten the default Computer in an ordinary solo duel.

const STORE_KEY = 'bladequad.omegaUnlocked';
let remembered = false;

export function omegaUnlocked() {
  if (remembered) return true;
  try {
    if (localStorage.getItem(STORE_KEY) === '1') {
      remembered = true;
      return true;
    }
  } catch (error) {
    // Storage unavailable: only this visit counts.
  }
  return false;
}

/// Unlocks Omega and reports whether this was the first time.
export function unlockOmega() {
  const first = !omegaUnlocked();
  remembered = true;
  try {
    localStorage.setItem(STORE_KEY, '1');
  } catch (error) {
    // The unlock still holds for this visit.
  }
  return first;
}
