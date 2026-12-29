// Public room registry: the list of open public rooms lives in Supabase so
// every player sees the same rooms, with their game-mode labels, no matter
// whose device is browsing. The host refreshes its row every few seconds;
// rooms whose heartbeat went stale are simply hidden from the list.
//
// The table is public on purpose — an open public room IS public — so the
// anon key may read and write it, and guests can browse and host too.

import * as cloud from './cloud.js?v=20261231n';

const TABLE = '/rest/v1/public_rooms';
const FRESH_MS = 30000;
const CLEAN_MS = 30 * 60 * 1000;
let lastSweep = 0;

function cleanPlayers(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 8).map((p) => ({
    username: String((p && p.username) || 'Fighter').slice(0, 14),
    team: p && p.team === 1 ? 1 : 0,
    host: !!(p && p.host)
  }));
}

export function roomsAvailable() {
  return cloud.cloudConfigured();
}

/// Lists public rooms whose host heartbeat is recent.
export async function listPublicRooms() {
  if (!cloud.cloudConfigured()) return { ok: false, rooms: [] };
  const since = new Date(Date.now() - FRESH_MS).toISOString();
  const res = await cloud.anonApi(
    `${TABLE}?select=*&updated_at=gt.${encodeURIComponent(since)}&order=updated_at.desc&limit=40`
  );
  if (!res.ok) return { ok: false, rooms: [], error: res.error };
  const rows = Array.isArray(res.data) ? res.data : [];
  const rooms = rows.map((r) => ({
    peerId: r.peer_id,
    code: r.code,
    hostName: r.host_name,
    status: r.status === 'playing' ? 'playing' : 'lobby',
    sword: r.sword === 'grid' ? 'grid' : 'free',
    slowmo: !!r.slowmo,
    players: cleanPlayers(r.players),
    cloud: true
  }));
  return { ok: true, rooms };
}

/// Opens or refreshes this host's public room row.
export function publishPublicRoom(peerId, info) {
  if (!cloud.cloudConfigured() || !peerId || !info) return;
  try {
    cloud
      .anonApi(`${TABLE}?on_conflict=peer_id`, {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=minimal',
        body: [
          {
            peer_id: String(peerId).slice(0, 64),
            code: String(info.code || '').slice(0, 12),
            host_name: String(info.hostName || 'Host').slice(0, 14),
            status: info.status === 'playing' ? 'playing' : 'lobby',
            sword: info.sword === 'grid' ? 'grid' : 'free',
            slowmo: !!info.slowmo,
            players: cleanPlayers(info.players),
            updated_at: new Date().toISOString()
          }
        ]
      })
      .catch(() => {});
  } catch (error) {
    // The list is a nicety; hosting works without it.
  }
}

/// Removes the host's row when the room closes.
export function clearPublicRoom(peerId) {
  if (!cloud.cloudConfigured() || !peerId) return;
  try {
    cloud
      .anonApi(`${TABLE}?peer_id=eq.${encodeURIComponent(String(peerId))}`, {
        method: 'DELETE',
        prefer: 'return=minimal'
      })
      .catch(() => {});
  } catch (error) {
    // The row will simply expire on its own.
  }
}

/// Occasionally sweeps away rows left behind by hosts who closed the game.
export function sweepOldRooms() {
  if (!cloud.cloudConfigured()) return;
  const now = Date.now();
  if (now - lastSweep < 5 * 60 * 1000) return;
  lastSweep = now;
  const cutoff = new Date(now - CLEAN_MS).toISOString();
  try {
    cloud
      .anonApi(`${TABLE}?updated_at=lt.${encodeURIComponent(cutoff)}`, {
        method: 'DELETE',
        prefer: 'return=minimal'
      })
      .catch(() => {});
  } catch (error) {
    // ignore
  }
}
