// Main menu: accounts, customization, friends, online lobby. The duel itself
// runs in FightScene. Menus are real DOM panels over the Phaser-drawn moonlit
// colosseum, so text entry and scrolling behave natively on every device.

import { session } from '../session.js?v=20271231a';
import { bus } from '../bus.js?v=20271231a';
import {
  prepareOnline,
  startBrowsing,
  refreshRooms,
  hostRoom,
  joinRoom,
  closeNet,
  send,
  sendTo,
  broadcast,
  setMembers,
  hostPeerId,
  roomAddress,
  selfPeerId,
  claimRoomAsHost,
  rejoinRoom,
  cancelRejoin,
  cancelClaim,
  stepDownAsHost,
  releaseRoomSoon,
  connectionIds
} from '../net.js?v=20271231a';
import { iconDataURI } from '../icons.js?v=20271231a';
import {
  ARMORS,
  TRIMS,
  CAPES,
  GLOWS,
  BLADES,
  cloneLoadout,
  normalizeLoadout
} from '../art.js?v=20271231a';
import { drawKnightPreview } from '../engine3d.js?v=20271231a';
import * as accounts from '../accounts.js?v=20271231a';
import { haptic } from '../haptics.js?v=20271231a';
import { sfx, unlockAudio } from '../sfx.js?v=20271231a';
import {
  mountGoogleButton,
  onGoogleCredential,
  signInWithApple,
  googleSignInReady,
  appleSignInReady
} from '../oauth.js?v=20271231a';
import { saveGoogleClientId, saveAppleServicesId } from '../auth-config.js?v=20271231a';
import { omegaUnlocked, blitzUnlocked } from '../omega.js?v=20271231a';
import * as cloud from '../cloud.js?v=20271231a';
import { chatLog, clearChat, cleanChatText, pushChat } from '../chat.js?v=20271231a';
import * as friends from '../friends.js?v=20271231a';
import * as rooms from '../rooms.js?v=20271231a';

const COARSE = window.matchMedia('(any-pointer: coarse)').matches;

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function colorHex(n) {
  return '#' + Number(n).toString(16).padStart(6, '0');
}

function icon(name, color = '#ffffff', size = 18) {
  const uri = iconDataURI(name, color);
  if (!uri) return '';
  return `<img class="ic" width="${size}" height="${size}" alt="" src="${uri}">`;
}

function cleanProfile(raw) {
  const name =
    raw && typeof raw.username === 'string' && raw.username.trim()
      ? raw.username.trim().slice(0, 14)
      : 'Fighter';
  return { username: name, loadout: normalizeLoadout(raw && raw.loadout) };
}

function cleanRoster(list) {
  if (!Array.isArray(list) || list.length < 2) return null;
  return list.slice(0, 6).map((raw, i) => {
    const p = cleanProfile(raw);
    p.team = raw && (raw.team === 0 || raw.team === 1) ? raw.team : i === 1 ? 1 : 0;
    return p;
  });
}

const MAX_ROOM_PLAYERS = 6;

const CPU_LOADOUT = { armor: 0, trim: 1, cape: 2, glow: 1, blade: 2 };
// Omega, the very hard robot unlocked by beating the Computer: amethyst armor,
// gold trim, midnight cape, violet glow and a royal blade.
const OMEGA_LOADOUT = { armor: 5, trim: 1, cape: 0, glow: 3, blade: 5 };
// Blitz, the ultra-fast robot unlocked by beating Omega: azure armor, steel
// trim, frost cape, cyan glow and a frost blade.
const BLITZ_LOADOUT = { armor: 1, trim: 0, cape: 5, glow: 0, blade: 3 };

// One-time database setup shown on the cloud sync screen, run in Supabase's
// SQL editor: a profiles row per account, readable and writable only by its
// owner. Safe to run again.
const CLOUD_SQL = `create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null,
  loadout jsonb not null default '{}'::jsonb,
  friends jsonb not null default '[]'::jsonb,
  stats jsonb not null default '{"wins":0,"losses":0}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.profiles enable row level security;
drop policy if exists "Profiles are readable by their owner" on public.profiles;
create policy "Profiles are readable by their owner" on public.profiles
  for select using (auth.uid() = id);
drop policy if exists "Profiles are created by their owner" on public.profiles;
create policy "Profiles are created by their owner" on public.profiles
  for insert with check (auth.uid() = id);
drop policy if exists "Profiles are updated by their owner" on public.profiles;
create policy "Profiles are updated by their owner" on public.profiles
  for update using (auth.uid() = id) with check (auth.uid() = id);
alter table public.profiles add column if not exists room_code text;
alter table public.profiles add column if not exists room_at timestamptz;
drop policy if exists "Profiles are readable by signed-in players" on public.profiles;
create policy "Profiles are readable by signed-in players" on public.profiles
  for select using (auth.role() = 'authenticated');
create table if not exists public.friend_requests (
  id bigint generated always as identity primary key,
  from_id uuid not null references auth.users(id) on delete cascade,
  to_id uuid not null references auth.users(id) on delete cascade,
  from_name text not null,
  to_name text not null,
  status text not null default 'pending',
  created_at timestamptz not null default now(),
  unique (from_id, to_id)
);
alter table public.friend_requests enable row level security;
drop policy if exists "Requests are visible to their players" on public.friend_requests;
create policy "Requests are visible to their players" on public.friend_requests
  for select using (auth.uid() = from_id or auth.uid() = to_id);
drop policy if exists "Players send their own requests" on public.friend_requests;
create policy "Players send their own requests" on public.friend_requests
  for insert with check (auth.uid() = from_id);
drop policy if exists "Players answer or cancel their requests" on public.friend_requests;
create policy "Players answer or cancel their requests" on public.friend_requests
  for update using (auth.uid() = from_id or auth.uid() = to_id);
drop policy if exists "Players delete their requests" on public.friend_requests;
create policy "Players delete their requests" on public.friend_requests
  for delete using (auth.uid() = from_id or auth.uid() = to_id);
create table if not exists public.direct_messages (
  id bigint generated always as identity primary key,
  sender_id uuid not null references auth.users(id) on delete cascade,
  recipient_id uuid not null references auth.users(id) on delete cascade,
  sender_name text not null,
  recipient_name text not null,
  body text not null,
  read boolean not null default false,
  created_at timestamptz not null default now()
);
alter table public.direct_messages enable row level security;
drop policy if exists "Messages are visible to their players" on public.direct_messages;
create policy "Messages are visible to their players" on public.direct_messages
  for select using (auth.uid() = sender_id or auth.uid() = recipient_id);
drop policy if exists "Players send their own messages" on public.direct_messages;
create policy "Players send their own messages" on public.direct_messages
  for insert with check (auth.uid() = sender_id);
drop policy if exists "Players mark their messages read" on public.direct_messages;
create policy "Players mark their messages read" on public.direct_messages
  for update using (auth.uid() = sender_id or auth.uid() = recipient_id);
grant usage on schema public to anon, authenticated;
grant select, insert, update on table public.profiles to authenticated;
grant select, insert, update, delete on table public.friend_requests to authenticated;
grant select, insert, update, delete on table public.direct_messages to authenticated;
create table if not exists public.public_rooms (
  peer_id text primary key,
  code text not null,
  host_name text not null,
  status text not null default 'lobby',
  sword text not null default 'free',
  slowmo boolean not null default false,
  players jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.public_rooms enable row level security;
drop policy if exists "Public rooms are visible to everyone" on public.public_rooms;
create policy "Public rooms are visible to everyone" on public.public_rooms
  for select using (true);
drop policy if exists "Anyone can open a public room" on public.public_rooms;
create policy "Anyone can open a public room" on public.public_rooms
  for insert with check (true);
drop policy if exists "Anyone can update a public room" on public.public_rooms;
create policy "Anyone can update a public room" on public.public_rooms
  for update using (true);
drop policy if exists "Anyone can remove a public room" on public.public_rooms;
create policy "Anyone can remove a public room" on public.public_rooms
  for delete using (true);
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on table public.public_rooms to anon, authenticated;`;

export class MenuScene extends Phaser.Scene {
  constructor() {
    super('Menu');
  }

  create() {
    this.screen = 'home';
    session.tutorial = false;
    session.slowmo = false;
    this.authTab = 'signin';
    this.provider = null;
    this.profile = accounts.getCurrentProfile();
    this.draftLoadout = cloneLoadout(this.profile.loadout);
    this.netPhase = 'idle'; // idle | hosting | joining | lobby
    this.pendingDuel = 'ai'; // which duel the sword-style chooser is for
    this.roomCode = '';
    this.joinCode = '';
    this.netMessage = '';
    this.netError = '';
    this.publicRooms = [];
    this.room = null;
    this.hostRoom = null;
    this.formError = '';
    this.friendsError = '';
    this.social = null;
    this.socialLoading = false;
    this.friendDraft = '';
    this.dmWith = '';
    this.unfriendName = '';
    this.dmMessages = [];
    this.dmLoading = false;
    this.dmError = '';
    this.socialTimer = null;
    this.dmTimer = null;
    this.presenceTimer = null;
    this.cloudRooms = [];
    this.roomPollTimer = null;
    this.roomHeartbeat = null;
    this.publishedRoomPeer = '';
    this.joinWatch = null;
    this.joinWaited = 0;
    // Host change bookkeeping: null | 'claim' (opening the room as host) |
    // 'rejoin' (waiting to connect to the new host).
    this.migrating = null;
    this.migrationTimer = null;
    this.migrationClaim = null;
    this.ghostTimer = null;
    this.steppingDown = false;
    this.roomNameDraft = null;
    this.socialSig = '';
    this.dmSig = '';
    this.starting = false;
    this.keepNet = false;
    this.toastMsg = '';
    // First visit to the site: ask whether to open the tutorial.
    this.welcome = false;
    try {
      this.welcome = localStorage.getItem('bladequad.welcomed') !== '1';
    } catch (error) {
      this.welcome = true;
    }
    try {
      // First person is the default; only an explicit pick of third person
      // switches the camera back.
      this.viewPref = localStorage.getItem('bladequad.view') === 'third' ? 'third' : 'first';
    } catch (error) {
      this.viewPref = 'first';
    }
    session.view = this.viewPref;
    try {
      this.swordPref = localStorage.getItem('bladequad.sword') === 'grid' ? 'grid' : 'free';
    } catch (error) {
      this.swordPref = 'free';
    }
    session.swordMode = this.swordPref;
    try {
      const saved = localStorage.getItem('bladequad.graphics');
      // Ultra is the default; only an explicit pick of Standard or High
      // switches the duel renderer down.
      this.graphicsPref = saved === 'standard' || saved === 'high' ? saved : 'ultra';
    } catch (error) {
      this.graphicsPref = 'ultra';
    }
    session.graphics = this.graphicsPref;

    this.bg = this.add.image(0, 0, 'bg-sky3d').setOrigin(0.5, 0.5).setDepth(0).setTint(0x8e97b6);
    // Online duels are launched on top of the menu so the room stays
    // answerable. While the duel runs, the menu's backdrop is hidden: the
    // Phaser canvas is transparent and sits above the WebGL view, so a
    // visible backdrop would paint straight over the 3D arena.
    const fightScene = this.scene.get('Fight');
    if (fightScene && fightScene.events) {
      fightScene.events.on('shutdown', () => {
        if (this.bg) this.bg.setVisible(true);
      });
    }
    this.embers = null;

    this.root = document.createElement('div');
    this.root.className = 'menu-overlay';
    const uiRoot = document.getElementById('ui-root') || document.body;
    uiRoot.appendChild(this.root);
    this.boundClick = (event) => this.onRootClick(event);
    this.root.addEventListener('click', this.boundClick);

    // Phaser keeps keyboard captures game-wide. Release any left over from a
    // duel so every letter types normally into the menu's fields.
    try {
      if (this.input.keyboard.clearCaptures) this.input.keyboard.clearCaptures();
      else if (this.input.keyboard.manager && this.input.keyboard.manager.clearCaptures) {
        this.input.keyboard.manager.clearCaptures();
      }
    } catch (error) {
      // Typing still works if the capture list cannot be cleared.
    }

    this.netHandlers = [
      ['netReady', (data) => this.onNetReady(data)],
      ['netConnected', () => this.onNetConnected()],
      ['netData', (message, fromId) => this.onNetData(message, fromId)],
      ['netConnOpened', (info) => this.onNetConnOpened(info)],
      ['netConnClosed', (info) => this.onNetConnClosed(info)],
      ['netError', (data) => this.onNetError(data)],
      ['netClosed', () => this.onNetClosed()],
      ['netRejoinFailed', () => this.onRejoinFailed()],
      ['rooms', (list) => this.onRooms(list)],
      ['chatLine', (line) => this.onChatLine(line)]
    ];
    for (const [event, fn] of this.netHandlers) bus.on(event, fn);

    this.scale.on('resize', this.layout, this);

    this.events.once('shutdown', () => {
      this.cancelMigration();
      this.cancelGhostPrune();
      this.stopSocialPolling();
      this.stopRoomPolling();
      this.clearJoinWatchdog();
      this.clearPublicAdvertisement();
      if (this.presenceTimer) {
        clearInterval(this.presenceTimer);
        this.presenceTimer = null;
      }
      if (!this.keepNet) closeNet();
      if (this.root && this.root.parentNode) this.root.parentNode.removeChild(this.root);
      for (const [event, fn] of this.netHandlers) bus.off(event, fn);
      this.scale.off('resize', this.layout, this);
      if (this.embers) {
        this.embers.destroy();
        this.embers = null;
      }
      clearTimeout(this.toastTimer);
    });

    this.layout(this.scale.gameSize);
    this.render();
    this.finishCloudEntry();
  }

  /// Finishes a Google or Apple sign-in that came back from the cloud, then
  /// refreshes a cloud account in the background so progress made on another
  /// device shows up here.
  async finishCloudEntry() {
    let changed = false;
    let notice = '';
    try {
      const redirect = await cloud.consumeOAuthRedirect();
      if (redirect) {
        if (redirect.error) {
          notice = redirect.error;
        } else if (redirect.session) {
          const result = await accounts.adoptCloudOAuth(redirect.session);
          if (result.ok) {
            this.profile = result.profile;
            this.draftLoadout = cloneLoadout(result.profile.loadout);
            changed = true;
            notice = `Signed in as ${result.profile.username}.`;
          } else {
            notice = result.error || 'Could not finish the sign-in.';
          }
        }
      }
    } catch (error) {
      notice = 'Could not finish the sign-in. Check your connection and try again.';
    }
    if (!changed) {
      try {
        const fresh = await accounts.refreshCloudProfile();
        if (fresh) {
          this.profile = fresh;
          this.draftLoadout = cloneLoadout(fresh.loadout);
          changed = true;
        }
      } catch (error) {
        // Offline: keep the profile cached on this device.
      }
    }
    // The player may have already moved on to a duel before the cloud answered.
    if (this.starting || !this.root || !this.root.parentNode) return;
    if (changed && this.screen === 'home') {
      haptic('parry');
      sfx('win');
      this.render();
    }
    if (notice) this.showToast(notice);
  }

  // --- backdrop -------------------------------------------------------------

