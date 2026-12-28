// The game's shared cloud account backend (a free Supabase project). Fill in
// the Project URL and the anon public key below once and every visitor, on
// every device, gets cross-device accounts automatically — players just pick
// a username and password (or continue with Google or Apple) and never see a
// setup screen.
//
// Until these are filled in, the game falls back to accounts stored on each
// device, and the owner can try a project from the in-game cloud setup screen.

export const CLOUD_URL = 'https://wuystjzbxawzwalxbunt.supabase.co';
export const CLOUD_ANON_KEY = 'sb_publishable_biuFLB7KkCCq73arpFHh7A_1oq9L-bo';

export function cloudUrl() {
  return typeof CLOUD_URL === 'string' ? CLOUD_URL.trim().replace(/\/+$/, '') : '';
}

export function cloudAnonKey() {
  return typeof CLOUD_ANON_KEY === 'string' ? CLOUD_ANON_KEY.trim() : '';
}
