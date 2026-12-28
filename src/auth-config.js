// Real Google and Apple sign-in settings.
//
// Google: open Google Cloud Console → APIs & Services → Credentials, create an
// OAuth client ID of type "Web application", add this site's address under
// "Authorized JavaScript origins" (for example
// https://multiplayer-racing-2ydw.freemilk.app) and paste the client ID here
// (it looks like 1234567890-abc123.apps.googleusercontent.com). The same ID
// can also be pasted into the game's Google sign-in screen, which remembers it
// on the device.
//
// Apple: in the Apple Developer portal (Certificates, Identifiers & Profiles →
// Identifiers → Services IDs) create a Services ID, enable "Sign in with
// Apple", add this site's domain and the return URL, and paste the Services ID
// here. It looks like com.example.bladequadrants.web.
//
// While a provider has no ID, its sign-in screen offers a box to paste one in.

export const GOOGLE_CLIENT_ID = '';

export const APPLE_SERVICES_ID = '';

export const APPLE_REDIRECT_URI =
  typeof location !== 'undefined' ? location.origin + location.pathname : '';

const GOOGLE_STORE_KEY = 'bladequad.googleClientId';
const APPLE_STORE_KEY = 'bladequad.appleServicesId';

function isGoogleClientId(value) {
  return /^[\w-]+\.apps\.googleusercontent\.com$/.test(String(value || '').trim());
}

/// The Google OAuth client ID in use: the built-in one, or one saved on this
/// device from the sign-in screen's setup box.
export function googleClientId() {
  try {
    const saved = localStorage.getItem(GOOGLE_STORE_KEY);
    if (isGoogleClientId(saved)) return saved.trim();
  } catch (error) {
    // Storage blocked: fall back to the built-in value.
  }
  return GOOGLE_CLIENT_ID.trim();
}

export function appleServicesId() {
  try {
    const saved = localStorage.getItem(APPLE_STORE_KEY);
    if (saved && saved.trim()) return saved.trim();
  } catch (error) {
    // Storage blocked: fall back to the built-in value.
  }
  return APPLE_SERVICES_ID.trim();
}

export function saveGoogleClientId(value) {
  const id = String(value || '').trim();
  if (!isGoogleClientId(id)) {
    return { ok: false, error: 'That does not look like a Google client ID (it ends in .apps.googleusercontent.com).' };
  }
  try {
    localStorage.setItem(GOOGLE_STORE_KEY, id);
  } catch (error) {
    return { ok: false, error: 'Could not save the ID on this device.' };
  }
  return { ok: true, id };
}

export function saveAppleServicesId(value) {
  const id = String(value || '').trim();
  if (!/^[A-Za-z0-9.-]{3,}$/.test(id)) {
    return { ok: false, error: 'Enter the Services ID from the Apple Developer portal.' };
  }
  try {
    localStorage.setItem(APPLE_STORE_KEY, id);
  } catch (error) {
    return { ok: false, error: 'Could not save the ID on this device.' };
  }
  return { ok: true, id };
}

export function googleSignInReady() {
  return isGoogleClientId(googleClientId());
}

export function appleSignInReady() {
  return appleServicesId().length > 0 && /^https:\/\//.test(APPLE_REDIRECT_URI);
}
