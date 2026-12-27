// Online play over a WebRTC data channel, paired through the free PeerJS
// signalling cloud. The room code is the peer id, so there is nothing to sign
// up for: one player creates a room, the other types its code.
//
// Events on the bus: 'netReady' {code}, 'netConnected', 'netData' message,
// 'netError' {message}, 'netClosed'.

import { bus } from './bus.js';

const PREFIX = 'mr4-';
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const net = {
  role: null,
  code: '',
  peer: null,
  conn: null,
  intentional: false,
  hostRetries: 0
};

function randomCode() {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  let code = '';
  for (const b of bytes) code += CODE_CHARS[b % CODE_CHARS.length];
  return code;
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

function fail(error) {
  bus.emit('netError', { message: describe(error) });
}

function onRemoteGone() {
  if (net.intentional) return;
  net.conn = null;
  bus.emit('netClosed');
}

function bindConn(conn) {
  net.conn = conn;
  conn.on('data', (data) => bus.emit('netData', data));
  conn.on('close', onRemoteGone);
  conn.on('error', onRemoteGone);
}

export function hostRoom() {
  closeNet();
  if (typeof Peer === 'undefined') {
    fail({ type: 'unavailable' });
    return;
  }
  net.role = 'host';
  net.code = randomCode();
  openHost();
}

function openHost() {
  const peer = new Peer(PREFIX + net.code, { debug: 1 });
  net.peer = peer;

  peer.on('open', () => bus.emit('netReady', { code: net.code }));

  peer.on('connection', (conn) => {
    if (net.conn) {
      conn.close();
      return;
    }
    bindConn(conn);
    if (conn.open) bus.emit('netConnected');
    else conn.on('open', () => bus.emit('netConnected'));
  });

  peer.on('error', (error) => {
    if (error.type === 'unavailable-id' && net.hostRetries < 3) {
      net.hostRetries++;
      net.code = randomCode();
      peer.destroy();
      openHost();
      return;
    }
    fail(error);
  });
}

export function joinRoom(code) {
  closeNet();
  if (typeof Peer === 'undefined') {
    fail({ type: 'unavailable' });
    return;
  }
  net.role = 'client';
  net.code = code;

  const peer = new Peer({ debug: 1 });
  net.peer = peer;

  peer.on('open', () => {
    const conn = peer.connect(PREFIX + code, { reliable: true });
    bindConn(conn);
    if (conn.open) bus.emit('netConnected');
    else conn.on('open', () => bus.emit('netConnected'));
  });

  peer.on('error', fail);
}

export function send(message) {
  if (net.conn && net.conn.open) {
    try {
      net.conn.send(message);
    } catch (error) {
      // A message dropped on a closing channel is fine; the next one wins.
    }
  }
}

export function closeNet() {
  net.intentional = true;
  if (net.conn) {
    net.conn.removeAllListeners();
    try {
      net.conn.close();
    } catch (error) {
      // already closed
    }
  }
  if (net.peer) {
    net.peer.removeAllListeners();
    try {
      net.peer.destroy();
    } catch (error) {
      // already destroyed
    }
  }
  net.conn = null;
  net.peer = null;
  net.role = null;
  net.code = '';
  net.hostRetries = 0;
  // Let the destroyed objects' own events pass, then listen again.
  setTimeout(() => {
    net.intentional = false;
  }, 0);
}
