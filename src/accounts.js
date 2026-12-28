// Local-first player accounts: usernames, salted password hashes, saved
// fighters, a friends list and win/loss records. Profiles stay on this device;
// the online duel itself runs peer-to-peer.
//
// Google and Apple sign-in link a profile to a provider identity on this
// device (the OAuth popup needs app credentials that a static game does not
// ship with). The provider account is remembered and signs straight back in.

import { DEFAULT_LOADOUT, normalizeLoadout, cloneLoadout } from './art.js?v=20261231a';

const STORE_KEY = 'bladequad.accounts.v2';
const SESSION_KEY = 'bladequad.session.v2';
const GUEST_KEY = 'bladequad.guest.v2';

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
    // Private browsing or full storage: the game still plays, just unsaved.
  }
}

function randomHex(bytes) {
  const data = new Uint8Array(bytes);
  if (globalThis.crypto && crypto.getRandomValues) crypto.getRandomValues(data);
  else for (let i = 0; i < data.length; i++) data[i] = Math.floor(Math.random() * 256);
  return Array.from(data, (b) => b.toString(16).padStart(2, '0')).join('');
}

function loadAccounts() {
  const data = readJSON(STORE_KEY, null);
  return data && typeof data === 'object' ? data : {};
}

function saveAccounts(accounts) {
  writeJSON(STORE_KEY, accounts);
}

function accountByUsername(accounts, name) {
  const lower = String(name || '').trim().toLowerCase();
  if (!lower) return null;
  return accounts[lower] || null;
}

// --- password hashing -------------------------------------------------------

async function deriveHash(password, salt, scheme) {
  const subtle = globalThis.crypto && crypto.subtle;
  if (subtle) {
    try {
      const enc = new TextEncoder();
      const key = await subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
      const bits = await subtle.deriveBits(
        { name: 'PBKDF2', salt: enc.encode(salt), iterations: 75000, hash: 'SHA-256' },
        key,
        256
      );
      return (
        'pbkdf2$' +
        Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, '0')).join('')
      );
    } catch (error) {
      // fall through to the small fallback below
    }
  }
  // Fallback only for contexts without Web Crypto (e.g. a non-secure preview).
  let h1 = 0xdeadbeef ^ scheme.length;
  let h2 = 0x41c6ce57 ^ password.length;
  const text = salt + '|' + password + '|' + scheme;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 'fallback$' + (h1 >>> 0).toString(16) + (h2 >>> 0).toString(16);
}

export function validUsername(name) {
  return /^[A-Za-z0-9_]{3,14}$/.test(String(name || '').trim());
}

function checkPassword(password) {
  if (typeof password !== 'string' || password.length < 4) return 'Password needs at least 4 characters.';
  if (password.length > 64) return 'Password is too long.';
  return '';
}

// --- guest ------------------------------------------------------------------

function loadGuest() {
  let guest = readJSON(GUEST_KEY, null);
  if (!guest || !guest.name) {
    guest = {
      name: 'Guest' + String(Math.floor(1000 + Math.random() * 9000)),
      loadout: cloneLoadout(DEFAULT_LOADOUT),
      stats: { wins: 0, losses: 0 }
    };
    writeJSON(GUEST_KEY, guest);
  }
  guest.loadout = normalizeLoadout(guest.loadout);
  if (!guest.stats) guest.stats = { wins: 0, losses: 0 };
  return guest;
}

function saveGuest(guest) {
  writeJSON(GUEST_KEY, guest);
}

// --- session ----------------------------------------------------------------

function getSessionName() {
  try {
    return localStorage.getItem(SESSION_KEY);
  } catch (error) {
    return null;
  }
}

function setSessionName(lower) {
  try {
    if (lower) localStorage.setItem(SESSION_KEY, lower);
    else localStorage.removeItem(SESSION_KEY);
  } catch (error) {
    // ignore
  }
}

export function getCurrentAccount() {
  const lower = getSessionName();
  if (!lower) return null;
  const accounts = loadAccounts();
  return accounts[lower] || null;
}

export function isSignedIn() {
  return !!getCurrentAccount();
}

