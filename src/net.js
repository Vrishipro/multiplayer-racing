// Online rooms over WebRTC data channels, paired through the free PeerJS
// signalling cloud. Public rooms claim one of a small number of fixed slot
// peers, so the room list is discovered by scanning those slots in parallel
// and joining a listed room reuses the open connection: no extra handshake.
// Private rooms keep a shareable 4-letter code. Room browsing and hosting
// peers are pre-warmed when the online screen opens so buttons answer at once.
//
// Bus events: 'netReady' {code, public}, 'netConnected', 'netData' (message,
// fromId), 'netConnOpened' {id}, 'netConnClosed' {id}, 'netClosed',
// 'netError' {message}, 'rooms' (array of public rooms).

import { bus } from './bus.js?v=20270101a';

const PREFIX = 'bq4-';
const PUB_PREFIX = 'bq4pub-';
const SLOT_COUNT = 6;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const net = {
  role: null, // 'host' | 'client' | null
  mode: null, // 'public' | 'private'
  code: '',
  browsePeer: null,
  privatePeer: null,
  privateCode: '',
  privateReady: false,
  hostPeer: null,
  hostConn: null,
  hostId: '',
  conns: new Map(), // host: remote id -> DataConnection
  pubConns: new Map(), // browse: slot peer id -> { conn, room, timer }
  rooms: new Map(), // browse: slot peer id -> room info
  slotRetry: new Map(), // browse: slot peer id -> next retry timestamp
  browsing: false,
  refreshTimer: null,
  joining: null,
  privateWaiters: [],
  sessionToken: 0,
  intentional: false,
  roomPeerId: '', // the peer id of the room's host (kept through a host change)
  claiming: false, // a new host is reclaiming the room's address
  rejoinToken: 0,
  rejoinPeer: '',
  rejoinFail: null
};

function randomCode() {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  let code = '';
  for (const b of bytes) code += CODE_CHARS[b % CODE_CHARS.length];
  return code;
}

function randomId(prefix) {
  let s = '';
  for (let i = 0; i < 8; i++) s += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)].toLowerCase();
  return prefix + s;
}

function describe(error) {
  switch (error && error.type) {
    case 'peer-unavailable':
      return 'No room found with that code.';
    case 'network':
    case 'server-error':
    case 'socket-error':
    case 'socket-closed':
      return 'Could not reach the matchmaking server.';
    case 'browser-incompatible':
      return 'This browser cannot make peer connections.';
    default:
      return 'Connection failed. Please try again.';
  }
}

function closeConn(conn) {
  if (!conn) return;
  try {
    conn.removeAllListeners();
  } catch (error) {
    // ignore
  }
  try {
    conn.close();
  } catch (error) {
    // already closed
  }
}

function destroyPeer(peer) {
  if (!peer) return;
  try {
    peer.removeAllListeners();
  } catch (error) {
    // ignore
  }
  try {
    peer.destroy();
  } catch (error) {
    // already destroyed
  }
}

function emitRooms() {
  const list = [];
  for (const [slotId, room] of net.rooms) {
    const num = Number(slotId.slice(PUB_PREFIX.length)) || 0;
    list.push({ ...room, peerId: slotId, slot: num });
  }
  list.sort((a, b) => (a.slot || 0) - (b.slot || 0));
  bus.emit('rooms', list);
}

// --- peer setup -------------------------------------------------------------

function ensureBrowsePeer() {
  if (net.browsePeer && !net.browsePeer.destroyed) return net.browsePeer;
  const peer = new Peer(randomId('bq4u-'), { debug: 1 });
  net.browsePeer = peer;
  peer.on('error', (err) => {
    if (err && err.type === 'peer-unavailable') {
      const msg = String(err.message || '');
      if (net.joining && msg.includes(net.joining)) {
        net.joining = null;
        bus.emit('netError', { message: 'No room found with that code.' });
        return;
      }
      if (net.rejoinPeer && msg.includes(net.rejoinPeer)) {
        if (net.rejoinFail) net.rejoinFail();
        return;
      }
      for (const slotId of [...net.pubConns.keys()]) {
        if (msg.includes(slotId)) dropSlot(slotId);
      }
      return;
    }
    if (net.role === 'client' && !net.rejoinPeer && !net.claiming) {
      bus.emit('netError', { message: describe(err) });
    }
  });
  return peer;
}