  layout(size) {
    const w = size.width;
    const h = size.height;
    this.cameras.resize(w, h);
    const scale = Math.max(w / 1024, h / 768);
    this.bg.setDisplaySize(1024 * scale, 768 * scale).setPosition(w / 2, h / 2);

    if (this.embers) {
      this.embers.destroy();
      this.embers = null;
    }
    this.embers = this.add
      .particles(0, 0, 'px-dust', {
        x: { min: 0, max: w },
        y: { min: h * 0.45, max: h + 10 },
        lifespan: { min: 4500, max: 8500 },
        speedY: { min: -80, max: -28 },
        speedX: { min: -16, max: 16 },
        scale: { min: 0.5, max: 1.4 },
        alpha: { start: 0.65, end: 0 },
        tint: [0x4ff2ff, 0xff5fa8, 0xffd166],
        frequency: 190,
        blendMode: 'ADD'
      })
      .setDepth(4);
  }

  // --- rendering ------------------------------------------------------------

  go(screen) {
    this.stopSocialPolling();
    this.stopRoomPolling();
    this.screen = screen;
    this.unfriendName = '';
    this.formError = '';
    this.friendsError = '';
    if (screen === 'customize') this.draftLoadout = cloneLoadout(this.profile.loadout);
    this.render();
    const main = this.root.querySelector('.menu-main');
    if (main) main.scrollTop = 0;
  }

  render() {
    this.profile = accounts.getCurrentProfile();
    let body = '';
    switch (this.screen) {
      case 'auth':
        body = this.renderAuth();
        break;
      case 'cloud':
        body = this.renderCloud();
        break;
      case 'provider':
        body = this.renderProvider();
        break;
      case 'account':
        body = this.renderAccount();
        break;
      case 'friends':
        body = this.renderFriends();
        break;
      case 'dm':
        body = this.renderDM();
        break;
      case 'customize':
        body = this.renderCustomize();
        break;
      case 'style':
        body = this.renderStyleChoice();
        break;
      case 'online':
        body = this.renderOnline();
        break;
      default:
        body = this.renderHome();
    }

    const p = this.profile;
    const armor = ARMORS[p.loadout.armor];
    const chip = p.signedIn
      ? `<button class="account-chip" data-action="account" title="Account">
           <span class="avatar" style="--av:${colorHex(armor.base)}">${esc(p.username.slice(0, 1).toUpperCase())}</span>
           <span class="chip-name">${esc(p.username)}</span>
           ${p.provider !== 'local' ? `<span class="provider-dot">${esc(accounts.providerLabel(p.provider))}</span>` : ''}
         </button>`
      : `<button class="account-chip guest" data-action="auth">${icon('log-in', '#ffd166', 16)}<span>Sign in</span></button>`;

    this.root.innerHTML = `
      <div class="menu-top">
        <button class="brand-mini" data-action="home"><img class="brand-logo" src="assets/logo-mark.svg?v=20271231a" alt=""><span>SWORD CLASH</span></button>
        ${chip}
      </div>
      <main class="menu-main">${body}</main>
      <div class="toast" role="status"></div>
      ${this.welcome ? this.renderWelcome() : ''}
      ${this.unfriendName ? this.renderUnfriendConfirm() : ''}
    `;

    this.afterRender();
  }

  // --- first-visit prompt ---------------------------------------------------

  renderWelcome() {
    return `
      <div class="welcome-dark" role="dialog" aria-modal="true" aria-labelledby="welcome-title">
        <div class="welcome-card">
          <div class="title-badge">${icon('graduation-cap', '#ffd166', 28)}</div>
          <h2 id="welcome-title">First time here?</h2>
          <p class="muted">The tutorial teaches you the moves in a few short steps.</p>
          <div class="stack">
            <button class="btn btn-gold btn-full" data-action="welcome-tutorial">${icon('play', '#201203', 18)} Start the tutorial</button>
            <button class="btn btn-ghost btn-full" data-action="welcome-skip">Skip for now</button>
          </div>
        </div>
      </div>
    `;
  }

  closeWelcome() {
    this.welcome = false;
    try {
      localStorage.setItem('bladequad.welcomed', '1');
    } catch (error) {
      // The prompt is simply asked again next time.
    }
  }

  /// "Are you sure?" shown before a friend is taken off the list.
  renderUnfriendConfirm() {
    const name = this.unfriendName;
    return `
      <div class="welcome-dark" role="dialog" aria-modal="true" aria-labelledby="unfriend-title">
        <div class="welcome-card">
          <div class="title-badge">${icon('user-minus', '#ffb3c1', 28)}</div>
          <h2 id="unfriend-title">Unfriend ${esc(name)}?</h2>
          <p class="muted">They will be taken off your friends list. You can always send them a friend request again later.</p>
          <div class="stack">
            <button class="btn btn-rose btn-full" data-action="unfriend-confirm">${icon('user-minus', '#ffffff', 18)} Yes, unfriend ${esc(name)}</button>
            <button class="btn btn-ghost btn-full" data-action="unfriend-cancel">Keep ${esc(name)}</button>
          </div>
        </div>
      </div>
    `;
  }

  afterRender() {
    const main = this.root.querySelector('.menu-main');
    if (main) main.scrollTop = 0;

    if (this.screen === 'auth') {
      const form = this.root.querySelector('#auth-form');
      if (form) form.addEventListener('submit', (event) => this.submitAuth(event));
    } else if (this.screen === 'cloud') {
      const form = this.root.querySelector('#cloud-form');
      if (form) form.addEventListener('submit', (event) => this.submitCloudSetup(event));
    } else if (this.screen === 'provider') {
      const provider = this.provider === 'apple' ? 'apple' : 'google';
      if (provider === 'google' && googleSignInReady()) {
        const host = this.root.querySelector('#google-button');
        if (host) {
          onGoogleCredential((claims) => this.finishProvider('google', claims));
          mountGoogleButton(host).catch(() => {
            const note = this.root.querySelector('#google-embed .muted');
            if (note) note.textContent = 'Google sign-in could not load. Check your connection and try again.';
          });
        }
      } else {
        const setup = this.root.querySelector('#provider-setup');
        if (setup) setup.addEventListener('submit', (event) => this.submitProviderSetup(event));
        const form = this.root.querySelector('#provider-form');
        if (form) form.addEventListener('submit', (event) => this.submitProvider(event));
      }
    } else if (this.screen === 'friends') {
      const form = this.root.querySelector('#friends-form');
      if (form) form.addEventListener('submit', (event) => this.submitFriend(event));
      const input = this.root.querySelector('#friend-input');
      if (input) {
        input.addEventListener('input', () => {
          this.friendDraft = input.value;
        });
      }
    } else if (this.screen === 'dm') {
      const form = this.root.querySelector('#dm-form');
      if (form) form.addEventListener('submit', (event) => this.submitDM(event));
      const log = this.root.querySelector('#dm-log');
      if (log) log.scrollTop = log.scrollHeight;
    } else if (this.screen === 'online' && this.netPhase === 'idle') {
      const form = this.root.querySelector('#join-form');
      if (form) form.addEventListener('submit', (event) => this.submitJoin(event));
    } else if (this.screen === 'online' && this.netPhase === 'lobby') {
      const chatForm = this.root.querySelector('#chat-form');
      if (chatForm) chatForm.addEventListener('submit', (event) => this.submitChat(event));
      const nameForm = this.root.querySelector('#room-name-form');
      if (nameForm) nameForm.addEventListener('submit', (event) => this.submitRoomName(event));
      const nameInput = this.root.querySelector('#room-name-input');
      if (nameInput) {
        nameInput.addEventListener('input', () => {
          this.roomNameDraft = nameInput.value;
        });
      }
      this.refreshChatBox();
    } else if (this.screen === 'customize') {
      const canvas = this.root.querySelector('#fighter-preview');
      if (canvas) drawKnightPreview(canvas, this.draftLoadout);
      this.root.querySelectorAll('.swatch').forEach((btn) => {
        btn.addEventListener('click', () => this.pickSwatch(btn));
      });
    }
  }

