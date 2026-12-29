// Friends: real accounts only, friend requests accepted by both players,
// private messages between friends and joining a friend's open room.
//
// Cloud accounts (signed in through Supabase) keep requests in
// public.friend_requests, messages in public.direct_messages and their open
// room on their profiles row. On-device accounts share one local social store
// on this device instead. Both backends answer the same calls.

import * as cloud from './cloud.js?v=20270101b';
import * as accounts from './accounts.js?v=20270101b';

const LOCAL_KEY = 'bladequad.social.v1';
const PRESENCE_MS = 3 * 60 * 1000;
export const MAX_MESSAGE = 240;

function readLocal() {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    const data = raw ? JSON.parse(raw) : null;
    if (data && typeof data === 'object') {
      if (!Array.isArray(data.requests)) data.requests = [];
      if (!Array.isArray(data.messages)) data.messages = [];
      if (!data.presence || typeof data.presence !== 'object') data.presence = {};
      return data;
    }
  } catch (error) {
    // fall through to a fresh store
  }
  return { requests: [], messages: [], presence: {} };
}

function writeLocal(data) {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(data));
  } catch (error) {
    // Storage unavailable: the social store just won't persist.
  }
}

function lower(value) {
  return String(value || '')
    .trim()
    .toLowerCase();
}

function validName(name) {
  return /^[A-Za-z0-9_]{3,14}$/.test(String(name || ''));
}

/// Who is signed in right now, and whether their account lives in the cloud.
function me() {
  const account = accounts.getCurrentAccount();
  if (!account) return null;
  const profile = accounts.getCurrentProfile();
  return {
    username: profile.username,
    id: account.cloudId || null,
    cloud: !!account.cloudId && !!cloud.cloudSession()
  };
}

// --- account lookup ---------------------------------------------------------

// Escapes LIKE wildcards so an underscore in a username matches itself.
function ilikePattern(name) {
  return String(name).replace(/[\\%_]/g, '\\$&');
}

async function lookupCloud(name) {
  const pattern = ilikePattern(name);
  const res = await cloud.api(
    `/rest/v1/profiles?username=ilike.${encodeURIComponent(pattern)}&select=id,username&limit=5`
  );
  if (!res.ok) return { ok: false, error: res.error };
  const rows = Array.isArray(res.data) ? res.data : [];
  const want = lower(name);
  const row = rows.find((r) => lower(r.username) === want) || null;
  return { ok: true, user: row ? { id: row.id, username: row.username } : null };
}

function lookupLocal(name) {
  const want = lower(name);
  const found = accounts.listLocalAccounts().find((a) => lower(a.username) === want);
  return { ok: true, user: found ? { id: lower(found.username), username: found.username } : null };
}

// --- friends list and requests ----------------------------------------------

export async function refresh() {
  const who = me();
  if (!who) return { ok: false, error: 'Sign in to use friends.' };
  return who.cloud ? refreshCloud(who) : refreshLocal(who);
}

async function refreshCloud(who) {
  const res = await cloud.api(
    `/rest/v1/friend_requests?select=*&or=${encodeURIComponent(
      `(from_id.eq.${who.id},to_id.eq.${who.id})`
    )}`
  );
  if (!res.ok) return { ok: false, error: res.error };
  const rows = Array.isArray(res.data) ? res.data : [];
  const accepted = rows.filter((r) => r.status === 'accepted');
  const incoming = rows
    .filter((r) => r.status !== 'accepted' && r.to_id === who.id)
    .map((r) => ({ id: r.id, name: r.from_name, otherId: r.from_id }));
  const outgoing = rows
    .filter((r) => r.status !== 'accepted' && r.from_id === who.id)
    .map((r) => ({ id: r.id, name: r.to_name, otherId: r.to_id }));

  const byOther = new Map();
  for (const r of accepted) {
    const otherId = r.from_id === who.id ? r.to_id : r.from_id;
    const name = r.from_id === who.id ? r.to_name : r.from_name;
    if (otherId && !byOther.has(otherId)) byOther.set(otherId, name);
  }
  const ids = [...byOther.keys()];
  const rooms = new Map();
  if (ids.length) {
    const got = await cloud.api(
      `/rest/v1/profiles?id=in.(${ids.join(',')})&select=id,username,room_code,room_at`
    );
    if (got.ok && Array.isArray(got.data)) {
      for (const row of got.data) rooms.set(row.id, row);
    }
  }
  const list = [];
  for (const [otherId, name] of byOther) {
    const row = rooms.get(otherId);
    const code = row && typeof row.room_code === 'string' ? row.room_code : '';
    const at = row && row.room_at ? Date.parse(row.room_at) : 0;
    const online = !!code && Date.now() - at < PRESENCE_MS;
    list.push({
      username: (row && row.username) || name,
      roomCode: online ? code : '',
      online
    });
  }
  list.sort((a, b) => a.username.localeCompare(b.username));
  accounts.setFriendsList(list.map((f) => f.username));
  return { ok: true, cloud: true, friends: list, incoming, outgoing };
}