function toProfile(account) {
  return {
    username: account.username,
    loadout: normalizeLoadout(account.loadout),
    signedIn: true,
    provider: account.provider || 'local',
    stats: { wins: account.stats?.wins || 0, losses: account.stats?.losses || 0 },
    friends: Array.isArray(account.friends) ? account.friends.slice() : []
  };
}

export function getCurrentProfile() {
  const account = getCurrentAccount();
  if (account) return toProfile(account);
  const guest = loadGuest();
  return {
    username: guest.name,
    loadout: normalizeLoadout(guest.loadout),
    signedIn: false,
    provider: null,
    stats: { wins: guest.stats.wins || 0, losses: guest.stats.losses || 0 },
    friends: []
  };
}

/// The small public shape sent to an online opponent.
export function publicProfile(profile) {
  return {
    username: String(profile.username || 'Fighter').slice(0, 14),
    loadout: normalizeLoadout(profile.loadout)
  };
}

// --- sign up / sign in ------------------------------------------------------

export async function signUp(username, password) {
  const name = String(username || '').trim();
  if (!validUsername(name)) {
    return { ok: false, error: 'Username: 3–14 letters, numbers or underscores.' };
  }
  const pwError = checkPassword(password);
  if (pwError) return { ok: false, error: pwError };

  const accounts = loadAccounts();
  if (accountByUsername(accounts, name)) {
    return { ok: false, error: 'That username is already taken.' };
  }

  const salt = randomHex(16);
  const hash = await deriveHash(password, salt, 'signup');
  const lower = name.toLowerCase();
  accounts[lower] = {
    username: name,
    salt,
    hash,
    provider: 'local',
    providerId: null,
    email: null,
    createdAt: Date.now(),
    loadout: cloneLoadout(DEFAULT_LOADOUT),
    friends: [],
    stats: { wins: 0, losses: 0 }
  };
  saveAccounts(accounts);
  setSessionName(lower);
  return { ok: true, profile: toProfile(accounts[lower]) };
}

export async function signIn(username, password) {
  const accounts = loadAccounts();
  const account = accountByUsername(accounts, username);
  if (!account) return { ok: false, error: 'Wrong username or password.' };
  if (account.provider !== 'local') {
    return { ok: false, error: `That name uses ${providerName(account.provider)} sign-in.` };
  }
  const hash = await deriveHash(password, account.salt, 'signup');
  if (hash !== account.hash) {
    return { ok: false, error: 'Wrong username or password.' };
  }
  setSessionName(account.username.toLowerCase());
  return { ok: true, profile: toProfile(account) };
}

export function signOut() {
  setSessionName(null);
}

function providerName(provider) {
  if (provider === 'google') return 'Google';
  if (provider === 'apple') return 'Apple';
  return 'password';
}

function usernameFromEmail(email) {
  let base = String(email || '').split('@')[0].toLowerCase().replace(/[^a-z0-9_]/g, '');
  if (base.length < 3) base = 'Player' + base;
  base = base.slice(0, 12);
  return base;
}

/// Links a Google or Apple identity to a saved profile on this device.
/// `identity` holds the claims the provider returned: { sub, email, name }.
/// A plain email string is accepted too, for the on-device fallback form.
export async function providerSignIn(provider, identity) {
  if (provider !== 'google' && provider !== 'apple') {
    return { ok: false, error: 'Unknown sign-in provider.' };
  }
  const info = typeof identity === 'string' ? { email: identity } : identity || {};
  const email = String(info.email || '').trim().toLowerCase();
  const sub = String(info.sub || '').trim();
  const name = String(info.name || '').trim();
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  if (!email && !sub) {
    return { ok: false, error: 'Enter the email or username for your account.' };
  }
  if (!emailOk && !sub && !/^[a-z0-9_.-]{3,}$/i.test(email)) {
    return { ok: false, error: 'Enter the email or username for your account.' };
  }
  const providerId = provider + ':' + (sub || email);
  const accounts = loadAccounts();
  const existing = Object.values(accounts).find((a) => a.providerId === providerId);
  if (existing) {
    setSessionName(existing.username.toLowerCase());
    return { ok: true, profile: toProfile(existing), created: false };
  }

  let candidate = usernameFromEmail(email || name.replace(/\s+/g, '') || sub);
  if (!validUsername(candidate)) candidate = 'Player' + Math.floor(100 + Math.random() * 900);
  let username = candidate.slice(0, 12);
  let n = 2;
  while (accountByUsername(accounts, username)) {
    const suffix = String(n++);
    username = candidate.slice(0, 14 - suffix.length) + suffix;
  }

  const account = {
    username,
    salt: null,
    hash: null,
    provider,
    providerId,
    email: email || null,
    displayName: name || null,
    createdAt: Date.now(),
    loadout: cloneLoadout(DEFAULT_LOADOUT),
    friends: [],
    stats: { wins: 0, losses: 0 }
  };
  accounts[username.toLowerCase()] = account;
  saveAccounts(accounts);
  setSessionName(username.toLowerCase());
  return { ok: true, profile: toProfile(account), created: true };
}