function ensurePrivatePeer() {
  if (net.privatePeer && net.privatePeer.destroyed) {
    net.privatePeer = null;
    net.privateReady = false;
  }
  if (net.privatePeer) {
    if (net.privatePeer.disconnected) {
      destroyPeer(net.privatePeer);
      net.privatePeer = null;
      net.privateReady = false;
    } else {
      return;
    }
  }
  net.privateCode = randomCode();
  net.privateReady = false;
  const peer = new Peer(PREFIX + net.privateCode, { debug: 1 });
  peer._roomCode = net.privateCode;
  net.privatePeer = peer;
  peer.on('open', () => {
    if (net.privatePeer !== peer) return;
    net.privateReady = true;
    if (net.role === 'host') return;
    const waiters = net.privateWaiters.splice(0);
    for (const fn of waiters) fn(peer);
  });
  peer.on('error', (err) => {
    if (net.privatePeer !== peer) return;
    if (err && err.type === 'unavailable-id') {
      destroyPeer(peer);
      net.privatePeer = null;
      net.privateReady = false;
      if (net.role !== 'host' && net.role !== 'client') ensurePrivatePeer();
      return;
    }
    if (net.role === 'host' && net.hostPeer === peer) {
      bus.emit('netError', { message: describe(err) });
      return;
    }
    if (net.privateWaiters.length) {
      net.privateWaiters = [];
      destroyPeer(peer);
      net.privatePeer = null;
      net.privateReady = false;
      bus.emit('netError', { message: describe(err) });
    }
  });
}

/// Warms the peers so browsing, hosting and joining answer immediately.
export function prepareOnline() {
  net.intentional = false;
  ensureBrowsePeer();
  ensurePrivatePeer();
}

// --- public room browser ----------------------------------------------------

function dropSlot(slotId) {
  const entry = net.pubConns.get(slotId);
  if (!entry) return;
  if (entry.timer) clearTimeout(entry.timer);
  net.pubConns.delete(slotId);
  if (net.hostConn !== entry.conn) closeConn(entry.conn);
  net.slotRetry.set(slotId, Date.now() + 7000);
  if (net.rooms.delete(slotId)) emitRooms();
}

function connectSlot(slotId, peer) {
  if (!peer || peer.destroyed || !peer.open) return;
  let conn;
  try {
    conn = peer.connect(slotId, { reliable: true });
  } catch (error) {
    return;
  }
  if (!conn) return;
  const entry = { conn, room: null, timer: null };
  net.pubConns.set(slotId, entry);
  entry.timer = setTimeout(() => {
    if (entry.room === null) dropSlot(slotId);
  }, 3200);
  conn.on('data', (data) => {
    if (net.hostConn === conn) return;
    if (data && data.t === 'room' && data.room) {
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      entry.room = data.room;
      net.rooms.set(slotId, data.room);
      emitRooms();
    }
  });
  conn.on('open', () => {
    try {
      conn.send({ t: 'dir' });
    } catch (error) {
      // ignore
    }
  });
  const cleanup = () => {
    if (net.hostConn === conn) return;
    dropSlot(slotId);
  };
  conn.on('close', cleanup);
  conn.on('error', cleanup);
}

export function refreshRooms(force = false) {
  if (net.role === 'host' || net.role === 'client') return;
  const peer = ensureBrowsePeer();
  if (!peer.open) {
    // The signalling peer is still connecting: scan as soon as it is up,
    // because dialling a slot before then would never open.
    if (!peer._roomWait) {
      peer._roomWait = true;
      peer.once('open', () => {
        peer._roomWait = false;
        if (net.browsing && net.role !== 'host' && net.role !== 'client') refreshRooms(true);
      });
    }
    return;
  }
  const now = Date.now();
  for (let slot = 1; slot <= SLOT_COUNT; slot++) {
    const slotId = PUB_PREFIX + slot;
    const entry = net.pubConns.get(slotId);
    if (entry && entry.conn) {
      if (entry.conn.open && !entry.room) {
        try {
          entry.conn.send({ t: 'dir' });
        } catch (error) {
          // ignore
        }
      }
      continue;
    }
    if (!force && (net.slotRetry.get(slotId) || 0) > now) continue;
    net.slotRetry.delete(slotId);
    connectSlot(slotId, peer);
  }
}

