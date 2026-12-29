// Real "Sign in with Google" and "Sign in with Apple" embeds.
//
// Google Identity Services draws its own official button and hands back a
// signed ID token (a JWT) through a callback. Apple's JS API opens Apple's own
// popup and returns an ID token too. The game reads the name, email and
// account id from the token and keeps the fighter on this device; nothing is
// uploaded anywhere.

import {
  googleClientId,
  appleServicesId,
  APPLE_REDIRECT_URI,
  googleSignInReady,
  appleSignInReady
} from './auth-config.js?v=20270101e';

const GOOGLE_SRC = 'https://accounts.google.com/gsi/client';
const APPLE_SRC = 'https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js';

function loadScript(src, id) {
  return new Promise((resolve, reject) => {
    const existing = document.getElementById(id);
    if (existing) {
      if (existing.dataset.loaded === '1') {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve());
      existing.addEventListener('error', () => reject(new Error('Could not load ' + src)));
      return;
    }
    const script = document.createElement('script');
    script.id = id;
    script.src = src;
    script.async = true;
    script.defer = true;
    script.addEventListener('load', () => {
      script.dataset.loaded = '1';
      resolve();
    });
    script.addEventListener('error', () => reject(new Error('Could not load ' + src)));
    document.head.appendChild(script);
  });
}

/// Reads a JWT's claims. The signature is not checked here: the profile stays
/// on this device and the token is never sent to a server of ours.
export function decodeJwt(token) {
  try {
    const part = String(token || '').split('.')[1];
    if (!part) return null;
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const binary = atob(padded);
    let json = '';
    for (let i = 0; i < binary.length; i++) {
      json += '%' + ('00' + binary.charCodeAt(i).toString(16)).slice(-2);
    }
    return JSON.parse(decodeURIComponent(json));
  } catch (error) {
    return null;
  }
}

let googleInitialized = false;
let googleInitId = '';
let googleHandler = null;

/// Registers the callback that receives the Google account's claims.
export function onGoogleCredential(fn) {
  googleHandler = fn;
}

/// Draws Google's official "Continue with Google" button inside `container`.
export async function mountGoogleButton(container) {
  if (!googleSignInReady() || !container) return false;
  const clientId = googleClientId();
  await loadScript(GOOGLE_SRC, 'google-gsi-client');
  const gsi = window.google && window.google.accounts && window.google.accounts.id;
  if (!gsi) return false;
  if (!googleInitialized || googleInitId !== clientId) {
    gsi.initialize({
      client_id: clientId,
      ux_mode: 'popup',
      auto_select: false,
      cancel_on_tap_outside: true,
      callback: (response) => {
        const claims = decodeJwt(response && response.credential);
        if (googleHandler) googleHandler(claims);
      }
    });
    googleInitialized = true;
    googleInitId = clientId;
  }
  container.innerHTML = '';
  gsi.renderButton(container, {
    type: 'standard',
    theme: 'filled_black',
    size: 'large',
    shape: 'pill',
    text: 'continue_with',
    logo_alignment: 'center',
    width: 300
  });
  return true;
}

/// Opens Apple's own sign-in popup and returns the account's claims.
export async function signInWithApple() {
  if (!appleSignInReady()) return { ok: false, error: 'Apple sign-in is not set up yet.' };
  await loadScript(APPLE_SRC, 'apple-auth-js');
  const apple = window.AppleID;
  if (!apple || !apple.auth) return { ok: false, error: 'Could not load Apple sign-in.' };
  apple.auth.init({
    clientId: appleServicesId(),
    scope: 'name email',
    redirectURI: APPLE_REDIRECT_URI,
    usePopup: true
  });
  const result = await apple.auth.signIn();
  const token = result && result.authorization && result.authorization.id_token;
  const claims = decodeJwt(token) || {};
  const person = (result && result.user) || {};
  const name = person.name
    ? [person.name.firstName, person.name.lastName].filter(Boolean).join(' ')
    : claims.name || '';
  return {
    ok: true,
    identity: {
      sub: claims.sub || '',
      email: claims.email || person.email || '',
      name
    }
  };
}

export { googleSignInReady, appleSignInReady };
