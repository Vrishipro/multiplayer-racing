// Real Google and Apple sign-in settings.
//
// Google: open Google Cloud Console → APIs & Services → Credentials, create an
// OAuth client ID of type "Web application", add this site's address under
// "Authorized JavaScript origins" (for example
// https://multiplayer-racing-2ydw.freemilk.app) and paste the client ID here.
// It looks like 1234567890-abc123.apps.googleusercontent.com.
//
// Apple: in the Apple Developer portal (Certificates, Identifiers & Profiles →
// Identifiers → Services IDs) create a Services ID, enable "Sign in with
// Apple", add this site's domain and the return URL, and paste the Services ID
// here. It looks like com.example.bladequadrants.web.
//
// While a provider is empty the game still offers its on-device fallback
// sign-in for that provider.

export const GOOGLE_CLIENT_ID = '';

export const APPLE_SERVICES_ID = '';

export const APPLE_REDIRECT_URI =
  typeof location !== 'undefined' ? location.origin + location.pathname : '';

export function googleSignInReady() {
  return /^[\w-]+\.apps\.googleusercontent\.com$/.test(GOOGLE_CLIENT_ID.trim());
}

export function appleSignInReady() {
  return APPLE_SERVICES_ID.trim().length > 0 && /^https:\/\//.test(APPLE_REDIRECT_URI);
}