function refreshLocal(who) {
  const mine = lower(who.username);
  const data = readLocal();
  const accepted = data.requests.filter(
    (r) => r.status === 'accepted' && (lower(r.from) === mine || lower(r.to) === mine)
  );
  const incoming = data.requests
    .filter((r) => r.status !== 'accepted' && lower(r.to) === mine)
    .map((r) => ({ id: r.id, name: r.fromName, otherId: r.from }));
  const outgoing = data.requests
    .filter((r) => r.status !== 'accepted' && lower(r.from) === mine)
    .map((r) => ({ id: r.id, name: r.toName, otherId: r.to }));
  const seen = new Map();
  for (const r of accepted) {
    const otherLower = lower(r.from) === mine ? lower(r.to) : lower(r.from);
    const otherName = lower(r.from) === mine ? r.toName : r.fromName;
    if (!seen.has(otherLower)) seen.set(otherLower, otherName);
  }
  const list = [];
  for (const [otherLower, name] of seen) {
    const p = data.presence[otherLower];
    const online = !!(p && p.roomCode && Date.now() - (p.at || 0) < PRESENCE_MS);
    list.push({ username: name, roomCode: online ? p.roomCode : '', online });
  }
  list.sort((a, b) => a.username.localeCompare(b.username));
  accounts.setFriendsList(list.map((f) => f.username));
  return { ok: true, cloud: false, friends: list, incoming, outgoing };
}

/// Sends a friend request. Fails with "Account does not exist" when no
/// account has that username. If they already sent you a request, it is
/// accepted on the spot.
export async function sendRequest(rawName) {
  const who = me();
  if (!who) return { ok: false, error: 'Sign in to add friends.' };
  const name = String(rawName || '').trim();
  if (!name) return { ok: false, error: "Type your friend's username." };
  if (!validName(name)) {
    return { ok: false, error: 'Usernames are 3–14 letters, numbers or underscores.' };
  }
  if (lower(name) === lower(who.username)) {
    return { ok: false, error: "That's you. Add a rival instead." };
  }
  return who.cloud ? sendRequestCloud(who, name) : sendRequestLocal(who, name);
}

async function sendRequestCloud(who, name) {
  const found = await lookupCloud(name);
  if (!found.ok) return { ok: false, error: found.error };
  if (!found.user) return { ok: false, error: 'Account does not exist' };
  const target = found.user;
  if (target.id === who.id) return { ok: false, error: "That's you. Add a rival instead." };
  const filter = `(and(from_id.eq.${who.id},to_id.eq.${target.id}),and(from_id.eq.${target.id},to_id.eq.${who.id}))`;
  const q = await cloud.api(`/rest/v1/friend_requests?select=*&or=${encodeURIComponent(filter)}`);
  if (!q.ok) return { ok: false, error: q.error };
  const rows = Array.isArray(q.data) ? q.data : [];
  if (rows.some((r) => r.status === 'accepted')) {
    await refreshCloud(who);
    return { ok: true, accepted: true, username: target.username };
  }
  const incomingRow = rows.find((r) => r.status !== 'accepted' && r.from_id === target.id);
  if (incomingRow) {
    const upd = await cloud.api(`/rest/v1/friend_requests?id=eq.${incomingRow.id}`, {
      method: 'PATCH',
      body: { status: 'accepted' },
      prefer: 'return=minimal'
    });
    if (!upd.ok) return { ok: false, error: upd.error };
    await refreshCloud(who);
    return { ok: true, accepted: true, username: target.username };
  }
  if (rows.some((r) => r.status !== 'accepted' && r.from_id === who.id)) {
    return { ok: false, error: 'Friend request already sent.' };
  }
  const add = await cloud.api('/rest/v1/friend_requests', {
    method: 'POST',
    body: {
      from_id: who.id,
      to_id: target.id,
      from_name: who.username,
      to_name: target.username,
      status: 'pending'
    },
    prefer: 'return=minimal'
  });
  if (!add.ok) return { ok: false, error: add.error };
  return { ok: true, pending: true, username: target.username };
}