export function startBrowsing() {
  prepareOnline();
  net.browsing = true;
  net.slotRetry.clear();
  refreshRooms(true);
  if (!net.refreshTimer) {
    net.refreshTimer = setInterval(() => {
      if (net.browsing && net.role !== 'host' && net.role !== 'client') refreshRooms();
    }, 2500);
  }
}

export function stopBrowsing() {
  net.browsing = false;
  if (net.refreshTimer) {
    clearInterval(net.refreshTimer);
    net.refreshTimer = null;
  }
  for (const [slotId, entry] of [...net.pubConns]) {
    if (entry.timer) clearTimeout(entry.timer);
    const keep = entry.conn && entry.conn === net.hostConn;
    if (!keep) closeConn(entry.conn);
    net.pubConns.delete(slotId);
  }
  net.rooms.clear();
  net.slotRetry.clear();
  emitRooms();
}

// --- hosting ----------------------------------------------------------------

function bindHostPeer(peer) {
  peer.on('connection', (conn) => onHostConnection(conn));
  peer.on('error', (err) => {
    if (net.role !== 'host' || net.hostPeer !== peer) return;
    if (err && (err.type === 'unavailable-id' || err.type === 'peer-unavailable')) return;
    bus.emit('netError', { message: describe(err) });
  });
}

function onHostConnection(conn) {
  if (net.role !== 'host' || !conn) return;
  const id = conn.peer || randomId('p');
  const old = net.conns.get(id);
  if (old && old !== conn) {
    net.conns.delete(id);
    closeConn(old);
  }
  net.conns.set(id, conn);
  conn.on('data', (data) => {
    bus.emit('netData', data, id);
  });
  const announce = () => bus.emit('netConnOpened', { id });
  if (conn.open) announce();
  else conn.on('open', announce);
  const gone = () => {
    if (net.conns.get(id) === conn) {
      net.conns.delete(id);
      bus.emit('netConnClosed', { id });
    }
  };
  conn.on('close', gone);
  conn.on('error', gone);
}

function claimSlot(slot) {
  return new Promise((resolve) => {
    const peer = new Peer(PUB_PREFIX + slot, { debug: 1 });
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      peer.off('open', onOpen);
      peer.off('error', onError);
      resolve(value);
    };
    const onOpen = () => finish({ peer, slot });
    const onError = (err) => {
      destroyPeer(peer);
      if (err && err.type === 'network') finish({ error: err });
      else finish(null);
    };
    peer.on('open', onOpen);
    peer.on('error', onError);
  });
}

export async function hostRoom(isPublic) {
  if (net.role === 'host') return;
  if (typeof Peer === 'undefined') {
    bus.emit('netError', { message: describe({ type: 'unavailable' }) });
    return;
  }
  stopBrowsing();
  cancelRejoin();
  cancelClaim();
  const token = ++net.sessionToken;

  if (!isPublic) {
    ensurePrivatePeer();
    const begin = (peer) => {
      if (net.role === 'host' || !peer) return;
      net.role = 'host';
      net.mode = 'private';
      net.code = peer._roomCode || net.privateCode;
      net.hostPeer = peer;
      net.roomPeerId = peer.id ? String(peer.id) : '';
      net.conns.clear();
      bindHostPeer(peer);
      bus.emit('netReady', { code: net.code, public: false });
    };
    if (net.privateReady && net.privatePeer) {
      begin(net.privatePeer);
    } else {
      net.privateWaiters.push(begin);
    }
    return;
  }

  for (let slot = 1; slot <= SLOT_COUNT; slot++) {
    const result = await claimSlot(slot);
    if (token !== net.sessionToken) {
      if (result && result.peer) destroyPeer(result.peer);
      return;
    }
    if (!result) continue;
    if (result.error) {
      bus.emit('netError', { message: describe(result.error) });
      return;
    }
    const peer = result.peer;
    net.role = 'host';
    net.mode = 'public';
    net.code = 'PUB' + result.slot;
    net.hostPeer = peer;
    net.roomPeerId = String(peer.id || PUB_PREFIX + result.slot);
    net.conns.clear();
    bindHostPeer(peer);
    bus.emit('netReady', { code: net.code, public: true });
    return;
  }
  bus.emit('netError', { message: 'All public rooms are busy right now. Try again or open a private room.' });
}

// --- joining ----------------------------------------------------------------

