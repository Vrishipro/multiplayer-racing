// Cross-device accounts: a Supabase project called with plain fetch, so the
// game stays a zero-build static site with no extra library. Every call is
// best-effort — if the cloud is not set up or cannot be reached, the
// on-device accounts in accounts.js keep working as the offline fallback.
//
// The player pastes their Supabase Project URL and anon public key once on
// the cloud setup screen; both live in this device's localStorage.
//
// When the owner fills in src/cloud-config.js, that shared backend is used by
// every visitor instead and the setup screen disappears for players.

import { cloudUrl, cloudAnonKey } from './cloud-config.js?v=20270101a';

const CONFIG_KEY = 'bladequad.cloud.config';
const SESSION_KEY = 'bladequad.cloud.session';
// Username accounts use a private address at a domain nobody owns: Supabase
// checks the username and password, and the address is never mailed.
const PLAYER_DOMAIN = 'players.bladequad.app';
const TIMEOUT_MS = 12000;

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (error) {
    return fallback;
  }
}

function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    // Storage unavailable: cloud sign-in still works for this visit.
  }
}

function drop(key) {
  try {
    localStorage.removeItem(key);
  } catch (error) {
    // ignore
  }
}

/// The shared backend baked into the site (src/cloud-config.js), if any.
export function builtInCloudConfig() {
  const url = cloudUrl();
  const key = cloudAnonKey();
  if (!/^https:\/\/[^\s]+\.[^\s]+/i.test(url) || key.length < 16) return null;
  return { url, key };
}

export function cloudBuiltIn() {
  return !!builtInCloudConfig();
}

export function cloudConfig() {
  const baked = builtInCloudConfig();
  if (baked) return baked;
  const cfg = readJSON(CONFIG_KEY, null);
  if (!cfg || typeof cfg.url !== 'string' || typeof cfg.key !== 'string') return null;
  if (!/^https:\/\/[^\s]+/i.test(cfg.url) || cfg.key.length < 16) return null;
  return cfg;
}

export function cloudConfigured() {
  return !!cloudConfig();
}

/// Stores the project URL and anon key and starts a fresh cloud session.
export function saveCloudConfig(url, key) {
  const cleanUrl = String(url || '')
    .trim()
    .replace(/\/+$/, '');
  const cleanKey = String(key || '').trim();
  if (!/^https:\/\/[^\s]+\.[^\s]+/i.test(cleanUrl)) {
    return { ok: false, error: 'Paste the Project URL from Supabase, starting with https://' };
  }
  if (cleanKey.length < 16) {
    return { ok: false, error: 'Paste the full anon public key from Supabase.' };
  }
  writeJSON(CONFIG_KEY, { url: cleanUrl, key: cleanKey });
  drop(SESSION_KEY);
  return { ok: true };
}

export function clearCloudConfig() {
  drop(CONFIG_KEY);
  drop(SESSION_KEY);
}

export function cloudSession() {
  const session = readJSON(SESSION_KEY, null);
  if (!session || typeof session.access_token !== 'string' || !session.access_token) return null;
  return session;
}

function keepSession(session) {
  if (session) writeJSON(SESSION_KEY, session);
  else drop(SESSION_KEY);
}

function sessionFromToken(data, fallbackProvider) {
  if (!data || typeof data.access_token !== 'string') return null;
  const user = data.user || {};
  const appMeta = user.app_metadata || {};
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token || null,
    expires_at: Math.floor(Date.now() / 1000) + (Number(data.expires_in) || 3600),
    userId: user.id || null,
    email: user.email || null,
    provider: appMeta.provider || fallbackProvider || 'email',
    username: ''
  };
}

function friendly(message) {
  const text = String(message || 'Something went wrong.');
  if (/invalid api key|no api key/i.test(text)) {
    return 'The anon key was not accepted. Copy it again from Supabase → Project Settings → API.';
  }
  if (/confirm/i.test(text) && /email/i.test(text)) {
    return 'Email not confirmed. In Supabase turn off "Confirm email" under Authentication → Sign In / Providers → Email.';
  }
  if (/invalid login credentials/i.test(text)) return 'Wrong username or password.';
  if (/already registered|already exists|duplicate/i.test(text)) return 'That username is already taken.';
  if (/relation .*does not exist|could not find the table/i.test(text)) {
    return 'A cloud table is missing — run the latest setup SQL in Supabase.';
  }
  if (/row-level security|permission denied/i.test(text)) {
    return 'The database refused the save — check that the setup SQL policies were run.';
  }
  if (/invalid path|not found/i.test(text)) {
    return 'Check the Project URL — it should look like https://your-project.supabase.co';
  }
  return text;
}