async function sendRequestLocal(who, name) {
  const found = lookupLocal(name);
  if (!found.user) return { ok: false, error: 'Account does not exist' };
  const target = found.user;
  const mine = lower(who.username);
  const theirs = lower(target.username);
  if (theirs === mine) return { ok: false, error: "That's you. Add a rival instead." };
  const data = readLocal();
  const rows = data.requests.filter(
    (r) =>
      (lower(r.from) === mine && lower(r.to) === theirs) ||
      (lower(r.from) === theirs && lower(r.to) === mine)
  );
  if (rows.some((r) => r.status === 'accepted')) {
    await refresh();
    return { ok: true, accepted: true, username: target.username };
  }
  const incomingRow = rows.find((r) => r.status !== 'accepted' && lower(r.from) === theirs);
  if (incomingRow) {
    incomingRow.status = 'accepted';
    writeLocal(data);
    await refresh();
    return { ok: true, accepted: true, username: target.username };
  }
  if (rows.some((r) => r.status !== 'accepted' && lower(r.from) === mine)) {
    return { ok: false, error: 'Friend request already sent.' };
  }
  data.requests.push({
    id: `r${Date.now()}${Math.floor(Math.random() * 1000)}`,
    from: mine,
    to: theirs,
    fromName: who.username,
    toName: target.username,
    status: 'pending',
    at: Date.now()
  });
  writeLocal(data);
  return { ok: true, pending: true, username: target.username };
}

export async function acceptRequest(id) {
  const who = me();
  if (!who) return { ok: false, error: 'Sign in to use friends.' };
  if (who.cloud) {
    const r = await cloud.api(`/rest/v1/friend_requests?id=eq.${encodeURIComponent(String(id))}`, {
      method: 'PATCH',
      body: { status: 'accepted' },
      prefer: 'return=minimal'
    });
    if (!r.ok) return { ok: false, error: r.error };
  } else {
    const data = readLocal();
    const row = data.requests.find((x) => String(x.id) === String(id));
    if (!row) return { ok: false, error: 'That request is gone.' };
    row.status = 'accepted';
    writeLocal(data);
  }
  await refresh();
  return { ok: true };
}

async function dropRequest(id, who) {
  if (who.cloud) {
    const r = await cloud.api(`/rest/v1/friend_requests?id=eq.${encodeURIComponent(String(id))}`, {
      method: 'DELETE',
      prefer: 'return=minimal'
    });
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  }
  const data = readLocal();
  data.requests = data.requests.filter((x) => String(x.id) !== String(id));
  writeLocal(data);
  return { ok: true };
}

export async function declineRequest(id) {
  const who = me();
  if (!who) return { ok: false, error: 'Sign in to use friends.' };
  const result = await dropRequest(id, who);
  if (result.ok) await refresh();
  return result;
}

export async function cancelRequest(id) {
  return declineRequest(id);
}

/// Removes a friend (deletes the accepted link in both directions, so either
/// player can send a fresh request later).
export async function removeFriend(name) {
  const who = me();
  if (!who) return { ok: false, error: 'Sign in to use friends.' };
  const clean = String(name || '').trim();
  if (!clean) return { ok: false, error: 'Pick a friend to remove.' };
  if (who.cloud) {
    const filter = `(and(from_id.eq.${who.id},to_name.eq.${clean}),and(to_id.eq.${who.id},from_name.eq.${clean}))`;
    const r = await cloud.api(`/rest/v1/friend_requests?or=${encodeURIComponent(filter)}`, {
      method: 'DELETE',
      prefer: 'return=minimal'
    });
    if (!r.ok) return { ok: false, error: r.error };
  } else {
    const mine = lower(who.username);
    const theirs = lower(clean);
    const data = readLocal();
    data.requests = data.requests.filter(
      (r) =>
        !(
          (lower(r.from) === mine && lower(r.to) === theirs) ||
          (lower(r.from) === theirs && lower(r.to) === mine)
        )
    );
    writeLocal(data);
  }
  await refresh();
  return { ok: true };
}