function bindClientConn(conn, peerId, profile) {
  const sendJoin = () => {
    try {
      conn.send({ t: 'join', profile });
    } catch (error) {
      // PeerJS buffers until the channel is open.
    }
    if (net.hostConn === conn) {
      net.joining = null;
      bus.emit('netConnected');
    }
  };
  conn.on('data', (data) => {
    if (net.hostConn === conn) bus.emit('netData', data, null);
  });
  if (conn.open) {
    sendJoin();
  } else {
    conn.on('open', sendJoin);
  }
  conn.on('close', () => {
    if (net.hostConn === conn) {
      net.hostConn = null;
      bus.emit('netConnClosed', { id: peerId });
      bus.emit('netClosed');
    }
  });
  conn.on('error', () => {});
}

export function joinRoom(target, profile) {
  if (typeof Peer === 'undefined') {
    bus.emit('netError', { message: describe({ type: 'unavailable' }) });
    return;
  }
  prepareOnline();
  cancelRejoin();
  cancelClaim();
  net.sessionToken++;
  const raw = String(target || '').trim();
  const directPeer = raw.startsWith(PUB_PREFIX);
  const clean = directPeer ? raw : raw.toUpperCase();
  const isPubCode = /^PUB[1-9]$/.test(clean);
  const peerId = directPeer ? clean : isPubCode ? PUB_PREFIX + clean.slice(3) : PREFIX + clean;

  const existing = net.pubConns.get(peerId);
  const reuse = existing && existing.conn && existing.conn.open ? existing.conn : null;
  if (reuse) net.hostConn = reuse;
  stopBrowsing();
  if (!reuse) net.hostConn = null;

  net.role = 'client';
  net.mode = isPubCode || directPeer ? 'public' : 'private';
  net.joining = peerId;
  net.roomPeerId = peerId;
  net.code = isPubCode ? clean : directPeer ? 'PUB' + clean.slice(PUB_PREFIX.length) : clean.slice(PREFIX.length);

  if (reuse) {
    net.hostConn = reuse;
    bindClientConn(reuse, peerId, profile);
    return;
  }
  const peer = ensureBrowsePeer();
  const begin = () => {
    if (net.joining !== peerId || net.role !== 'client') return;
    let conn = null;
    try {
      conn = peer.connect(peerId, { reliable: true });
    } catch (error) {
      conn = null;
    }
    if (!conn) {
      net.role = null;
      net.joining = null;
      bus.emit('netError', { message: 'Could not open a connection.' });
      return;
    }
    net.hostConn = conn;
    bindClientConn(conn, peerId, profile);
  };
  if (peer.open) {
    begin();
    return;
  }
  // The signalling peer may still be connecting (for example the first time
  // this device joins a room): wait for it before dialling the room, or the
  // connection would never open.
  peer.once('open', begin);
  setTimeout(() => {
    if (net.joining === peerId && net.role === 'client' && !net.hostConn && !peer.open) {
      net.role = null;
      net.joining = null;
      bus.emit('netError', { message: describe({ type: 'network' }) });
    }
  }, 8000);
}

// --- messaging --------------------------------------------------------------

export function send(message) {
  const conn = net.hostConn;
  if (conn && conn.open) {
    try {
      conn.send(message);
    } catch (error) {
      // A message dropped on a closing channel is fine; the next one wins.
    }
  }
}

export function sendTo(id, message) {
  const conn = net.conns.get(id);
  if (conn && conn.open) {
    try {
      conn.send(message);
    } catch (error) {
      // ignore
    }
  }
}

export function broadcast(message) {
  for (const conn of [...net.conns.values()]) {
    if (conn && conn.open) {
      try {
        conn.send(message);
      } catch (error) {
        // ignore
      }
    }
  }
}

/// Host: keeps only the given connections (the match players) and closes the rest.
export function setMembers(ids) {
  const keep = new Set(ids || []);
  for (const [id, conn] of [...net.conns]) {
    if (!keep.has(id)) {
      net.conns.delete(id);
      closeConn(conn);
    }
  }
}

/// The host's PeerJS id (where players connect to a public room), or ''.
export function hostPeerId() {
  return net.hostPeer && net.hostPeer.id ? String(net.hostPeer.id) : '';
}

/// The address of the room this device is in — the host peer's id, which a
/// new host claims again after the old one steps down.
export function roomAddress() {
  return net.roomPeerId || '';
}

/// This device's id in the room: 'host' while hosting, otherwise its own peer
/// id, which is what the host's connection table calls it.
export function selfPeerId() {
  if (net.role === 'host') return 'host';
  return net.browsePeer && net.browsePeer.id ? String(net.browsePeer.id) : '';
}