// --- save fighter / stats ---------------------------------------------------

export function saveLoadout(loadout) {
  const clean = normalizeLoadout(loadout);
  const account = getCurrentAccount();
  if (account) {
    const accounts = loadAccounts();
    const stored = accounts[account.username.toLowerCase()];
    if (stored) {
      stored.loadout = clean;
      saveAccounts(accounts);
      return toProfile(stored);
    }
  }
  const guest = loadGuest();
  guest.loadout = clean;
  saveGuest(guest);
  return getCurrentProfile();
}

export function recordResult(won) {
  const account = getCurrentAccount();
  if (account) {
    const accounts = loadAccounts();
    const stored = accounts[account.username.toLowerCase()];
    if (!stored) return getCurrentProfile();
    if (!stored.stats) stored.stats = { wins: 0, losses: 0 };
    if (won) stored.stats.wins = (stored.stats.wins || 0) + 1;
    else stored.stats.losses = (stored.stats.losses || 0) + 1;
    saveAccounts(accounts);
    return toProfile(stored);
  }
  const guest = loadGuest();
  if (won) guest.stats.wins = (guest.stats.wins || 0) + 1;
  else guest.stats.losses = (guest.stats.losses || 0) + 1;
  saveGuest(guest);
  return getCurrentProfile();
}

// --- friends ----------------------------------------------------------------

export function getFriends() {
  const account = getCurrentAccount();
  if (!account) return [];
  const accounts = loadAccounts();
  return (account.friends || []).map((name) => {
    const found = accountByUsername(accounts, name);
    return {
      username: name,
      known: !!found,
      stats: found ? { wins: found.stats?.wins || 0, losses: found.stats?.losses || 0 } : null
    };
  });
}

export function addFriend(name) {
  const account = getCurrentAccount();
  if (!account) return { ok: false, error: 'Sign in to save a friends list.' };
  const friend = String(name || '').trim();
  if (!validUsername(friend)) {
    return { ok: false, error: 'Enter a username (3–14 letters, numbers or underscores).' };
  }
  if (friend.toLowerCase() === account.username.toLowerCase()) {
    return { ok: false, error: 'That is you. Add a rival instead.' };
  }
  const accounts = loadAccounts();
  const stored = accounts[account.username.toLowerCase()];
  if (!stored) return { ok: false, error: 'Profile not found.' };
  if (!Array.isArray(stored.friends)) stored.friends = [];
  if (stored.friends.some((f) => f.toLowerCase() === friend.toLowerCase())) {
    return { ok: false, error: `${friend} is already on your friends list.` };
  }
  if (stored.friends.length >= 50) return { ok: false, error: 'Friends list is full.' };
  const canonical = accountByUsername(accounts, friend)?.username || friend;
  stored.friends.push(canonical);
  saveAccounts(accounts);
  return { ok: true, username: canonical };
}

export function removeFriend(name) {
  const account = getCurrentAccount();
  if (!account) return;
  const accounts = loadAccounts();
  const stored = accounts[account.username.toLowerCase()];
  if (!stored || !Array.isArray(stored.friends)) return;
  stored.friends = stored.friends.filter((f) => f.toLowerCase() !== String(name).toLowerCase());
  saveAccounts(accounts);
}

export function providerLabel(provider) {
  return providerName(provider);
}