// --- private messages -------------------------------------------------------

export async function listMessages(name) {
  const who = me();
  if (!who) return { ok: false, error: 'Sign in to use messages.', messages: [] };
  const other = String(name || '').trim();
  if (!other) return { ok: false, error: 'Pick a friend to message.', messages: [] };
  if (who.cloud) {
    const found = await lookupCloud(other);
    if (!found.ok) return { ok: false, error: found.error, messages: [] };
    if (!found.user) return { ok: false, error: 'Account does not exist', messages: [] };
    const them = found.user;
    const filter = `(and(sender_id.eq.${who.id},recipient_id.eq.${them.id}),and(sender_id.eq.${them.id},recipient_id.eq.${who.id}))`;
    const res = await cloud.api(
      `/rest/v1/direct_messages?select=*&or=${encodeURIComponent(filter)}&order=created_at.asc&limit=200`
    );
    if (!res.ok) return { ok: false, error: res.error, messages: [] };
    const messages = (Array.isArray(res.data) ? res.data : []).map((r) => ({
      mine: r.sender_id === who.id,
      name: r.sender_name,
      text: r.body,
      at: r.created_at
    }));
    cloud
      .api(
        `/rest/v1/direct_messages?recipient_id=eq.${who.id}&sender_id=eq.${them.id}&read=eq.false`,
        { method: 'PATCH', body: { read: true }, prefer: 'return=minimal' }
      )
      .catch(() => {});
    return { ok: true, messages };
  }
  const mine = lower(who.username);
  const theirs = lower(other);
  const data = readLocal();
  let changed = false;
  const messages = [];
  for (const m of data.messages) {
    const pair =
      (lower(m.from) === mine && lower(m.to) === theirs) ||
      (lower(m.from) === theirs && lower(m.to) === mine);
    if (!pair) continue;
    if (lower(m.from) === theirs && !m.read) {
      m.read = true;
      changed = true;
    }
    messages.push({ mine: lower(m.from) === mine, name: m.fromName, text: m.body, at: m.at });
  }
  if (changed) writeLocal(data);
  return { ok: true, messages };
}

export async function sendMessage(name, text) {
  const who = me();
  if (!who) return { ok: false, error: 'Sign in to send messages.' };
  const body = String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_MESSAGE);
  if (!body) return { ok: false, error: 'Type a message.' };
  const other = String(name || '').trim();
  if (!other) return { ok: false, error: 'Pick a friend to message.' };
  if (who.cloud) {
    const found = await lookupCloud(other);
    if (!found.ok) return { ok: false, error: found.error };
    if (!found.user) return { ok: false, error: 'Account does not exist' };
    const post = await cloud.api('/rest/v1/direct_messages', {
      method: 'POST',
      body: {
        sender_id: who.id,
        recipient_id: found.user.id,
        sender_name: who.username,
        recipient_name: found.user.username,
        body,
        read: false
      },
      prefer: 'return=minimal'
    });
    return post.ok ? { ok: true } : { ok: false, error: post.error };
  }
  const data = readLocal();
  data.messages.push({
    id: `m${Date.now()}${Math.floor(Math.random() * 1000)}`,
    from: lower(who.username),
    to: lower(other),
    fromName: who.username,
    toName: other,
    body,
    at: Date.now(),
    read: false
  });
  if (data.messages.length > 400) data.messages = data.messages.slice(-400);
  writeLocal(data);
  return { ok: true };
}

// --- "join me" room presence ------------------------------------------------

/// Publishes the room code friends can join, or null when there is none.
/// Best-effort: presence is a nicety and never blocks anything.
export function setPresence(code) {
  const who = me();
  if (!who) return;
  const value = code ? String(code).slice(0, 12) : null;
  if (who.cloud && who.id) {
    try {
      cloud
        .api(`/rest/v1/profiles?id=eq.${who.id}`, {
          method: 'PATCH',
          body: { room_code: value, room_at: value ? new Date().toISOString() : null },
          prefer: 'return=minimal'
        })
        .catch(() => {});
    } catch (error) {
      // ignore
    }
    return;
  }
  const data = readLocal();
  data.presence[lower(who.username)] = { roomCode: value, at: Date.now() };
  writeLocal(data);
}