/// Stops trying to reach a room again.
export function cancelRejoin() {
  net.rejoinToken++;
  net.rejoinPeer = '';
  net.rejoinFail = null;
}

/// Stops a host claim that is still waiting for the room's address.
export function cancelClaim() {
  if (!net.claiming) return;
  net.claiming = false;
  net.sessionToken++;
}

/// Host: drops the role and releases the room's address right away, without
/// touching the peers used to browse or join other rooms.
export function stepDownAsHost() {
  if (net.role !== 'host') return;
  const hostPeer = net.hostPeer;
  net.hostPeer = null;
  net.hostId = '';
  for (const conn of net.conns.values()) closeConn(conn);
  net.conns.clear();
  net.role = null;
  if (hostPeer) {
    if (net.privatePeer === hostPeer) {
      net.privatePeer = null;
      net.privateReady = false;
    }
    destroyPeer(hostPeer);
  }
}

/// Host: lets go of the room after a short pause, so the handover message has
/// time to reach the other players before the address is released.
export function releaseRoomSoon(delay = 420) {
  if (net.role !== 'host') return false;
  const hostPeer = net.hostPeer;
  const conns = [...net.conns.values()];
  net.hostPeer = null;
  net.hostId = '';
  net.conns.clear();
  net.role = null;
  net.mode = null;
  net.code = '';
  net.roomPeerId = '';
  if (hostPeer && net.privatePeer === hostPeer) {
    net.privatePeer = null;
    net.privateReady = false;
  }
  setTimeout(() => {
    for (const conn of conns) closeConn(conn);
    if (hostPeer) destroyPeer(hostPeer);
  }, delay);
  return true;
}

/// Takes over a room's address as its new host, trying again while the old
/// host still holds it. Resolves { ok: true } once the room is open again.
export function claimRoomAsHost(peerId, opts = {}) {
  if (!peerId || typeof Peer === 'undefined') return Promise.resolve({ ok: false });
  stopBrowsing();
  cancelRejoin();
  if (net.hostConn) {
    const old = net.hostConn;
    net.hostConn = null;
    closeConn(old);
  }
  net.sessionToken++;
  const token = net.sessionToken;
  const claimId = (net.claimId = (net.claimId || 0) + 1);
  net.claiming = true;
  net.role = 'client';
  const tries = opts.tries || 30;
  const interval = opts.interval || 450;
  const delay = opts.delay || 0;
  return new Promise((resolve) => {
    let attempt = 0;
    const finish = (result) => {
      if (net.claimId === claimId) net.claiming = false;
      resolve(result);
    };
    const run = () => {
      if (!net.claiming || token !== net.sessionToken) {
        finish({ ok: false, cancelled: true });
        return;
      }
      const peer = new Peer(peerId, { debug: 1 });
      let settled = false;
      const retry = () => {
        if (settled) return;
        settled = true;
        destroyPeer(peer);
        attempt += 1;
        if (attempt >= tries) {
          if (token === net.sessionToken) net.role = null;
          finish({ ok: false });
          return;
        }
        setTimeout(run, interval);
      };
      peer.on('open', () => {
        if (settled) return;
        settled = true;
        if (!net.claiming || token !== net.sessionToken) {
          destroyPeer(peer);
          finish({ ok: false, cancelled: true });
          return;
        }
        net.role = 'host';
        net.mode = peerId.startsWith(PUB_PREFIX) ? 'public' : 'private';
        net.code = net.mode === 'public' ? 'PUB' + peerId.slice(PUB_PREFIX.length) : peerId.slice(PREFIX.length);
        net.roomPeerId = peerId;
        net.hostPeer = peer;
        net.hostId = '';
        net.conns.clear();
        bindHostPeer(peer);
        finish({ ok: true });
      });
      peer.on('error', retry);
    };
    if (delay > 0) setTimeout(run, delay);
    else run();
  });
}