async function call(cfg, path, options = {}) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), TIMEOUT_MS) : null;
  try {
    const headers = {
      apikey: cfg.key,
      // The anon key only ever travels in the apikey header; a signed-in
      // player's own access token is the one sent as the bearer.
      ...(options.token ? { Authorization: 'Bearer ' + options.token } : {}),
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    };
    const res = await fetch(cfg.url + path, {
      method: options.method || 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller ? controller.signal : undefined
    });
    let data = null;
    const text = await res.text();
    if (text) {
      try {
        data = JSON.parse(text);
      } catch (error) {
        data = null;
      }
    }
    if (!res.ok) {
      const raw =
        data && (data.msg || data.error_description || data.message || data.error || data.hint);
      return { ok: false, status: res.status, error: friendly(raw || `Request failed (${res.status}).`) };
    }
    return { ok: true, status: res.status, data };
  } catch (error) {
    return { ok: false, status: 0, error: 'Could not reach the cloud. Check your connection and try again.' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function emailForUsername(username) {
  const clean = String(username || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '');
  return `${clean}@${PLAYER_DOMAIN}`;
}

async function refreshIfNeeded(cfg, session) {
  if (!session) return null;
  const now = Math.floor(Date.now() / 1000);
  if (session.expires_at && session.expires_at - now > 60) return session;
  if (!session.refresh_token) return session;
  const res = await call(cfg, '/auth/v1/token?grant_type=refresh_token', {
    method: 'POST',
    body: { refresh_token: session.refresh_token }
  });
  if (!res.ok) {
    // Only a rejected token ends the session; a network blip keeps it so the
    // next try can refresh again.
    if (res.status === 400 || res.status === 401) keepSession(null);
    return null;
  }
  const next = sessionFromToken(res.data, session.provider);
  if (!next) return null;
  if (!next.userId) next.userId = session.userId;
  if (!next.email) next.email = session.email;
  next.username = session.username || '';
  keepSession(next);
  return next;
}

async function completeSession(cfg, session, username) {
  if (!session) return { ok: false, error: 'The cloud did not return a session.' };
  if (!session.userId) {
    const who = await call(cfg, '/auth/v1/user', { token: session.access_token });
    if (who.ok && who.data && who.data.id) {
      session.userId = who.data.id;
      session.email = session.email || who.data.email || null;
      const appMeta = who.data.app_metadata || {};
      if (appMeta.provider) session.provider = appMeta.provider;
    }
  }
  if (!session.userId) return { ok: false, error: 'The cloud did not return an account id.' };
  if (username) session.username = username;
  keepSession(session);
  return { ok: true, session };
}

export async function signUp(username, password) {
  const cfg = cloudConfig();
  if (!cfg) return { ok: false, error: 'Cloud sync is not set up yet.' };
  const email = emailForUsername(username);
  const res = await call(cfg, '/auth/v1/signup', {
    method: 'POST',
    body: { email, password, data: { username } }
  });
  if (!res.ok) return { ok: false, error: res.error };
  let session = sessionFromToken(res.data, 'email');
  if (!session) {
    // Email confirmation may still be on: try to sign straight in.
    const signIn = await call(cfg, '/auth/v1/token?grant_type=password', {
      method: 'POST',
      body: { email, password }
    });
    if (!signIn.ok) {
      return {
        ok: false,
        error:
          'Account created, but sign-in needs one Supabase setting: turn off "Confirm email" under Authentication → Sign In / Providers → Email, then sign in.'
      };
    }
    session = sessionFromToken(signIn.data, 'email');
  }
  return completeSession(cfg, session, username);
}

export async function signIn(username, password) {
  const cfg = cloudConfig();
  if (!cfg) return { ok: false, error: 'Cloud sync is not set up yet.' };
  const email = emailForUsername(username);
  const res = await call(cfg, '/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password }
  });
  if (!res.ok) {
    if (res.status === 400 || res.status === 401) {
      if (/confirm/i.test(res.error)) return { ok: false, error: res.error };
      return { ok: false, error: 'Wrong username or password.' };
    }
    return { ok: false, error: res.error };
  }
  const session = sessionFromToken(res.data, 'email');
  return completeSession(cfg, session, username);
}

/// Loads the signed-in player's profile row, or { row: null } when there is
/// none yet.
export async function fetchProfile(session) {
  const cfg = cloudConfig();
  if (!cfg) return { ok: false, error: 'Cloud sync is not set up yet.' };
  const active = await refreshIfNeeded(cfg, session);
  if (!active) return { ok: false, error: 'Your cloud session expired. Sign in again.' };
  if (!active.userId) return { ok: false, error: 'The cloud account is missing its id.' };
  const res = await call(
    cfg,
    `/rest/v1/profiles?id=eq.${encodeURIComponent(active.userId)}&select=*`,
    { token: active.access_token }
  );
  if (!res.ok) return { ok: false, error: res.error };
  const row = Array.isArray(res.data) ? res.data[0] : null;
  return { ok: true, session: active, row: row || null };
}

/// Writes the player's profile (username, fighter, friends, record) to their
/// own row, creating it on first save.
export async function pushProfile(session, profile) {
  const cfg = cloudConfig();
  if (!cfg || !session || !session.userId) return { ok: false, error: 'Not signed in to the cloud.' };
  const active = await refreshIfNeeded(cfg, session);
  if (!active) return { ok: false, error: 'Your cloud session expired. Sign in again.' };
  const stats = profile.stats || {};
  const row = {
    id: active.userId,
    username: String(profile.username || 'Fighter').slice(0, 14),
    loadout: profile.loadout || {},
    friends: Array.isArray(profile.friends) ? profile.friends.slice(0, 50) : [],
    stats: {
      wins: Math.max(0, Math.floor(Number(stats.wins) || 0)),
      losses: Math.max(0, Math.floor(Number(stats.losses) || 0))
    },
    updated_at: new Date().toISOString()
  };
  const res = await call(cfg, '/rest/v1/profiles?on_conflict=id', {
    method: 'POST',
    token: active.access_token,
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: [row]
  });
  return { ok: res.ok, error: res.ok ? '' : res.error };
}

/// Calls the project's REST API as the signed-in player (renewing the session
/// first if it is about to expire). Friends, requests and private messages all
/// go through here.
export async function api(path, options = {}) {
  const cfg = cloudConfig();
  if (!cfg) return { ok: false, status: 0, error: 'Cloud sync is not set up yet.', data: null };
  let session = cloudSession();
  if (!session) {
    return { ok: false, status: 401, error: 'Sign in to use online friends.', data: null };
  }
  session = await refreshIfNeeded(cfg, session);
  if (!session) {
    return { ok: false, status: 401, error: 'Your session expired. Sign in again.', data: null };
  }
  return call(cfg, path, {
    method: options.method || 'GET',
    token: session.access_token,
    body: options.body,
    headers: {
      ...(options.prefer ? { Prefer: options.prefer } : {}),
      ...(options.headers || {})
    }
  });
}

export function cloudUserId() {
  const session = cloudSession();
  return session ? session.userId : null;
}

/// Calls the project's REST API with the public anon key but no player
/// session — for the public rooms list, which anyone may read and host into.
export async function anonApi(path, options = {}) {
  const cfg = cloudConfig();
  if (!cfg) return { ok: false, status: 0, error: 'Cloud sync is not set up yet.', data: null };
  return call(cfg, path, {
    method: options.method || 'GET',
    body: options.body,
    headers: {
      ...(options.prefer ? { Prefer: options.prefer } : {}),
      ...(options.headers || {})
    }
  });
}

/// Where the browser goes to start Google or Apple sign-in through Supabase.
export function oauthUrl(provider) {
  const cfg = cloudConfig();
  if (!cfg) return '';
  const name = provider === 'apple' ? 'apple' : 'google';
  const back =
    typeof location !== 'undefined' ? location.origin + location.pathname : '';
  return `${cfg.url}/auth/v1/authorize?provider=${name}&redirect_to=${encodeURIComponent(back)}`;
}

/// Finishes a sign-in that came back from Google or Apple: Supabase puts the
/// session in the address bar's hash. Returns null when there is nothing to
/// do, otherwise { session } or { error }.
export async function consumeOAuthRedirect() {
  const cfg = cloudConfig();
  if (!cfg) return null;
  if (typeof location === 'undefined' || !location.hash || location.hash.length < 2) return null;
  const hash = location.hash.startsWith('#') ? location.hash.slice(1) : location.hash;
  const params = new URLSearchParams(hash);
  const access = params.get('access_token');
  const failure = params.get('error_description') || params.get('error');
  if (!access && !failure) return null;
  try {
    history.replaceState(null, '', location.pathname + location.search);
  } catch (error) {
    // The hash staying in the address bar is harmless.
  }
  if (failure) return { error: String(failure).replace(/\+/g, ' ') };
  const session = {
    access_token: access,
    refresh_token: params.get('refresh_token') || null,
    expires_at: Math.floor(Date.now() / 1000) + (Number(params.get('expires_in')) || 3600),
    userId: null,
    email: null,
    provider: 'email',
    username: ''
  };
  const who = await call(cfg, '/auth/v1/user', { token: session.access_token });
  if (!who.ok || !who.data || !who.data.id) {
    return { error: (who && who.error) || 'Could not confirm the sign-in.' };
  }
  const user = who.data;
  session.userId = user.id;
  session.email = user.email || null;
  const appMeta = user.app_metadata || {};
  session.provider = appMeta.provider || 'email';
  const meta = user.user_metadata || {};
  if (typeof meta.username === 'string') session.username = meta.username;
  keepSession(session);
  return { session };
}

/// Ends the cloud session on this device and tells the server it is done.
export async function signOut() {
  const cfg = cloudConfig();
  const session = cloudSession();
  keepSession(null);
  if (!cfg || !session) return;
  try {
    await call(cfg, '/auth/v1/logout', { method: 'POST', token: session.access_token });
  } catch (error) {
    // Forgetting the local session is what matters.
  }
}