  showToast(text) {
    this.toastMsg = text;
    const el = this.root.querySelector('.toast');
    if (!el) return;
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      el.classList.remove('show');
    }, 2800);
  }

  // --- home -----------------------------------------------------------------

  renderHome() {
    const p = this.profile;
    const friendsCount = p.signedIn ? p.friends.length : 0;
    const record = p.stats.wins || p.stats.losses
      ? `<span class="stat-pill">${icon('trophy', '#ffd166', 14)} ${p.stats.wins}W · ${p.stats.losses}L</span>`
      : '';
    const greet = p.signedIn
      ? `<div class="home-greet"><span>Welcome back, <b>${esc(p.username)}</b></span>${record}</div>`
      : `<div class="home-greet"><span>Playing as <b>${esc(p.username)}</b> (guest)</span></div>`;

    const moveHint = COARSE
      ? 'Use the stick to walk around your rival. Standing still is how you get hit.'
      : '<kbd>W</kbd> <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd> to walk around your rival. Standing still is how you get hit.';
    const strikeHint = COARSE
      ? 'Your sword follows your finger. Sweep it fast through your rival to cut. Prefer lanes? Pick Grid Sword and tap a lane to cut down it.'
      : 'Your sword follows your cursor. Sweep it fast through your rival to cut. Prefer lanes? Pick Grid Sword and click a lane to cut down it.';
    const defendHint = COARSE
      ? "Put your blade in the way of their swing to turn it aside, then hit them while they're open. The jump button hops over cover, the dodge button slips clear."
      : "Put your blade in the way of their swing to turn it aside, then hit them while they're open. Press <kbd>Space</kbd> to jump and <kbd>E</kbd> to dash.";
    const omegaReady = omegaUnlocked();
    const omegaEntry = omegaReady
      ? `<button class="btn btn-rose btn-lg" data-action="start-omega">
           <span class="btn-ic">${icon('skull', '#ffffff', 24)}</span>
           <span class="btn-text"><strong>Play vs Omega</strong><small>Hard robot. Fast hands, feints and ripostes.</small></span>
         </button>`
      : `<button class="btn btn-ghost btn-lg" data-action="omega-locked">
           <span class="btn-ic">${icon('lock', '#ffd166', 24)}</span>
           <span class="btn-text"><strong>Omega — Locked</strong><small>Beat the Computer to unlock Omega</small></span>
         </button>`;
    const blitzEntry = blitzUnlocked()
      ? `<button class="btn btn-violet btn-lg" data-action="start-blitz">
           <span class="btn-ic">${icon('zap', '#150b33', 24)}</span>
           <span class="btn-text"><strong>Play vs Blitz</strong><small>The fastest robot here. Blink and you'll miss it.</small></span>
         </button>`
      : `<button class="btn btn-ghost btn-lg" data-action="blitz-locked">
           <span class="btn-ic">${icon('lock', '#9fe8ff', 24)}</span>
           <span class="btn-text"><strong>Blitz — Locked</strong><small>Beat Omega to unlock Blitz</small></span>
         </button>`;

    return `
      <section class="hero">
        <div class="kicker">${icon('swords', '#ffd166', 15)} 3D SWORD FIGHT</div>
        <img class="hero-logo" src="assets/logo.svg?v=20271231a" alt="Sword Clash" draggable="false">
        <p class="tagline">A neon arena and a blade that follows your pointer. Sweep it through your rival to cut. Catch their blade with yours to block.</p>
      </section>
      <section class="menu-card home-card">
        ${greet}
        <div class="action-list">
          <button class="btn btn-cyan btn-lg" data-action="start-ai">
            <span class="btn-ic">${icon('bot', '#06121f', 24)}</span>
            <span class="btn-text"><strong>Play vs Computer</strong><small>A regular robot to fight</small></span>
          </button>
          ${omegaEntry}
          ${blitzEntry}
          <button class="btn btn-gold btn-lg" data-action="tutorial">
            <span class="btn-ic">${icon('graduation-cap', '#201203', 24)}</span>
            <span class="btn-text"><strong>Tutorial</strong><small>Learn the moves, one step at a time</small></span>
          </button>
          <button class="btn btn-rose btn-lg" data-action="online">
            <span class="btn-ic">${icon('wifi', '#ffffff', 24)}</span>
            <span class="btn-text"><strong>Online Duel</strong><small>Public rooms, or a private room with a friend</small></span>
          </button>
          <div class="action-row">
            <button class="btn btn-ghost" data-action="customize">${icon('palette', '#ffd166', 18)} Customize Fighter</button>
            <button class="btn btn-ghost" data-action="friends">${icon('users', '#4ff2ff', 18)} Friends${friendsCount ? `<span class="badge">${friendsCount}</span>` : ''}</button>
          </div>
          <button class="btn btn-ghost btn-full" data-action="trailer">${icon('play', '#ffd166', 18)} Watch the Trailer</button>
          <div class="view-select">
            <span class="view-label">${icon('camera', '#9fe8ff', 15)} View</span>
            <button class="view-btn ${this.viewPref === 'third' ? 'active' : ''}" data-action="set-view" data-view="third">Third Person</button>
            <button class="view-btn ${this.viewPref === 'first' ? 'active' : ''}" data-action="set-view" data-view="first">First Person</button>
          </div>
          <div class="view-select">
            <span class="view-label">${icon('sparkles', '#9fe8ff', 15)} Graphics</span>
            <button class="view-btn ${this.graphicsPref === 'standard' ? 'active' : ''}" data-action="set-graphics" data-graphics="standard">Standard</button>
            <button class="view-btn ${this.graphicsPref === 'high' ? 'active' : ''}" data-action="set-graphics" data-graphics="high">High</button>
            <button class="view-btn ${this.graphicsPref === 'ultra' ? 'active' : ''}" data-action="set-graphics" data-graphics="ultra">Ultra</button>
          </div>
        </div>
        ${
          p.signedIn
            ? ''
            : `<button class="signin-banner" data-action="auth">
                 <span>${icon('log-in', '#ffd166', 18)} Keep your fighter, friends and record on any device</span>
                 <strong>Sign In / Create Account</strong>
               </button>`
        }
        <div class="howto">
          <div class="howto-step"><span class="howto-n">1</span><b>Step around</b><p>${moveHint}</p></div>
          <div class="howto-step"><span class="howto-n">2</span><b>Swing the sword</b><p>${strikeHint}</p></div>
          <div class="howto-step"><span class="howto-n">3</span><b>Clash &amp; dodge</b><p>${defendHint}</p></div>
        </div>
      </section>
    `;
  }

  // --- sword style chooser (asked before every solo duel) -------------------

  chooseSword(kind) {
    if (kind === 'blitz' && blitzUnlocked()) this.pendingDuel = 'blitz';
    else if (kind === 'omega' && omegaUnlocked()) this.pendingDuel = 'omega';
    else this.pendingDuel = 'ai';
    haptic('tick');
    sfx('tap');
    this.go('style');
  }

  renderStyleChoice() {
    const omega = this.pendingDuel === 'omega';
    const blitz = this.pendingDuel === 'blitz';
    const sub = blitz
      ? 'Blitz · Ultra-Fast — a blur of steel that crosses the arena and cuts in a flash.'
      : omega
        ? 'Omega · Very Hard — parries almost every cut, feints and ripostes. Bring your best.'
        : 'Play vs Computer · pick how the blades fight';
    const badge = blitz ? 'zap' : omega ? 'skull' : 'swords';
    return `
      <section class="menu-card narrow">
        <button class="link-back" data-action="back" data-to="home">${icon('chevron-left', '#e9e6ff', 18)} Back</button>
        <div class="card-title">
          <div class="title-badge">${icon(badge, '#ffd166', 24)}</div>
          <div>
            <h2>Choose your sword fight</h2>
            <p class="muted">${sub}</p>
          </div>
        </div>
        <div class="action-list">
          <button class="btn btn-cyan btn-lg" data-action="pick-sword" data-sword="free">
            <span class="btn-ic">${icon('swords', '#06121f', 24)}</span>
            <span class="btn-text"><strong>Free Sword</strong><small>Your sword follows your cursor and swings where you sweep it — the edge cuts when it truly reaches them, and blades that meet clash</small></span>
          </button>
          <button class="btn btn-violet btn-lg" data-action="pick-sword" data-sword="grid">
            <span class="btn-ic">${icon('crosshair', '#150b33', 24)}</span>
            <span class="btn-text"><strong>Grid Sword</strong><small>Four strike quadrants: point your blade at a lane, cut down that lane, and match the rival's lane with your blade to parry</small></span>
          </button>
        </div>
      </section>
    `;
  }

  // --- auth -----------------------------------------------------------------

  renderAuth() {
    const signup = this.authTab === 'signup';
    const cloudOn = cloud.cloudConfigured();
    return `
      <section class="menu-card narrow">
        <button class="link-back" data-action="back" data-to="home">${icon('chevron-left', '#e9e6ff', 18)} Back</button>
        <div class="card-title">
          <div class="title-badge">${icon('shield', '#ffd166', 24)}</div>
          <div>
            <h2>${signup ? 'Create your fighter' : 'Welcome back'}</h2>
            <p class="muted">${
              cloudOn
                ? signup
                  ? 'One account for every device — your fighter, friends and record follow you.'
                  : 'Sign in to your fighter from any device.'
                : signup
                  ? 'Claim a name, save your look and build a friends list.'
                  : 'Sign in to your saved fighter.'
            }</p>
          </div>
        </div>
        <div class="tabs" role="tablist">
          <button class="tab ${signup ? '' : 'active'}" data-action="auth-tab" data-tab="signin" role="tab">Sign In</button>
          <button class="tab ${signup ? 'active' : ''}" data-action="auth-tab" data-tab="signup" role="tab">Create Account</button>
        </div>
        <form id="auth-form" class="form" autocomplete="on" novalidate>
          <label>Username
            <input name="username" type="text" maxlength="14" autocapitalize="none" autocomplete="username" spellcheck="false" placeholder="3–14 letters, numbers, _">
          </label>
          <label>Password
            <input name="password" type="password" maxlength="64" autocomplete="${signup ? 'new-password' : 'current-password'}" placeholder="At least 4 characters">
          </label>
          ${
            signup
              ? `<label>Confirm password
                   <input name="confirm" type="password" maxlength="64" autocomplete="new-password" placeholder="Type it again">
                 </label>`
              : ''
          }
          <div class="form-error" id="form-error" role="alert">${esc(this.formError)}</div>
          <button class="btn btn-cyan btn-full" type="submit">${signup ? 'Create Account' : 'Sign In'}</button>
        </form>
        ${
          cloudOn
            ? `<div class="divider"><span>or continue with</span></div>
               <div class="oauth-row">
                 <button class="btn oauth google" data-action="cloud-oauth" data-provider="google" type="button"><span class="g-badge">G</span> Google</button>
                 <button class="btn oauth apple" data-action="cloud-oauth" data-provider="apple" type="button">${icon('apple', '#ffffff', 18)} Apple</button>
               </div>
               <p class="fineprint">${icon('cloud', '#7df6ff', 13)} <span><b>Cross-device sync is on.</b> Sign in with the same account on any device to bring your fighter, friends and record along.</span></p>
               ${cloud.cloudBuiltIn() ? '' : `<button class="link-btn" data-action="cloud-settings" type="button">Cloud sync settings</button>`}`
            : `<p class="fineprint">${icon('lock', '#9aa0ad', 13)} <span>Accounts, friends and records are stored on this device. Passwords are salted and hashed.</span></p>
               <button class="link-btn" data-action="cloud-setup" type="button">${icon('cloud', '#9fe8ff', 15)} Turn on cross-device sync</button>`
        }
      </section>
    `;
  }

  async submitAuth(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const errorEl = form.querySelector('#form-error');
    const button = form.querySelector('button[type="submit"]');
    const username = (form.elements.username?.value || '').trim();
    const password = form.elements.password?.value || '';
    const signup = this.authTab === 'signup';
    this.formError = '';
    if (errorEl) errorEl.textContent = '';

    if (signup) {
      if (form.elements.confirm && form.elements.confirm.value !== password) {
        this.formError = 'Passwords do not match.';
        if (errorEl) errorEl.textContent = this.formError;
        return;
      }
    }
    if (button) {
      button.disabled = true;
      button.textContent = signup ? 'Forging account…' : 'Checking…';
    }
    const cloudOn = cloud.cloudConfigured();
    let result;
    if (cloudOn) {
      result = signup
        ? await accounts.cloudSignUp(username, password)
        : await accounts.cloudSignIn(username, password);
    } else {
      result = signup
        ? await accounts.signUp(username, password)
        : await accounts.signIn(username, password);
    }
    if (button) button.disabled = false;
    if (!result.ok) {
      this.formError = result.error;
      if (errorEl) errorEl.textContent = result.error;
      if (button) button.textContent = signup ? 'Create Account' : 'Sign In';
      return;
    }
    this.profile = result.profile;
    this.draftLoadout = cloneLoadout(result.profile.loadout);
    haptic('parry');
    sfx('win');
    this.go('home');
    this.showToast(signup ? `Account created. Welcome, ${result.profile.username}!` : `Welcome back, ${result.profile.username}!`);
  }

  // --- cloud sync (cross-device accounts) -----------------------------------

  renderCloud() {
    const cfg = cloud.cloudConfig();
    const on = !!cfg;
    const here = typeof location !== 'undefined' ? location.origin + location.pathname : '';
    const callback = (cfg ? cfg.url : 'https://YOUR-PROJECT.supabase.co') + '/auth/v1/callback';
    return `
      <section class="menu-card narrow">
        <button class="link-back" data-action="back" data-to="home">${icon('chevron-left', '#e9e6ff', 18)} Back</button>
        <div class="card-title">
          <div class="title-badge">${icon('cloud', '#9fe8ff', 24)}</div>
          <div>
            <h2>Cross-device sync</h2>
            <p class="muted">${
              on
                ? 'Connected. Your fighter, friends and record follow you to any device you sign in on.'
                : 'Turn on a free Supabase project once, then sign in anywhere with the same username and password.'
            }</p>
          </div>
        </div>
        <div class="stack">
          <form id="cloud-form" class="form" novalidate>
            <label>Supabase Project URL
              <input name="url" type="url" autocapitalize="none" autocomplete="off" spellcheck="false" placeholder="https://abcdefgh.supabase.co" value="${esc(cfg ? cfg.url : '')}">
            </label>
            <label>Anon public key
              <input name="key" type="text" autocapitalize="none" autocomplete="off" spellcheck="false" placeholder="eyJhbGciOi… or sb_publishable_…" value="${esc(cfg ? cfg.key : '')}">
            </label>
            <div class="form-error" id="cloud-error" role="alert">${esc(this.formError)}</div>
            <button class="btn btn-cyan btn-full" type="submit">${on ? 'Save cloud settings' : 'Turn on cloud sync'}</button>
          </form>
          ${on ? `<button class="btn btn-ghost danger btn-full" data-action="cloud-clear" type="button">${icon('x', '#ff8fa3', 18)} Turn off cloud sync</button>` : ''}
        </div>
        <div class="divider"><span>one-time setup</span></div>
        <ol class="cloud-steps">
          <li>Create a free project at <b>supabase.com/dashboard</b>.</li>
          <li>Open <b>Project Settings → API</b> and paste the <b>Project URL</b> and the <b>anon public</b> key into the boxes above.</li>
          <li>In the <b>SQL Editor</b>, run this SQL to create your profiles table:</li>
        </ol>
        <pre class="sql-box">${esc(CLOUD_SQL)}</pre>
        <button class="btn btn-ghost btn-full" data-action="cloud-copy-sql" type="button">${icon('copy', '#9fe8ff', 18)} Copy SQL</button>
        <ol class="cloud-steps" start="4">
          <li>In <b>Authentication → Sign In / Providers → Email</b>, turn <b>Confirm email</b> off and keep Email on.</li>
          <li>For Google: open <b>Authentication → Providers → Google</b>, paste your Google OAuth client ID and secret, and add <b>${esc(callback)}</b> as an authorized redirect URI in Google Cloud Console.</li>
          <li>For Apple: open <b>Authentication → Providers → Apple</b> and paste your Services ID, Team ID, Key ID and private key from Apple Developer.</li>
          <li>In <b>Authentication → URL Configuration</b>, set the Site URL to <b>${esc(here)}</b> and add it under Redirect URLs.</li>
        </ol>
        <p class="fineprint">${icon('lock', '#9aa0ad', 13)} <span>Only the public anon key is used here; Supabase checks every password and each player can only read and write their own row. Without cloud sync the game keeps using accounts saved on this device.</span></p>
      </section>
    `;
  }

  submitCloudSetup(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const errorEl = form.querySelector('#cloud-error');
    const url = form.elements.url ? form.elements.url.value : '';
    const key = form.elements.key ? form.elements.key.value : '';
    const result = cloud.saveCloudConfig(url, key);
    if (!result.ok) {
      this.formError = result.error;
      if (errorEl) errorEl.textContent = result.error;
      return;
    }
    this.formError = '';
    haptic('parry');
    sfx('win');
    this.go('auth');
    this.showToast('Cloud sync is on. Sign in or create an account on any device.');
  }

  copyCloudSql() {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard
        .writeText(CLOUD_SQL)
        .then(() => this.showToast('Setup SQL copied.'))
        .catch(() => this.showToast('Select the SQL above and copy it.'));
    } else {
      this.showToast('Select the SQL above and copy it.');
    }
  }

  startCloudOAuth(provider) {
    const url = cloud.oauthUrl(provider === 'apple' ? 'apple' : 'google');
    if (!url) {
      this.showToast('Turn on cloud sync first.');
      this.go('cloud');
      return;
    }
    unlockAudio();
    haptic('tap');
    sfx('tap');
    const label = provider === 'apple' ? 'Apple' : 'Google';
    this.showToast(`Opening ${label} sign-in…`);
    window.location.href = url;
  }

  clearCloud() {
    cloud.clearCloudConfig();
    haptic('tick');
    sfx('tap');
    this.formError = '';
    this.go('auth');
    this.showToast('Cloud sync turned off. Accounts stay on this device.');
  }

  renderProvider() {
    const provider = this.provider === 'apple' ? 'apple' : 'google';
    const label = provider === 'apple' ? 'Apple' : 'Google';
    const ready = provider === 'apple' ? appleSignInReady() : googleSignInReady();
    if (ready) {
      const embed =
        provider === 'google'
          ? `<div class="provider-embed" id="google-embed">
               <div id="google-button"></div>
               <p class="muted">Google's own sign-in window opens; your fighter and record stay on this device.</p>
             </div>`
          : `<div class="provider-embed">
               <button class="btn oauth apple big" data-action="apple-auth" type="button">${icon('apple', '#ffffff', 20)} Sign in with Apple</button>
               <p class="muted">Apple's own sign-in window opens; your fighter and record stay on this device.</p>
             </div>`;
      return `
        <section class="menu-card narrow">
          <button class="link-back" data-action="provider-back">${icon('chevron-left', '#e9e6ff', 18)} Back</button>
          <div class="provider-head">
            <div class="provider-mark ${provider}">${provider === 'google' ? '<span class="g-badge big">G</span>' : icon('apple', '#ffffff', 32)}</div>
            <h2>Continue with ${label}</h2>
          </div>
          ${embed}
          <div class="form-error" id="form-error" role="alert">${esc(this.formError)}</div>
        </section>
      `;
    }
    // No provider ID on file yet: let the player paste one in, or use the
    // name-only sign-in for now.
    const origin = typeof location !== 'undefined' ? location.origin : '';
    const setupHelp =
      provider === 'google'
        ? `In Google Cloud Console open APIs &amp; Services → Credentials → Create credentials → OAuth client ID → Web application. Add <b>${esc(origin)}</b> under Authorized JavaScript origins, then paste the client ID here.`
        : 'In the Apple Developer portal open Certificates, Identifiers &amp; Profiles → Identifiers → Services IDs, enable Sign in with Apple and add this site\'s domain, then paste the Services ID here.';
    return `
      <section class="menu-card narrow">
        <button class="link-back" data-action="provider-back">${icon('chevron-left', '#e9e6ff', 18)} Back</button>
        <div class="provider-head">
          <div class="provider-mark ${provider}">${provider === 'google' ? '<span class="g-badge big">G</span>' : icon('apple', '#ffffff', 32)}</div>
          <h2>Continue with ${label}</h2>
          <p class="muted">${label} sign-in is not set up on this site yet. Paste its ID once and ${label}'s own sign-in button appears.</p>
        </div>
        <form id="provider-setup" class="form" novalidate>
          <label>${provider === 'google' ? 'Google OAuth client ID' : 'Apple Services ID'}
            <input name="clientId" type="text" autocapitalize="none" autocomplete="off" spellcheck="false" placeholder="${provider === 'google' ? '123456-abc.apps.googleusercontent.com' : 'com.example.bladequadrants.web'}">
          </label>
          <div class="form-error" id="setup-error" role="alert"></div>
          <button class="btn btn-cyan btn-full" type="submit">Turn on ${label} sign-in</button>
        </form>
        <p class="fineprint">${icon('info', '#9aa0ad', 13)} ${setupHelp}</p>
        <div class="divider"><span>or sign in with a name for now</span></div>
        <form id="provider-form" class="form" novalidate>
          <label>${label} email or account name
            <input name="email" type="text" autocapitalize="none" autocomplete="email" spellcheck="false" placeholder="${provider === 'google' ? 'you@gmail.com' : 'you@icloud.com'}">
          </label>
          <div class="form-error" id="form-error" role="alert">${esc(this.formError)}</div>
          <button class="btn btn-ghost btn-full" type="submit">Continue with ${label}</button>
        </form>
      </section>
    `;
  }

  /// Saves a pasted provider ID on this device and turns its real sign-in on.
  submitProviderSetup(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const value = (form.elements.clientId?.value || '').trim();
    const errorEl = form.querySelector('#setup-error');
    const provider = this.provider === 'apple' ? 'apple' : 'google';
    const result = provider === 'apple' ? saveAppleServicesId(value) : saveGoogleClientId(value);
    if (!result.ok) {
      if (errorEl) errorEl.textContent = result.error;
      return;
    }
    haptic('tick');
    sfx('tap');
    this.formError = '';
    this.render();
  }

  /// Registers or signs back in with a real Google or Apple account.
  async finishProvider(provider, identity) {
    this.formError = '';
    const errorEl = this.root.querySelector('#form-error');
    if (errorEl) errorEl.textContent = '';
    if (!identity || (!identity.email && !identity.sub)) {
      this.formError = 'The sign-in window did not return an account. Please try again.';
      if (errorEl) errorEl.textContent = this.formError;
      return;
    }
    const result = await accounts.providerSignIn(provider, identity);
    if (!result.ok) {
      this.formError = result.error;
      if (errorEl) errorEl.textContent = result.error;
      return;
    }
    this.profile = result.profile;
    this.draftLoadout = cloneLoadout(result.profile.loadout);
    haptic('parry');
    sfx('win');
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
    this.go('home');
    const label = provider === 'apple' ? 'Apple' : 'Google';
    this.showToast(
      result.created
        ? `Signed in with ${label}. Your fighter is ${result.profile.username}.`
        : `Welcome back, ${result.profile.username}!`
    );
  }

  async startAppleAuth() {
    this.formError = '';
    const errorEl = this.root.querySelector('#form-error');
    if (errorEl) errorEl.textContent = '';
    try {
      const result = await signInWithApple();
      if (!result.ok) {
        this.formError = result.error;
        if (errorEl) errorEl.textContent = this.formError;
        return;
      }
      await this.finishProvider('apple', result.identity);
    } catch (error) {
      this.formError = 'Apple sign-in was cancelled or could not finish.';
      if (errorEl) errorEl.textContent = this.formError;
    }
  }

  async submitProvider(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const errorEl = form.querySelector('#form-error');
    const button = form.querySelector('button[type="submit"]');
    const email = (form.elements.email?.value || '').trim();
    if (button) {
      button.disabled = true;
      button.textContent = 'Linking…';
    }
    const result = await accounts.providerSignIn(this.provider, email);
    if (button) button.disabled = false;
    if (!result.ok) {
      this.formError = result.error;
      if (errorEl) errorEl.textContent = result.error;
      if (button) button.textContent = `Continue with ${this.provider === 'apple' ? 'Apple' : 'Google'}`;
      return;
    }
    this.profile = result.profile;
    this.draftLoadout = cloneLoadout(result.profile.loadout);
    haptic('parry');
    sfx('win');
    this.go('home');
    const label = this.provider === 'apple' ? 'Apple' : 'Google';
    this.showToast(
      result.created
        ? `Signed in with ${label}. Your fighter is ${result.profile.username}.`
        : `Welcome back, ${result.profile.username}!`
    );
  }

  renderAccount() {
    const p = this.profile;
    if (!p.signedIn) return this.renderAuth();
    const armor = ARMORS[p.loadout.armor];
    const provider = p.provider === 'local' ? 'Username & password' : `${accounts.providerLabel(p.provider)} sign-in`;
    const where = p.cloud ? 'synced across devices' : 'saved on this device';
    return `
      <section class="menu-card narrow">
        <button class="link-back" data-action="back" data-to="home">${icon('chevron-left', '#e9e6ff', 18)} Back</button>
        <div class="account-hero">
          <div class="avatar big" style="--av:${colorHex(armor.base)}">${esc(p.username.slice(0, 1).toUpperCase())}</div>
          <h2>${esc(p.username)}</h2>
          <p class="muted">${icon(p.cloud ? 'cloud' : 'lock', p.cloud ? '#7df6ff' : '#9aa0ad', 14)} ${esc(provider)} · ${where}</p>
        </div>
        <div class="stats-row">
          <div class="stat-card"><b>${p.stats.wins}</b><span>Victories</span></div>
          <div class="stat-card"><b>${p.stats.losses}</b><span>Defeats</span></div>
          <div class="stat-card"><b>${p.friends.length}</b><span>Friends</span></div>
        </div>
        <div class="stack">
          <button class="btn btn-ghost" data-action="customize">${icon('palette', '#ffd166', 18)} Customize Fighter</button>
          <button class="btn btn-ghost" data-action="friends">${icon('users', '#4ff2ff', 18)} Friends List</button>
          ${cloud.cloudBuiltIn() ? '' : `<button class="btn btn-ghost" data-action="cloud-settings">${icon('cloud', '#7df6ff', 18)} Cloud Sync Settings</button>`}
          <button class="btn btn-ghost danger" data-action="sign-out">${icon('log-out', '#ff8fa3', 18)} Sign Out</button>
        </div>
      </section>
    `;
  }

  // --- friends --------------------------------------------------------------

  renderFriends() {
    const p = this.profile;
    if (!p.signedIn) {
      return `
        <section class="menu-card narrow">
          <button class="link-back" data-action="back" data-to="home">${icon('chevron-left', '#e9e6ff', 18)} Back</button>
          <div class="empty-state">
            <div class="empty-mark">${icon('users', '#8f88b3', 36)}</div>
            <h2>Friends need an account</h2>
            <p class="muted">Sign in or create an account to send friend requests and chat with your rivals.</p>
            <div class="stack">
              <button class="btn btn-cyan" data-action="auth">Sign In / Create Account</button>
              <button class="btn btn-ghost" data-action="back" data-to="home">Keep playing as guest</button>
            </div>
          </div>
        </section>
      `;
    }
    const social = this.social;
    const list = social ? social.friends : [];
    const incoming = social ? social.incoming : [];
    const outgoing = social ? social.outgoing : [];

    const requestRows = incoming.length
      ? `<div class="friend-section">Friend requests</div>
         <ul class="friend-list">${incoming
           .map(
             (r) => `
           <li class="friend-row">
             <span class="friend-avatar">${esc(String(r.name).slice(0, 1).toUpperCase())}</span>
             <span class="friend-info"><b>${esc(r.name)}</b><small>wants to be friends</small></span>
             <span class="friend-actions">
               <button class="btn btn-cyan btn-sm" data-action="accept-request" data-id="${esc(String(r.id))}">Accept</button>
               <button class="icon-btn" data-action="decline-request" data-id="${esc(String(r.id))}" title="Decline" aria-label="Decline ${esc(r.name)}">${icon('x', '#ffb3c1', 16)}</button>
             </span>
           </li>`
           )
           .join('')}</ul>`
      : '';
    const outgoingRows = outgoing.length
      ? `<div class="friend-section">Sent requests</div>
         <ul class="friend-list">${outgoing
           .map(
             (r) => `
           <li class="friend-row">
             <span class="friend-avatar">${esc(String(r.name).slice(0, 1).toUpperCase())}</span>
             <span class="friend-info"><b>${esc(r.name)}</b><small>waiting for them to accept…</small></span>
             <span class="friend-actions">
               <button class="icon-btn" data-action="cancel-request" data-id="${esc(String(r.id))}" title="Cancel request" aria-label="Cancel request to ${esc(r.name)}">${icon('x', '#ffb3c1', 16)}</button>
             </span>
           </li>`
           )
           .join('')}</ul>`
      : '';

    let friendRows;
    if (this.socialLoading) {
      friendRows = `<li class="friend-empty">${icon('users', '#8f88b3', 24)}<span>Loading friends…</span></li>`;
    } else if (!social) {
      friendRows = `<li class="friend-empty">${icon('users', '#8f88b3', 24)}<span>${esc(this.friendsError || 'Could not load your friends list.')}</span></li>`;
    } else if (!list.length) {
      friendRows = `<li class="friend-empty">${icon('users', '#8f88b3', 24)}<span>No friends yet. Send a request with a username above — once they accept, you can message them and join their rooms.</span></li>`;
    } else {
      friendRows = list
        .map(
          (f) => `
        <li class="friend-row">
          <span class="friend-avatar">${esc(f.username.slice(0, 1).toUpperCase())}</span>
          <span class="friend-info">
            <b>${esc(f.username)}</b>
            <small>${f.online ? 'In an open room — tap Join' : social.cloud ? 'Offline' : 'On this device'}</small>
          </span>
          <span class="friend-actions">
            ${f.online ? `<button class="btn btn-cyan btn-sm" data-action="join-friend" data-code="${esc(f.roomCode)}" data-name="${esc(f.username)}">Join</button>` : ''}
            <button class="btn btn-ghost btn-sm" data-action="dm-open" data-name="${esc(f.username)}">${icon('message-circle', '#9fe8ff', 14)} Message</button>
            <button class="icon-btn" data-action="remove-friend" data-name="${esc(f.username)}" title="Remove friend" aria-label="Remove ${esc(f.username)}">${icon('x', '#ffb3c1', 16)}</button>
          </span>
        </li>`
        )
        .join('');
    }

    return `
      <section class="menu-card narrow">
        <button class="link-back" data-action="back" data-to="home">${icon('chevron-left', '#e9e6ff', 18)} Back</button>
        <div class="card-title">
          <div class="title-badge">${icon('users', '#4ff2ff', 24)}</div>
          <div><h2>Friends</h2><p class="muted">Send a friend request, chat privately, and join a friend's room.</p></div>
        </div>
        <form id="friends-form" class="inline-form" novalidate>
          <input id="friend-input" name="friend" type="text" maxlength="14" autocapitalize="none" autocomplete="off" spellcheck="false" placeholder="Friend's username" value="${esc(this.friendDraft || '')}">
          <button class="btn btn-cyan" type="submit">${icon('user-plus', '#06121f', 18)} Send Request</button>
        </form>
        <div class="form-error" id="friends-error" role="alert">${esc(this.friendsError)}</div>
        ${requestRows}
        ${outgoingRows}
        <div class="friend-section">My friends</div>
        <ul class="friend-list">${friendRows}</ul>
        <div class="hint-box">${icon('wifi', '#4ff2ff', 16)}<span>Requests must be accepted before you become friends. When a friend opens a room, a <b>Join</b> button appears here — and <b>Message</b> opens a private chat.</span></div>
        <button class="btn btn-rose btn-full" data-action="online">${icon('swords', '#ffffff', 18)} Start an Online Duel</button>
      </section>
    `;
  }

  openFriends() {
    prepareOnline();
    this.screen = 'friends';
    this.unfriendName = '';
    this.friendsError = '';
    this.social = null;
    this.socialLoading = true;
    this.socialSig = '';
    this.stopSocialPolling();
    this.render();
    this.loadSocial(true);
  }

  socialSignature(state) {
    if (!state) return '';
    return JSON.stringify({
      f: state.friends.map((f) => [f.username, f.online, f.roomCode]),
      i: state.incoming.map((r) => [String(r.id), r.name]),
      o: state.outgoing.map((r) => [String(r.id), r.name])
    });
  }

  async loadSocial(announce) {
    if (!this.profile || !this.profile.signedIn) return;
    let state;
    try {
      state = await friends.refresh();
    } catch (error) {
      state = { ok: false, error: 'Could not reach the cloud. Check your connection.' };
    }
    if (!this.root || !this.root.parentNode) return;
    this.socialLoading = false;
    if (!state.ok) {
      this.social = null;
      this.friendsError = state.error || 'Could not load friends.';
      if (this.screen === 'friends') this.render();
      return;
    }
    this.social = state;
    if (announce) this.friendsError = '';
    this.socialSig = this.socialSignature(state);
    if (this.screen === 'friends') this.render();
    if (this.screen === 'friends' && !this.socialTimer) {
      this.socialTimer = setInterval(() => this.pollSocial(), 4000);
    }
  }

  async pollSocial() {
    if (this.screen !== 'friends' || !this.root || this.root.style.display === 'none') return;
    if (!this.profile || !this.profile.signedIn) return;
    let state;
    try {
      state = await friends.refresh();
    } catch (error) {
      return;
    }
    if (!state || !state.ok || this.screen !== 'friends' || !this.root) return;
    const sig = this.socialSignature(state);
    if (sig === this.socialSig) return;
    const input = this.root.querySelector('#friend-input');
    if (input) this.friendDraft = input.value;
    this.social = state;
    this.socialSig = sig;
    this.render();
  }

  stopSocialPolling() {
    if (this.socialTimer) {
      clearInterval(this.socialTimer);
      this.socialTimer = null;
    }
    if (this.dmTimer) {
      clearInterval(this.dmTimer);
      this.dmTimer = null;
    }
  }

  async runFriendAction(fn, okText) {
    let result;
    try {
      result = await fn();
    } catch (error) {
      result = { ok: false, error: 'Something went wrong. Check your connection.' };
    }
    if (!result || !result.ok) {
      this.friendsError = (result && result.error) || 'Something went wrong.';
      if (this.screen === 'friends' && this.root) this.render();
      return;
    }
    haptic('tick');
    sfx('tap');
    await this.loadSocial(false);
    if (okText) this.showToast(okText);
  }

  joinFriend(code, name) {
    const roomCode = String(code || '').trim();
    if (!roomCode) return;
    sfx('tap');
    haptic('tick');
    if (this.netPhase !== 'idle' || this.hostRoom || this.room) this.leaveOnline();
    this.startJoining(roomCode, name || roomCode);
    this.showToast(`Joining ${name || 'friend'}'s room…`);
  }

  async submitFriend(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const input = form.elements.friend;
    const errorEl = this.root.querySelector('#friends-error');
    const button = form.querySelector('button[type="submit"]');
    const name = String(input?.value || '').trim();
    this.friendDraft = name;
    this.friendsError = '';
    if (errorEl) errorEl.textContent = '';
    if (button) button.disabled = true;
    let result;
    try {
      result = await friends.sendRequest(name);
    } catch (error) {
      result = { ok: false, error: 'Could not reach the cloud. Check your connection.' };
    }
    if (button) button.disabled = false;
    if (!this.root) return;
    if (!result.ok) {
      this.friendsError = result.error;
      if (errorEl) errorEl.textContent = result.error;
      return;
    }
    this.friendDraft = '';
    haptic(result.accepted ? 'parry' : 'tick');
    sfx(result.accepted ? 'win' : 'tap');
    await this.loadSocial(false);
    this.showToast(
      result.accepted
        ? `${result.username} accepted — you are now friends!`
        : `Friend request sent to ${result.username}.`
    );
  }

  // --- private messages -----------------------------------------------------

  openDM(name) {
    const other = String(name || '').trim();
    if (!other) return;
    this.dmWith = other;
    this.dmMessages = [];
    this.dmLoading = true;
    this.dmError = '';
    this.dmSig = '';
    this.stopSocialPolling();
    this.go('dm');
    this.loadDM(true);
    this.dmTimer = setInterval(() => {
      if (this.screen !== 'dm' || !this.root || this.root.style.display === 'none') return;
      this.loadDM(false);
    }, 3000);
  }

  async loadDM(redraw) {
    const other = this.dmWith;
    if (!other) return;
    let res;
    try {
      res = await friends.listMessages(other);
    } catch (error) {
      res = { ok: false, error: 'Could not reach the cloud. Check your connection.', messages: [] };
    }
    if (!this.root || this.screen !== 'dm' || this.dmWith !== other) return;
    this.dmLoading = false;
    if (!res.ok) {
      this.dmError = res.error || 'Could not load messages.';
      if (redraw) this.render();
      return;
    }
    const sig = JSON.stringify(res.messages);
    if (!redraw && sig === this.dmSig) return;
    this.dmSig = sig;
    this.dmMessages = res.messages;
    this.dmError = '';
    if (redraw) this.render();
    else this.refreshDmLog();
  }

  dmLogHtml() {
    if (this.dmLoading) return `<div class="chat-empty">Loading messages…</div>`;
    if (!this.dmMessages.length) {
      return `<div class="chat-empty">No messages yet — say hi to ${esc(this.dmWith)}.</div>`;
    }
    return this.dmMessages
      .map(
        (m) =>
          `<div class="chat-line"><b>${m.mine ? 'You' : esc(m.name)}</b> ${esc(m.text)}</div>`
      )
      .join('');
  }

  refreshDmLog() {
    if (!this.root) return;
    const log = this.root.querySelector('#dm-log');
    if (!log) return;
    log.innerHTML = this.dmLogHtml();
    log.scrollTop = log.scrollHeight;
  }

  renderDM() {
    const name = this.dmWith;
    return `
      <section class="menu-card narrow">
        <button class="link-back" data-action="dm-back">${icon('chevron-left', '#e9e6ff', 18)} Friends</button>
        <div class="card-title">
          <div class="title-badge">${icon('message-circle', '#9fe8ff', 24)}</div>
          <div>
            <h2>${esc(name)}</h2>
            <p class="muted">Private chat — only you and ${esc(name)} can read these messages.</p>
          </div>
        </div>
        <div class="chat-log dm-log" id="dm-log">${this.dmLogHtml()}</div>
        <div class="form-error" id="dm-error" role="alert">${esc(this.dmError || '')}</div>
        <form id="dm-form" class="chat-form" novalidate>
          <input name="text" type="text" maxlength="${friends.MAX_MESSAGE}" autocomplete="off" placeholder="Message ${esc(name)}…">
          <button class="btn btn-cyan" type="submit">${icon('send', '#06121f', 16)} Send</button>
        </form>
      </section>
    `;
  }

  async submitDM(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const input = form.elements.text;
    const errorEl = this.root.querySelector('#dm-error');
    const text = input ? input.value : '';
    let result;
    try {
      result = await friends.sendMessage(this.dmWith, text);
    } catch (error) {
      result = { ok: false, error: 'Could not reach the cloud. Check your connection.' };
    }
    if (!result.ok) {
      this.dmError = result.error || 'Message not sent.';
      if (errorEl) errorEl.textContent = this.dmError;
      return;
    }
    this.dmError = '';
    if (errorEl) errorEl.textContent = '';
    if (input) {
      input.value = '';
      input.focus();
    }
    haptic('tick');
    sfx('tap');
    this.dmSig = '';
    await this.loadDM(false);
  }

  // --- customization --------------------------------------------------------

  swatchGroup(title, key, list) {
    const current = this.draftLoadout[key];
    return `
      <div class="swatch-group">
        <div class="swatch-title"><span>${title}</span><em id="label-${key}">${esc(list[current].name)}</em></div>
        <div class="swatches">
          ${list
            .map(
              (opt, i) => `
            <button type="button" class="swatch ${i === current ? 'selected' : ''}" data-group="${key}" data-index="${i}"
              style="--sw:${colorHex(opt.base)};--sw2:${colorHex(opt.light || opt.base)}"
              title="${esc(opt.name)}" aria-label="${title}: ${esc(opt.name)}" aria-pressed="${i === current}"></button>`
            )
            .join('')}
        </div>
      </div>
    `;
  }

  renderCustomize() {
    return `
      <section class="menu-card wide">
        <div class="screen-head">
          <button class="link-back" data-action="back" data-to="home">${icon('chevron-left', '#e9e6ff', 18)} Back</button>
          <h2>Customize Fighter</h2>
          <span class="pill">${esc(this.profile.username)}</span>
        </div>
        <div class="customize-grid">
          <div class="preview-wrap">
            <canvas id="fighter-preview" width="480" height="600" aria-label="3D fighter preview"></canvas>
            <p class="preview-note">${icon('sparkles', '#ffd166', 14)} Changes preview live. Save to keep them.</p>
          </div>
          <div class="options">
            ${this.swatchGroup('Suit', 'armor', ARMORS)}
            ${this.swatchGroup('Chrome', 'trim', TRIMS)}
            ${this.swatchGroup('Holo Coat', 'cape', CAPES)}
            ${this.swatchGroup('Neon Glow', 'glow', GLOWS)}
            ${this.swatchGroup('Energy Blade', 'blade', BLADES)}
            <div class="customize-actions">
              <button class="btn btn-cyan" data-action="customize-save">${icon('save', '#06121f', 18)} Save Fighter</button>
              <button class="btn btn-ghost" data-action="back" data-to="home">Cancel</button>
            </div>
          </div>
        </div>
      </section>
    `;
  }

  pickSwatch(btn) {
    const group = btn.dataset.group;
    const index = Number(btn.dataset.index);
    const lists = { armor: ARMORS, trim: TRIMS, cape: CAPES, glow: GLOWS, blade: BLADES };
    if (!lists[group] || !Number.isInteger(index)) return;
    this.draftLoadout = { ...this.draftLoadout, [group]: index };
    const canvas = this.root.querySelector('#fighter-preview');
    if (canvas) drawKnightPreview(canvas, this.draftLoadout);
    this.root.querySelectorAll(`.swatch[data-group="${group}"]`).forEach((other) => {
      const on = other === btn;
      other.classList.toggle('selected', on);
      other.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    const label = this.root.querySelector(`#label-${group}`);
    if (label) label.textContent = lists[group][index].name;
    haptic('guard');
    sfx('guard');
  }

  // --- online lobby ---------------------------------------------------------

  openOnline() {
    this.netPhase = 'idle';
    this.room = null;
    this.hostRoom = null;
    this.roomCode = '';
    this.joinCode = '';
    this.netError = '';
    this.netMessage = '';
    this.publicRooms = [];
    this.cloudRooms = [];
    this.screen = 'online';
    clearChat();
    prepareOnline();
    startBrowsing();
    this.render();
    this.startRoomPolling();
  }

  leaveOnline() {
    this.cancelMigration();
    this.cancelGhostPrune();
    this.roomNameDraft = null;
    // Host: hand the room to the player who has been in it longest before
    // letting go of it.
    const handed = this.hostRoom ? this.handOverHost(true) : null;
    this.stopPresence();
    this.stopRoomPolling();
    this.clearJoinWatchdog();
    if (handed) {
      this.stopRoomHeartbeat();
      releaseRoomSoon(420);
    } else {
      this.clearPublicAdvertisement();
      closeNet();
    }
    this.netPhase = 'idle';
    this.roomCode = '';
    this.joinCode = '';
    this.room = null;
    this.hostRoom = null;
    this.netError = '';
    this.netMessage = '';
    this.publicRooms = [];
    this.cloudRooms = [];
    clearChat();
  }

  /// Tells friends which room they can join (only while the lobby is open),
  /// or clears it when there is no room. Best-effort.
  publishPresence() {
    const open = this.hostRoom && this.hostRoom.status === 'lobby' ? this.hostRoom.code : null;
    friends.setPresence(open);
  }

  startPresenceTimer() {
    if (this.presenceTimer) return;
    this.presenceTimer = setInterval(() => {
      if (this.hostRoom && this.hostRoom.status === 'lobby') friends.setPresence(this.hostRoom.code);
    }, 60000);
  }

  stopPresence() {
    if (this.presenceTimer) {
      clearInterval(this.presenceTimer);
      this.presenceTimer = null;
    }
    friends.setPresence(null);
  }

  // --- public room registry (cloud) -----------------------------------------

  startRoomPolling() {
    this.stopRoomPolling();
    rooms.sweepOldRooms();
    this.refreshCloudRooms();
    this.roomPollTimer = setInterval(() => {
      if (this.screen !== 'online' || this.netPhase !== 'idle') return;
      this.refreshCloudRooms();
    }, 3000);
  }

  stopRoomPolling() {
    if (this.roomPollTimer) {
      clearInterval(this.roomPollTimer);
      this.roomPollTimer = null;
    }
  }

  async refreshCloudRooms() {
    if (!rooms.roomsAvailable()) return;
    let res;
    try {
      res = await rooms.listPublicRooms();
    } catch (error) {
      return;
    }
    if (!this.root) return;
    if (res && res.ok) this.cloudRooms = res.rooms;
    if (this.screen === 'online' && this.netPhase === 'idle') {
      const el = this.root.querySelector('#public-rooms');
      if (el) el.innerHTML = this.renderRoomList();
    }
  }

  /// Host: puts this public room in the shared list (and refreshes it).
  publishPublicAdvertisement() {
    const r = this.hostRoom;
    if (!r || !r.public) return;
    const peerId = hostPeerId();
    if (!peerId) return;
    this.publishedRoomPeer = peerId;
    const info = this.publicRoomInfo();
    if (info) rooms.publishPublicRoom(peerId, info);
  }

  startRoomHeartbeat() {
    if (this.roomHeartbeat) return;
    this.roomHeartbeat = setInterval(() => {
      if (this.hostRoom && this.hostRoom.public) this.publishPublicAdvertisement();
    }, 5000);
  }

  /// Stops refreshing the public row without removing it — the new host takes
  /// it over at the same address after a handover.
  stopRoomHeartbeat() {
    if (this.roomHeartbeat) {
      clearInterval(this.roomHeartbeat);
      this.roomHeartbeat = null;
    }
    this.publishedRoomPeer = '';
  }

  clearPublicAdvertisement() {
    if (this.roomHeartbeat) {
      clearInterval(this.roomHeartbeat);
      this.roomHeartbeat = null;
    }
    if (this.publishedRoomPeer) {
      rooms.clearPublicRoom(this.publishedRoomPeer);
      this.publishedRoomPeer = '';
    }
  }

  renderOnline() {
    if (this.netPhase === 'hosting') {
      return `
        <section class="menu-card narrow lobby-card">
          <div class="card-title">
            <div class="title-badge">${icon('wifi', '#ff8fa3', 24)}</div>
            <div><h2>Online Duel</h2><p class="muted">Opening your room…</p></div>
          </div>
          <div class="waiting-box"><span class="spinner"></span><p>Raising the arena…</p></div>
          <button class="btn btn-ghost btn-full" data-action="leave-room">Cancel</button>
        </section>
      `;
    }
    if (this.netPhase === 'joining') {
      return `
        <section class="menu-card narrow lobby-card">
          <div class="card-title">
            <div class="title-badge">${icon('swords', '#4ff2ff', 24)}</div>
            <div><h2>Joining ${esc(this.joinCode)}</h2><p class="muted">Entering the room…</p></div>
          </div>
          <div class="waiting-box"><span class="spinner"></span><p id="net-message">${esc(this.netMessage || 'Connecting…')}</p></div>
          <button class="btn btn-ghost btn-full" data-action="leave-room">Cancel</button>
        </section>
      `;
    }
    if (this.netPhase === 'lobby') {
      return this.renderRoomLobby();
    }
    return this.renderOnlineHome();
  }

  renderOnlineHome() {
    return `
      <section class="menu-card narrow">
        <button class="link-back" data-action="back" data-to="home">${icon('chevron-left', '#e9e6ff', 18)} Back</button>
        <div class="card-title">
          <div class="title-badge">${icon('wifi', '#ff8fa3', 24)}</div>
          <div><h2>Online Rooms</h2><p class="muted">Jump into a public room or host your own with Orange and White teams.</p></div>
        </div>
        <div class="form-error" role="alert">${esc(this.netError)}</div>
        <div class="action-row">
          <button class="btn btn-rose" data-action="host-public">${icon('wifi', '#ffffff', 18)} Public Room</button>
          <button class="btn btn-ghost" data-action="host-private">${icon('lock', '#ffd166', 18)} Private Room</button>
        </div>
        <div class="room-list-head">
          <span>PUBLIC ROOMS</span>
          <button class="icon-btn" data-action="refresh-rooms" title="Refresh rooms" aria-label="Refresh rooms">${icon('rotate-ccw', '#9fe8ff', 16)}</button>
        </div>
        <div id="public-rooms" class="room-list">${this.renderRoomList()}</div>
        <div class="divider"><span>or join with a code</span></div>
        <form id="join-form" class="inline-form" novalidate>
          <input name="code" type="text" maxlength="4" autocapitalize="characters" autocomplete="off" spellcheck="false" placeholder="CODE">
          <button class="btn btn-cyan" type="submit">${icon('swords', '#06121f', 18)} Join</button>
        </form>
        <p class="fineprint">${icon('users', '#9aa0ad', 13)} You appear as <b>${esc(this.profile.username)}</b> with your saved fighter. The host assigns teams.</p>
      </section>
    `;
  }

  /// Public rooms come from two places — the shared cloud list and the
  /// PeerJS directory scan — merged by peer id so each room appears once,
  /// with labels showing its game mode and whether anyone can join it now.
  renderRoomList() {
    const merged = new Map();
    for (const r of this.publicRooms || []) {
      if (r && r.peerId) merged.set(r.peerId, r);
    }
    for (const r of this.cloudRooms || []) {
      if (r && r.peerId) merged.set(r.peerId, { ...(merged.get(r.peerId) || {}), ...r });
    }
    const list = [...merged.values()];
    if (!list.length) {
      return `<div class="room-empty">${icon('wifi', '#8f88b3', 22)}<span>No public rooms open right now. Open a Public Room and it appears here for everyone.</span></div>`;
    }
    return list
      .map((r) => {
        const players = Array.isArray(r.players) ? r.players : [];
        const c0 = players.filter((p) => p.team === 0).length;
        const c1 = players.filter((p) => p.team === 1).length;
        const full = players.length >= MAX_ROOM_PLAYERS;
        const inBattle = !!r.status && r.status !== 'lobby';
        const tags = `<span class="room-tags">
            <span class="room-tag sword">${r.sword === 'grid' ? 'Grid Sword' : 'Free Sword'}</span>
            ${r.slowmo ? '<span class="room-tag slow">Slow-Mo</span>' : ''}
            <span class="room-tag ${inBattle ? 'battle' : 'open'}">${inBattle ? 'In battle' : 'Open'}</span>
          </span>`;
        return `<div class="room-row${inBattle ? ' busy' : ''}">
          <span class="room-main">
            <b>${esc(r.name || `${r.hostName || 'Host'}'s room`)}</b>
            <small><i class="team-dot orange"></i>${c0} Orange · <i class="team-dot white"></i>${c1} White · ${players.length}/${MAX_ROOM_PLAYERS}</small>
            ${tags}
          </span>
          ${
            inBattle
              ? `<span class="pill">In battle</span>`
              : full
                ? `<span class="pill">Full</span>`
                : `<button class="btn btn-cyan btn-sm" data-action="join-room" data-peer="${esc(r.peerId)}" data-label="${esc(r.code || 'Room')}">Join</button>`
          }
        </div>`;
      })
      .join('');
  }

  renderRoomLobby() {
    const room = this.hostRoom || this.room;
    if (!room) return this.renderOnlineHome();
    const isHost = !!this.hostRoom;
    const players = Array.isArray(room.players) ? room.players : [];
    const c0 = players.filter((p) => p.team === 0).length;
    const c1 = players.filter((p) => p.team === 1).length;
    const myId = selfPeerId();
    const liveIds = isHost ? new Set(connectionIds()) : null;
    const allHere = !isHost || players.every((p) => p.id === 'host' || liveIds.has(p.id));
    const canStart = players.length >= 2 && c0 >= 1 && c1 >= 1 && allHere;

    const rows = players
      .map((p) => {
        const team = p.team === 1 ? 1 : 0;
        const isMe = this.steppingDown ? p.id === 'prev' : !!myId && p.id === myId;
        const assign = isHost
          ? `<span class="team-pick">
               <button class="team-btn orange ${team === 0 ? 'active' : ''}" data-action="assign-team" data-id="${esc(p.id)}" data-team="0" title="Orange team" aria-label="Move ${esc(p.username)} to Orange team" aria-pressed="${team === 0}"></button>
               <button class="team-btn white ${team === 1 ? 'active' : ''}" data-action="assign-team" data-id="${esc(p.id)}" data-team="1" title="White team" aria-label="Move ${esc(p.username)} to White team" aria-pressed="${team === 1}"></button>
             </span>`
          : '';
        const makeHost =
          isHost && p.id !== 'host'
            ? `<button class="btn btn-ghost btn-sm host-btn" data-action="make-host" data-id="${esc(p.id)}" title="Give host to ${esc(p.username)}">Make host</button>`
            : '';
        const profile = `<span class="friend-avatar team-${team === 0 ? 'orange' : 'white'}">${esc(String(p.username).slice(0, 1).toUpperCase())}</span>
          <span class="friend-info">
            <b>${esc(p.username)}${p.id === 'host' ? ` ${icon('crown', '#ffd166', 13)}` : ''}${isMe ? ' <span class="pill me">YOU</span>' : ''}</b>
            <small>${p.id === 'host' ? 'Host · ' : ''}${team === 0 ? 'Orange team' : 'White team'}</small>
          </span>`;
        const profileTap = isMe
          ? `<span class="room-player-btn self">${profile}</span>`
          : `<button type="button" class="room-player-btn" data-action="room-add-friend" data-name="${esc(p.username)}" title="Send ${esc(p.username)} a friend request">${profile}<span class="room-add-tag" aria-hidden="true">${icon('user-plus', '#9fe8ff', 14)}</span></button>`;
        return `<li class="friend-row room-player">
          ${profileTap}
          <span class="friend-actions">${assign}${makeHost}</span>
        </li>`;
      })
      .join('');

    const codeBox = room.public
      ? `<div class="room-banner public">${icon('wifi', '#4ff2ff', 18)}<span><b>Public room</b> · ${esc(room.code)}<small>Anyone can find this room in the public list.</small></span></div>`
      : `<div class="room-code-box">
           <span>ROOM CODE</span>
           <strong id="room-code">${esc(room.code)}</strong>
           <button class="btn btn-cyan" data-action="copy-code">${icon('copy', '#06121f', 18)} Copy Code</button>
         </div>`;

    return `
      <section class="menu-card narrow lobby-card">
        <button class="link-back" data-action="leave-room">${icon('chevron-left', '#e9e6ff', 18)} Leave Room</button>
        <div class="card-title">
          <div class="title-badge">${icon('users', '#ff9d4d', 24)}</div>
          <div>
            <h2>${esc(room.name || `${room.hostName}'s Room`)}</h2>
            <p class="muted">${room.public ? 'Public room' : 'Private room'} · ${players.length}/${MAX_ROOM_PLAYERS} fighters</p>
          </div>
        </div>
        ${
          isHost
            ? `<form id="room-name-form" class="inline-form room-name-form" novalidate>
                 <input id="room-name-input" name="roomname" type="text" maxlength="24" autocomplete="off" spellcheck="false" placeholder="Room name" value="${esc(this.roomNameDraft !== null ? this.roomNameDraft : room.name || '')}">
                 <button class="btn btn-ghost" type="submit">${icon('pencil', '#ffd166', 16)} Rename</button>
               </form>`
            : ''
        }
        ${codeBox}
        <div class="lobby-status" id="net-message">${
          this.migrating === 'claim'
            ? 'Taking over as host — opening the room again…'
            : this.migrating === 'rejoin'
              ? `Reconnecting to ${esc(room.hostName)}'s room…`
              : isHost
                ? canStart
                  ? 'Assign teams, then start the battle when you are ready.'
                  : allHere
                    ? 'Wait for a rival, or assign at least one fighter to each team.'
                    : 'Waiting for everyone to reconnect…'
                : `Waiting for ${esc(room.hostName)} to start the battle…`
        }</div>
        <ul class="friend-list">${rows}</ul>
        ${
          players.length > 1
            ? `<p class="fineprint room-friend-hint">${icon('user-plus', '#9aa0ad', 13)} Tap a fighter's name to send them a friend request.</p>`
            : ''
        }
        <div class="lobby-chat">
          <div class="chat-head">${icon('message-circle', '#9fe8ff', 15)} <span>Room chat</span></div>
          <div class="chat-log" id="chat-log">${this.renderChatLines()}</div>
          <form id="chat-form" class="chat-form" novalidate>
            <input name="text" type="text" maxlength="140" autocomplete="off" placeholder="Message the room…">
            <button class="btn btn-cyan" type="submit">${icon('send', '#06121f', 16)} Send</button>
          </form>
        </div>
        <div class="view-select">
          <span class="view-label">${icon('swords', '#ffd166', 15)} Sword</span>
          <button class="view-btn ${room.sword === 'grid' ? '' : 'active'}" data-action="room-sword" data-sword="free" ${isHost ? '' : 'disabled'}>Free Sword</button>
          <button class="view-btn ${room.sword === 'grid' ? 'active' : ''}" data-action="room-sword" data-sword="grid" ${isHost ? '' : 'disabled'}>Grid Sword</button>
        </div>
        <div class="view-select">
          <span class="view-label">${icon('hourglass', '#9fe8ff', 15)} Slow-Mo</span>
          <button class="view-btn ${room.slowmo ? '' : 'active'}" data-action="room-slowmo" data-slowmo="0" ${isHost ? '' : 'disabled'}>Off</button>
          <button class="view-btn ${room.slowmo ? 'active' : ''}" data-action="room-slowmo" data-slowmo="1" ${isHost ? '' : 'disabled'}>On</button>
        </div>
        <div class="hint-box">${icon('shield', '#9fe8ff', 16)}<span><b>Orange</b> and <b>White</b> are the two teams. ${
          isHost
            ? 'Tap a team colour beside a fighter to move them, and pick the sword style or slow motion above.'
            : 'The host decides the teams, the sword style and whether the duel runs in slow motion.'
        }</span></div>
        ${
          isHost
            ? `<button class="btn btn-rose btn-lg btn-full" data-action="start-room" ${canStart ? '' : 'disabled'}>
                 <span class="btn-ic">${icon('swords', '#ffffff', 22)}</span>
                 <span class="btn-text"><strong>Start Battle</strong><small>${c0} Orange vs ${c1} White</small></span>
               </button>`
            : `<div class="waiting-box"><span class="spinner"></span><p>Waiting for the host…</p></div>`
        }
        <div class="form-error" role="alert">${esc(this.netError)}</div>
      </section>
    `;
  }

  startHosting(isPublic) {
    if (this.starting) return;
    this.cancelMigration();
    this.cancelGhostPrune();
    prepareOnline();
    this.netPhase = 'hosting';
    this.roomCode = '';
    this.room = null;
    this.hostRoom = null;
    this.netError = '';
    this.netMessage = 'Opening your room…';
    this.screen = 'online';
    this.render();
    hostRoom(!!isPublic);
  }

  startJoining(target, label) {
    if (this.starting) return;
    this.cancelMigration();
    this.cancelGhostPrune();
    this.netPhase = 'joining';
    this.joinCode = label || target;
    this.room = null;
    this.hostRoom = null;
    this.netError = '';
    this.netMessage = `Connecting to ${this.joinCode}…`;
    this.screen = 'online';
    this.render();
    joinRoom(target, { username: this.profile.username, loadout: normalizeLoadout(this.profile.loadout) });
    this.startJoinWatchdog();
  }

  /// If the host never answers, stop waiting after a dozen seconds and say
  /// so instead of hanging on "Connecting…" forever.
  startJoinWatchdog() {
    this.clearJoinWatchdog();
    this.joinWaited = 0;
    this.joinWatch = setInterval(() => {
      if (this.netPhase !== 'joining') {
        this.clearJoinWatchdog();
        return;
      }
      this.joinWaited += 1;
      if (this.joinWaited >= 12) {
        this.clearJoinWatchdog();
        this.joinTimedOut();
      }
    }, 1000);
  }

  clearJoinWatchdog() {
    if (this.joinWatch) {
      clearInterval(this.joinWatch);
      this.joinWatch = null;
    }
    this.joinWaited = 0;
  }

  joinTimedOut() {
    if (this.netPhase !== 'joining') return;
    closeNet();
    this.netPhase = 'idle';
    this.room = null;
    this.hostRoom = null;
    this.joinCode = '';
    this.netMessage = '';
    this.netError =
      'The host did not answer. If they are in another tab on the same phone, the phone pauses that tab when you switch — try a second device, or ask them to reopen the room.';
    this.screen = 'online';
    prepareOnline();
    startBrowsing();
    this.render();
    this.startRoomPolling();
  }

  submitJoin(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const input = form.elements.code;
    const code = String(input?.value || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 4);
    if (code.length !== 4) {
      this.netError = 'Type the 4-character room code.';
      const el = this.root.querySelector('.form-error');
      if (el) el.textContent = this.netError;
      return;
    }
    this.startJoining(code, code);
  }

  copyRoomCode() {
    const text = (this.hostRoom && this.hostRoom.code) || (this.room && this.room.code) || this.roomCode;
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard
        .writeText(text)
        .then(() => this.showToast('Room code copied. Send it to your rival!'))
        .catch(() => this.showToast(`Room code: ${text}`));
    } else {
      this.showToast(`Room code: ${text}`);
    }
  }

  // --- networking -----------------------------------------------------------

  publicRoomInfo() {
    const r = this.hostRoom;
    if (!r) return null;
    return {
      code: r.code,
      public: r.public,
      hostName: r.hostName,
      status: r.status,
      sword: r.sword === 'grid' ? 'grid' : 'free',
      slowmo: !!r.slowmo,
      players: r.players.map((p) => ({ username: p.username, team: p.team, host: p.id === 'host' }))
    };
  }

  /// The room as the other players see it: settings and the roster in join
  /// order (host first), each fighter with the id the room knows them by and
  /// their saved look, so the room can carry on when the host changes.
  wireRoom(source) {
    const r = source || this.hostRoom || this.room;
    if (!r) return null;
    return {
      code: r.code,
      name: String(r.name || '').slice(0, 24),
      public: !!r.public,
      hostName: r.hostName,
      status: r.status || 'lobby',
      sword: r.sword === 'grid' ? 'grid' : 'free',
      slowmo: !!r.slowmo,
      players: (r.players || []).map((p) => ({
        id: p.id,
        username: p.username,
        loadout: normalizeLoadout(p.loadout || this.profile.loadout),
        team: p.team === 1 ? 1 : 0
      }))
    };
  }

  broadcastRoom() {
    if (!this.hostRoom) return;
    const room = this.wireRoom();
    if (room) broadcast({ t: 'room', room });
    this.publishPublicAdvertisement();
  }

  // --- host transfer and migration -------------------------------------------

  joinPayload() {
    return { username: this.profile.username, loadout: normalizeLoadout(this.profile.loadout) };
  }

  /// Host: builds the room with the next host on top and tells everyone. The
  /// next host is the player who has been in the room longest after the host.
  /// With `leaving` the old host drops out of the roster as well.
  handOverHost(leaving) {
    if (!this.hostRoom) return null;
    const me = this.hostRoom.players.find((p) => p.id === 'host');
    const rest = this.hostRoom.players.filter((p) => p.id !== 'host');
    if (!rest.length) return null;
    const next = rest[0];
    const players = [{ ...next, id: 'host', team: next.team === 1 ? 1 : 0 }];
    if (!leaving && me) players.push({ ...me, id: 'prev', team: me.team === 1 ? 1 : 0 });
    for (const p of rest) {
      if (p.id !== next.id) players.push({ ...p });
    }
    const room = { ...this.hostRoom, hostName: next.username, status: 'lobby', players };
    const wire = this.wireRoom(room);
    if (wire) broadcast({ t: 'hostTransfer', to: next.id, room: wire });
    return room;
  }

  /// Host: gives the room to another player and steps down to join it again
  /// under the new host as a normal player.
  makeHost(toId) {
    if (!this.hostRoom || this.netPhase !== 'lobby' || this.migrating || !toId || toId === 'host') return;
    const target = this.hostRoom.players.find((p) => p.id === toId);
    if (!target) return;
    const address = roomAddress() || hostPeerId();
    const room = this.handOverHost(false);
    if (!room || !address) return;
    this.stopPresence();
    this.stopRoomHeartbeat();
    this.hostRoom = null;
    this.room = room;
    this.migrating = 'rejoin';
    this.steppingDown = true;
    haptic('guard');
    sfx('tap');
    this.render();
    if (this.migrationTimer) clearTimeout(this.migrationTimer);
    // Let the handover reach everyone, let go of the room's address, then
    // join the room again under the new host.
    this.migrationTimer = setTimeout(() => {
      this.migrationTimer = null;
      stepDownAsHost();
      rejoinRoom(address, this.joinPayload(), { rejoin: 'prev', timeout: 20000 });
    }, 420);
  }

  /// A host change is under way: the named player opens the room again at the
  /// same address and everyone else gets ready to reconnect to it.
  onHostTransfer(message) {
    const room = message.room;
    if (!room || !Array.isArray(room.players)) return;
    const mine = selfPeerId();
    this.cancelMigration();
    const amNext = !!mine && message.to === mine;
    haptic('guard');
    this.hostRoom = null;
    this.room = room;
    this.netPhase = 'lobby';
    if (amNext) {
      this.startTakingOverHost(room, 500);
      return;
    }
    this.migrating = 'rejoin';
    if (this.screen === 'online') this.render();
    this.scheduleRejoin(800, mine, 20000);
  }

  /// Starts trying to reach the room again at its address after `delay` ms.
  scheduleRejoin(delay, rejoinId, timeout = 20000) {
    cancelRejoin();
    const address = roomAddress();
    if (!address) {
      this.finishMigrationFail();
      return;
    }
    this.migrating = 'rejoin';
    if (this.migrationTimer) clearTimeout(this.migrationTimer);
    this.migrationTimer = setTimeout(() => {
      this.migrationTimer = null;
      if (this.migrating !== 'rejoin') return;
      rejoinRoom(address, this.joinPayload(), { rejoin: rejoinId || '', timeout });
    }, Math.max(0, delay));
  }

  /// The host's connection dropped with no handover: the player who has been
  /// in the room longest after the host takes over.
  beginSuccession() {
    const room = this.room;
    if (!room || this.migrating) return;
    const candidates = (room.players || []).filter((p) => p.id !== 'host');
    if (!candidates.length) {
      this.finishMigrationFail();
      return;
    }
    const mine = selfPeerId();
    const found = candidates.findIndex((p) => p.id === mine);
    const rank = found >= 0 ? found : candidates.length;
    this.migrating = 'rejoin';
    if (rank === 0) {
      // Longest in the room: wait a moment in case a handover is still on its
      // way, then take the room over.
      this.startTakingOverHost(room, 1200);
      return;
    }
    // Wait for the new host to open the room, and step in if nobody does.
    this.scheduleRejoin(900, mine, 20000);
    if (this.migrationClaim) clearTimeout(this.migrationClaim);
    this.migrationClaim = setTimeout(() => {
      this.migrationClaim = null;
      if (this.migrating !== 'rejoin') return;
      this.startTakingOverHost(room, 0);
    }, 900 + Math.min(rank, 6) * 2400);
  }

  /// Opens the room again at its old address as its new host.
  startTakingOverHost(room, delay = 0) {
    if (!room) return;
    const address = roomAddress();
    if (!address) {
      this.finishMigrationFail();
      return;
    }
    const myId = selfPeerId();
    if (this.migrationTimer) {
      clearTimeout(this.migrationTimer);
      this.migrationTimer = null;
    }
    if (this.migrationClaim) {
      clearTimeout(this.migrationClaim);
      this.migrationClaim = null;
    }
    this.migrating = 'claim';
    this.netPhase = 'lobby';
    this.room = room;
    if (this.screen === 'online') this.render();
    claimRoomAsHost(address, { delay, tries: 30, interval: 450 }).then((res) => {
      if (!res || !res.ok) {
        if (res && res.cancelled) return;
        // Someone else opened it first: go back to waiting for the room.
        this.migrating = 'rejoin';
        this.scheduleRejoin(300, myId, 12000);
        return;
      }
      this.finishTakingOverHost(room, myId);
    });
  }

  /// This player now holds the room: put them at the top of the roster and
  /// wait for everyone to reconnect to the same address.
  finishTakingOverHost(room, myId) {
    this.cancelMigration();
    const roster = Array.isArray(room.players) ? room.players : [];
    const byId = roster.find((p) => p.id === myId);
    const me = byId || roster.find((p) => p.id === 'host');
    const rest = roster.filter((p) => p !== me && p.id !== 'host');
    const players = [
      {
        id: 'host',
        username: this.profile.username,
        loadout: normalizeLoadout(me && me.loadout ? me.loadout : this.profile.loadout),
        team: me && me.team === 1 ? 1 : 0
      },
      ...rest.map((p) => ({ ...p, team: p.team === 1 ? 1 : 0 }))
    ];
    this.hostRoom = {
      code: room.code || '',
      name: room.name || `${this.profile.username}'s room`,
      public: !!room.public,
      hostName: this.profile.username,
      status: 'lobby',
      sword: room.sword === 'grid' ? 'grid' : 'free',
      slowmo: !!room.slowmo,
      players
    };
    this.room = this.hostRoom;
    this.netPhase = 'lobby';
    this.netError = '';
    this.netMessage = '';
    this.publishPresence();
    this.startPresenceTimer();
    if (this.hostRoom.public) {
      this.startRoomHeartbeat();
      this.publishPublicAdvertisement();
    }
    this.scheduleGhostPrune();
    this.showLobbyAfterMigration();
    this.broadcastRoom();
    haptic('guard');
    sfx('win');
    this.showToast('You are the host now.');
  }

  /// Brings the room lobby back on screen for the new host, ending any duel
  /// that the host change interrupted.
  showLobbyAfterMigration() {
    const fight = this.scene.get('Fight');
    if (fight && this.scene.isActive('Fight')) {
      fight.leaving = true;
      if (fight.applyTimeScale) fight.applyTimeScale(1);
      this.scene.stop('Fight');
    }
    if (this.root) this.root.style.display = '';
    this.starting = false;
    this.keepNet = true;
    this.netPhase = 'lobby';
    this.screen = 'online';
    this.render();
  }

  /// The room could not be carried on: back to the online screen with a note.
  finishMigrationFail() {
    this.cancelMigration();
    this.cancelGhostPrune();
    this.stopPresence();
    this.clearPublicAdvertisement();
    closeNet();
    const fight = this.scene.get('Fight');
    if (fight && this.scene.isActive('Fight')) {
      fight.leaving = true;
      this.scene.stop('Fight');
    }
    this.netPhase = 'idle';
    this.room = null;
    this.hostRoom = null;
    this.roomCode = '';
    this.joinCode = '';
    this.netError = 'The host left the room.';
    this.netMessage = '';
    this.starting = false;
    this.keepNet = false;
    if (this.root) this.root.style.display = '';
    this.screen = 'online';
    prepareOnline();
    startBrowsing();
    this.render();
  }

  onRejoinFailed() {
    if (this.migrating !== 'rejoin') return;
    this.finishMigrationFail();
  }

  /// Clears a host change that is in progress, on either side.
  cancelMigration() {
    if (this.migrationTimer) {
      clearTimeout(this.migrationTimer);
      this.migrationTimer = null;
    }
    if (this.migrationClaim) {
      clearTimeout(this.migrationClaim);
      this.migrationClaim = null;
    }
    cancelRejoin();
    cancelClaim();
    this.migrating = null;
    this.steppingDown = false;
  }

  /// New host: after everyone has had time to reconnect, drop any player who
  /// never made it back so they cannot end up in the next battle as a ghost.
  scheduleGhostPrune() {
    this.cancelGhostPrune();
    this.ghostTimer = setTimeout(() => {
      this.ghostTimer = null;
      if (!this.hostRoom) return;
      const live = new Set(connectionIds());
      const before = this.hostRoom.players.length;
      this.hostRoom.players = this.hostRoom.players.filter((p) => p.id === 'host' || live.has(p.id));
      if (this.hostRoom.players.length !== before) {
        this.broadcastRoom();
        if (this.screen === 'online') this.render();
      }
    }, 22000);
  }

  cancelGhostPrune() {
    if (this.ghostTimer) {
      clearTimeout(this.ghostTimer);
      this.ghostTimer = null;
    }
  }

  onNetReady(data) {
    if (this.netPhase !== 'hosting' || this.starting) return;
    this.roomCode = data.code;
    this.hostRoom = {
      code: data.code,
      name: `${this.profile.username}'s room`,
      public: !!data.public,
      hostName: this.profile.username,
      status: 'lobby',
      sword: this.swordPref === 'grid' ? 'grid' : 'free',
      slowmo: false,
      players: [
        {
          id: 'host',
          username: this.profile.username,
          loadout: normalizeLoadout(this.profile.loadout),
          team: 0
        }
      ]
    };
    this.room = this.hostRoom;
    this.netPhase = 'lobby';
    this.netError = '';
    this.netMessage = '';
    if (this.screen === 'online') this.render();
    this.publishPresence();
    this.startPresenceTimer();
    if (this.hostRoom && this.hostRoom.public) {
      this.startRoomHeartbeat();
      this.publishPublicAdvertisement();
    }
  }

  onNetConnected() {
    if (this.starting) return;
    const status = this.root.querySelector('#net-message');
    if (status && this.netPhase === 'joining') status.textContent = 'Joining the room…';
  }

  onNetConnOpened(info) {
    if (this.starting || !this.hostRoom || !info || !info.id) return;
    const room = this.wireRoom();
    if (room) sendTo(info.id, { t: 'room', room });
  }

  onNetConnClosed(info) {
    if (this.starting || !info || !info.id) return;
    if (this.hostRoom && this.netPhase === 'lobby') {
      const before = this.hostRoom.players.length;
      this.hostRoom.players = this.hostRoom.players.filter((p) => p.id !== info.id);
      if (this.hostRoom.players.length !== before) {
        this.broadcastRoom();
        if (this.screen === 'online') this.render();
      }
    }
  }

  onNetData(message, fromId) {
    if (!message || typeof message !== 'object' || this.starting) return;

    if (this.hostRoom && this.netPhase === 'lobby') {
      if (message.t === 'dir') {
        const room = this.wireRoom();
        if (room && fromId) sendTo(fromId, { t: 'room', room });
        return;
      }
      if (message.t === 'join') {
        const id = fromId || '';
        if (!id) return;
        const rejoinId = typeof message.rejoin === 'string' ? message.rejoin : '';
        // A player coming back after a host change: keep their place, team
        // and look exactly as they were.
        const returning =
          this.hostRoom.players.find((p) => p.id === id) ||
          (rejoinId ? this.hostRoom.players.find((p) => p.id === rejoinId && p.id !== 'host') : null);
        if (returning) {
          if (returning.id !== id) returning.id = id;
          sendTo(id, { t: 'joined', code: this.hostRoom.code, public: this.hostRoom.public, hostName: this.hostRoom.hostName });
          sendTo(id, { t: 'room', room: this.wireRoom() });
          if (rejoinId) sendTo(id, { t: 'lobby' });
          this.broadcastRoom();
          if (this.screen === 'online') this.render();
          return;
        }
        if (this.hostRoom.status !== 'lobby') {
          sendTo(id, { t: 'reject', reason: 'That room is already battling.' });
          return;
        }
        if (this.hostRoom.players.length >= MAX_ROOM_PLAYERS) {
          sendTo(id, { t: 'reject', reason: 'That room is full.' });
          return;
        }
        const guest = cleanProfile(message.profile);
        const c0 = this.hostRoom.players.filter((p) => p.team === 0).length;
        const c1 = this.hostRoom.players.length - c0;
        const team = c0 <= c1 ? 0 : 1;
        this.hostRoom.players.push({ id, username: guest.username, loadout: guest.loadout, team });
        sendTo(id, { t: 'joined', code: this.hostRoom.code, public: this.hostRoom.public, hostName: this.hostRoom.hostName });
        this.broadcastRoom();
        haptic('tick');
        sfx('tap');
        if (this.screen === 'online') this.render();
        return;
      }
      if (message.t === 'chat') {
        const player = fromId ? this.hostRoom.players.find((p) => p.id === fromId) : null;
        const line = pushChat(player ? player.username : 'Rival', message.text);
        if (line) broadcast({ t: 'chat', name: line.name, text: line.text });
        return;
      }
      if (message.t === 'leave') {
        if (fromId) this.onNetConnClosed({ id: fromId });
        return;
      }
      return;
    }

    if (this.netPhase === 'joining' || this.netPhase === 'lobby') {
      if (message.t === 'hostTransfer' && message.room) {
        this.onHostTransfer(message);
        return;
      }
      if (message.t === 'joined') {
        const prev = this.room || {};
        this.netPhase = 'lobby';
        this.room = {
          ...prev,
          code: message.code || this.joinCode,
          public: !!message.public,
          hostName: message.hostName || 'Host',
          status: 'lobby',
          players: Array.isArray(prev.players) ? prev.players : []
        };
        this.cancelMigration();
        if (this.screen === 'online') this.render();
        return;
      }
      if (message.t === 'room' && message.room) {
        this.room = message.room;
        if (this.screen === 'online') this.render();
        return;
      }
      if (message.t === 'chat') {
        pushChat(message.name || 'Rival', message.text || '');
        return;
      }
      if (message.t === 'reject') {
        const reason = message.reason || 'Could not join the room.';
        closeNet();
        this.netPhase = 'idle';
        this.room = null;
        this.hostRoom = null;
        this.netError = reason;
        this.screen = 'online';
        prepareOnline();
        startBrowsing();
        this.render();
        return;
      }
      if (message.t === 'start') {
        const roster = cleanRoster(message.roster);
        if (!roster) return;
        session.mode = 'client';
        session.localIndex = Number.isInteger(message.you) ? message.you : 1;
        session.players = roster;
        session.code = message.code || (this.room && this.room.code) || '';
        session.playerConns = null;
        session.roomPublic = !!message.public;
        session.swordMode = message.sword === 'grid' ? 'grid' : 'free';
        session.slowmo = !!message.slowmo;
        this.launchFight();
      }
    }
  }

  onNetError(data) {
    if (this.starting) return;
    this.cancelMigration();
    this.clearJoinWatchdog();
    this.stopPresence();
    this.clearPublicAdvertisement();
    closeNet();
    this.netPhase = 'idle';
    this.roomCode = '';
    this.joinCode = '';
    this.room = null;
    this.hostRoom = null;
    this.netError = (data && data.message) || 'Connection failed. Please try again.';
    this.netMessage = '';
    this.screen = 'online';
    prepareOnline();
    startBrowsing();
    this.render();
  }

  onNetClosed() {
    if (this.starting) return;
    this.clearJoinWatchdog();
    if (this.netPhase === 'lobby' && this.migrating) return;
    if (this.netPhase === 'lobby' && this.room) {
      // The host's connection dropped without a handover: whoever has been in
      // the room longest after the host takes it over.
      const others = (this.room.players || []).filter((p) => p.id !== 'host');
      if (others.length) this.beginSuccession();
      else this.finishMigrationFail();
      return;
    }
    this.stopPresence();
    this.clearPublicAdvertisement();
    if (this.netPhase === 'lobby' || this.netPhase === 'joining') {
      const joining = this.netPhase === 'joining';
      closeNet();
      this.netPhase = 'idle';
      this.room = null;
      this.hostRoom = null;
      this.joinCode = '';
      this.netError = joining ? 'Could not reach the room. Check the code and try again.' : 'The host left the room.';
      this.screen = 'online';
      prepareOnline();
      startBrowsing();
      this.render();
    }
  }

  onRooms(list) {
    this.publicRooms = Array.isArray(list) ? list : [];
    if (this.screen !== 'online' || this.netPhase !== 'idle') return;
    const el = this.root.querySelector('#public-rooms');
    if (el) el.innerHTML = this.renderRoomList();
  }

  // --- room chat ------------------------------------------------------------

  renderChatLines() {
    if (!chatLog.length) {
      return `<div class="chat-empty">No messages yet — say hi to the room.</div>`;
    }
    return chatLog
      .map((line) => `<div class="chat-line"><b>${esc(line.name)}</b> ${esc(line.text)}</div>`)
      .join('');
  }

  refreshChatBox() {
    if (!this.root) return;
    const log = this.root.querySelector('#chat-log');
    if (!log) return;
    log.innerHTML = this.renderChatLines();
    log.scrollTop = log.scrollHeight;
  }

  onChatLine() {
    if (!this.root || this.root.style.display === 'none') return;
    if (this.screen === 'online' && this.netPhase === 'lobby') this.refreshChatBox();
  }

  submitChat(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const input = form.elements.text;
    const text = cleanChatText(input ? input.value : '');
    if (!text) return;
    this.sendChat(text);
    if (input) {
      input.value = '';
      input.focus();
    }
  }

  /// Host: gives the room a name of their choosing, which everyone in the
  /// room and the public room list see.
  submitRoomName(event) {
    event.preventDefault();
    if (!this.hostRoom || this.netPhase !== 'lobby') return;
    const input = event.currentTarget.elements.roomname;
    const raw = String(input ? input.value : '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 24);
    this.roomNameDraft = null;
    if (!raw) {
      this.showToast('Type a name for the room first.');
      return;
    }
    this.hostRoom.name = raw;
    this.broadcastRoom();
    haptic('tick');
    sfx('tap');
    this.render();
    this.showToast(`Room renamed to "${raw}".`);
  }

  /// Hosts show their line and broadcast it; clients send it up to the host,
  /// who broadcasts it back to everyone (the sender included) so no line ever
  /// shows twice.
  sendChat(text) {
    const clean = cleanChatText(text);
    if (!clean) return;
    const me = this.profile.username;
    if (this.hostRoom) {
      pushChat(me, clean);
      broadcast({ t: 'chat', name: me, text: clean });
    } else if (this.netPhase === 'lobby') {
      send({ t: 'chat', text: clean });
    }
  }

  assignTeam(id, team) {
    if (!this.hostRoom || this.netPhase !== 'lobby') return;
    const player = this.hostRoom.players.find((p) => p.id === id);
    if (!player) return;
    player.team = team === 1 ? 1 : 0;
    this.broadcastRoom();
    haptic('tick');
    sfx('tap');
    this.render();
  }

  /// Tapping another fighter in the room sends them a friend request — the
  /// same request the Friends screen sends by username.
  async addRoomFriend(rawName) {
    const name = String(rawName || '').trim();
    if (!name) return;
    const mine = String(this.profile.username || '').trim();
    if (name.toLowerCase() === mine.toLowerCase()) return;
    const list = Array.isArray(this.profile.friends) ? this.profile.friends : [];
    if (list.some((f) => String(f).toLowerCase() === name.toLowerCase())) {
      haptic('tick');
      sfx('tap');
      this.showToast(`${name} is already on your friends list.`);
      return;
    }
    let result;
    try {
      result = await friends.sendRequest(name);
    } catch (error) {
      result = { ok: false, error: 'Could not reach the cloud. Check your connection.' };
    }
    if (!result || !result.ok) {
      const reason = (result && result.error) || 'Could not send the request.';
      haptic('tick');
      sfx('tap');
      this.showToast(reason === 'Account does not exist' ? `${name} does not have an account yet.` : reason);
      return;
    }
    haptic(result.accepted ? 'parry' : 'tick');
    sfx(result.accepted ? 'win' : 'tap');
    await this.loadSocial(false);
    this.showToast(
      result.accepted ? `${result.username} accepted — you are now friends!` : `Friend request sent to ${result.username}.`
    );
  }

  startRoomMatch() {
    if (this.starting || !this.hostRoom || this.hostRoom.status !== 'lobby') return;
    const live = new Set(connectionIds());
    const players = this.hostRoom.players.filter((p) => p.id === 'host' || live.has(p.id));
    if (players.length !== this.hostRoom.players.length) this.hostRoom.players = players;
    if (players.length < 2) return;
    const c0 = players.filter((p) => p.team === 0).length;
    const c1 = players.length - c0;
    if (c0 < 1 || c1 < 1) {
      this.showToast('Assign at least one fighter to each team.');
      return;
    }
    const roster = players.map((p) => ({
      username: p.username,
      loadout: normalizeLoadout(p.loadout),
      team: p.team === 1 ? 1 : 0
    }));
    const playerConns = {};
    for (let i = 1; i < players.length; i++) playerConns[players[i].id] = i;
    session.mode = 'host';
    session.localIndex = 0;
    session.players = roster;
    session.code = this.hostRoom.code;
    session.playerConns = playerConns;
    session.roomPublic = this.hostRoom.public;
    this.hostRoom.status = 'playing';
    this.publishPresence();
    this.publishPublicAdvertisement();
    setMembers(players.slice(1).map((p) => p.id));
    for (let i = 1; i < players.length; i++) {
      sendTo(players[i].id, {
        t: 'start',
        roster: roster.map((p) => ({ username: p.username, loadout: p.loadout, team: p.team })),
        you: i,
        code: this.hostRoom.code,
        public: this.hostRoom.public,
        sword: this.hostRoom.sword === 'grid' ? 'grid' : 'free',
        slowmo: !!this.hostRoom.slowmo
      });
    }
    this.launchFight();
  }

  // --- launching duels ------------------------------------------------------

  launchFight() {
    if (this.starting) return;
    this.starting = true;
    this.keepNet = true;
    session.tutorial = false;
    // The client's slow motion comes with the host's start message.
    if (session.mode !== 'client') session.slowmo = false;
    session.aiLevel = 'normal';
    session.view = this.viewPref;
    if (session.mode === 'host' && this.hostRoom) {
      session.swordMode = this.hostRoom.sword === 'grid' ? 'grid' : 'free';
      session.slowmo = !!this.hostRoom.slowmo;
    } else if (session.mode !== 'client') {
      session.swordMode = this.swordPref;
    }
    unlockAudio();
    haptic('guard');
    sfx('swing');
    if (this.root) this.root.style.display = 'none';
    // The menu keeps running underneath the duel so the room stays answerable
    // while the blades are out: the host can take everyone back to the lobby
    // and chat keeps working without dropping a single connection.
    if (this.bg) this.bg.setVisible(false);
    this.scene.launch('Fight');
    this.starting = false;
  }

  /// Brings the room lobby back on screen when the host returns the room to
  /// the lobby (or a client is sent back), keeping every connection alive.
  resumeLobby() {
    if (this.bg) this.bg.setVisible(true);
    if (this.root) this.root.style.display = '';
    this.screen = 'online';
    this.netPhase = 'lobby';
    this.starting = false;
    this.keepNet = true;
    this.netError = '';
    this.render();
    this.publishPresence();
    this.publishPublicAdvertisement();
  }

  /// Called when a player leaves an online duel for the main menu: the menu
  /// was running underneath, so it just shows home again with a clean room.
  resetToHome() {
    if (this.bg) this.bg.setVisible(true);
    this.stopSocialPolling();
    this.stopRoomPolling();
    this.clearJoinWatchdog();
    this.stopPresence();
    this.cancelMigration();
    this.cancelGhostPrune();
    // Host: pass the room on to whoever has been in it longest before leaving.
    const handed = this.hostRoom ? this.handOverHost(true) : null;
    if (handed) {
      this.stopRoomHeartbeat();
      releaseRoomSoon(420);
    } else {
      this.clearPublicAdvertisement();
      closeNet();
    }
    this.netPhase = 'idle';
    this.room = null;
    this.hostRoom = null;
    this.roomCode = '';
    this.joinCode = '';
    this.netError = '';
    this.netMessage = '';
    this.publicRooms = [];
    this.starting = false;
    this.keepNet = false;
    clearChat();
    if (this.root) this.root.style.display = '';
    this.screen = 'home';
    this.go('home');
  }

  startAI() {
    if (this.starting) return;
    this.starting = true;
    this.keepNet = false;
    closeNet();
    session.mode = 'ai';
    session.tutorial = false;
    session.slowmo = false;
    session.aiLevel = 'normal';
    session.code = '';
    session.players = null;
    session.localIndex = 0;
    session.playerConns = null;
    session.view = this.viewPref;
    session.swordMode = this.swordPref;
    session.p1 = { username: this.profile.username, loadout: normalizeLoadout(this.profile.loadout) };
    session.p2 = { username: 'Computer', loadout: normalizeLoadout(CPU_LOADOUT) };
    unlockAudio();
    haptic('guard');
    sfx('swing');
    if (this.root) this.root.style.display = 'none';
    this.scene.start('Fight');
  }

  startOmega() {
    if (this.starting) return;
    this.starting = true;
    this.keepNet = false;
    closeNet();
    session.mode = 'ai';
    session.tutorial = false;
    session.slowmo = false;
    session.aiLevel = 'omega';
    session.code = '';
    session.players = null;
    session.localIndex = 0;
    session.playerConns = null;
    session.view = this.viewPref;
    session.swordMode = this.swordPref;
    session.p1 = { username: this.profile.username, loadout: normalizeLoadout(this.profile.loadout) };
    session.p2 = { username: 'Omega', loadout: normalizeLoadout(OMEGA_LOADOUT) };
    unlockAudio();
    haptic('guard');
    sfx('swing');
    if (this.root) this.root.style.display = 'none';
    this.scene.start('Fight');
  }

  startBlitz() {
    if (this.starting) return;
    this.starting = true;
    this.keepNet = false;
    closeNet();
    session.mode = 'ai';
    session.tutorial = false;
    session.slowmo = false;
    session.aiLevel = 'blitz';
    session.code = '';
    session.players = null;
    session.localIndex = 0;
    session.playerConns = null;
    session.view = this.viewPref;
    session.swordMode = this.swordPref;
    session.p1 = { username: this.profile.username, loadout: normalizeLoadout(this.profile.loadout) };
    session.p2 = { username: 'Blitz', loadout: normalizeLoadout(BLITZ_LOADOUT) };
    unlockAudio();
    haptic('guard');
    sfx('swing');
    if (this.root) this.root.style.display = 'none';
    this.scene.start('Fight');
  }

  startTutorial() {
    if (this.starting) return;
    this.starting = true;
    this.keepNet = false;
    closeNet();
    session.mode = 'ai';
    session.tutorial = true;
    session.slowmo = false;
    session.aiLevel = 'normal';
    session.code = '';
    session.players = null;
    session.localIndex = 0;
    session.playerConns = null;
    session.view = this.viewPref;
    session.swordMode = this.swordPref;
    session.p1 = { username: this.profile.username, loadout: normalizeLoadout(this.profile.loadout) };
    session.p2 = { username: 'Training Dummy', loadout: normalizeLoadout(CPU_LOADOUT) };
    unlockAudio();
    haptic('guard');
    sfx('swing');
    if (this.root) this.root.style.display = 'none';
    this.scene.start('Fight');
  }

  // --- clicks ---------------------------------------------------------------

  onRootClick(event) {
    const target = event.target.closest ? event.target.closest('[data-action]') : null;
    if (!target || !this.root.contains(target)) return;
    const action = target.dataset.action;
    unlockAudio();
    switch (action) {
      case 'home':
        this.leaveOnline();
        this.go('home');
        break;
      case 'auth':
        this.authTab = 'signin';
        this.go('auth');
        break;
      case 'account':
        this.go('account');
        break;
      case 'auth-tab':
        this.authTab = target.dataset.tab === 'signup' ? 'signup' : 'signin';
        this.formError = '';
        this.render();
        break;
      case 'cloud-setup':
      case 'cloud-settings':
        this.formError = '';
        this.go('cloud');
        break;
      case 'cloud-oauth':
        this.startCloudOAuth(target.dataset.provider);
        break;
      case 'cloud-copy-sql':
        this.copyCloudSql();
        break;
      case 'cloud-clear':
        this.clearCloud();
        break;
      case 'provider':
        this.provider = target.dataset.provider === 'apple' ? 'apple' : 'google';
        this.formError = '';
        this.go('provider');
        break;
      case 'provider-back':
        this.go('auth');
        break;
      case 'welcome-tutorial':
        this.closeWelcome();
        this.startTutorial();
        break;
      case 'welcome-skip':
        this.closeWelcome();
        haptic('tick');
        sfx('tap');
        this.render();
        break;
      case 'apple-auth':
        this.startAppleAuth();
        break;
      case 'friends':
        this.openFriends();
        break;
      case 'dm-back':
        this.openFriends();
        break;
      case 'accept-request':
        this.runFriendAction(
          () => friends.acceptRequest(target.dataset.id),
          'Friend request accepted.'
        );
        break;
      case 'decline-request':
        this.runFriendAction(() => friends.declineRequest(target.dataset.id), 'Request declined.');
        break;
      case 'cancel-request':
        this.runFriendAction(() => friends.cancelRequest(target.dataset.id), 'Request cancelled.');
        break;
      case 'join-friend':
        this.joinFriend(target.dataset.code, target.dataset.name);
        break;
      case 'dm-open':
        this.openDM(target.dataset.name);
        break;
      case 'customize':
        this.go('customize');
        break;
      case 'trailer':
        haptic('tick');
        sfx('tap');
        // The trailer is its own page beside the game.
        window.location.href = 'trailer.html?v=20271231a';
        break;
      case 'online':
        this.openOnline();
        break;
      case 'back':
        this.leaveOnline();
        this.go(target.dataset.to || 'home');
        break;
      case 'start-ai':
        this.chooseSword('ai');
        break;
      case 'start-omega':
        if (omegaUnlocked()) this.chooseSword('omega');
        else {
          haptic('tick');
          sfx('tap');
          this.showToast('Beat the Computer in a duel to unlock Omega.');
        }
        break;
      case 'omega-locked':
        haptic('tick');
        sfx('tap');
        this.showToast('Locked — beat the Computer in a duel to unlock Omega.');
        break;
      case 'start-blitz':
        if (blitzUnlocked()) this.chooseSword('blitz');
        else {
          haptic('tick');
          sfx('tap');
          this.showToast('Beat Omega in a duel to unlock Blitz.');
        }
        break;
      case 'blitz-locked':
        haptic('tick');
        sfx('tap');
        this.showToast('Locked — beat Omega in a duel to unlock Blitz.');
        break;
      case 'pick-sword':
        this.swordPref = target.dataset.sword === 'grid' ? 'grid' : 'free';
        try {
          localStorage.setItem('bladequad.sword', this.swordPref);
        } catch (error) {
          // Preference still applies to this session.
        }
        session.swordMode = this.swordPref;
        if (this.pendingDuel === 'blitz') this.startBlitz();
        else if (this.pendingDuel === 'omega') this.startOmega();
        else this.startAI();
        break;
      case 'room-sword':
        if (this.hostRoom) {
          this.hostRoom.sword = target.dataset.sword === 'grid' ? 'grid' : 'free';
          this.broadcastRoom();
          haptic('tick');
          sfx('tap');
          this.render();
        }
        break;
      case 'room-slowmo':
        if (this.hostRoom) {
          this.hostRoom.slowmo = target.dataset.slowmo === '1';
          this.broadcastRoom();
          haptic('tick');
          sfx('tap');
          this.render();
        }
        break;
      case 'tutorial':
        this.startTutorial();
        break;
      case 'host-public':
        this.startHosting(true);
        break;
      case 'host-private':
        this.startHosting(false);
        break;
      case 'join-room':
        this.startJoining(target.dataset.peer, target.dataset.label);
        break;
      case 'refresh-rooms':
        refreshRooms(true);
        this.refreshCloudRooms();
        haptic('tick');
        sfx('tap');
        break;
      case 'assign-team':
        this.assignTeam(target.dataset.id, Number(target.dataset.team));
        break;
      case 'make-host':
        this.makeHost(target.dataset.id);
        break;
      case 'room-add-friend':
        this.addRoomFriend(target.dataset.name);
        break;
      case 'start-room':
        this.startRoomMatch();
        break;
      case 'leave-room':
      case 'cancel-online':
        this.leaveOnline();
        this.openOnline();
        break;
      case 'copy-code':
        this.copyRoomCode();
        break;
      case 'set-view':
        this.viewPref = target.dataset.view === 'first' ? 'first' : 'third';
        try {
          localStorage.setItem('bladequad.view', this.viewPref);
        } catch (error) {
          // Preference still applies to this session.
        }
        session.view = this.viewPref;
        haptic('tick');
        sfx('tap');
        this.render();
        this.showToast(this.viewPref === 'first' ? 'First-person view selected.' : 'Third-person view selected.');
        break;
      case 'set-graphics': {
        const pick = target.dataset.graphics;
        this.graphicsPref = pick === 'ultra' ? 'ultra' : pick === 'high' ? 'high' : 'standard';
        try {
          localStorage.setItem('bladequad.graphics', this.graphicsPref);
        } catch (error) {
          // Preference still applies to this session.
        }
        session.graphics = this.graphicsPref;
        haptic('tick');
        sfx('tap');
        this.render();
        this.showToast(
          this.graphicsPref === 'ultra'
            ? 'Ultra graphics on — reflections, rain of embers and full lighting. Needs a powerful device.'
            : this.graphicsPref === 'high'
              ? 'High graphics on — extra lights, bloom and effects. Best on a fast device.'
              : 'Standard graphics — smoother on older devices.'
        );
        break;
      }
      case 'sign-out':
        accounts.signOut();
        this.profile = accounts.getCurrentProfile();
        this.draftLoadout = cloneLoadout(this.profile.loadout);
        haptic('tick');
        sfx('tap');
        this.go('home');
        this.showToast('Signed out. Your account is saved for next time.');
        break;
      case 'remove-friend': {
        const who = target.dataset.name || '';
        if (!who) break;
        haptic('tick');
        sfx('tap');
        this.unfriendName = who;
        this.render();
        break;
      }
      case 'unfriend-cancel':
        this.unfriendName = '';
        haptic('tick');
        sfx('tap');
        this.render();
        break;
      case 'unfriend-confirm': {
        const who = this.unfriendName;
        if (!who) break;
        this.unfriendName = '';
        this.render();
        this.runFriendAction(() => friends.removeFriend(who), `${who} is no longer on your friends list.`);
        break;
      }
      case 'customize-save':
        this.profile = accounts.saveLoadout(this.draftLoadout);
        haptic('parry');
        sfx('win');
        this.render();
        this.showToast('Fighter saved.');
        break;
      default:
        break;
    }
  }
}