/// Client: keeps trying to reach the room's new host at `peerId`, sending the
/// join again and again until it answers or `timeout` ms pass. Emits
/// 'netRejoinFailed' when nobody opens the room in time.
export function rejoinRoom(peerId, profile, opts = {}) {
  if (!peerId || typeof Peer === 'undefined') {
    bus.emit('netRejoinFailed');
    return;
  }
  stopBrowsing();
  if (net.hostConn) {
    const old = net.hostConn;
    net.hostConn = null;
    closeConn(old);
  }
  net.role = 'client';
  net.mode = peerId.startsWith(PUB_PREFIX) ? 'public' : 'private';
  net.roomPeerId = peerId;
  net.joining = null;
  const token = (net.rejoinToken = (net.rejoinToken || 0) + 1);
  const interval = opts.interval || 600;
  const deadline = Date.now() + (opts.timeout || 20000);
  const rejoinId = opts.rejoin || '';

  const fail = () => {
    if (net.rejoinToken !== token) return;
    net.rejoinPeer = '';
    net.rejoinFail = null;
    net.role = null;
    bus.emit('netRejoinFailed');
  };

  const attempt = () => {
    if (net.rejoinToken !== token) return;
    if (Date.now() > deadline) {
      fail();
      return;
    }
    const peer = ensureBrowsePeer();
    if (!peer || peer.destroyed) {
      setTimeout(attempt, interval);
      return;
    }
    if (!peer.open) {
      // Wait for the signalling peer to come up before dialling again.
      let waited = false;
      const onOpen = () => {
        if (waited) return;
        waited = true;
        peer.off('open', onOpen);
        if (net.rejoinToken === token) attempt();
      };
      peer.once('open', onOpen);
      setTimeout(() => {
        if (waited) return;
        waited = true;
        peer.off('open', onOpen);
        if (net.rejoinToken === token) setTimeout(attempt, interval);
      }, 1500);
      return;
    }
    let conn = null;
    try {
      conn = peer.connect(peerId, { reliable: true });
    } catch (error) {
      conn = null;
    }
    if (!conn) {
      setTimeout(attempt, interval);
      return;
    }
    let opened = false;
    let retried = false;
    let joinedIn = false;
    const next = () => {
      if (opened || retried) return;
      retried = true;
      if (net.rejoinFail === next) net.rejoinFail = null;
      closeConn(conn);
      if (net.rejoinToken === token) setTimeout(attempt, interval);
    };
    net.rejoinPeer = peerId;
    net.rejoinFail = next;
    conn.on('open', () => {
      if (retried) return;
      opened = true;
      if (net.rejoinFail === next) net.rejoinFail = null;
      net.hostConn = conn;
      try {
        conn.send({ t: 'join', profile, rejoin: rejoinId });
      } catch (error) {
        // PeerJS buffers until the channel is open.
      }
      bus.emit('netConnected');
    });
    conn.on('data', (data) => {
      if (net.hostConn !== conn) return;
      if (data && data.t === 'joined') {
        joinedIn = true;
        net.rejoinPeer = '';
        net.rejoinFail = null;
      }
      bus.emit('netData', data, null);
    });
    conn.on('close', () => {
      if (net.hostConn === conn) {
        net.hostConn = null;
        if (joinedIn) {
          bus.emit('netConnClosed', { id: peerId });
          bus.emit('netClosed');
        } else if (net.rejoinToken === token) {
          // Dropped before the room answered: try again.
          if (net.rejoinToken === token) setTimeout(attempt, interval);
        }
      } else if (!opened) {
        next();
      }
    });
    conn.on('error', () => next());
    setTimeout(() => {
      if (!opened) next();
    }, 2400);
  };
  attempt();
}

export function connectionIds() {
  return [...net.conns.keys()];
}

export function closeNet() {
  net.intentional = true;
  net.sessionToken++;
  const hostConn = net.hostConn;
  net.hostConn = null;
  stopBrowsing();
  closeConn(hostConn);
  for (const conn of net.conns.values()) closeConn(conn);
  net.conns.clear();
  const hostPeer = net.hostPeer;
  net.hostPeer = null;
  if (hostPeer) destroyPeer(hostPeer);
  if (net.privatePeer && net.privatePeer !== hostPeer) destroyPeer(net.privatePeer);
  net.privatePeer = null;
  net.privateReady = false;
  if (net.browsePeer) destroyPeer(net.browsePeer);
  net.browsePeer = null;
  net.role = null;
  net.mode = null;
  net.code = '';
  net.hostId = '';
  net.joining = null;
  net.roomPeerId = '';
  net.claiming = false;
  cancelRejoin();
  net.privateWaiters = [];
  net.pubConns.clear();
  net.rooms.clear();
  net.slotRetry.clear();
  emitRooms();
  setTimeout(() => {
    net.intentional = false;
  }, 0);
}
