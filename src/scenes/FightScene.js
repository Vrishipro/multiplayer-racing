// The 3D arena duel in freehand: the sword follows the cursor (or a finger)
// and swings wherever it is swept, cutting when the fast edge reaches the
// rival's body and ringing off the rival's blade when the two swords meet, in
// a close over-the-shoulder duel camera with an optional first-person view.

import { session, localIndex } from '../session.js?v=20271231l';
import { bus } from '../bus.js?v=20271231a';
import { send, broadcast } from '../net.js?v=20271231a';
import { haptic } from '../haptics.js?v=20271231a';
import { sfx, unlockAudio } from '../sfx.js?v=20271231a';
import {
  DuelSim,
  DuelAI,
  DuelAIGrid,
  MAX_HP,
  COUNTDOWN_MS,
  ATTACK_WINDUP,
  ATTACK_COOLDOWN,
  ATTACK_RANGE,
  ATTACK_RANGE_AIM,
  ATTACK_RANGE_FURY,
  ATTACK_HEIGHT,
  SLIDE_TIME,
  SLIDE_CD,
  DASH_TIME,
  DASH_CD,
  FURY_DAMAGE,
  PARRY_CD,
  mirrorQ
} from '../duel.js?v=20271231t';
import { ensureCoreTextures, normalizeLoadout, fighterGlow } from '../art.js?v=20271231a';
import { recordResult, getCurrentProfile } from '../accounts.js?v=20271231a';
import { unlockOmega, unlockBlitz } from '../omega.js?v=20271231a';
import { iconDataURI } from '../icons.js?v=20271231a';
import { getGpu3D } from '../gpu3d.js?v=20271231u';
import { chatLog, cleanChatText, pushChat } from '../chat.js?v=20271231a';
import { TutorialCoach, SparringDummy } from '../tutorial.js?v=20271231a';
import { START_X, lineBlocked } from '../arena.js?v=20271231a';
import {
  FLOOR_Y,
  STANCE_POSES,
  cameraLookAt,
  getArenaData,
  localToWorld,
  projectArena,
  projectPoint,
  renderWorld,
  paletteFor
} from '../engine3d.js?v=20271231a';

const COARSE = window.matchMedia('(any-pointer: coarse)').matches;
const FONT = "'Trebuchet MS', 'Avenir Next', system-ui, sans-serif";
const TITLE_FONT = "'Avenir Next Condensed', 'Trebuchet MS', Impact, sans-serif";
const WIRE_INTERVAL = 33;
const HP_COLORS = [0x4ff2ff, 0xff5f8f];
const TEAM_COLORS = [0xff9d4d, 0xf2f6ff];
const TEAM_NAMES = ['Orange', 'White'];
// Every duel runs on a deliberate fencing tempo so windups, parries and blade
// clashes stay readable; Slow-Mo mode stretches that even further.
const BASE_TEMPO = 0.7;
const SLOWMO_SCALE = 0.32;
const READY_POSE = { ...STANCE_POSES[2] };
// Where the first-person blade rests while pointing at each quadrant
// (upper-left, upper-right, lower-left, lower-right): the hilt position as a
// fraction of the viewport and the blade direction in screen space.
const FP_AIM = [
  { hx: 0.24, hy: 0.34, dx: -0.8, dy: -0.6 },
  { hx: 0.02, hy: 0.38, dx: 0.62, dy: -0.78 },
  { hx: 0.24, hy: 0.12, dx: -0.88, dy: 0.48 },
  { hx: 0.04, hy: 0.1, dx: 0.72, dy: 0.7 }
];
const WIND_POSE = { hx: 0.02, hy: 1.98, hz: 0.26, dx: -0.28, dy: 0.82, dz: 0.45 };
const SLASH_POSE = { hx: 0.7, hy: 1.5, hz: -0.14, dx: 0.96, dy: -0.2, dz: -0.34 };

function makeState() {
  return {
    x: 0,
    z: 0,
    y: 0,
    vx: 0,
    vz: 0,
    vy: 0,
    hp: MAX_HP,
    fury: 0,
    cd: 0,
    wind: 0,
    windFury: false,
    windAim: false,
    stun: 0,
    dead: false,
    sliding: 0,
    slideCd: 0,
    dashTime: 0,
    dashCd: 0,
    invuln: 0,
    parry: 0,
    parryCd: 0,
    riposte: 0,
    guarding: false,
    aim: false,
    aimQ: 0,
    // The live sword from the simulation: hilt and tip in the fighter's own
    // local space, mirrored straight onto the rendered rig.
    blade: { hx: 0.3, hy: 1.56, hz: 0.12, tx: 2.1, ty: 1.4, tz: 0.12 }
  };
}

function cssColor(color) {
  return '#' + Number(color).toString(16).padStart(6, '0');
}

function cleanProfile(raw, fallbackName) {
  const name =
    raw && typeof raw.username === 'string' && raw.username.trim()
      ? raw.username.trim().slice(0, 14)
      : fallbackName;
  return { username: name, loadout: normalizeLoadout(raw && raw.loadout) };
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

export class FightScene extends Phaser.Scene {
  constructor() {
    super('Fight');
  }

  create() {
    ensureCoreTextures(this);
    this.mode = session.mode || 'ai';
    this.tutorial = !!session.tutorial && this.mode === 'ai';
    this.slowmo = !!session.slowmo && !this.tutorial;
    this.online = this.mode !== 'ai';
    this.isHost = this.mode === 'host';
    this.isClient = this.mode === 'client';
    this.local = localIndex();
    this.coarse = COARSE;
    // Two ways to fight: 'free' (the sword follows the pointer) or 'grid'
    // (the original four-quadrant lane duel). The tutorial teaches both.
    this.swordMode = this.tutorial ? 'free' : session.swordMode === 'grid' ? 'grid' : 'free';
    this.gridMode = this.swordMode === 'grid';
    this.tut = new TutorialCoach(this.tutorial ? 'both' : this.gridMode ? 'grid' : 'free');
    this.tutDummy = new SparringDummy(1);

    const rawPlayers =
      Array.isArray(session.players) && session.players.length >= 2
        ? session.players
        : [session.p1, session.p2];
    this.players = rawPlayers.map((raw, i) => {
      const p = cleanProfile(raw, `Fighter ${i + 1}`);
      p.team = raw && (raw.team === 0 || raw.team === 1) ? raw.team : i === 1 ? 1 : 0;
      return p;
    });
    this.profiles = this.players;
    this.n = this.players.length;
    this.teamCounts = [0, 0];
    for (const p of this.players) this.teamCounts[p.team]++;

    this.sim = new DuelSim(
      this.players.map((p) => p.team),
      this.swordMode
    );
    this.sim.endless = this.tutorial;
    const aiLevel =
      session.aiLevel === 'blitz' ? 'blitz' : session.aiLevel === 'omega' ? 'omega' : 'normal';
    if (this.mode === 'ai' && !this.tutorial) {
      this.ai = this.gridMode ? new DuelAIGrid(aiLevel) : new DuelAI(aiLevel);
      // Every robot is a little quicker on its feet than a human fighter, and
      // Blitz, the ultra-fast robot, moves, turns its blade and dashes far
      // quicker than any other.
      if (aiLevel === 'blitz') this.sim.setQuickness(1, 1.5, 1.55, 0.55);
      else if (aiLevel === 'omega') this.sim.setQuickness(1, 1.24, 1.36, 0.74);
      else this.sim.setQuickness(1, 1.12, 1.2, 0.86);
    } else {
      this.ai = null;
    }
    if (this.tutorial) {
      if (this.gridMode) this.sim.gridSetInput(1, 0, 0, Math.floor(Math.random() * 4));
      else this.sim.setInput(1, 0, 0, 0.85, 1.55, 0.55);
    }
    this.state = this.players.map(() => makeState());
    for (let i = 0; i < this.n; i++) {
      const f = this.sim.fighters[i];
      this.state[i].x = f.x;
      this.state[i].z = f.z;
      this.state[i].aimQ = f.input.aimQ;
    }

    this.phase = 'waiting';
    this.countdownLeft = COUNTDOWN_MS;
    this.phaseChangedAt = 0;
    this.winner = null;
    this.paused = false;
    this.matchOverShown = false;
    this.recorded = false;
    this.omegaUnlockedNow = false;
    this.blitzUnlockedNow = false;
    this.overAt = 0;
    this.opponentLeft = false;
    this.disconnected = false;
    this.leaving = false;
    this.rematchWaiting = false;

    // Tutorial drill state: the coach tracks lessons and reps; these track the
    // sparring dummy and the player's movement for the current lesson.
    this.tutDummyAtkTimer = 2.6;
    this.tutMoved = 0;
    this.tutLastX = null;
    this.tutLastZ = null;
    this.tutAims = new Set();
    this.tutSwingMoved = 0;
    this.tutCursorPrev = null;
    this.tutDummyAimTimer = 2.2;
    this.tutorialComplete = false;
    this.timeScaleNow = 1;

    // Camera and controls state.
    this.camMode = session.view === 'first' ? 'first' : 'third';
    this.effectiveMode = this.camMode;
    // Third-person camera swing around the fighter (left / right arrow keys).
    this.camOrbit = 0;
    // The sword follows this point on the screen, wherever the pointer goes.
    this.swordCursor = { x: this.scale.gameSize.width / 2, y: this.scale.gameSize.height * 0.45 };
    this.fpAimDir = null;
    this.cursorKeys = null;
    // Grid duel pointer bookkeeping.
    this.aimPointerId = null;
    this.swordDownAt = 0;
    this.swordDownX = 0;
    this.swordDownY = 0;
    this.swordMoved = false;
    this.hitStopUntil = 0;
    this.camPos = null;
    this.camLook = null;
    this.lastCamKey = '';
    this.joyVec = { x: 0, y: 0 };
    this.joyPointerId = null;
    this.aimQuad = 0;
    this.lastCoverAt = 0;
    this.camToastTween = null;

    // Online bookkeeping.
    this.readyHandled = false;
    this.gotSnapshot = false;
    this.wireEvents = [];
    this.nextEvId = 1;
    this.seenEvents = new Set();
    this.pendingEvents = [];
    this.lastSentInput = { f: 0, s: 0, tx: 1.1, ty: 1.45, tz: 0, at: 0 };

    this.fxList = [];
    this.readyTimer = null;
    this.wireTimer = null;

    // 3D scene layers.
    this.W = this.scale.gameSize.width;
    this.H = this.scale.gameSize.height;
    this.bg = this.add
      .image(0, 0, 'bg-sky3d')
      .setOrigin(0.5, 0.5)
      .setDepth(0)
      .setTint(session.graphics === 'ultra' ? 0xa8b4e8 : 0x8e97b6);
    this.worldG = this.add.graphics().setDepth(2);
    this.groundG = this.add.graphics().setDepth(2.06);
    this.vignette = this.add.image(0, 0, 'fx-vignette').setDepth(3.5).setAlpha(0.64);
    this.ambient = null;
    // Graphics presets: 'standard', 'high' or 'ultra'.
    this.graphicsMode = session.graphics === 'ultra' ? 'ultra' : session.graphics === 'high' ? 'high' : 'standard';
    this.highGraphics = this.graphicsMode !== 'standard';
    this.ultraGraphics = this.graphicsMode === 'ultra';
    this.arenaData = getArenaData(this.ultraGraphics);
    this.arenaPolys = this.arenaData.polys;
    this.cam = null;
    // Dynamic lights: glowing blades, the deck core and (on high) arena neon.
    this.lights = [0, 1, 2, 3, 4, 5, 6].map(() => ({ x: 0, y: 0, z: 0, r: 0, i: 0, c: [1, 1, 1] }));
    this.staticLights = this.arenaData.glows
      .filter((g) => g.size >= 3.5)
      .sort((a, b) => b.size - a.size)
      .slice(0, 2)
      .map((g) => ({ x: g.x, y: g.y, z: g.z, color: g.color }));
    // The arena only depends on the camera, so its projection is cached until
    // the view actually moves — a big saving on low-powered laptops.
    this.arenaKey = '';
    this.arenaProj = null;
    this.embers = null;
    this.rain = null;

    // GPU renderer: the arena and fighters are drawn by WebGL when available.
    // If it cannot start, the software renderer below carries on as before.
    this.gpu = null;
    this.gpuFailed = false;
    try {
      this.gpu = getGpu3D(document.getElementById('stage'));
      if (this.gpu) {
        this.gpu.setQuality(this.graphicsMode);
        this.gpu.resize(this.W, this.H);
        this.gpu.setArena(this.arenaPolys);
        this.gpu.show(true);
        this.bg.setVisible(false);
      }
    } catch (err) {
      this.gpu = null;
    }

    this.torchGlows = this.arenaData.glows.map((g) =>
      this.add
        .image(0, 0, 'px-glow')
        .setBlendMode(Phaser.BlendModes.ADD)
        .setTint(g.color)
        .setAlpha(0.4)
        .setDepth(2.2)
        .setVisible(false)
    );

    // Soft additive bloom that travels with each fighter's glowing blade.
    this.bladeGlows = this.players.map(() =>
      this.add
        .image(0, 0, 'px-glow')
        .setBlendMode(Phaser.BlendModes.ADD)
        .setAlpha(0.3)
        .setDepth(2.25)
        .setVisible(false)
    );

    // High graphics: a soft coloured sheen across the deck, like wet neon stone.
    this.sheen = this.add
      .image(0, 0, 'px-glow')
      .setBlendMode(Phaser.BlendModes.ADD)
      .setTint(0x7a5cff)
      .setAlpha(0.1)
      .setDepth(2.1)
      .setVisible(false);

    // Ultra graphics: a soft halo behind each fighter and a neon sky glow.
    this.auras = this.players.map(() =>
      this.add
        .image(0, 0, 'px-glow')
        .setBlendMode(Phaser.BlendModes.ADD)
        .setDepth(2.15)
        .setVisible(false)
    );
    this.horizonGlow = this.add
      .image(0, 0, 'px-glow')
      .setBlendMode(Phaser.BlendModes.ADD)
      .setTint(0x6a4cff)
      .setDepth(1.5)
      .setVisible(false);

    this.makeSparkEmitters();
    this.fighters = this.players.map((_, i) => this.buildFighter(i));

    // HUD, quadrant overlay, reticle and controls.
    this.hudG = this.add.graphics().setDepth(40);
    this.padG = this.add.graphics().setDepth(40);
    this.reticleG = this.add.graphics().setDepth(39);
    this.quadG = this.add.graphics().setDepth(37);
    this.fpG = this.add.graphics().setDepth(21);
    this.nameTexts = this.players.map((p) => {
      const label = this.n > 2 && p.username.length > 10 ? p.username.slice(0, 9) + '…' : p.username;
      return this.add
        .text(0, 0, label, {
          fontFamily: FONT,
          fontSize: '14px',
          fontStyle: '800',
          color: p.team === 0 ? '#ffc281' : '#ffffff',
          stroke: '#090514',
          strokeThickness: 5
        })
        .setDepth(42)
        .setOrigin(p.team === 0 ? 0 : 1, 0);
    });
    this.furyIcons = this.players.map(() =>
      this.add.image(0, 0, 'icon-flame').setDepth(42).setAlpha(0.5)
    );
    this.hudRows = [];
    this.pauseIcon = this.add.image(0, 0, 'icon-pause').setDepth(42).setAlpha(0.92);
    this.camIcon = this.add.image(0, 0, 'icon-camera').setDepth(42).setAlpha(0.9);
    this.pauseZone = this.add.zone(0, 0, 48, 48).setDepth(43).setInteractive({ useHandCursor: true });
    this.pauseZone.on('pointerdown', (pointer, lx, ly, event) => {
      if (event && event.stopPropagation) event.stopPropagation();
      unlockAudio();
      this.requestPause();
    });
    this.camZone = this.add.zone(0, 0, 48, 48).setDepth(43).setInteractive({ useHandCursor: true });
    this.camZone.on('pointerdown', (pointer, lx, ly, event) => {
      if (event && event.stopPropagation) event.stopPropagation();
      unlockAudio();
      this.toggleCameraMode();
    });

    this.countdownText = this.add
      .text(0, 0, '', {
        fontFamily: TITLE_FONT,
        fontSize: '86px',
        fontStyle: '900',
        color: '#ffffff',
        stroke: '#100725',
        strokeThickness: 12,
        align: 'center'
      })
      .setOrigin(0.5)
      .setDepth(50)
      .setVisible(false);
    this.waitingText = this.add
      .text(0, 0, '', {
        fontFamily: FONT,
        fontSize: '18px',
        fontStyle: '800',
        color: '#f4f0ff',
        stroke: '#090514',
        strokeThickness: 6,
        align: 'center',
        wordWrap: { width: 320 }
      })
      .setOrigin(0.5)
      .setDepth(50)
      .setVisible(false);
    this.camToast = this.add
      .text(0, 0, 'THIRD PERSON', {
        fontFamily: FONT,
        fontSize: '14px',
        fontStyle: '800',
        color: '#dff8ff',
        backgroundColor: 'rgba(9, 5, 22, 0.72)',
        padding: { x: 12, y: 6 }
      })
      .setOrigin(0.5)
      .setDepth(34)
      .setAlpha(0);
    this.tipText = this.add
      .text(0, 0, '', {
        fontFamily: FONT,
        fontSize: '12px',
        fontStyle: '800',
        color: '#e8f7ff',
        backgroundColor: 'rgba(7, 10, 24, 0.72)',
        padding: { x: 12, y: 6 },
        align: 'center'
      })
      .setOrigin(0.5)
      .setDepth(35)
      .setVisible(false);
    // Live frame-rate readout, refreshed twice a second.
    this.fpsText = this.add
      .text(0, 0, '', {
        fontFamily: FONT,
        fontSize: '10px',
        fontStyle: '800',
        color: '#9fe8ff',
        backgroundColor: 'rgba(9, 5, 22, 0.55)',
        padding: { x: 6, y: 2 }
      })
      .setOrigin(0.5, 0)
      .setDepth(41)
      .setAlpha(0.85);
    this.fpsAccum = 0;
    this.fpsFrames = 0;
    this.keyHint = this.add
      .text(
        0,
        0,
        'W A S D  step  ·  MOUSE / ARROWS  swing the sword  ·  SPACE  jump  ·  E  dash\nV  camera  ·  P  pause  ·  R  rematch',
        {
          fontFamily: FONT,
          fontSize: '13px',
          fontStyle: '700',
          color: '#ded9f7',
          backgroundColor: 'rgba(9, 5, 22, 0.72)',
          padding: { x: 14, y: 8 },
          align: 'center',
          lineSpacing: 4
        }
      )
      .setOrigin(0.5)
      .setDepth(41)
      .setVisible(false);

    this.tutG = this.add.graphics().setDepth(44);
    this.tutStepText = this.add
      .text(0, 0, '', {
        fontFamily: FONT,
        fontSize: '10px',
        fontStyle: '900',
        color: '#ffd166',
        stroke: '#090514',
        strokeThickness: 3
      })
      .setOrigin(0, 0)
      .setDepth(45)
      .setVisible(false);
    this.tutTitle = this.add
      .text(0, 0, '', {
        fontFamily: TITLE_FONT,
        fontSize: '16px',
        fontStyle: '900',
        color: '#ffffff',
        stroke: '#090514',
        strokeThickness: 5
      })
      .setOrigin(0, 0)
      .setDepth(45)
      .setVisible(false);
    this.tutBody = this.add
      .text(0, 0, '', {
        fontFamily: FONT,
        fontSize: '12px',
        fontStyle: '700',
        color: '#e8f7ff',
        stroke: '#090514',
        strokeThickness: 3
      })
      .setOrigin(0, 0)
      .setDepth(45)
      .setVisible(false);
    this.tutNudge = this.add
      .text(0, 0, '', {
        fontFamily: FONT,
        fontSize: '12px',
        fontStyle: '800',
        color: '#ffd166',
        stroke: '#090514',
        strokeThickness: 3
      })
      .setOrigin(0, 0)
      .setDepth(45)
      .setVisible(false);
    this.modeBadge = this.add
      .text(0, 0, 'SLOW-MO', {
        fontFamily: FONT,
        fontSize: '11px',
        fontStyle: '900',
        color: '#e6dcff',
        backgroundColor: 'rgba(24, 12, 58, 0.78)',
        padding: { x: 10, y: 5 }
      })
      .setOrigin(0.5)
      .setDepth(41)
      .setVisible(false);

    this.buildTouchControls();
    this.buildOverlays();
    if (this.online) this.buildFightChat();
    if (this.tutorial) {
      this.pauseButtons[2].setLabel('Quit Tutorial');
      this.pauseSub.setText('Tutorial paused. Resume when you are ready.');
    }
    this.bindInput();

    this.busHandlers = [
      ['netData', (message, fromId) => this.onNetMessage(message, fromId)],
      ['netClosed', () => this.onOpponentLost()],
      ['netConnClosed', (info) => this.onConnClosed(info)],
      ['chatLine', () => this.onChatLine()]
    ];
    for (const [event, fn] of this.busHandlers) bus.on(event, fn);

    this.scale.on('resize', this.onResize, this);

    this.events.once('shutdown', () => {
      this.leaving = true;
      this.applyTimeScale(1);
      try {
        if (this.input.keyboard.clearCaptures) this.input.keyboard.clearCaptures();
        else if (this.captureKeys) {
          for (const key of this.captureKeys) this.input.keyboard.removeCapture(key);
        }
      } catch (error) {
        // Captures only matter while the duel is on screen.
      }
      if (this.readyTimer) this.readyTimer.remove();
      if (this.wireTimer) this.wireTimer.remove();
      this.scale.off('resize', this.onResize, this);
      for (const [event, fn] of this.busHandlers) bus.off(event, fn);
      for (const [event, fn] of this.keyWrappers || []) this.input.keyboard.off(event, fn);
      if (this.canvasMouseDown) this.game.canvas.removeEventListener('mousedown', this.canvasMouseDown);
      if (this.windowMouseUp) window.removeEventListener('mouseup', this.windowMouseUp);
      if (this.canvasContext) this.game.canvas.removeEventListener('contextmenu', this.canvasContext);
      if (this.gpu) this.gpu.hide();
      this.destroyFightChat();
    });

    this.input.on('pointerdown', () => unlockAudio());

    this.layout(this.scale.gameSize);
    this.startMatchFlow();
  }

  // --- layout ---------------------------------------------------------------

  onResize(gameSize) {
    this.layout(gameSize);
  }

  layout(size) {
    const W = size.width;
    const H = size.height;
    this.W = W;
    this.H = H;
    this.cameras.resize(W, H);
    if (this.gpu) this.gpu.resize(W, H);

    const skyScale = Math.max(W / 1024, H / 768);
    this.bg.setDisplaySize(1024 * skyScale, 768 * skyScale).setPosition(W / 2, H / 2);
    this.vignette.setDisplaySize(W, H).setPosition(W / 2, H / 2);

    if (this.ambient) {
      this.ambient.destroy();
      this.ambient = null;
    }
    this.ambient = this.add
      .particles(0, 0, 'px-dust', {
        x: { min: 0, max: W },
        y: { min: H * 0.55, max: H + 10 },
        lifespan: { min: 4000, max: 7500 },
        speedY: { min: -72, max: -24 },
        speedX: { min: -14, max: 14 },
        scale: { min: 0.5, max: 1.3 },
        alpha: { start: 0.6, end: 0 },
        tint: [0x4ff2ff, 0xff5fa8, 0xffd166],
        frequency: 200,
        blendMode: 'ADD'
      })
      .setDepth(3.2);
    this.ambient.timeScale = this.timeScaleNow || 1;

    // HUD metrics: team rosters on both sides, camera + pause in the centre.
    const crowded = this.n > 2;
    const margin = Math.max(12, Math.min(24, W * 0.045));
    const nameFont = Math.max(9, Math.min(crowded ? 12 : 15, W * 0.034));
    const hpHeight = Math.max(7, Math.min(crowded ? 9 : 12, H * 0.017));
    const furyHeight = Math.max(3, Math.min(crowded ? 5 : 7, H * 0.01));
    const topInset = 10;
    const pauseR = Math.max(15, Math.min(20, W * 0.046));
    const camX = W / 2 - pauseR - 3;
    const pauseX = W / 2 + pauseR + 3;
    const pauseY = topInset + (nameFont * 1.35 + hpHeight + furyHeight + 9) / 2;
    const centerGap = pauseR * 4 + 22;
    const barW = Math.max(84, (W - margin * 2 - centerGap) / 2);
    const rowH = Math.max(crowded ? 18 : 22, nameFont * 1.3 + 2 + hpHeight + 2 + furyHeight + (crowded ? 3 : 5));
    const rowsMax = Math.max(1, this.teamCounts[0], this.teamCounts[1]);
    const hudH = topInset + rowsMax * rowH + 4;
    const fi = Math.max(11, furyHeight * 2.1);
    const hudRows = [];
    const slot = [0, 0];
    for (let i = 0; i < this.n; i++) {
      const p = this.players[i];
      const s = slot[p.team]++;
      const rowY = topInset + s * rowH;
      const isLeft = p.team === 0;
      const barY = rowY + nameFont * 1.3 + 2;
      const furyY = barY + hpHeight + 2;
      const bx = isLeft ? margin : W - margin - barW;
      hudRows.push({
        team: p.team,
        left: isLeft,
        bar: { x: bx, y: barY, w: barW, h: hpHeight },
        fury: { x: bx, y: furyY, w: barW, h: furyHeight }
      });
      this.nameTexts[i].setFontSize(`${nameFont}px`).setPosition(isLeft ? margin : W - margin, rowY);
      this.furyIcons[i]
        .setDisplaySize(fi, fi)
        .setPosition(isLeft ? margin + barW - fi / 2 : W - margin - barW + fi / 2, furyY + furyHeight / 2);
    }
    this.hudRows = hudRows;

    const band = this.coarse
      ? Math.max(156, Math.min(224, H * 0.31))
      : Math.max(54, Math.min(92, H * 0.13));
    const arenaTop = hudH + 4;
    const arenaBottom = H - band;
    const arenaH = Math.max(110, arenaBottom - arenaTop);
    const bottomMargin = Math.max(18, Math.min(34, H * 0.04));

    this.layoutInfo = {
      W,
      H,
      margin,
      topInset,
      nameFont,
      hpHeight,
      furyHeight,
      hudH,
      camX,
      pauseX,
      pauseY,
      pauseR,
      band,
      arenaTop,
      arenaBottom,
      arenaH,
      bottomMargin,
      ctl: null
    };

    this.pauseIcon.setPosition(pauseX, pauseY).setDisplaySize(pauseR * 1.05, pauseR * 1.05);
    this.camIcon.setPosition(camX, pauseY).setDisplaySize(pauseR * 1.08, pauseR * 1.08);
    const zs = pauseR * 2.2;
    this.pauseZone.setPosition(pauseX, pauseY).setSize(zs, zs);
    this.camZone.setPosition(camX, pauseY).setSize(zs, zs);
    for (const zone of [this.pauseZone, this.camZone]) {
      if (zone.input && zone.input.hitArea) {
        zone.input.hitArea.width = zs;
        zone.input.hitArea.height = zs;
      }
    }

    this.countdownText.setPosition(W / 2, Math.max(arenaTop + arenaH * 0.3, H * 0.24));
    this.countdownText.setFontSize(`${Math.round(Math.max(54, Math.min(112, W * 0.2)))}px`);
    this.waitingText.setPosition(W / 2, Math.max(arenaTop + arenaH * 0.34, H * 0.24));
    this.waitingText.setFontSize(`${Math.round(Math.max(15, Math.min(20, W * 0.045)))}px`);
    this.waitingText.setWordWrapWidth(Math.min(340, W - 48));
    this.camToast.setPosition(W / 2, arenaTop + 16);
    this.tipText.setPosition(W / 2, arenaBottom - 16);
    this.tipText.setWordWrapWidth(Math.min(W - 24, 430));
    this.tipText.setFontSize(`${Math.round(Math.max(10, Math.min(12, W * 0.029)))}px`);
    this.fpsText.setPosition(W / 2, arenaBottom + 8);
    this.fpsText.setFontSize(`${Math.round(Math.max(9, Math.min(11, W * 0.027)))}px`);

    this.keyHint.setText(
      this.gridMode
        ? 'W A S D  step  ·  J / CLICK  cut  ·  ARROWS  lane  ·  SPACE  jump  ·  E  dash\nV  camera  ·  P  pause  ·  R  rematch'
        : 'W A S D  step  ·  MOUSE / ARROWS  swing the sword  ·  SPACE  jump  ·  E  dash\nV  camera  ·  P  pause  ·  R  rematch'
    );
    this.keyHint.setPosition(W / 2, H - bottomMargin - 2);
    this.keyHint.setFontSize(`${Math.round(Math.max(10, Math.min(13, W * 0.027)))}px`);
    this.modeBadge.setPosition(W / 2, pauseY + pauseR + 14);
    this.modeBadge.setFontSize(`${Math.round(Math.max(10, Math.min(12, W * 0.029)))}px`);
    this.modeBadge.setVisible(this.slowmo);

    this.layoutTouchControls();
    this.layoutOverlays();
    this.placeFightChat();

    // High and Ultra graphics: glowing embers drifting up through the air.
    if (this.embers) {
      this.embers.destroy();
      this.embers = null;
    }
    if (this.rain) {
      this.rain.destroy();
      this.rain = null;
    }
    if (this.highGraphics) {
      this.embers = this.add
        .particles(0, 0, 'px-spark', {
          x: { min: 0, max: W },
          y: { min: arenaTop, max: H },
          lifespan: { min: 2200, max: 4200 },
          speedY: { min: -34, max: -10 },
          speedX: { min: -14, max: 14 },
          scale: { min: 0.25, max: 0.8 },
          alpha: { start: 0.5, end: 0 },
          tint: [0x4ff2ff, 0xff4fd8, 0xffd166],
          frequency: this.ultraGraphics ? 45 : 70,
          blendMode: 'ADD'
        })
        .setDepth(2.35);
    }
    if (this.ultraGraphics) {
      // Ultra: a fine glowing drizzle falling through the arena lights.
      this.rain = this.add
        .particles(0, 0, 'px-dust', {
          x: { min: -40, max: W + 40 },
          y: { min: arenaTop, max: arenaTop + 70 },
          lifespan: { min: 800, max: 1300 },
          speedY: { min: 380, max: 620 },
          speedX: { min: -60, max: -24 },
          scale: { min: 0.4, max: 1.2 },
          alpha: { start: 0.3, end: 0.04 },
          tint: [0x9fe8ff, 0xcfeaff],
          quantity: 2,
          frequency: 26,
          blendMode: 'ADD'
        })
        .setDepth(2.45);
    }
    if (this.horizonGlow) {
      if (!this.ultraGraphics) {
        this.horizonGlow.setVisible(false);
      } else {
        this.horizonGlow
          .setVisible(true)
          .setPosition(W / 2, arenaTop + arenaH * 0.42)
          .setDisplaySize(W * 2.1, arenaH * 1.25)
          .setAlpha(0.1);
      }
    }
  }

  // --- visual rigs ----------------------------------------------------------

  buildFighter(i) {
    const profile = this.profiles[i];
    const loadout = normalizeLoadout(profile.loadout);
    const palette = paletteFor(loadout);
    const f = this.sim.fighters[i];
    return {
      idx: i,
      team: profile.team,
      name: profile.username,
      loadout,
      palette,
      glowColor: palette.glow.base,
      baseX: f ? f.x : profile.team === 0 ? -3 : 3,
      baseY: FLOOR_Y,
      baseZ: f ? f.z : 0,
      fx: profile.team === 0 ? 1 : -1,
      fz: 0,
      pose: { ...READY_POSE },
      poseTween: null,
      rig: { lunge: 0, crouch: 0 },
      rigTween: null,
      fall: 0,
      fallTween: null,
      fallen: false,
      aimVisual: -1,
      wounds: [],
      hitFlash: 0,
      flashTween: null,
      winding: false,
      windToken: 0,
      furyBlade: false,
      fpWind: 0,
      fpSwing: 0,
      fpWindTween: null,
      fpSwingTween: null,
      fpSwingTimer: null,
      fpMode: false,
      slashReturnId: 0,
      snapNext: true
    };
  }

  stopPoseTweens(v) {
    if (v.poseTween) {
      v.poseTween.stop();
      v.poseTween = null;
    }
    if (v.rigTween) {
      v.rigTween.stop();
      v.rigTween = null;
    }
  }

  returnToReady(i) {
    const v = this.fighters[i];
    if (!v || v.fallen) return;
    v.furyBlade = false;
    v.fpWind = 0;
    v.fpSwing = 0;
  }

  resetVisualsToSpawn() {
    for (const v of this.fighters) {
      v.fallen = false;
      v.aimVisual = -1;
      v.wounds = [];
      v.fall = 0;
      v.fallTween = null;
      v.winding = false;
      v.windToken = (v.windToken || 0) + 1;
      v.furyBlade = false;
      v.poseTween = null;
      v.rigTween = null;
      v.flashTween = null;
      v.fpWindTween = null;
      v.fpSwingTween = null;
      v.fpSwingTimer = null;
      v.hitFlash = 0;
      v.rig.lunge = 0;
      v.rig.crouch = 0;
      v.fpWind = 0;
      v.fpSwing = 0;
      v.fpMode = false;
      v.slashReturnId = (v.slashReturnId || 0) + 1;
      Object.assign(v.pose, READY_POSE);
      const myTeam = this.players[v.idx] ? this.players[v.idx].team : v.idx === 1 ? 1 : 0;
      const mates = this.players.filter((p) => p.team === myTeam);
      const k = Math.max(0, mates.indexOf(this.players[v.idx]));
      v.baseX = (myTeam === 0 ? -1 : 1) * START_X;
      v.baseZ = (k - (mates.length - 1) / 2) * 1.8;
      v.baseY = FLOOR_Y;
      v.fx = myTeam === 0 ? 1 : -1;
      v.fz = 0;
      v.snapNext = true;
    }
  }

  // --- input ----------------------------------------------------------------

  bindInput() {
    this.moveKeys = this.input.keyboard.addKeys('W,A,S,D');
    this.cursorKeys = this.input.keyboard.createCursorKeys();

    this.keyHandlers = [
      ['keydown-SPACE', () => this.onJumpPressed()],
      ['keydown-SHIFT', () => this.onDodgePressed()],
      ['keydown-J', () => { if (this.gridMode) this.onGridAttack(); }],
      ['keydown-E', () => this.onDodgePressed()],
      ['keydown-LEFT', () => { if (this.gridMode && this.camMode !== 'third') this.onAimArrow(-1, 0); }],
      ['keydown-RIGHT', () => { if (this.gridMode && this.camMode !== 'third') this.onAimArrow(1, 0); }],
      ['keydown-UP', () => { if (this.gridMode) this.onAimArrow(0, -1); }],
      ['keydown-DOWN', () => { if (this.gridMode) this.onAimArrow(0, 1); }],
      ['keydown-V', () => this.toggleCameraMode()],
      ['keydown-P', () => this.onPauseKey()],
      ['keydown-ESC', () => this.onEscapeKey()],
      ['keydown-R', () => this.onRematchKey()],
      ['keydown-ENTER', () => this.onConfirmKey()],
      ['keydown-M', () => this.onMenuKey()]
    ];
    this.keyWrappers = [];
    for (const [event, fn] of this.keyHandlers) {
      const handler = (keyEvent) => {
        // Typing in the room chat must reach the input untouched.
        if (this.isTypingInChat()) return;
        if (keyEvent && keyEvent.preventDefault) keyEvent.preventDefault();
        unlockAudio();
        fn();
      };
      this.keyWrappers.push([event, handler]);
      this.input.keyboard.on(event, handler);
    }
    // Capturing the duel's keys stops the page from scrolling on arrows and
    // space. Phaser keeps captures game-wide, so they are released on shutdown
    // — otherwise the menu's text fields would swallow W, A, S, D, R and the rest.
    this.captureKeys = [
      'W', 'A', 'S', 'D', 'LEFT', 'RIGHT', 'UP', 'DOWN', 'J', 'E', 'SPACE', 'SHIFT', 'V', 'P', 'R', 'M', 'ENTER'
    ];
    this.input.keyboard.addCapture(this.captureKeys.join(','));

    // Desktop mouse: hovering swings the sword; clicking is just the blade.
    this.canvasContext = (event) => {
      if (!this.coarse) event.preventDefault();
    };
    this.game.canvas.addEventListener('contextmenu', this.canvasContext);
  }

  canLocalAct() {
    return this.phase === 'fight' && !this.paused && !this.matchOverShown && !this.opponentLeft;
  }

  sendAction(letter) {
    if (this.isClient) send({ t: 'act', a: letter });
  }

  onDodgePressed() {
    if (!this.canLocalAct()) return;
    if (this.isClient) this.sendAction('d');
    else this.sim.tryDash(this.local);
  }

  onJumpPressed() {
    if (!this.canLocalAct()) return;
    if (this.isClient) this.sendAction('j');
    else this.sim.tryJump(this.local);
  }

  // --- grid duel controls (the original quadrant lane fight) ----------------

  onGridAttack() {
    if (!this.canLocalAct()) return;
    if (this.isClient) {
      // Send the live lane first so the host resolves what is shown.
      const inp = this.readLocalInput();
      const prev = this.lastSentInput;
      prev.f = round2(inp.forward);
      prev.s = round2(inp.strafe);
      prev.q = this.aimQuad;
      prev.at = this.time.now;
      send({ t: 'in', f: prev.f, s: prev.s, q: prev.q });
      this.sendAction('k');
      return;
    }
    const f = this.sim.fighters[this.local];
    f.input.aimQ = this.aimQuad;
    this.sim.gridStrike(this.local);
  }

  onAimArrow(dx, dy) {
    if (this.matchOverShown || this.opponentLeft) return;
    let q = this.aimQuad;
    if (dx < 0) q = (q & 2) | 0;
    if (dx > 0) q = (q & 2) | 1;
    if (dy < 0) q = q & 1;
    if (dy > 0) q = (q & 1) | 2;
    this.setAimQuad(q);
  }

  setAimQuad(q) {
    q = ((q % 4) + 4) % 4;
    if (q === this.aimQuad) return;
    this.aimQuad = q;
    haptic('tick');
  }

  aimFromGamePoint(x, y) {
    if (!this.canLocalAct() || !this.cam) return;
    const box = this.getQuadBox();
    if (!box) return;
    const col = x < box.cx ? 0 : 1;
    const row = y < box.cy ? 0 : 1;
    this.setAimQuad(row * 2 + col);
  }

  toggleCameraMode() {
    this.camMode = this.camMode === 'third' ? 'first' : 'third';
    this.lastCamKey = '';
    this.camToast.setText(this.camMode === 'first' ? 'FIRST PERSON' : 'THIRD PERSON');
    this.camToast.setAlpha(1);
    if (this.camToastTween) this.camToastTween.stop();
    this.camToastTween = this.tweens.add({
      targets: this.camToast,
      alpha: 0,
      delay: 700,
      duration: 500,
      ease: 'Sine.easeIn'
    });
    haptic('tick');
    sfx('tap');
  }

  readLocalInput() {
    let forward = 0;
    let strafe = 0;
    const keys = this.moveKeys;
    if (keys && !this.isTypingInChat()) {
      if (keys.W && keys.W.isDown) forward += 1;
      if (keys.S && keys.S.isDown) forward -= 1;
      if (keys.D && keys.D.isDown) strafe += 1;
      if (keys.A && keys.A.isDown) strafe -= 1;
    }
    forward -= this.joyVec.y;
    strafe += this.joyVec.x;
    forward = clamp(forward, -1, 1);
    strafe = clamp(strafe, -1, 1);
    const mag = Math.hypot(forward, strafe);
    if (mag > 1) {
      forward /= mag;
      strafe /= mag;
    }
    return { forward, strafe };
  }

  /// Turns the point under the sword cursor into a target in the local
  /// fighter's own frame, by casting the cursor ray onto the plane through
  /// the rival. The blade swings wherever the cursor goes.
  swordTargetLocal() {
    const cam = this.cam;
    const lv = this.fighters[this.local];
    if (!cam || !lv) return null;
    const nx = (this.swordCursor.x - cam.cx) / cam.focal;
    const ny = -(this.swordCursor.y - cam.cy) / cam.focal;
    const ti = this.targetIndex();
    const ov = this.fighters[ti];
    const px = ov ? ov.baseX : lv.baseX + (lv.fx || 1) * 2;
    const py = ov ? ov.baseY + 1.3 : lv.baseY + 1.3;
    const pz = ov ? ov.baseZ : lv.baseZ + (lv.fz || 0) * 2;
    const rx = px - cam.pos.x;
    const ry = py - cam.pos.y;
    const rz = pz - cam.pos.z;
    const depth0 = rx * cam.fwd.x + ry * cam.fwd.y + rz * cam.fwd.z;
    // Aim at the front surface of the rival rather than its centre, so the
    // resting blade tip touches the body instead of sitting inside it.
    const depth = depth0 - 0.45;
    if (depth < 0.3) return null;
    const wx = cam.pos.x + (cam.fwd.x + cam.right.x * nx + cam.up.x * ny) * depth;
    const wy = cam.pos.y + (cam.fwd.y + cam.right.y * nx + cam.up.y * ny) * depth;
    const wz = cam.pos.z + (cam.fwd.z + cam.right.z * nx + cam.up.z * ny) * depth;
    const fx = lv.fx || 1;
    const fz = lv.fz || 0;
    const ox = wx - lv.baseX;
    const oy = wy - lv.baseY;
    const oz = wz - lv.baseZ;
    return {
      x: ox * fx + oz * fz,
      y: oy,
      z: -ox * fz + oz * fx
    };
  }

  handleLocalInput(time) {
    const inp = this.readLocalInput();

    if (this.gridMode) {
      if (this.isClient) {
        const snap = { f: round2(inp.forward), s: round2(inp.strafe), q: this.aimQuad };
        const prev = this.lastSentInput;
        const changed =
          Math.abs(snap.f - prev.f) > 0.04 ||
          Math.abs(snap.s - prev.s) > 0.04 ||
          snap.q !== prev.q;
        if ((this.phase === 'fight' || this.phase === 'countdown') && (changed || time - prev.at > 80)) {
          send({ t: 'in', f: snap.f, s: snap.s, q: snap.q });
          prev.f = snap.f;
          prev.s = snap.s;
          prev.q = snap.q;
          prev.at = time;
        }
        return;
      }
      if (!this.opponentLeft) {
        this.sim.gridSetInput(0, inp.forward, inp.strafe, this.aimQuad);
      }
      return;
    }

    const tgt = this.swordTargetLocal();
    const tx = tgt ? round2(tgt.x) : 1.1;
    const ty = tgt ? round2(tgt.y) : 1.45;
    const tz = tgt ? round2(tgt.z) : 0;

    if (this.isClient) {
      const snap = { f: round2(inp.forward), s: round2(inp.strafe), tx, ty, tz };
      const prev = this.lastSentInput;
      const changed =
        Math.abs(snap.f - prev.f) > 0.04 ||
        Math.abs(snap.s - prev.s) > 0.04 ||
        Math.abs(snap.tx - prev.tx) > 0.05 ||
        Math.abs(snap.ty - prev.ty) > 0.05 ||
        Math.abs(snap.tz - prev.tz) > 0.05;
      if ((this.phase === 'fight' || this.phase === 'countdown') && (changed || time - prev.at > 60)) {
        send({ t: 'in', f: snap.f, s: snap.s, tx: snap.tx, ty: snap.ty, tz: snap.tz });
        prev.f = snap.f;
        prev.s = snap.s;
        prev.tx = snap.tx;
        prev.ty = snap.ty;
        prev.tz = snap.tz;
        prev.at = time;
      }
      return;
    }
    if (!this.opponentLeft) {
      this.sim.setInput(0, inp.forward, inp.strafe, tx, ty, tz);
    }
  }

  onPauseKey() {
    if (this.matchOverShown) return;
    this.requestPause();
  }

  onEscapeKey() {
    if (Date.now() - (this.chatClosedAt || 0) < 220) return;
    if (this.matchOverShown) {
      this.leaveToMenu();
      return;
    }
    if (this.phase === 'countdown' || this.phase === 'fight') this.requestPause();
  }

  onRematchKey() {
    if (this.matchOverShown) this.requestRematch();
  }

  onConfirmKey() {
    if (this.matchOverShown) this.requestRematch();
    else if (this.paused) this.requestPause();
  }

  onMenuKey() {
    if (this.matchOverShown || this.paused) this.leaveToMenu();
  }

  requestPause() {
    if (this.matchOverShown || this.opponentLeft) return;
    if (this.phase !== 'countdown' && this.phase !== 'fight') return;
    if (this.isClient) {
      send({ t: 'pause' });
      return;
    }
    this.togglePauseLocal();
  }

  togglePauseLocal() {
    if (this.matchOverShown || this.opponentLeft) return;
    if (this.phase !== 'countdown' && this.phase !== 'fight') return;
    this.paused = !this.paused;
    this.sim.paused = this.paused;
    this.updatePauseOverlay();
    sfx('tap');
    haptic('uiTap');
    if (this.isHost) this.hostTickSend();
  }

  // --- touch controls -------------------------------------------------------

  buildTouchControls() {
    this.touch = { zones: {}, icons: {}, labels: {}, labelG: null, joyZone: null, joyLabel: null };
    // Framed keycap labels sit under the touch controls so keyboard players
    // can see which key each button stands for.
    this.touch.labelG = this.add.graphics().setDepth(41);
    const mkLabel = (text, color) =>
      this.add
        .text(0, 0, text, {
          fontFamily: FONT,
          fontSize: '10px',
          fontStyle: '900',
          color
        })
        .setOrigin(0.5)
        .setDepth(42)
        .setVisible(false);
    const mk = (name, iconName, onDown, rotation, keyText, keyColor) => {
      const zone = this.add.zone(0, 0, 12, 12).setDepth(43).setInteractive({ useHandCursor: true });
      zone.on('pointerdown', (pointer, lx, ly, event) => {
        if (event && event.stopPropagation) event.stopPropagation();
        unlockAudio();
        onDown(pointer);
      });
      const ic = this.add.image(0, 0, iconName).setDepth(41);
      if (rotation) ic.setRotation(rotation);
      this.touch.zones[name] = zone;
      this.touch.icons[name] = ic;
      this.touch.labels[name] = mkLabel(keyText, keyColor);
    };
    mk('dodge', 'icon-chevrons-right', () => this.onDodgePressed(), 0, 'E', '#ffd0ec');
    mk('jump', 'icon-arrow-up', () => this.onJumpPressed(), 0, 'SPACE', '#c9f2ff');

    const jz = this.add.zone(0, 0, 12, 12).setDepth(43).setInteractive({ useHandCursor: true });
    jz.on('pointerdown', (pointer, lx, ly, event) => {
      if (event && event.stopPropagation) event.stopPropagation();
      unlockAudio();
      this.joyPointerId = pointer.id;
      this.updateJoystick(pointer);
    });
    this.touch.joyZone = jz;
    this.touch.joyLabel = mkLabel('WASD', '#ded1ff');

    this.input.on('pointerdown', (pointer, currentlyOver) => {
      unlockAudio();
      if (this.joyPointerId === pointer.id) return;
      if (currentlyOver && currentlyOver.length) return;
      if (this.gridMode) {
        if (!this.canLocalAct()) return;
        this.aimPointerId = pointer.id;
        this.swordDownAt = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
        this.swordDownX = pointer.x;
        this.swordDownY = pointer.y;
        this.swordMoved = false;
        this.aimFromGamePoint(pointer.x, pointer.y);
        if (!this.coarse) this.onGridAttack();
        return;
      }
      this.swordCursor.x = pointer.x;
      this.swordCursor.y = pointer.y;
    });
    this.input.on('pointermove', (pointer, currentlyOver) => {
      if (this.joyPointerId === pointer.id) {
        this.updateJoystick(pointer);
        return;
      }
      if (this.gridMode) {
        if (pointer.id === this.aimPointerId) {
          if (Math.hypot(pointer.x - this.swordDownX, pointer.y - this.swordDownY) > 18) this.swordMoved = true;
          this.aimFromGamePoint(pointer.x, pointer.y);
        } else if (!(currentlyOver && currentlyOver.length)) {
          this.aimFromGamePoint(pointer.x, pointer.y);
        }
        return;
      }
      if (currentlyOver && currentlyOver.length) return;
      // The blade follows the pointer, hovering or dragging alike.
      this.swordCursor.x = pointer.x;
      this.swordCursor.y = pointer.y;
    });
    const release = (pointer) => {
      if (!pointer) return;
      if (pointer.id === this.joyPointerId) this.releaseJoystick();
      if (this.gridMode && pointer.id === this.aimPointerId) {
        this.aimPointerId = null;
        const now = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
        const quickTap = now - this.swordDownAt < 420 && !this.swordMoved;
        if (this.coarse && quickTap) this.onGridAttack();
      }
    };
    this.input.on('pointerup', release);
    this.input.on('pointerupoutside', release);
    this.input.on('gameout', () => {
      this.releaseJoystick();
      this.aimPointerId = null;
    });
  }

  getQuadBox() {
    if (!this.cam) return null;
    const ti = this.targetIndex();
    const d = this.fighters[ti];
    if (!d || d.fallen) return null;
    if (this.players[ti].team === this.players[this.local].team) return null;
    const chest = projectPoint(this.cam, d.baseX, d.baseY + 1.32, d.baseZ);
    const head = projectPoint(this.cam, d.baseX, d.baseY + 2.3, d.baseZ);
    const feet = projectPoint(this.cam, d.baseX, FLOOR_Y + 0.05, d.baseZ);
    if (!chest || !head || !feet) return null;
    if (chest.x < -40 || chest.x > this.W + 40) return null;
    const bodyH = Math.max(100, Math.min(Math.abs(feet.y - head.y), this.H * 0.9));
    const halfW = Math.max(40, Math.min(bodyH * 0.29, this.W * 0.34));
    const halfH = Math.max(42, Math.min(bodyH * 0.33, this.layoutInfo.arenaH * 0.34, this.H * 0.22));
    return {
      cx: chest.x,
      cy: chest.y,
      left: chest.x - halfW,
      right: chest.x + halfW,
      top: chest.y - halfH,
      bottom: chest.y + halfH,
      halfW,
      halfH
    };
  }

  updateJoystick(pointer) {
    const ctl = this.layoutInfo && this.layoutInfo.ctl;
    if (!ctl || !ctl.joy) return;
    const j = ctl.joy;
    let dx = pointer.x - j.x;
    let dy = pointer.y - j.y;
    const max = j.r * 0.7;
    const len = Math.hypot(dx, dy);
    if (len > max) {
      dx = (dx / len) * max;
      dy = (dy / len) * max;
    }
    this.joyVec.x = dx / max;
    this.joyVec.y = dy / max;
  }

  releaseJoystick() {
    this.joyPointerId = null;
    this.joyVec.x = 0;
    this.joyVec.y = 0;
  }

  layoutTouchControls() {
    const L = this.layoutInfo;
    const names = ['dodge', 'jump'];
    if (!this.coarse) {
      for (const name of names) {
        const zone = this.touch.zones[name];
        zone.setVisible(false);
        if (zone.input) zone.input.enabled = false;
        this.touch.icons[name].setVisible(false);
        this.touch.labels[name].setVisible(false);
      }
      this.touch.joyZone.setVisible(false);
      this.touch.joyLabel.setVisible(false);
      if (this.touch.joyZone.input) this.touch.joyZone.input.enabled = false;
      this.padG.clear();
      this.touch.labelG.clear();
      this.keyHint.setVisible(true);
      L.ctl = null;
      return;
    }

    this.keyHint.setVisible(false);
    const bottom = L.H - L.bottomMargin;
    const joyR = Math.max(42, Math.min(64, L.W * 0.155, L.band * 0.38));
    const joyX = joyR + Math.max(12, Math.min(24, L.W * 0.035));
    const joyY = bottom - joyR - 4;
    const dodgeR = Math.max(40, Math.min(58, L.W * 0.15, L.band * 0.38));
    const dodgeX = L.W - dodgeR - Math.max(12, Math.min(24, L.W * 0.035));
    const dodgeY = bottom - dodgeR - 4;
    // The jump button sits inboard of the dash button, still inside the band.
    const jumpR = Math.max(36, Math.min(50, dodgeR * 0.84));
    const jumpX = dodgeX - dodgeR - jumpR - 8;
    const jumpY = dodgeY - (dodgeR - jumpR) * 0.9;
    L.ctl = {
      joy: { x: joyX, y: joyY, r: joyR },
      dodge: { x: dodgeX, y: dodgeY, r: dodgeR },
      jump: { x: jumpX, y: jumpY, r: jumpR }
    };

    const placeZone = (zone, c, size) => {
      zone.setVisible(true).setPosition(c.x, c.y).setSize(size, size);
      if (!zone.input) zone.setInteractive({ useHandCursor: true });
      zone.input.enabled = true;
      if (zone.input.hitArea) {
        zone.input.hitArea.width = size;
        zone.input.hitArea.height = size;
        zone.input.hitArea.x = 0;
        zone.input.hitArea.y = 0;
      }
    };
    const placeIcon = (icon, c, size) => {
      icon.setVisible(true).setPosition(c.x, c.y).setDisplaySize(size, size);
    };
    const placeLabel = (label, c, r) => {
      label.setVisible(true).setPosition(c.x, c.y + r + 9);
    };
    placeZone(this.touch.joyZone, L.ctl.joy, joyR * 2.35);
    placeLabel(this.touch.joyLabel, L.ctl.joy, joyR);
    for (const name of names) {
      const c = L.ctl[name];
      placeZone(this.touch.zones[name], c, c.r * 2.12);
      placeIcon(this.touch.icons[name], c, c.r * 1.1);
      placeLabel(this.touch.labels[name], c, c.r);
    }
  }

  drawTouchControls(time) {
    if (!this.coarse) return;
    const L = this.layoutInfo;
    const ctl = L.ctl;
    if (!ctl) return;
    const g = this.padG;
    g.clear();
    const localState = this.state[this.local];
    const lv = this.fighters[this.local];
    const glow = lv ? lv.glowColor : 0x4ff2ff;
    const active = this.phase === 'fight' && !this.paused && !this.matchOverShown;
    const pulse = 0.5 + 0.5 * Math.sin(time * 0.009);

    // Virtual stick.
    const j = ctl.joy;
    g.fillStyle(0x070414, 0.46);
    g.fillCircle(j.x, j.y, j.r);
    g.lineStyle(2, 0xb9a8ff, 0.28);
    g.strokeCircle(j.x, j.y, j.r);
    g.lineStyle(1.5, 0xb9a8ff, 0.18);
    g.strokeCircle(j.x, j.y, j.r * 0.55);
    const kx = j.x + this.joyVec.x * j.r * 0.62;
    const ky = j.y + this.joyVec.y * j.r * 0.62;
    g.fillStyle(0x0b0720, 0.85);
    g.fillCircle(kx, ky, j.r * 0.4);
    const joyActive = Math.hypot(this.joyVec.x, this.joyVec.y) > 0.1;
    g.fillStyle(glow, joyActive ? 0.34 : 0.18);
    g.fillCircle(kx, ky, j.r * 0.28);
    g.lineStyle(2, glow, joyActive ? 0.9 : 0.5);
    g.strokeCircle(kx, ky, j.r * 0.38);

    const ringButton = (c, color, fillAlpha, strokeAlpha, width) => {
      g.fillStyle(0x070414, 0.72);
      g.fillCircle(c.x, c.y, c.r);
      g.fillStyle(color, fillAlpha);
      g.fillCircle(c.x, c.y, Math.max(1, c.r - 4));
      g.lineStyle(width, color, strokeAlpha);
      g.strokeCircle(c.x, c.y, c.r - 1.5);
      g.lineStyle(1.5, 0xffffff, 0.16);
      g.strokeCircle(c.x, c.y, c.r - 7);
    };
    const cooldownArc = (c, frac) => {
      if (frac <= 0.01) return;
      g.lineStyle(4, 0xffd166, 0.92);
      g.beginPath();
      g.arc(c.x, c.y, c.r - 4, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, frac), false);
      g.strokePath();
    };

    // Framed keycap boxes around the key labels under the controls.
    const lg = this.touch.labelG;
    lg.clear();
    const keyBox = (label, color) => {
      const w = label.width + 8;
      const h = label.height + 6;
      const x0 = label.x - w / 2;
      const y0 = label.y - h / 2;
      lg.fillStyle(0x070414, 0.86);
      lg.fillRoundedRect(x0, y0, w, h, 6);
      lg.lineStyle(1.5, color, 0.85);
      lg.strokeRoundedRect(x0, y0, w, h, 6);
    };
    keyBox(this.touch.joyLabel, 0xb9a8ff);
    keyBox(this.touch.labels.dodge, 0xff9ad0);
    keyBox(this.touch.labels.jump, 0x9fe8ff);

    // Dodge.
    const dg = ctl.dodge;
    const dashReady = active && localState.dashCd <= 0 && localState.dashTime <= 0 && localState.stun <= 0 && !localState.dead;
    const dashActive = localState.dashTime > 0;
    ringButton(dg, dashActive ? 0xffd166 : 0xff9ad0, dashReady || dashActive ? 0.12 : 0.04, dashReady || dashActive ? 0.9 : 0.36, 3);
    if (localState.dashCd > 0 && localState.dashCd < DASH_CD) cooldownArc(dg, 1 - localState.dashCd / DASH_CD);
    this.touch.icons.dodge.setAlpha(dashReady || dashActive ? 1 : 0.42).clearTint();

    // Jump: lit while the feet are on the floor, dim while airborne.
    const jg = ctl.jump;
    const grounded = localState.y <= 0.01;
    const jumpReady = active && grounded && localState.stun <= 0 && !localState.dead;
    const airborne = !grounded && !localState.dead;
    ringButton(jg, airborne ? 0xffd166 : 0x9fe8ff, jumpReady || airborne ? 0.12 : 0.04, jumpReady || airborne ? 0.9 : 0.36, 3);
    this.touch.icons.jump.setAlpha(jumpReady || airborne ? 1 : 0.42).clearTint();
  }

  // --- room chat (online) ---------------------------------------------------

  buildFightChat() {
    if (this.chatRoot) return;
    const host = document.getElementById('ui-root') || document.body;
    const root = document.createElement('div');
    root.className = 'fight-chat';

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'fight-chat-toggle';
    toggle.setAttribute('aria-label', 'Room chat');
    toggle.setAttribute('aria-expanded', 'false');
    const uri = iconDataURI('message-circle', '#9fe8ff');
    toggle.innerHTML = `${uri ? `<img class="ic" width="16" height="16" alt="" src="${uri}">` : ''}<span>Chat</span>`;

    const panel = document.createElement('div');
    panel.className = 'fight-chat-panel';
    panel.hidden = true;

    const log = document.createElement('div');
    log.className = 'fight-chat-log';

    const form = document.createElement('form');
    form.className = 'fight-chat-form';
    form.noValidate = true;
    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 140;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.placeholder = 'Message the room…';
    const sendBtn = document.createElement('button');
    sendBtn.type = 'submit';
    sendBtn.className = 'fight-chat-send';
    sendBtn.textContent = 'Send';
    form.appendChild(input);
    form.appendChild(sendBtn);

    panel.appendChild(log);
    panel.appendChild(form);
    root.appendChild(toggle);
    root.appendChild(panel);
    host.appendChild(root);

    this.chatRoot = root;
    this.chatToggle = toggle;
    this.chatPanel = panel;
    this.chatLogEl = log;
    this.chatInput = input;
    this.chatOpen = false;
    this.chatTyping = false;

    toggle.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.toggleFightChat();
    });
    form.addEventListener('submit', (event) => this.submitFightChat(event));
    input.addEventListener('focus', () => this.setChatTyping(true));
    input.addEventListener('blur', () => this.setChatTyping(false));
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        // Closing the chat with Escape must not also open the pause menu.
        this.chatClosedAt = Date.now();
        this.toggleFightChat(false);
      }
    });
    this.placeFightChat();
  }

  destroyFightChat() {
    if (this.chatRoot && this.chatRoot.parentNode) this.chatRoot.parentNode.removeChild(this.chatRoot);
    this.chatRoot = null;
    this.chatToggle = null;
    this.chatPanel = null;
    this.chatLogEl = null;
    this.chatInput = null;
    this.chatOpen = false;
    this.chatTyping = false;
  }

  placeFightChat() {
    if (!this.chatRoot || !this.layoutInfo) return;
    const L = this.layoutInfo;
    this.chatRoot.style.top = `${Math.min(L.H - 74, Math.max(8, L.hudH + 6))}px`;
    this.chatRoot.style.left = `${Math.max(8, Math.min(16, L.W * 0.03))}px`;
  }

  isTypingInChat() {
    return !!(this.chatTyping || (this.chatInput && document.activeElement === this.chatInput));
  }

  /// While the chat box has focus the duel's keys must not fight the keyboard:
  /// release the Phaser key captures and restore them afterwards.
  setChatTyping(on) {
    this.chatTyping = on;
    try {
      if (on) {
        this.input.keyboard.clearCaptures();
      } else if (this.captureKeys) {
        this.input.keyboard.addCapture(this.captureKeys.join(','));
      }
    } catch (error) {
      // Typing and play still work without the capture tweaks.
    }
  }

  toggleFightChat(force) {
    if (!this.chatRoot) return;
    const open = force === undefined ? !this.chatOpen : !!force;
    this.chatOpen = open;
    this.chatPanel.hidden = !open;
    this.chatToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    this.chatToggle.classList.toggle('open', open);
    if (open) {
      this.chatToggle.classList.remove('unread');
      this.renderFightChatLog();
      try {
        this.chatInput.focus();
      } catch (error) {
        // Focus is a nicety; the box still works by tapping it.
      }
    } else if (this.chatInput && document.activeElement === this.chatInput) {
      this.chatInput.blur();
    }
  }

  renderFightChatLog() {
    const log = this.chatLogEl;
    if (!log) return;
    log.innerHTML = '';
    if (!chatLog.length) {
      const empty = document.createElement('div');
      empty.className = 'fight-chat-empty';
      empty.textContent = 'No messages yet';
      log.appendChild(empty);
      return;
    }
    for (const line of chatLog) {
      const row = document.createElement('div');
      row.className = 'fight-chat-line';
      const nameEl = document.createElement('b');
      nameEl.textContent = line.name;
      row.appendChild(nameEl);
      row.appendChild(document.createTextNode(` ${line.text}`));
      log.appendChild(row);
    }
    log.scrollTop = log.scrollHeight;
  }

  onChatLine() {
    if (!this.chatRoot) return;
    if (this.chatOpen) this.renderFightChatLog();
    else this.chatToggle.classList.add('unread');
  }

  submitFightChat(event) {
    event.preventDefault();
    const text = cleanChatText(this.chatInput ? this.chatInput.value : '');
    if (!text) return;
    const me = (this.players[this.local] && this.players[this.local].username) || 'Fighter';
    if (this.isHost) {
      pushChat(me, text);
      broadcast({ t: 'chat', name: me, text });
    } else if (this.isClient) {
      // The host relays it back to everyone, the sender included.
      send({ t: 'chat', text });
    }
    this.chatInput.value = '';
  }

  // --- HUD ------------------------------------------------------------------

  drawHud(time) {
    const L = this.layoutInfo;
    const g = this.hudG;
    g.clear();

    for (const [cx, isCam] of [
      [L.camX, true],
      [L.pauseX, false]
    ]) {
      g.fillStyle(0x0a061c, 0.78);
      g.fillCircle(cx, L.pauseY, L.pauseR);
      g.lineStyle(2, isCam && this.camMode === 'first' ? 0x4ff2ff : 0x9b7bff, 0.55);
      g.strokeCircle(cx, L.pauseY, L.pauseR);
    }
    this.camIcon.setTint(this.camMode === 'first' ? 0x7df6ff : 0xffffff);

    for (let i = 0; i < this.n; i++) {
      const s = this.state[i];
      const row = this.hudRows[i];
      if (!row) continue;
      const bar = row.bar;
      const fury = row.fury;
      const teamColor = TEAM_COLORS[this.players[i].team];
      const hpFrac = Math.max(0, Math.min(1, s.hp / MAX_HP));
      const furyFrac = Math.max(0, Math.min(1, s.fury / 100));
      const low = s.hp <= 30 && !s.dead;
      const hurtPulse = low ? 0.72 + 0.28 * Math.sin(time * 0.012) : 1;
      const pad = 2;
      g.fillStyle(0x070414, 0.82);
      g.fillRoundedRect(bar.x - pad, bar.y - pad, bar.w + pad * 2, bar.h + pad * 2, (bar.h + pad * 2) / 2);
      g.lineStyle(1.5, 0x9b7bff, 0.38);
      g.strokeRoundedRect(bar.x - pad, bar.y - pad, bar.w + pad * 2, bar.h + pad * 2, (bar.h + pad * 2) / 2);
      if (i === this.local) {
        g.lineStyle(1.5, 0xffd166, 0.75);
        g.strokeRoundedRect(bar.x - pad - 2, bar.y - pad - 2, bar.w + pad * 2 + 4, bar.h + pad * 2 + 4, (bar.h + pad * 2 + 4) / 2);
      }

      if (hpFrac > 0) {
        const fillW = Math.max(bar.h * 0.7, bar.w * hpFrac);
        const color = low ? 0xff3d63 : teamColor;
        const drawW = Math.min(bar.w, fillW);
        g.fillStyle(color, hurtPulse);
        g.fillRoundedRect(bar.x, bar.y, drawW, bar.h, bar.h / 2);
        g.fillStyle(0xffffff, 0.28);
        g.fillRoundedRect(bar.x + 2, bar.y + 1.5, Math.max(0, drawW - 4), Math.max(1, bar.h * 0.3), bar.h * 0.15);
      }
      g.lineStyle(1.5, 0x090514, 0.55);
      for (let k = 1; k < 4; k++) {
        const tx = bar.x + (bar.w * k) / 4;
        g.lineBetween(tx, bar.y + 1, tx, bar.y + bar.h - 1);
      }

      g.fillStyle(0x070414, 0.82);
      g.fillRoundedRect(fury.x - 1, fury.y - 1, fury.w + 2, fury.h + 2, (fury.h + 2) / 2);
      if (furyFrac > 0) {
        const fw = Math.max(fury.h, fury.w * furyFrac);
        const full = s.fury >= 100;
        const alpha = full ? 0.78 + 0.22 * Math.sin(time * 0.011) : 0.92;
        g.fillStyle(full ? 0xffd166 : 0x9d6bff, alpha);
        g.fillRoundedRect(fury.x, fury.y, Math.min(fury.w, fw), fury.h, fury.h / 2);
      }
      g.lineStyle(1, 0x090514, 0.35);
      for (let k = 1; k < 4; k++) {
        const tx = fury.x + (fury.w * k) / 4;
        g.lineBetween(tx, fury.y, tx, fury.y + fury.h);
      }

      const icon = this.furyIcons[i];
      if (s.fury >= 100) {
        icon.setTint(0xffd166).setAlpha(0.85 + 0.15 * Math.sin(time * 0.011));
      } else {
        icon.setTint(0x9d6bff).setAlpha(0.58);
      }
    }
  }

  drawReticle(time) {
    this.reticleG.clear();
    void time;
  }

  quadOverlayActive() {
    if (!this.cam) return false;
    if (this.matchOverShown || this.paused) return false;
    if (this.phase !== 'fight' && this.phase !== 'countdown') return false;
    // The red/blue grid stays visible on the rival so its line and yours are
    // always readable — no lock-on button needed.
    return !this.state[this.local].dead;
  }

  nearestEnemyIndex(fromIdx) {
    const me = this.state[fromIdx];
    if (!me) return -1;
    const myTeam = this.players[fromIdx].team;
    let best = -1;
    let bestD = Infinity;
    let any = -1;
    for (let i = 0; i < this.n; i++) {
      if (i === fromIdx || this.players[i].team === myTeam) continue;
      if (any < 0) any = i;
      const s = this.state[i];
      if (s.dead) continue;
      const d = Math.hypot(s.x - me.x, s.z - me.z);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best >= 0 ? best : any;
  }

  threatIndex() {
    const myTeam = this.players[this.local].team;
    const me = this.state[this.local];
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < this.n; i++) {
      if (i === this.local || this.players[i].team === myTeam) continue;
      const s = this.state[i];
      if (s.dead || s.wind <= 0) continue;
      const d = Math.hypot(s.x - me.x, s.z - me.z);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  targetIndex() {
    const threat = this.threatIndex();
    if (threat >= 0) return threat;
    const idx = this.nearestEnemyIndex(this.local);
    if (idx >= 0) return idx;
    return this.local === 0 ? Math.min(1, this.n - 1) : 0;
  }

  viewIndex() {
    if (!this.state[this.local] || !this.state[this.local].dead) return this.local;
    const myTeam = this.players[this.local].team;
    for (let i = 0; i < this.n; i++) {
      if (this.players[i].team === myTeam && !this.state[i].dead) return i;
    }
    return this.local;
  }

  foeAttackQuad() {
    const ov = this.state[this.targetIndex()];
    return ((ov.aimQ | 0) + 4) % 4;
  }

  drawQuadrants(time) {
    const g = this.quadG;
    g.clear();
    const active = this.quadOverlayActive();
    if (!active) return;
    const lvState = this.state[this.local];
    const ti = this.targetIndex();
    const ovState = this.state[ti];
    if (lvState.dead || !ovState || ovState.dead || this.players[ti].team === this.players[this.local].team) return;
    // Cover hides the rival: no hologram grid through solid props.
    if (lineBlocked(lvState.x, lvState.z, lvState.y, ovState.x, ovState.z, ovState.y)) return;
    const box = this.getQuadBox();
    if (!box || box.cy < -60 || box.cy > this.H + 60) return;
    const foeQ = mirrorQ(this.foeAttackQuad());
    const myQ = (((lvState.wind > 0 ? lvState.aimQ : this.aimQuad) | 0) + 4) % 4;
    const pulse = 0.5 + 0.5 * Math.sin(time * 0.009);
    const gap = 3;
    const panel = (q) => {
      const col = q & 1;
      const row = q >> 1;
      return {
        x: (col === 0 ? box.left : box.cx) + gap,
        y: (row === 0 ? box.top : box.cy) + gap,
        w: box.halfW - gap * 2,
        h: box.halfH - gap * 2
      };
    };

    // 1) Base hologram panels.
    for (let q = 0; q < 4; q++) {
      const p = panel(q);
      g.fillStyle(0x1d2c5a, 0.22);
      g.fillRoundedRect(p.x, p.y, p.w, p.h, 10);
      g.lineStyle(1.5, 0x9fe8ff, 0.38);
      g.strokeRoundedRect(p.x, p.y, p.w, p.h, 10);
    }

    // 2) Red quadrant — where the rival is attacking from.
    {
      const p = panel(foeQ);
      const threatened = this.threatIndex() >= 0;
      g.fillStyle(0xff2d55, threatened ? 0.34 + 0.14 * pulse : 0.2 + 0.1 * pulse);
      g.fillRoundedRect(p.x, p.y, p.w, p.h, 10);
      g.lineStyle(6, 0xff2d55, threatened ? 0.5 + 0.2 * pulse : 0.26 + 0.16 * pulse);
      g.strokeRoundedRect(p.x - 4, p.y - 4, p.w + 8, p.h + 8, 13);
      g.lineStyle(2.5, 0xff7a90, 0.9);
      g.strokeRoundedRect(p.x - 2.5, p.y - 2.5, p.w + 5, p.h + 5, 12);
      const cx = p.x + p.w / 2;
      const cy = p.y + p.h / 2;
      g.lineStyle(3, 0xffb3c1, 0.92);
      g.strokeCircle(cx, cy, 9 + pulse * 2);
      g.fillStyle(0xff4d6d, 0.95);
      g.fillCircle(cx, cy, 3.5);
    }

    // 3) Blue quadrant — where you are attacking right now.
    {
      const p = panel(myQ);
      const same = myQ === foeQ;
      g.fillStyle(0x2f8fff, same ? 0.12 + 0.05 * pulse : 0.24 + 0.06 * pulse);
      g.fillRoundedRect(p.x, p.y, p.w, p.h, 10);
      if (same) {
        // Lined up on the rival's line: keep the red warning ring readable and
        // mark your own match with a slim blue inner frame.
        g.lineStyle(2, 0x9fe8ff, 0.85);
        g.strokeRoundedRect(p.x + 4, p.y + 4, p.w - 8, p.h - 8, 7);
      } else {
        g.lineStyle(8, 0x2f8fff, 0.28);
        g.strokeRoundedRect(p.x - 1, p.y - 1, p.w + 2, p.h + 2, 11);
        g.lineStyle(3, 0x9fe8ff, 1);
        g.strokeRoundedRect(p.x, p.y, p.w, p.h, 10);
      }
      // Bold neon blue arrow pointing at your strike spot.
      const cx = p.x + p.w / 2;
      const cy = p.y + p.h / 2;
      const bob = Math.sin(time * 0.009) * 2.5;
      const tipY = cy - 2 + bob;
      g.fillStyle(0x05101e, 0.85);
      g.fillRoundedRect(cx - 6, tipY - 42, 12, 28, 5);
      g.fillTriangle(cx - 17, tipY - 20, cx + 17, tipY - 20, cx, tipY + 5);
      g.fillStyle(0x4fc3ff, 1);
      g.fillRoundedRect(cx - 3.5, tipY - 39, 7, 24, 3);
      g.fillTriangle(cx - 12, tipY - 19, cx + 12, tipY - 19, cx, tipY + 2);
      const ringR = 11 + pulse * 2;
      const ringY = tipY + 16;
      g.lineStyle(5.5, 0x05101e, 0.85);
      g.strokeCircle(cx, ringY, ringR);
      g.lineStyle(2.5, 0x9fe8ff, 0.95);
      g.strokeCircle(cx, ringY, ringR);
      g.fillStyle(0x9fe8ff, 1);
      g.fillCircle(cx, ringY, 3.5);
    }
  }

  // --- overlays -------------------------------------------------------------

  buildOverlays() {
    this.pauseDim = this.add.rectangle(0, 0, 10, 10, 0x05020d, 0.72).setOrigin(0, 0).setDepth(70).setVisible(false);
    this.pauseTitle = this.add
      .text(0, 0, 'PAUSED', {
        fontFamily: TITLE_FONT,
        fontSize: '58px',
        fontStyle: '900',
        color: '#ffffff',
        stroke: '#100725',
        strokeThickness: 10
      })
      .setOrigin(0.5)
      .setDepth(71)
      .setVisible(false);
    this.pauseSub = this.add
      .text(0, 0, 'Catch your breath. Your rival waits.', {
        fontFamily: FONT,
        fontSize: '15px',
        fontStyle: '700',
        color: '#c9c3e8',
        align: 'center'
      })
      .setOrigin(0.5)
      .setDepth(71)
      .setVisible(false);

    const pauseResumeBtn = this.makeOverlayButton({
      label: 'Resume',
      iconName: 'play',
      bg: 0x39d4f0,
      fg: 0x04131f,
      onClick: () => this.requestPause(),
      depth: 72
    });
    this.pauseLobbyBtn = this.makeOverlayButton({
      label: 'Back to Lobby',
      iconName: 'users',
      bg: 0x8a5cff,
      fg: 0x150b33,
      onClick: () => this.backToLobby(),
      depth: 72
    });
    this.pauseLobbyBtn.hostOnly = true;
    const pauseQuitBtn = this.makeOverlayButton({
      label: 'Quit Duel',
      iconName: 'house',
      bg: 0x2b2148,
      fg: 0xffffff,
      onClick: () => this.leaveToMenu(),
      depth: 72
    });
    this.pauseButtons = [pauseResumeBtn, this.pauseLobbyBtn, pauseQuitBtn];

    this.endDim = this.add.rectangle(0, 0, 10, 10, 0x05020d, 0.8).setOrigin(0, 0).setDepth(60).setVisible(false);
    this.endTitle = this.add
      .text(0, 0, 'VICTORY', {
        fontFamily: TITLE_FONT,
        fontSize: '76px',
        fontStyle: '900',
        color: '#ffe08a',
        stroke: '#100725',
        strokeThickness: 12,
        align: 'center'
      })
      .setOrigin(0.5)
      .setDepth(61)
      .setVisible(false);
    this.endSub = this.add
      .text(0, 0, '', {
        fontFamily: FONT,
        fontSize: '18px',
        fontStyle: '800',
        color: '#f4f0ff',
        stroke: '#090514',
        strokeThickness: 5,
        align: 'center',
        wordWrap: { width: 340 }
      })
      .setOrigin(0.5)
      .setDepth(61)
      .setVisible(false);
    this.endRecord = this.add
      .text(0, 0, '', {
        fontFamily: FONT,
        fontSize: '13px',
        fontStyle: '700',
        color: '#bfe9ff',
        stroke: '#090514',
        strokeThickness: 4,
        align: 'center'
      })
      .setOrigin(0.5)
      .setDepth(61)
      .setVisible(false);

    this.endRematchBtn = this.makeOverlayButton({
      label: 'Rematch',
      iconName: 'rotate-ccw',
      bg: 0x39d4f0,
      fg: 0x04131f,
      onClick: () => this.requestRematch(),
      depth: 62
    });
    this.endLobbyBtn = this.makeOverlayButton({
      label: 'Back to Lobby',
      iconName: 'users',
      bg: 0x8a5cff,
      fg: 0x150b33,
      onClick: () => this.backToLobby(),
      depth: 62
    });
    this.endLobbyBtn.hostOnly = true;
    this.endMenuBtn = this.makeOverlayButton({
      label: 'Main Menu',
      iconName: 'house',
      bg: 0x2b2148,
      fg: 0xffffff,
      onClick: () => this.leaveToMenu(),
      depth: 62
    });
    this.endButtons = [this.endRematchBtn, this.endLobbyBtn, this.endMenuBtn];
  }

  makeOverlayButton({ label, iconName, bg, fg, onClick, depth }) {
    const width = 204;
    const height = 54;
    const container = this.add.container(0, 0).setDepth(depth).setVisible(false);
    const g = this.add.graphics();
    g.fillStyle(0x05030e, 0.7);
    g.fillRoundedRect(2, 4, width, height, 16);
    g.fillStyle(bg, 1);
    g.fillRoundedRect(0, 0, width, height, 16);
    g.lineStyle(2, 0xffffff, 0.26);
    g.strokeRoundedRect(0, 0, width, height, 16);
    const icon = this.add.image(28, height / 2, `icon-${iconName}`).setDisplaySize(20, 20).setTint(fg);
    const text = this.add
      .text(width / 2 + 10, height / 2, label, {
        fontFamily: FONT,
        fontSize: '16px',
        fontStyle: '900',
        color: cssColor(fg)
      })
      .setOrigin(0.5);
    container.add([g, icon, text]);
    container.setSize(width, height);
    container.setInteractive({ useHandCursor: true });

    const btn = {
      container,
      text,
      enabled: true,
      baseScale: 1,
      setLabel: (value) => {
        text.setText(value);
      },
      setEnabled: (on) => {
        btn.enabled = on;
        container.setAlpha(on ? 1 : 0.5);
        if (!container.input) container.setInteractive({ useHandCursor: true });
        container.input.enabled = on;
      },
      setVisible: (visible) => {
        container.setVisible(visible);
        if (!visible) btn.setEnabled(false);
      }
    };

    container.on('pointerdown', () => {
      if (btn.enabled) container.setScale(btn.baseScale * 0.96);
    });
    container.on('pointerout', () => container.setScale(btn.baseScale));
    container.on('pointerup', () => {
      container.setScale(btn.baseScale);
      if (btn.enabled) {
        unlockAudio();
        onClick();
      }
    });
    return btn;
  }

  /// Lays out whichever overlay buttons are visible: side by side when the
  /// screen is wide enough for the row, otherwise stacked in one column.
  placeOverlayRow(buttons, centerY, stackedY) {
    const L = this.layoutInfo;
    if (!L) return;
    const W = L.W;
    const list = buttons.filter((b) => b && b.container && b.container.visible);
    const n = list.length;
    if (!n) return;
    const btnW = 204;
    const btnH = 54;
    const gap = 14;
    const rowW = n * btnW + (n - 1) * gap;
    if (n > 1 && W >= rowW + 16) {
      const cy = centerY - btnH / 2;
      list.forEach((b, i) => {
        b.baseScale = 1;
        b.container.setScale(1);
        b.container.setPosition(W / 2 - rowW / 2 + i * (btnW + gap), cy);
      });
      return;
    }
    const gapY = 10;
    const scale = n >= 3 && L.H < 600 ? 0.86 : 1;
    const h = btnH * scale;
    const total = n * h + (n - 1) * gapY;
    let top = stackedY - h / 2;
    const limit = L.H - 12 - total;
    if (top > limit) top = limit;
    if (top < 6) top = 6;
    list.forEach((b, i) => {
      b.baseScale = scale;
      b.container.setScale(scale);
      b.container.setPosition(W / 2 - btnW / 2, top + i * (h + gapY));
    });
  }

  layoutOverlays() {
    const W = this.layoutInfo.W;
    const H = this.layoutInfo.H;

    this.pauseDim.setSize(W, H);
    this.pauseTitle.setFontSize(`${Math.round(Math.max(40, Math.min(66, W * 0.14)))}px`);
    this.pauseTitle.setPosition(W / 2, H / 2 - 72);
    this.pauseSub.setPosition(W / 2, H / 2 - 22);
    this.pauseSub.setFontSize(`${Math.round(Math.max(13, Math.min(16, W * 0.038)))}px`);
    this.placeOverlayRow(this.pauseButtons, H / 2 + 42, H / 2 + 20);

    this.endDim.setSize(W, H);
    const tutorialEnd = this.tutorial && this.tutorialComplete;
    const titleSize = Math.round(Math.max(tutorialEnd ? 36 : 42, Math.min(84, W * (tutorialEnd ? 0.12 : 0.16))));
    this.endTitle.setFontSize(`${titleSize}px`);
    this.endTitle.setWordWrapWidth(Math.max(120, Math.min(W - 32, 560)));
    this.endTitle.setPosition(W / 2, H * 0.5 - Math.min(92, H * 0.14));
    this.endSub.setPosition(W / 2, H * 0.5 - 12);
    this.endSub.setFontSize(`${Math.round(Math.max(15, Math.min(19, W * 0.043)))}px`);
    this.endSub.setWordWrapWidth(Math.min(W - 40, 420));
    this.endRecord.setPosition(W / 2, H * 0.5 + 24);
    this.endRecord.setFontSize(`${Math.round(Math.max(12, Math.min(14, W * 0.032)))}px`);
    const endButtonsY = H * 0.5 + Math.min(96, H * 0.15);
    this.placeOverlayRow(this.endButtons, endButtonsY, endButtonsY - 4);
  }

  updatePauseOverlay() {
    const show =
      this.paused &&
      !this.matchOverShown &&
      !this.opponentLeft &&
      (this.phase === 'countdown' || this.phase === 'fight');
    this.pauseDim.setVisible(show);
    this.pauseTitle.setVisible(show);
    this.pauseSub.setVisible(show);
    for (const btn of this.pauseButtons) {
      const allowed = !btn.hostOnly || (this.online && this.isHost);
      if (show && allowed) {
        btn.setVisible(true);
        btn.setEnabled(true);
      } else {
        btn.setVisible(false);
      }
    }
    if (show && this.layoutInfo) {
      const H = this.layoutInfo.H;
      this.placeOverlayRow(this.pauseButtons, H / 2 + 42, H / 2 + 20);
    }
    if (show && this.endDim.visible) this.hideEndOverlay();
  }

  hideEndOverlay() {
    this.endDim.setVisible(false);
    this.endTitle.setVisible(false);
    this.endSub.setVisible(false);
    this.endRecord.setVisible(false);
    for (const btn of this.endButtons) btn.setVisible(false);
  }

  refreshEndButtons() {
    if (!this.matchOverShown) return;
    // Only the host of an online room can take everyone back to the lobby.
    const showLobby = this.online && this.isHost;
    this.endLobbyBtn.setVisible(showLobby);
    if (showLobby) this.endLobbyBtn.setEnabled(true);
    if (this.tutorial && this.tutorialComplete) {
      this.endRematchBtn.setVisible(true);
      this.endRematchBtn.setLabel('Duel Computer');
      this.endRematchBtn.setEnabled(true);
      this.endMenuBtn.setVisible(true);
      this.endMenuBtn.setLabel('Main Menu');
      this.endMenuBtn.setEnabled(true);
    } else if (this.disconnected) {
      this.endRematchBtn.setVisible(false);
      this.endMenuBtn.setVisible(true);
      this.endMenuBtn.setLabel('Main Menu');
      this.endMenuBtn.setEnabled(true);
    } else {
      this.endRematchBtn.setVisible(true);
      this.endMenuBtn.setVisible(true);
      if (this.isClient) {
        if (this.rematchWaiting) {
          this.endRematchBtn.setLabel('Waiting…');
          this.endRematchBtn.setEnabled(false);
        } else {
          this.endRematchBtn.setLabel('Rematch');
          this.endRematchBtn.setEnabled(true);
        }
      } else {
        this.endRematchBtn.setLabel('Rematch');
        this.endRematchBtn.setEnabled(true);
      }
      this.endMenuBtn.setLabel('Main Menu');
      this.endMenuBtn.setEnabled(true);
    }
    const L = this.layoutInfo;
    if (L) {
      const y = L.H * 0.5 + Math.min(96, L.H * 0.15);
      this.placeOverlayRow(this.endButtons, y, y - 4);
    }
  }

  showEndOverlay(won) {
    if (this.matchOverShown) return;
    this.matchOverShown = true;
    this.pauseDim.setVisible(false);
    this.pauseTitle.setVisible(false);
    this.pauseSub.setVisible(false);
    for (const btn of this.pauseButtons) btn.setVisible(false);

    const myTeam = this.players[this.local].team;
    const oi = this.nearestEnemyIndex(this.local);
    const opponentName = oi >= 0 ? this.players[oi].username : 'Rival';
    this.endTitle.setText(won ? 'VICTORY' : 'DEFEATED').setColor(won ? '#ffe08a' : '#ff8fa3');
    if (this.n > 2) {
      const winName = TEAM_NAMES[this.winner === 1 ? 1 : 0];
      this.endSub.setText(won ? `Your ${TEAM_NAMES[myTeam]} team wins the battle!` : `${winName} team wins the battle.`);
    } else {
      let unlockNote = '';
      if (won && this.omegaUnlockedNow) unlockNote = ' Omega unlocked in the main menu!';
      else if (won && this.blitzUnlockedNow) unlockNote = ' Blitz unlocked in the main menu!';
      this.endSub.setText(won ? `You defeated ${opponentName}!${unlockNote}` : `${opponentName} wins the duel.`);
    }
    const prof = getCurrentProfile();
    this.endRecord.setText(
      prof.signedIn
        ? `${prof.username}: ${prof.stats.wins}W · ${prof.stats.losses}L saved`
        : `Guest record: ${prof.stats.wins}W · ${prof.stats.losses}L`
    );
    this.endDim.setVisible(true);
    this.endTitle.setVisible(true);
    this.endSub.setVisible(true);
    this.endRecord.setVisible(true);
    this.layoutOverlays();
    this.refreshEndButtons();
    haptic(won ? 'parry' : 'guard');
  }

  showDisconnectOverlay() {
    this.paused = false;
    this.updatePauseOverlay();
    this.matchOverShown = true;
    this.disconnected = true;
    this.winner = null;
    this.endTitle.setText('OPPONENT LEFT').setColor('#ff8fa3');
    this.endSub.setText('The duel was interrupted. Return to the menu for another challenger.');
    this.endRecord.setText('');
    this.endDim.setVisible(true);
    this.endTitle.setVisible(true);
    this.endSub.setVisible(true);
    this.endRecord.setVisible(true);
    this.layoutOverlays();
    this.refreshEndButtons();
  }

  // --- match flow -----------------------------------------------------------

  startMatchFlow() {
    if (this.mode === 'ai' || this.isHost) {
      this.sim.paused = false;
      this.sim.startCountdown(COUNTDOWN_MS);
      this.phase = 'countdown';
      this.countdownLeft = COUNTDOWN_MS;
      this.phaseChangedAt = this.time.now;
      this.updateWaitingText();
      this.syncStateFromSim();
      if (this.isHost) {
        this.wireTimer = this.time.addEvent({
          delay: WIRE_INTERVAL,
          loop: true,
          callback: () => this.hostTickSend()
        });
        this.hostTickSend();
      }
      return;
    }

    this.phase = 'waiting';
    this.updateWaitingText();
  }

  updateWaitingText() {
    if (this.phase !== 'waiting') {
      this.waitingText.setVisible(false);
      return;
    }
    if (this.mode === 'ai') {
      this.waitingText.setVisible(false);
      return;
    }
    this.waitingText.setText('Entering the arena…');
    this.waitingText.setVisible(true);
  }

  hostTickSend() {
    if (!this.isHost || this.sim.phase === 'idle' || this.opponentLeft || this.leaving) return;
    const msg = {
      t: 's',
      ...this.sim.snapshotExtra(),
      p: this.sim.fighters.map((f) => this.sim.packFighter(f)),
      ev: this.wireEvents.splice(0)
    };
    broadcast(msg);
  }

  connFighterIndex(fromId) {
    const map = session.playerConns;
    if (!map || !fromId) return -1;
    const idx = map[fromId];
    return Number.isInteger(idx) ? idx : -1;
  }

  onNetMessage(message, fromId) {
    if (!message || typeof message !== 'object' || this.leaving) return;

    if (this.isHost) {
      const idx = this.connFighterIndex(fromId);
      if (idx < 1 || idx >= this.n) return;
      if (message.t === 'in') {
        if (this.opponentLeft || this.sim.phase === 'over' || this.sim.phase === 'idle') return;
        if (this.gridMode) this.sim.gridSetInput(idx, message.f, message.s, Number.isFinite(message.q) ? message.q : 0);
        else this.sim.setInput(idx, message.f, message.s, message.tx, message.ty, message.tz);
        return;
      }
      if (message.t === 'act') {
        if (this.sim.phase !== 'fight' || this.sim.paused || this.opponentLeft) return;
        if (message.a === 'd') this.sim.tryDash(idx);
        else if (message.a === 'j') this.sim.tryJump(idx);
        else if (message.a === 'k' && this.gridMode) this.sim.gridStrike(idx);
        return;
      }
      if (message.t === 'pause') {
        if (this.sim.phase === 'countdown' || this.sim.phase === 'fight') {
          this.togglePauseLocal();
        }
        return;
      }
      if (message.t === 'rematch') {
        if (this.matchOverShown && !this.disconnected && !this.opponentLeft) {
          this.endSub.setText('A rival wants a rematch!');
        }
        return;
      }
      return;
    }

    if (this.isClient) {
      if (message.t === 's') {
        this.applySnapshot(message);
        return;
      }
      if (message.t === 'lobby') {
        this.returnToLobby();
        return;
      }
      if (message.t === 'restart') {
        this.resetMatch();
        this.phase = 'countdown';
        this.countdownLeft = COUNTDOWN_MS;
        this.phaseChangedAt = this.time.now;
        this.paused = false;
        this.updateWaitingText();
        this.updatePauseOverlay();
      }
    }
  }

  onConnClosed(info) {
    if (this.leaving || !this.isHost || !info || !info.id) return;
    const idx = this.connFighterIndex(info.id);
    if (idx < 1 || idx >= this.n) return;
    if (this.sim.phase === 'fight' || this.sim.phase === 'countdown') {
      this.sim.eliminate(idx);
      if (this.sim.phase === 'over') this.maybeMatchOver(this.sim.winner);
    }
  }

  applySnapshot(msg) {
    if (!Array.isArray(msg.p) || msg.p.length < 2) return;
    const first = !this.gotSnapshot;
    if (first) {
      this.gotSnapshot = true;
      if (this.readyTimer) {
        this.readyTimer.remove();
        this.readyTimer = null;
      }
      for (const v of this.fighters) v.snapNext = true;
    }

    const prevPhase = this.phase;
    const prevPaused = this.paused;

    for (let i = 0; i < this.n; i++) {
      const a = msg.p[i];
      const st = this.state[i];
      if (!Array.isArray(a) || a.length < 21) continue;
      st.x = a[0];
      st.z = a[1];
      st.y = a[2];
      st.vy = a[3];
      st.hp = a[4];
      st.fury = a[5];
      st.wind = a[6];
      st.windFury = !!a[7];
      st.windAim = !!a[8];
      st.stun = a[9];
      st.cd = a[10];
      st.dead = !!a[11];
      st.sliding = a[12];
      st.slideCd = a[13];
      st.dashTime = a[14];
      st.dashCd = a[15];
      st.invuln = a[16];
      st.vx = a[17];
      st.vz = a[18];
      st.aim = !!a[19];
      st.aimQ = a[20] | 0;
      st.parry = typeof a[21] === 'number' ? a[21] : 0;
      st.parryCd = typeof a[22] === 'number' ? a[22] : 0;
      st.riposte = typeof a[23] === 'number' ? a[23] : 0;
      st.guarding = !!a[24] && !st.dead && st.stun <= 0 && st.wind <= 0;
      if (a.length >= 31 && typeof a[25] === 'number') {
        st.blade = { hx: a[25], hy: a[26], hz: a[27], tx: a[28], ty: a[29], tz: a[30] };
      }
    }

    if (Array.isArray(msg.ev)) {
      for (const e of msg.ev) {
        if (!e || typeof e !== 'object' || typeof e.id !== 'number') continue;
        if (this.seenEvents.has(e.id)) continue;
        this.seenEvents.add(e.id);
        if (this.seenEvents.size > 500) this.seenEvents.clear();
        this.pendingEvents.push(e);
      }
    }

    this.phase = msg.ph || 'fight';
    this.countdownLeft = typeof msg.cd === 'number' ? msg.cd : 0;
    this.winner = typeof msg.w === 'number' && msg.w >= 0 ? msg.w : null;
    this.paused = !!msg.ps;

    if (this.phase !== prevPhase) {
      this.phaseChangedAt = this.time.now;
      this.updateWaitingText();
    }
    if (this.paused !== prevPaused) this.updatePauseOverlay();
    if (this.phase === 'fight') this.updatePauseOverlay();
    if (this.phase === 'over') this.maybeMatchOver(this.winner);
  }

  onOpponentLost() {
    if (this.leaving) return;
    this.opponentLeft = true;
    if (this.readyTimer) {
      this.readyTimer.remove();
      this.readyTimer = null;
    }
    if (this.isHost) this.sim.paused = true;
    this.paused = false;
    if (this.matchOverShown) {
      this.disconnected = true;
      this.rematchWaiting = false;
      this.endTitle.setText('OPPONENT LEFT').setColor('#ff8fa3');
      this.endSub.setText('Your rival disconnected.');
      this.refreshEndButtons();
    } else {
      this.showDisconnectOverlay();
    }
  }

  processSimEvents() {
    if (!this.sim.events.length) return;
    const events = this.sim.events.splice(0, this.sim.events.length);
    for (const e of events) {
      this.handleEvent(e);
      if (this.isHost) {
        this.wireEvents.push({ id: this.nextEvId++, ...e });
      }
    }
  }

  processPendingEvents() {
    if (!this.pendingEvents.length) return;
    const events = this.pendingEvents.splice(0, this.pendingEvents.length);
    for (const e of events) this.handleEvent(e);
  }

  syncStateFromSim() {
    for (let i = 0; i < this.n; i++) {
      const f = this.sim.fighters[i];
      const s = this.state[i];
      if (!f || !s) continue;
      s.x = f.x;
      s.z = f.z;
      s.y = f.y;
      s.vx = f.vx;
      s.vz = f.vz;
      s.vy = f.vy;
      s.hp = f.hp;
      s.fury = f.fury;
      s.cd = f.cd;
      s.wind = f.wind;
      s.windFury = f.windFury;
      s.windAim = f.windAim;
      s.stun = f.stun;
      s.dead = f.dead;
      s.sliding = f.sliding;
      s.slideCd = f.slideCd;
      s.dashTime = f.dashTime;
      s.dashCd = f.dashCd;
      s.invuln = f.invuln;
      s.parry = f.parry;
      s.parryCd = f.parryCd;
      s.riposte = f.riposte;
      s.guarding = !!f.input.guard && !f.dead && f.stun <= 0 && f.wind <= 0 && f.guardLock <= 0;
      s.aim = f.input.aim;
      s.aimQ = f.wind > 0 ? f.windQ : f.input.aimQ;
      if (f.blade) {
        s.blade = { hx: f.blade.hx, hy: f.blade.hy, hz: f.blade.hz, tx: f.blade.tx, ty: f.blade.ty, tz: f.blade.tz };
      }
    }
    const prevPhase = this.phase;
    this.phase = this.sim.phase === 'idle' ? 'waiting' : this.sim.phase;
    if (this.sim.phase !== 'idle') this.countdownLeft = this.sim.countdown;
    this.winner = this.sim.winner;
    if (this.phase !== prevPhase) {
      this.phaseChangedAt = this.time.now;
      this.updateWaitingText();
      if (this.isHost) this.updatePauseOverlay();
    }
    if (this.isClient) return;
    if (this.paused !== this.sim.paused) {
      this.paused = this.sim.paused;
      this.updatePauseOverlay();
    }
  }

  // --- visual sync ----------------------------------------------------------

  applyStateToRigs(dt) {
    for (let i = 0; i < this.n; i++) {
      const v = this.fighters[i];
      const s = this.state[i];
      const tx = s.x;
      const tz = s.z;
      const ty = FLOOR_Y + s.y;
      if (this.isClient && !v.snapNext) {
        const k = 1 - Math.exp(-dt * 17);
        v.baseX += (tx - v.baseX) * k;
        v.baseZ += (tz - v.baseZ) * k;
        v.baseY += (ty - v.baseY) * k;
      } else {
        v.baseX = tx;
        v.baseZ = tz;
        v.baseY = ty;
        v.snapNext = false;
      }
      const targetCrouch = s.sliding > 0 ? 1 : 0;
      const ck = 1 - Math.exp(-dt * 20);
      v.rig.crouch += (targetCrouch - v.rig.crouch) * ck;

      // The rendered sword is the simulated sword: hilt and tip are placed
      // straight from the simulation, so the blades on screen are the blades
      // that actually parry, clash and cut.
      const bl = s.blade;
      if (bl) {
        const bdx = bl.tx - bl.hx;
        const bdy = bl.ty - bl.hy;
        const bdz = bl.tz - bl.hz;
        const blen = Math.hypot(bdx, bdy, bdz) || 1;
        const kp = 1 - Math.exp(-dt * 28);
        v.pose.hx += (bl.hx - v.pose.hx) * kp;
        v.pose.hy += (bl.hy - v.pose.hy) * kp;
        v.pose.hz += (bl.hz - v.pose.hz) * kp;
        v.pose.dx += (bdx / blen - v.pose.dx) * kp;
        v.pose.dy += (bdy / blen - v.pose.dy) * kp;
        v.pose.dz += (bdz / blen - v.pose.dz) * kp;
      }

      if (s.dead && !v.fallen) this.playKo(i);
    }

    // Face the nearest living enemy using the rendered positions.
    for (let i = 0; i < this.n; i++) {
      const v = this.fighters[i];
      const oi = this.nearestEnemyIndex(i);
      let dx = 1;
      let dz = 0;
      if (oi >= 0) {
        dx = this.fighters[oi].baseX - v.baseX;
        dz = this.fighters[oi].baseZ - v.baseZ;
      }
      const dist = Math.hypot(dx, dz);
      if (dist < 0.02) {
        dx = v.team === 0 ? 1 : -1;
        dz = 0;
      } else {
        dx /= dist;
        dz /= dist;
      }
      v.fx = dx;
      v.fz = dz;
    }
  }

  // --- dynamic camera -------------------------------------------------------

  updateCamera(dt) {
    const L = this.layoutInfo;
    const vi = this.viewIndex();
    const lv = this.fighters[vi];
    const foeIdx = this.nearestEnemyIndex(vi);
    const ov = this.fighters[foeIdx >= 0 ? foeIdx : vi];
    let dx = ov.baseX - lv.baseX;
    let dz = ov.baseZ - lv.baseZ;
    let dist = Math.hypot(dx, dz);
    if (dist < 0.05) {
      dx = lv.fx || (lv.team === 0 ? 1 : -1);
      dz = lv.fz || 0;
      dist = 0.05;
    } else {
      dx /= dist;
      dz /= dist;
    }
    // Right vector for a camera behind the local fighter looking at the rival.
    const rx = -dz;
    const rz = dx;
    const modeKey = this.camMode === 'first' ? 'first' : 'third';

    let pos;
    let look;
    let focalFactor;
    const fy = FLOOR_Y;
    // A slight breathing sway gives the view weight and life.
    const swayX = Math.sin(this.time.now * 0.0014) * 0.05;
    const swayY = Math.sin(this.time.now * 0.0021) * 0.035;

    if (modeKey === 'first') {
      // First person: the fighter's own eyes, their blade in frame.
      pos = {
        x: lv.baseX + dx * 0.18,
        y: lv.baseY + 1.9 + swayY * 0.5,
        z: lv.baseZ + dz * 0.18
      };
      look = { x: ov.baseX, y: ov.baseY + 1.16, z: ov.baseZ };
      focalFactor = clamp(0.82 + (dist - 2.6) * 0.04, 0.82, 1.08);
    } else {
      // Intimate over-the-shoulder duel camera: close enough to read every
      // guard, windup and blade arc while keeping the rival in frame. In
      // third person the left and right arrow keys swing it around the
      // fighter.
      const orbit = this.camOrbit || 0;
      const co = Math.cos(orbit);
      const so = Math.sin(orbit);
      const odx = dx * co - dz * so;
      const odz = dx * so + dz * co;
      const orx = -odz;
      const orz = odx;
      const camDist = 3.3;
      const side = 1.05;
      pos = {
        x: lv.baseX - odx * camDist + orx * (side + swayX),
        y: Math.max(fy + 2.2, lv.baseY + 2.8 + swayY),
        z: lv.baseZ - odz * camDist + orz * (side + swayX)
      };
      look = {
        x: ov.baseX + orx * 0.28,
        y: ov.baseY + 1.26,
        z: ov.baseZ + orz * 0.28
      };
      focalFactor = clamp(1.0 + (dist - 3.4) * 0.024, 1.0, 1.18);
    }

    // Keep the chase camera above the deck and inside the skyline.
    if (modeKey !== 'first') {
      const pr = Math.hypot(pos.x, pos.z);
      const maxR = 15.5;
      if (pr > maxR) {
        pos.x = (pos.x / pr) * maxR;
        pos.z = (pos.z / pr) * maxR;
      }
    }

    if (!this.camPos || !this.camLook || this.lastCamKey !== modeKey) {
      this.camPos = { ...pos };
      this.camLook = { ...look };
      this.lastCamKey = modeKey;
    } else {
      const k = 1 - Math.exp(-dt * (modeKey === 'first' ? 24 : 13));
      this.camPos.x += (pos.x - this.camPos.x) * k;
      this.camPos.y += (pos.y - this.camPos.y) * k;
      this.camPos.z += (pos.z - this.camPos.z) * k;
      const kl = 1 - Math.exp(-dt * (modeKey === 'first' ? 24 : 15));
      this.camLook.x += (look.x - this.camLook.x) * kl;
      this.camLook.y += (look.y - this.camLook.y) * kl;
      this.camLook.z += (look.z - this.camLook.z) * kl;
    }

    const focal = Math.max(L.arenaH * focalFactor, L.H * (modeKey === 'first' ? 0.48 : 0.58));
    const cy = L.arenaTop + L.arenaH * 0.53;
    this.cam = cameraLookAt(this.camPos, this.camLook, {
      W: L.W,
      H: L.H,
      cx: L.W / 2,
      cy,
      focal,
      near: 0.09,
      fog: true,
      fogNear: 18,
      fogAmount: this.ultraGraphics ? 0.2 : this.highGraphics ? 0.3 : 0.44
    });
    this.effectiveMode = modeKey;
  }

  // --- 3D frame -------------------------------------------------------------

  render3D(time) {
    if (!this.cam) return;
    const g = this.worldG;
    g.clear();
    this.updateSceneLights();
    this.cam.lights = this.lights;
    const cam = this.cam;
    cam.quality = this.ultraGraphics ? 2 : this.highGraphics ? 1 : 0;
    cam.ultra = this.ultraGraphics;
    cam.time = time / 1000;
    const arenaKey =
      Math.round(cam.pos.x * 40) +
      ',' +
      Math.round(cam.pos.y * 40) +
      ',' +
      Math.round(cam.pos.z * 40) +
      ',' +
      Math.round(cam.fwd.x * 160) +
      ',' +
      Math.round(cam.fwd.y * 160) +
      ',' +
      Math.round(cam.fwd.z * 160) +
      ',' +
      Math.round(cam.cx) +
      ',' +
      Math.round(cam.cy) +
      ',' +
      Math.round(cam.focal) +
      ',' +
      cam.W +
      'x' +
      cam.H;
    const fp = this.effectiveMode === 'first';
    for (let i = 0; i < this.n; i++) {
      this.fighters[i].fpMode = fp && i === this.local && !this.fighters[i].fallen;
    }
    let gpuDrawn = false;
    if (this.gpu && !this.gpuFailed) {
      try {
        this.gpu.setLights(this.lights);
        this.buildFp3D(cam, time);
        this.gpu.render(cam, this.fighters, time / 1000, this.fp3DPolys);
        gpuDrawn = true;
      } catch (err) {
        // Fall back to the software renderer for the rest of this duel.
        this.gpuFailed = true;
        try {
          this.gpu.hide();
        } catch (e) {
          // nothing to do
        }
        if (this.bg) this.bg.setVisible(true);
      }
    }
    if (!gpuDrawn) {
      if (this.highGraphics) {
        // High graphics lights the arena with the blade and neon lights too.
        this.arenaProj = projectArena(this.arenaPolys, cam, true);
      } else if (!this.arenaProj || arenaKey !== this.arenaKey) {
        this.arenaKey = arenaKey;
        this.arenaProj = projectArena(this.arenaPolys, cam);
      }
      renderWorld(g, cam, this.arenaProj, this.fighters, time / 1000);
    }
    this.drawWounds(g);
    this.drawGroundFx(time);
    this.drawFirstPersonSword(time);
  }

  /// Feeds this frame's point lights: every glowing blade washes the armour
  /// around it in its own colour, and the neon deck lifts the fighters from
  /// below. Only a handful of lights, so shading stays cheap.
  updateSceneLights() {
    const lights = this.lights;
    for (let i = 0; i < lights.length; i++) lights[i].r = 0;
    let slot = 0;
    const put = (x, y, z, color, r, intensity) => {
      if (slot >= lights.length) return;
      const L = lights[slot++];
      L.x = x;
      L.y = y;
      L.z = z;
      L.r = r;
      L.i = intensity;
      L.c[0] = ((color >> 16) & 255) / 255;
      L.c[1] = ((color >> 8) & 255) / 255;
      L.c[2] = (color & 255) / 255;
    };
    const high = this.highGraphics;
    const ultra = this.ultraGraphics;
    const fighterCap = high ? 4 : 2;
    for (let i = 0; i < this.n && slot < fighterCap; i++) {
      const v = this.fighters[i];
      if (!v || v.fallen) continue;
      const baseGlow = v.palette && v.palette.glow ? v.palette.glow.base : 0x4ff2ff;
      const color = v.furyBlade ? 0xffd166 : baseGlow;
      let lx = v.baseX;
      let ly = v.baseY + 1.9;
      let lz = v.baseZ;
      const pose = v.pose;
      if (pose) {
        const p = localToWorld(v, pose.hx + pose.dx * 0.85, pose.hy + pose.dy * 0.85, pose.hz + pose.dz * 0.85);
        lx = p.x;
        ly = p.y;
        lz = p.z;
      }
      put(lx, ly, lz, color, ultra ? 2.9 : high ? 2.4 : 1.9, ultra ? 1.2 : high ? 1.0 : 0.8);
    }
    // The glowing deck rings wash the fighters from below.
    put(0, FLOOR_Y + 0.3, 0, 0x4ff2ff, ultra ? 6.6 : high ? 5.8 : 4.6, ultra ? 0.48 : high ? 0.42 : 0.3);
    if (high && this.staticLights) {
      // High and Ultra: arena neon signs and pylons throw their colour too.
      for (let i = 0; i < this.staticLights.length; i++) {
        const s = this.staticLights[i];
        put(s.x, s.y, s.z, s.color, ultra ? 3.9 : 3.4, ultra ? 0.75 : 0.6);
      }
    }
  }

  drawFirstPersonSword(time) {
    const g = this.fpG;
    if (!g) return;
    g.clear();
    if (this.effectiveMode !== 'first' || !this.cam) return;
    // High and Ultra draw the sword as a 3D view model in the scene instead.
    if (this.gpu && !this.gpuFailed && this.graphicsMode !== 'standard') return;
    const v = this.fighters[this.local];
    if (!v || v.fallen) return;
    const L = this.layoutInfo;
    const cam = this.cam;
    const cx = cam.cx;
    const cy = cam.cy;
    const W = this.W;
    const P = v.palette;
    const baseLen = Math.max(130, Math.min(W * 0.56, L.arenaH * 0.74));
    let bladeLen = baseLen;
    const bob = Math.sin(time * 0.0021 + 0.6) * baseLen * 0.022;
    const wind = clamp(v.fpWind || 0, 0, 1);
    const swing = clamp(v.fpSwing || 0, 0, 1);

    // The first-person sword is anchored at the centre of the view: the blade
    // points out from the centre and its tip rests right under the cursor, so
    // the sword matches the mouse wherever it moves. In the grid duel it
    // follows the aimed lane instead.
    let hxp;
    let hyp;
    let fdx;
    let fdy;
    if (this.gridMode) {
      const aim = FP_AIM[this.aimQuad & 3] || FP_AIM[3];
      hxp = cx + W * aim.hx;
      hyp = cy + L.arenaH * aim.hy + bob;
      fdx = aim.dx;
      fdy = aim.dy;
    } else {
      hxp = cx;
      hyp = cy + bob * 0.5;
      const mx = this.swordCursor.x - hxp;
      const my = this.swordCursor.y - hyp;
      const reach = Math.hypot(mx, my);
      if (reach < 18) {
        // No direction to read at the exact centre: hold the last one.
        fdx = this.fpAimDir ? this.fpAimDir.x : -0.16;
        fdy = this.fpAimDir ? this.fpAimDir.y : -0.99;
      } else {
        fdx = mx / reach;
        fdy = my / reach;
        this.fpAimDir = { x: fdx, y: fdy };
      }
      // Stretch the blade from the centre of the screen out to the pointer,
      // within limits so it still reads as a sword up close.
      bladeLen = clamp(reach / 1.1, baseLen * 0.45, baseLen * 1.55);
    }
    const restH = { x: hxp, y: hyp };
    const restD = { x: fdx, y: fdy };
    const windH = { x: cx + W * 0.27, y: cy + L.arenaH * 0.04 + bob };
    const windD = { x: 0.26, y: -0.97 };
    const slashH0 = { x: cx + W * 0.27, y: cy + L.arenaH * 0.03 };
    const slashD0 = { x: 0.3, y: -0.95 };
    const slashH1 = { x: cx - W * 0.25, y: cy + L.arenaH * 0.22 };
    const slashD1 = { x: -0.88, y: 0.47 };

    let h;
    let dx;
    let dy;
    if (swing > 0.001) {
      const e = swing;
      h = { x: slashH0.x + (slashH1.x - slashH0.x) * e, y: slashH0.y + (slashH1.y - slashH0.y) * e };
      dx = slashD0.x + (slashD1.x - slashD0.x) * e;
      dy = slashD0.y + (slashD1.y - slashD0.y) * e;
    } else {
      h = { x: restH.x + (windH.x - restH.x) * wind, y: restH.y + (windH.y - restH.y) * wind };
      dx = restD.x + (windD.x - restD.x) * wind;
      dy = restD.y + (windD.y - restD.y) * wind;
    }
    const dl = Math.hypot(dx, dy) || 1;
    dx /= dl;
    dy /= dl;
    const px = -dy;
    const py = dx;
    const along = (base, dist, off = 0) => ({
      x: base.x + dx * dist + px * off,
      y: base.y + dy * dist + py * off
    });

    // Gauntlet.
    g.fillStyle(0x07050d, 0.92);
    g.fillCircle(h.x, h.y, bladeLen * 0.095);
    g.fillStyle(P.trim.base, 1);
    g.fillCircle(h.x, h.y, bladeLen * 0.076);
    g.fillStyle(P.trim.light, 0.85);
    g.fillCircle(h.x - bladeLen * 0.02, h.y - bladeLen * 0.022, bladeLen * 0.034);

    // Grip and pommel.
    const gripA = along(h, -bladeLen * 0.08);
    const gripB = along(h, bladeLen * 0.16);
    g.lineStyle(bladeLen * 0.056, 0x07050d, 1);
    g.lineBetween(gripA.x, gripA.y, gripB.x, gripB.y);
    g.lineStyle(bladeLen * 0.034, 0x2a1c2c, 1);
    g.lineBetween(gripA.x, gripA.y, gripB.x, gripB.y);
    const pommel = along(h, -bladeLen * 0.105);
    g.fillStyle(P.trim.light, 1);
    g.fillCircle(pommel.x, pommel.y, bladeLen * 0.034);

    // Crossguard.
    const guard = along(h, bladeLen * 0.17);
    const guardHalf = bladeLen * 0.12;
    g.lineStyle(bladeLen * 0.06, 0x07050d, 1);
    g.lineBetween(guard.x + px * guardHalf, guard.y + py * guardHalf, guard.x - px * guardHalf, guard.y - py * guardHalf);
    g.lineStyle(bladeLen * 0.036, P.trim.base, 1);
    g.lineBetween(guard.x + px * guardHalf, guard.y + py * guardHalf, guard.x - px * guardHalf, guard.y - py * guardHalf);

    // Tapered blade.
    const baseStart = along(h, bladeLen * 0.19);
    const baseEnd = along(h, bladeLen * 0.9);
    const tipMid = along(h, bladeLen * 0.98);
    const tip = along(h, bladeLen * 1.1);
    const wBase = bladeLen * 0.058;
    const wMid = bladeLen * 0.047;
    const wTip = bladeLen * 0.022;
    const pts = [
      along(baseStart, 0, wBase),
      along(baseEnd, 0, wMid),
      along(tipMid, 0, wTip),
      tip,
      along(tipMid, 0, -wTip),
      along(baseEnd, 0, -wMid),
      along(baseStart, 0, -wBase)
    ];
    g.fillStyle(0x07050d, 0.95);
    g.fillPoints(pts, true, true);
    const inner = [
      along(baseStart, bladeLen * 0.015, wBase * 0.8),
      along(baseEnd, -bladeLen * 0.012, wMid * 0.8),
      along(tipMid, -bladeLen * 0.012, wTip * 0.7),
      along(tip, -bladeLen * 0.032, 0),
      along(tipMid, -bladeLen * 0.012, -wTip * 0.7),
      along(baseEnd, -bladeLen * 0.012, -wMid * 0.8),
      along(baseStart, bladeLen * 0.015, -wBase * 0.8)
    ];
    g.fillStyle(P.blade.base, 1);
    g.fillPoints(inner, true, true);

    // Lower facet shading.
    const lower = [
      along(baseStart, bladeLen * 0.02, 0),
      along(baseEnd, 0, 0),
      along(tipMid, 0, 0),
      along(tip, -bladeLen * 0.02, 0),
      inner[4],
      inner[5],
      inner[6]
    ];
    g.fillStyle(P.blade.dark, 0.55);
    g.fillPoints(lower, true, true);

    // Bright edge and glowing fuller.
    g.lineStyle(bladeLen * 0.014, P.blade.light, 0.95);
    g.lineBetween(inner[0].x, inner[0].y, inner[1].x, inner[1].y);
    g.lineBetween(inner[1].x, inner[1].y, inner[2].x, inner[2].y);
    g.lineBetween(inner[2].x, inner[2].y, inner[3].x, inner[3].y);
    const f0 = along(h, bladeLen * 0.27);
    const f1 = along(h, bladeLen * 0.94);
    g.lineStyle(bladeLen * 0.016, P.glow.light, 0.35);
    g.lineBetween(f0.x, f0.y, f1.x, f1.y);
    g.lineStyle(bladeLen * 0.008, v.furyBlade ? 0xffd166 : P.glow.base, 0.95);
    g.lineBetween(f0.x, f0.y, f1.x, f1.y);
  }

  // --- first-person sword as a real 3D view model (High/Ultra) ---------------
  /// The same screen-space layout as the drawn sword, as a list of flat shapes.
  fpSwordShapes(v, time) {
    const L = this.layoutInfo;
    const cam = this.cam;
    const cx = cam.cx;
    const cy = cam.cy;
    const W = this.W;
    const P = v.palette;
    const baseLen = Math.max(130, Math.min(W * 0.56, L.arenaH * 0.74));
    const bob = Math.sin(time * 0.0021 + 0.6) * baseLen * 0.022;
    const wind = clamp(v.fpWind || 0, 0, 1);
    const swing = clamp(v.fpSwing || 0, 0, 1);
    let hxp;
    let hyp;
    let fdx;
    let fdy;
    let bladeLen = baseLen;
    if (this.gridMode) {
      const aim = FP_AIM[this.aimQuad & 3] || FP_AIM[3];
      hxp = cx + W * aim.hx;
      hyp = cy + L.arenaH * aim.hy + bob;
      fdx = aim.dx;
      fdy = aim.dy;
    } else {
      hxp = cx;
      hyp = cy + bob * 0.5;
      const mx = this.swordCursor.x - hxp;
      const my = this.swordCursor.y - hyp;
      const reach = Math.hypot(mx, my);
      if (reach < 18) {
        fdx = this.fpAimDir ? this.fpAimDir.x : -0.16;
        fdy = this.fpAimDir ? this.fpAimDir.y : -0.99;
      } else {
        fdx = mx / reach;
        fdy = my / reach;
      }
      bladeLen = clamp(reach / 1.1, baseLen * 0.45, baseLen * 1.55);
    }
    const restH = { x: hxp, y: hyp };
    const restD = { x: fdx, y: fdy };
    const windH = { x: cx + W * 0.27, y: cy + L.arenaH * 0.04 + bob };
    const windD = { x: 0.26, y: -0.97 };
    const slashH0 = { x: cx + W * 0.27, y: cy + L.arenaH * 0.03 };
    const slashD0 = { x: 0.3, y: -0.95 };
    const slashH1 = { x: cx - W * 0.25, y: cy + L.arenaH * 0.22 };
    const slashD1 = { x: -0.88, y: 0.47 };
    let h;
    let dx;
    let dy;
    if (swing > 0.001) {
      const e = swing;
      h = { x: slashH0.x + (slashH1.x - slashH0.x) * e, y: slashH0.y + (slashH1.y - slashH0.y) * e };
      dx = slashD0.x + (slashD1.x - slashD0.x) * e;
      dy = slashD0.y + (slashD1.y - slashD0.y) * e;
    } else {
      h = { x: restH.x + (windH.x - restH.x) * wind, y: restH.y + (windH.y - restH.y) * wind };
      dx = restD.x + (windD.x - restD.x) * wind;
      dy = restD.y + (windD.y - restD.y) * wind;
    }
    const dl = Math.hypot(dx, dy) || 1;
    dx /= dl;
    dy /= dl;
    const px = -dy;
    const py = dx;
    const along = (base, dist, off = 0) => ({
      x: base.x + dx * dist + px * off,
      y: base.y + dy * dist + py * off
    });
    const shapes = [];
    const circ = (x, y, r, color) => {
      const pts = [];
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * Math.PI * 2;
        pts.push({ x: x + Math.cos(a) * r, y: y + Math.sin(a) * r });
      }
      shapes.push({ pts, color });
    };
    const quad = (ax, ay, bx, by, w, color) => {
      const nx = -(by - ay);
      const ny = bx - ax;
      const nl = Math.hypot(nx, ny) || 1;
      const ox = (nx / nl) * w * 0.5;
      const oy = (ny / nl) * w * 0.5;
      shapes.push({
        pts: [
          { x: ax + ox, y: ay + oy },
          { x: bx + ox, y: by + oy },
          { x: bx - ox, y: by - oy },
          { x: ax - ox, y: ay - oy }
        ],
        color
      });
    };
    // Gauntlet.
    circ(h.x, h.y, bladeLen * 0.095, 0x07050d);
    circ(h.x, h.y, bladeLen * 0.076, P.trim.base);
    circ(h.x - bladeLen * 0.02, h.y - bladeLen * 0.022, bladeLen * 0.034, P.trim.light);
    // Grip and pommel.
    const gripA = along(h, -bladeLen * 0.08);
    const gripB = along(h, bladeLen * 0.16);
    quad(gripA.x, gripA.y, gripB.x, gripB.y, bladeLen * 0.056, 0x07050d);
    quad(gripA.x, gripA.y, gripB.x, gripB.y, bladeLen * 0.034, 0x2a1c2c);
    const pommel = along(h, -bladeLen * 0.105);
    circ(pommel.x, pommel.y, bladeLen * 0.034, P.trim.light);
    // Crossguard.
    const guard = along(h, bladeLen * 0.17);
    const guardHalf = bladeLen * 0.12;
    quad(guard.x + px * guardHalf, guard.y + py * guardHalf, guard.x - px * guardHalf, guard.y - py * guardHalf, bladeLen * 0.06, 0x07050d);
    quad(guard.x + px * guardHalf, guard.y + py * guardHalf, guard.x - px * guardHalf, guard.y - py * guardHalf, bladeLen * 0.036, P.trim.base);
    // Blade.
    const baseStart = along(h, bladeLen * 0.19);
    const baseEnd = along(h, bladeLen * 0.9);
    const tipMid = along(h, bladeLen * 0.98);
    const tip = along(h, bladeLen * 1.1);
    const wBase = bladeLen * 0.058;
    const wMid = bladeLen * 0.047;
    const wTip = bladeLen * 0.022;
    const pts = [
      along(baseStart, 0, wBase),
      along(baseEnd, 0, wMid),
      along(tipMid, 0, wTip),
      tip,
      along(tipMid, 0, -wTip),
      along(baseEnd, 0, -wMid),
      along(baseStart, 0, -wBase)
    ];
    shapes.push({ pts, color: 0x07050d });
    const inner = [
      along(baseStart, bladeLen * 0.015, wBase * 0.8),
      along(baseEnd, -bladeLen * 0.012, wMid * 0.8),
      along(tipMid, -bladeLen * 0.012, wTip * 0.7),
      along(tip, -bladeLen * 0.032, 0),
      along(tipMid, -bladeLen * 0.012, -wTip * 0.7),
      along(baseEnd, -bladeLen * 0.012, -wMid * 0.8),
      along(baseStart, bladeLen * 0.015, -wBase * 0.8)
    ];
    shapes.push({ pts: inner, color: P.blade.base });
    shapes.push({
      pts: [
        along(baseStart, bladeLen * 0.02, 0),
        along(baseEnd, 0, 0),
        along(tipMid, 0, 0),
        along(tip, -bladeLen * 0.02, 0),
        inner[4],
        inner[5],
        inner[6]
      ],
      color: P.blade.dark
    });
    // Bright edge and glowing fuller.
    quad(inner[0].x, inner[0].y, inner[1].x, inner[1].y, bladeLen * 0.014, P.blade.light);
    quad(inner[1].x, inner[1].y, inner[2].x, inner[2].y, bladeLen * 0.014, P.blade.light);
    quad(inner[2].x, inner[2].y, inner[3].x, inner[3].y, bladeLen * 0.014, P.blade.light);
    const f0 = along(h, bladeLen * 0.27);
    const f1 = along(h, bladeLen * 0.94);
    quad(f0.x, f0.y, f1.x, f1.y, bladeLen * 0.016, P.glow.light);
    quad(f0.x, f0.y, f1.x, f1.y, bladeLen * 0.008, v.furyBlade ? 0xffd166 : P.glow.base);
    shapes.hilt = h;
    return shapes;
  }

  /// Turns the same sword shapes into a real 3D sword floating just in front
  /// of the camera: front, back and rim faces, so it has thickness and depth.
  buildFp3D(cam, time) {
    this.fp3DPolys = null;
    if (this.graphicsMode === 'standard') return;
    if (this.effectiveMode !== 'first' || !cam) return;
    const v = this.fighters[this.local];
    if (!v || v.fallen) return;
    const shapes = this.fpSwordShapes(v, time);
    const out = [];
    const D = 1.15;
    const TH = 0.04;
    const wpt = (p, depth) => {
      const X = ((p.x - cam.cx) * depth) / cam.focal;
      const Y = ((cam.cy - p.y) * depth) / cam.focal;
      return {
        x: cam.pos.x + cam.right.x * X + cam.up.x * Y + cam.fwd.x * depth,
        y: cam.pos.y + cam.right.y * X + cam.up.y * Y + cam.fwd.y * depth,
        z: cam.pos.z + cam.right.z * X + cam.up.z * Y + cam.fwd.z * depth
      };
    };
    const toRgb = (c) => [(c >> 16) & 255, (c >> 8) & 255, c & 255];
    const push = (verts, rgb) => {
      const a = verts[0];
      const b = verts[1];
      const c2 = verts[2];
      const ax = b.x - a.x;
      const ay = b.y - a.y;
      const az = b.z - a.z;
      const bx = c2.x - a.x;
      const by = c2.y - a.y;
      const bz = c2.z - a.z;
      let nx = ay * bz - az * by;
      let ny = az * bx - ax * bz;
      let nz = ax * by - ay * bx;
      const nl = Math.hypot(nx, ny, nz) || 1;
      out.push({ v: verts, nx: nx / nl, ny: ny / nl, nz: nz / nl, rgb, emissive: false, spec: 0.5, alpha: 1 });
    };
    const hilt = shapes.hilt || { x: cam.cx, y: cam.cy };
    // The blade leans away from the camera as it rises from the hilt, so the
    // sword sits in real perspective instead of flat against the screen.
    const depthAt = (p) => D + (Math.hypot(p.x - hilt.x, p.y - hilt.y) / cam.focal) * 0.6;
    for (const s of shapes) {
      const pts = s.pts;
      if (!pts || pts.length < 3) continue;
      const rgb = toRgb(s.color);
      const front = pts.map((p) => wpt(p, depthAt(p)));
      const back = pts.map((p) => wpt(p, depthAt(p) + TH));
      push(front, rgb);
      push(back.slice().reverse(), [rgb[0] * 0.5, rgb[1] * 0.5, rgb[2] * 0.5]);
      for (let i = 0; i < pts.length; i++) {
        const j = (i + 1) % pts.length;
        push([front[i], front[j], back[j], back[i]], [rgb[0] * 0.72, rgb[1] * 0.72, rgb[2] * 0.72]);
      }
    }
    this.fp3DPolys = out;
  }

  drawGroundFx(time) {
    const g = this.groundG;
    const cam = this.cam;
    if (!g || !cam) return;
    g.clear();
    for (let i = 0; i < this.n; i++) {
      const v = this.fighters[i];
      const s = this.state[i];
      const p = projectPoint(cam, v.baseX, FLOOR_Y + 0.02, v.baseZ);
      if (!p) continue;
      const pxPerUnit = cam.focal / p.depth;
      const height = Math.max(0, v.baseY - FLOOR_Y);
      const shrink = 1 / (1 + height * 0.55);
      if (i === this.local && !(this.effectiveMode === 'first')) {
        g.fillStyle(v.glowColor, 0.12);
        g.fillEllipse(p.x, p.y, pxPerUnit * 2.1 * shrink, pxPerUnit * 0.66 * shrink);
        g.lineStyle(1.5, v.glowColor, 0.32);
        g.strokeEllipse(p.x, p.y, pxPerUnit * 1.6 * shrink, pxPerUnit * 0.48 * shrink);
      }
      if (this.ultraGraphics) {
        // Ultra: an even softer, wider shadow halo around the contact shadow.
        g.fillStyle(0x04020c, (v.fallen ? 0.08 : 0.11) * shrink);
        g.fillEllipse(
          p.x,
          p.y + pxPerUnit * 0.07,
          pxPerUnit * (v.fallen ? 2.4 : 2.2) * shrink,
          pxPerUnit * 0.72 * shrink
        );
      }
      if (this.highGraphics) {
        // High graphics: an extra soft penumbra around the contact shadow.
        g.fillStyle(0x04020c, (v.fallen ? 0.14 : 0.2) * shrink);
        g.fillEllipse(
          p.x,
          p.y + pxPerUnit * 0.05,
          pxPerUnit * (v.fallen ? 2.0 : 1.7) * shrink,
          pxPerUnit * 0.52 * shrink
        );
      }
      g.fillStyle(0x04020c, v.fallen ? 0.32 : 0.5 * shrink);
      g.fillEllipse(p.x, p.y + pxPerUnit * 0.03, pxPerUnit * (v.fallen ? 1.5 : 1.15) * shrink, pxPerUnit * 0.34 * shrink);
      // Team-coloured foot ring so Orange and White fighters read at a glance.
      if (this.n > 2 && !v.fallen) {
        g.lineStyle(2, TEAM_COLORS[this.players[i].team], 0.6 * shrink);
        g.strokeEllipse(p.x, p.y, pxPerUnit * 1.45 * shrink, pxPerUnit * 0.46 * shrink);
      }
      // Sliding dust trail.
      if (s.sliding > 0.12 && i !== this.local) {
        g.fillStyle(v.glowColor, 0.18);
        g.fillEllipse(p.x, p.y + pxPerUnit * 0.04, pxPerUnit * 1.5, pxPerUnit * 0.3);
      }
      // Fresh line: a gold ring marks a blade that just moved to a new line —
      // the window in which meeting a strike is a perfect parry.
      if (s.parry > 0) {
        const c = projectPoint(cam, v.baseX, v.baseY + 1.2, v.baseZ);
        if (c) {
          const unit = cam.focal / c.depth;
          const r = Math.max(8, unit * 0.5);
          g.lineStyle(Math.max(2, unit * 0.045), 0x9fe8ff, 0.62);
          g.strokeCircle(c.x, c.y, r);
          g.lineStyle(Math.max(1.5, unit * 0.028), 0xffd166, 0.72);
          g.beginPath();
          g.arc(c.x, c.y, r + Math.max(2, unit * 0.07), -Math.PI / 2, -Math.PI / 2 + Math.PI * 1.5, false);
          g.strokePath();
        }
      }
      // Riposte window: a pulsing gold ring marks a fighter who just parried
      // and can answer with a bonus-damage counter.
      if (s.riposte > 0) {
        const c = projectPoint(cam, v.baseX, v.baseY + 1.2, v.baseZ);
        if (c) {
          const unit = cam.focal / c.depth;
          const r = Math.max(9, unit * 0.56);
          const pulse = 0.55 + 0.45 * Math.sin(time * 0.014 + i);
          g.lineStyle(Math.max(2, unit * 0.035), 0xffd166, 0.35 + 0.3 * pulse);
          g.strokeCircle(c.x, c.y, r + Math.max(3, unit * 0.1));
        }
      }
      // Windup tell: a charging ring closes in as the swing readies — red for
      // an enemy strike, blue for your own — so you can time a parry or clash.
      if (s.wind > 0) {
        const c = projectPoint(cam, v.baseX, v.baseY + 1.2, v.baseZ);
        if (c) {
          const unit = cam.focal / c.depth;
          const r = Math.max(10, unit * 0.62);
          const isFoe = this.players[i].team !== this.players[this.local].team;
          const col = isFoe ? 0xff3b5c : 0x4fc3ff;
          const prog = clamp(1 - s.wind / ATTACK_WINDUP, 0, 1);
          g.lineStyle(Math.max(2, unit * 0.04), col, 0.34);
          g.strokeCircle(c.x, c.y, r);
          g.lineStyle(Math.max(3, unit * 0.075), col, 0.92);
          g.beginPath();
          g.arc(c.x, c.y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * prog, false);
          g.strokePath();
          g.fillStyle(col, 0.85);
          g.fillCircle(c.x, c.y, Math.max(2.5, unit * 0.05));
        }
      }
      // Blade bloom: a soft additive glow rides the sword's glowing edge.
      const glowImg = this.bladeGlows && this.bladeGlows[i];
      if (glowImg) {
        const pose = v.pose;
        if (v.fpMode || v.fallen || !pose) {
          glowImg.setVisible(false);
        } else {
          const mid = localToWorld(v, pose.hx + pose.dx * 0.9, pose.hy + pose.dy * 0.9, pose.hz + pose.dz * 0.9);
          const mp = projectPoint(cam, mid.x, mid.y, mid.z);
          if (!mp) {
            glowImg.setVisible(false);
          } else {
            const unit = cam.focal / mp.depth;
            const hi = this.ultraGraphics ? 1.65 : this.highGraphics ? 1.35 : 1;
            const size = unit * 1.2 * hi * (0.92 + 0.08 * Math.sin(time * 0.011 + i * 2.1));
            glowImg
              .setVisible(true)
              .setPosition(mp.x, mp.y)
              .setDisplaySize(size, size)
              .setTint(v.furyBlade ? 0xffd166 : v.glowColor)
              .setAlpha(
                s.riposte > 0 ? 0.5 : this.ultraGraphics ? 0.5 : this.highGraphics ? 0.42 : 0.28
              );
          }
        }
      }
      // Ultra: a soft coloured halo behind the fighter, like lens bloom.
      const auraImg = this.auras && this.auras[i];
      if (auraImg) {
        if (!this.ultraGraphics || v.fpMode || v.fallen) {
          auraImg.setVisible(false);
        } else {
          const ap = projectPoint(cam, v.baseX, v.baseY + 1.15, v.baseZ);
          if (!ap) {
            auraImg.setVisible(false);
          } else {
            const unit = cam.focal / ap.depth;
            const auraSize = unit * 3.3 * (0.92 + 0.08 * Math.sin(time * 0.004 + i * 1.9));
            auraImg
              .setVisible(true)
              .setPosition(ap.x, ap.y)
              .setDisplaySize(auraSize, auraSize)
              .setTint(v.furyBlade ? 0xffd166 : v.glowColor)
              .setAlpha(0.16);
          }
        }
      }
    }

    for (let i = 0; i < this.torchGlows.length; i++) {
      const img = this.torchGlows[i];
      const glow = this.arenaData.glows[i];
      if (!glow) continue;
      const p = projectPoint(cam, glow.x, glow.y, glow.z);
      if (!p) {
        img.setVisible(false);
        continue;
      }
      const pxPerUnit = cam.focal / p.depth;
      const glowSizeMul = this.ultraGraphics
        ? 0.55 * 1.42
        : this.highGraphics
          ? 0.55 * 1.22
          : 0.55;
      const size = pxPerUnit * glow.size * glowSizeMul * (0.94 + 0.06 * Math.sin(time * 0.006 + i * 1.7));
      img.setVisible(true).setPosition(p.x, p.y).setDisplaySize(size, size);
      img.setAlpha(
        (glow.alpha || 0.35) *
          (this.ultraGraphics ? 1.55 : this.highGraphics ? 1.35 : 1) *
          (0.86 + 0.14 * Math.sin(time * 0.008 + i * 1.3))
      );
    }

    // High graphics: a pulsing neon sheen across the deck, like wet stone.
    if (this.sheen) {
      if (!this.highGraphics) {
        this.sheen.setVisible(false);
      } else {
        const fp0 = projectPoint(cam, 0, FLOOR_Y + 0.02, 0);
        if (!fp0) {
          this.sheen.setVisible(false);
        } else {
          const unit = cam.focal / fp0.depth;
          const wob = 0.92 + 0.08 * Math.sin(time * 0.0016);
          this.sheen
            .setVisible(true)
            .setPosition(fp0.x, fp0.y)
            .setDisplaySize(unit * 15 * wob, unit * 5.2 * wob)
            .setTint(this.ultraGraphics ? 0x8f6cff : 0x7a5cff)
            .setAlpha((this.ultraGraphics ? 0.16 : 0.11) * wob);
        }
      }
    }
  }

  // --- wounds ---------------------------------------------------------------

  /// Leaves cuts and bruises on the body region a strike landed on, so every
  /// hit stays visible on the rival until the match is reset.
  addWounds(i, quad, heavy) {
    const v = this.fighters[i];
    if (!v) return;
    if (!v.wounds) v.wounds = [];
    const q = (((quad | 0) % 4) + 4) % 4;
    const col = q & 1;
    const row = q >> 1;
    // Mirror the wound so it lands on the side of the body the blade came from.
    let side = 1;
    if (this.cam) {
      const nx = v.fx || 1;
      const nz = v.fz || 0;
      const towardRight = -nz * this.cam.right.x + nx * this.cam.right.z;
      side = towardRight >= 0 ? 1 : -1;
    }
    const zSign = (col === 0 ? -1 : 1) * side;
    const now = this.time.now;
    const scratches = heavy ? 3 : 2;
    // Upper-line hits sometimes catch the helmet instead of the breastplate.
    const head = row === 0 && Math.random() < 0.28;
    for (let k = 0; k < scratches; k++) {
      const lz = zSign * (0.05 + Math.random() * (head ? 0.1 : 0.19));
      const ly = head
        ? 1.92 + Math.random() * 0.2
        : row === 0
          ? 1.36 + Math.random() * 0.28
          : 1.0 + Math.random() * 0.22;
      v.wounds.push({
        lx: head ? 0.27 : 0.31,
        ly,
        lz,
        ang: (Math.random() < 0.5 ? -1 : 1) * (0.45 + Math.random() * 0.75),
        len: k === 0 ? 0.32 + Math.random() * 0.14 : 0.11 + Math.random() * 0.09,
        scale: k === 0 ? 1 : 0.7,
        at: now,
        bruise: false
      });
    }
    v.wounds.push({
      lx: 0.305,
      ly: row === 0 ? 1.5 : 1.1,
      lz: zSign * 0.12,
      ang: 0,
      len: 0,
      scale: heavy ? 1.35 : 1.1,
      at: now,
      bruise: true
    });
    if (v.wounds.length > 22) v.wounds.splice(0, v.wounds.length - 22);
  }

  /// Places the cuts exactly where the edge landed, in the target's own frame
  /// (the simulation reports the contact point of the blade that drew blood).
  addWoundAt(i, lx, ly, lz, heavy) {
    const v = this.fighters[i];
    if (!v) return;
    if (!v.wounds) v.wounds = [];
    const now = this.time.now;
    const px = Math.max(0.06, Math.min(0.4, lx));
    const py = Math.max(0.85, Math.min(2.2, ly));
    const pz = Math.max(-0.34, Math.min(0.34, lz));
    const scratches = heavy ? 3 : 2;
    for (let k = 0; k < scratches; k++) {
      const oy = k === 0 ? 0 : (Math.random() - 0.5) * 0.2;
      const oz = k === 0 ? 0 : (Math.random() - 0.5) * 0.16;
      v.wounds.push({
        lx: px + 0.02,
        ly: py + oy,
        lz: pz + oz,
        ang: (Math.random() < 0.5 ? -1 : 1) * (0.5 + Math.random() * 0.8),
        len: k === 0 ? 0.34 + Math.random() * 0.12 : 0.12 + Math.random() * 0.09,
        scale: k === 0 ? 1 : 0.7,
        at: now,
        bruise: false
      });
    }
    v.wounds.push({
      lx: px + 0.01,
      ly: py,
      lz: pz,
      ang: 0,
      len: 0,
      scale: heavy ? 1.35 : 1.1,
      at: now,
      bruise: true
    });
    if (v.wounds.length > 24) v.wounds.splice(0, v.wounds.length - 24);
  }

  drawWounds(g) {
    const cam = this.cam;
    if (!g || !cam) return;
    const now = this.time.now;
    for (let i = 0; i < this.n; i++) {
      const v = this.fighters[i];
      const list = v && v.wounds;
      if (!list || !list.length) continue;
      // In first person the local body is not drawn, so neither are its wounds.
      if (i === this.local && this.effectiveMode === 'first') continue;
      for (let k = 0; k < list.length; k++) {
        const w = list[k];
        const world = localToWorld(v, w.lx, w.ly, w.lz);
        const p = projectPoint(cam, world.x, world.y, world.z);
        if (!p) continue;
        const unit = cam.focal / p.depth;
        const fresh = clamp(1 - (now - w.at) / 1400, 0, 1);
        if (w.bruise) {
          const r = unit * 0.15 * w.scale;
          g.fillStyle(0x24060f, 0.42);
          g.fillEllipse(p.x, p.y, r * 2.1, r * 1.5);
          g.fillStyle(0x74122f, 0.4);
          g.fillEllipse(p.x - r * 0.08, p.y - r * 0.05, r * 1.3, r * 0.9);
          g.fillStyle(0x4a0c22, 0.36);
          g.fillEllipse(p.x + r * 0.2, p.y + r * 0.1, r * 0.9, r * 0.6);
          if (fresh > 0.02) {
            g.fillStyle(0xff4d6d, 0.22 * fresh);
            g.fillEllipse(p.x, p.y, r * 1.6, r * 1.05);
          }
          continue;
        }
        const half = unit * w.len * 0.5;
        const dx = Math.cos(w.ang) * half;
        const dy = Math.sin(w.ang) * half;
        // Dark gouge under a raw crimson cut, bright while it is fresh.
        g.lineStyle(Math.max(1.4, unit * 0.042 * w.scale), 0x1a0409, 0.92);
        g.lineBetween(p.x - dx, p.y - dy, p.x + dx, p.y + dy);
        g.lineStyle(Math.max(1.1, unit * 0.022 * w.scale), 0xd21846, 0.95);
        g.lineBetween(p.x - dx * 0.9, p.y - dy * 0.9, p.x + dx * 0.9, p.y + dy * 0.9);
        if (fresh > 0.02) {
          g.lineStyle(Math.max(1, unit * 0.012 * w.scale), 0xff3b5c, 0.5 + 0.5 * fresh);
          g.lineBetween(p.x - dx * 0.78, p.y - dy * 0.78, p.x + dx * 0.78, p.y + dy * 0.78);
        }
        // A couple of blood beads around a fresh slash.
        if (fresh > 0.25) {
          g.fillStyle(0xb5123a, 0.85 * fresh);
          const r = Math.max(1, unit * 0.016 * w.scale);
          g.fillCircle(p.x + dx * 0.5 + r * 1.6, p.y + dy * 0.5 - r * 1.2, r);
          g.fillCircle(p.x - dx * 0.4 - r * 1.4, p.y - dy * 0.4 + r * 1.3, r * 0.8);
        }
      }
    }
  }

  // --- game loop ------------------------------------------------------------

  /// Live frame-rate readout (and the graphics level in use), refreshed twice
  /// a second so it barely costs anything.
  updateFps(delta) {
    this.fpsAccum += delta;
    this.fpsFrames += 1;
    if (this.fpsAccum < 500) return;
    const fps = Math.round((this.fpsFrames * 1000) / this.fpsAccum);
    const tag = this.graphicsMode === 'ultra' ? 'ULTRA' : this.graphicsMode === 'high' ? 'HIGH' : 'STD';
    this.fpsText.setText(`${fps} FPS · ${tag}`);
    this.fpsAccum = 0;
    this.fpsFrames = 0;
  }

  update(time, delta) {
    this.updateFps(delta);
    const dt = Math.min(delta, 50) / 1000;
    // Every duel runs at a readable fencing tempo; readable swings, parries and
    // clashes stay in sync because the simulation, tweens and timers share it.
    // A short hit-stop freeze on offline impacts makes hits feel heavy.
    let tempo = this.slowmo ? SLOWMO_SCALE : BASE_TEMPO;
    if (!this.online && this.phase === 'fight' && time < this.hitStopUntil) tempo *= 0.14;
    const slowInDuel =
      !this.matchOverShown && (this.phase === 'fight' || this.phase === 'over');
    this.applyTimeScale(slowInDuel ? tempo : 1);
    const simDt = this.phase === 'fight' ? dt * tempo : dt;

    // Arrow keys steer the blade for keyboard players in the freehand duel;
    // in the grid duel they pick the lane.
    const ks = this.cursorKeys;
    if (ks && this.canLocalAct() && !this.isTypingInChat()) {
      const cs = 1000 * dt;
      let mx = 0;
      let my = 0;
      const orbitCam = this.camMode === 'third';
      if (ks.left && ks.left.isDown) {
        if (orbitCam) this.camOrbit = clamp((this.camOrbit || 0) - dt * 1.9, -2.6, 2.6);
        else mx -= 1;
      }
      if (ks.right && ks.right.isDown) {
        if (orbitCam) this.camOrbit = clamp((this.camOrbit || 0) + dt * 1.9, -2.6, 2.6);
        else mx += 1;
      }
      if (ks.up && ks.up.isDown && !this.gridMode) my -= 1;
      if (ks.down && ks.down.isDown && !this.gridMode) my += 1;
      if (mx || my) {
        this.swordCursor.x = clamp(this.swordCursor.x + mx * cs, 0, this.W);
        this.swordCursor.y = clamp(this.swordCursor.y + my * cs, 0, this.H);
      }
    }
    this.handleLocalInput(time);

    if (!this.isClient) {
      if (!this.opponentLeft) {
        if (this.ai && this.phase === 'fight' && !this.paused) {
          this.ai.update(simDt, this.sim);
        }
        this.sim.paused = this.paused;
        this.sim.update(simDt);
        this.syncStateFromSim();
        if (this.sim.phase === 'over') {
          this.maybeMatchOver(this.sim.winner);
        }
      }
    }

    this.applyStateToRigs(dt);
    this.updateCamera(dt);
    if (this.isClient) {
      this.processPendingEvents();
    } else if (!this.opponentLeft) {
      this.processSimEvents();
    }

    if (this.tutorial) this.updateTutorial(dt);

    if (this.phase === 'over' && this.recorded && !this.matchOverShown && !this.opponentLeft && time >= this.overAt) {
      this.showEndOverlay(this.players[this.local].team === this.winner);
    }

    this.render3D(time);
    if (this.gridMode) this.drawQuadrants(time);
    this.updateTip(time);
    this.updateCountdown(time);
    this.drawHud(time);
    this.drawReticle(time);
    this.drawTouchControls(time);
    this.drawTutorial(time);
  }

  updateTip(time) {
    if (this.tutorial) {
      this.tipText.setVisible(false);
      return;
    }
    const show =
      this.phase === 'fight' &&
      !this.paused &&
      !this.matchOverShown &&
      !this.opponentLeft &&
      time - this.phaseChangedAt < 7000;
    if (!show) {
      this.tipText.setVisible(false);
      return;
    }
    const text = this.gridMode
      ? this.coarse
        ? 'Drag your sword onto the RED quadrant to parry — then cut back for a RIPOSTE. Same-line cuts CLASH'
        : 'Point your sword at the RED quadrant to parry — then cut back for a RIPOSTE. Same-line cuts CLASH'
      : this.coarse
        ? 'Swing your sword with your finger — sweep it fast through your rival to cut them, and meet their blade with yours to clash'
        : 'Swing your sword with the cursor — sweep it fast through your rival to cut them, and meet their blade with yours to clash';
    if (this.tipText.text !== text) this.tipText.setText(text);
    this.tipText.setVisible(true);
  }

  updateCountdown(time) {
    let text = '';
    if (this.phase === 'countdown') {
      const step = COUNTDOWN_MS / 3;
      const n = Math.max(1, Math.min(3, Math.ceil(this.countdownLeft / step)));
      text = String(n);
    } else if (this.phase === 'fight' && time - this.phaseChangedAt < 620) {
      text = 'FIGHT!';
    }
    if (text !== this.lastCountdownText) {
      this.lastCountdownText = text;
      if (text) {
        this.countdownText.setText(text).setVisible(true).setAlpha(1).setScale(1.35);
        this.tweens.killTweensOf(this.countdownText);
        this.tweens.add({
          targets: this.countdownText,
          scale: 1,
          duration: 240,
          ease: 'Back.easeOut'
        });
        if (text === 'FIGHT!') {
          sfx('clash');
          haptic('guard');
        } else {
          sfx('tap');
        }
      } else {
        this.countdownText.setVisible(false);
      }
    }
    this.countdownText.setVisible(!!text);
  }

  applyTimeScale(scale) {
    if (this.timeScaleNow === scale) return;
    this.timeScaleNow = scale;
    this.time.timeScale = scale;
    this.tweens.setGlobalTimeScale(scale);
    // Keep the network snapshot stream at its real-time cadence.
    if (this.wireTimer) this.wireTimer.timeScale = 1 / scale;
    if (this.sparkEmitters) {
      for (const em of Object.values(this.sparkEmitters)) {
        if (em) em.timeScale = scale;
      }
    }
    if (this.ambient) this.ambient.timeScale = scale;
  }

  maybeMatchOver(winnerTeam) {
    if (this.recorded) return;
    if (winnerTeam === null || winnerTeam === undefined || winnerTeam < 0) return;
    this.recorded = true;
    this.winner = winnerTeam;
    const won = this.players[this.local].team === winnerTeam;
    recordResult(won);
    // Beating the Computer unlocks Omega; beating Omega unlocks Blitz. The
    // solo robot ladder runs Computer -> Omega -> Blitz.
    this.omegaUnlockedNow = false;
    this.blitzUnlockedNow = false;
    if (won && this.mode === 'ai' && !this.tutorial) {
      if (session.aiLevel === 'normal') this.omegaUnlockedNow = unlockOmega();
      else if (session.aiLevel === 'omega') this.blitzUnlockedNow = unlockBlitz();
    }
    this.overAt = this.time.now + (this.slowmo ? 2400 : 1150);
    this.time.delayedCall(520, () => {
      if (!this.leaving) sfx(won ? 'win' : 'lose');
    });
  }

  // --- tutorial mode --------------------------------------------------------

  /// Counts one clean rep of the current drill step.
  noteTutorialEvent(e) {
    const coach = this.tut;
    const step = coach.step;
    if (!step) return;
    const now = this.time.now;
    if (e.k === 'parry') {
      if (step.id === 'guard' && e.i === this.local) coach.rep(now);
    } else if (e.k === 'clash') {
      if (step.id === 'guard' && (e.i === this.local || e.t === this.local)) coach.rep(now);
    } else if (e.k === 'dash') {
      if (step.id === 'dodge' && e.i === this.local) coach.rep(now);
    } else if (e.k === 'hit') {
      if (e.i === this.local) {
        if (step.id === 'strike' || step.id === 'read') coach.rep(now);
      } else if (e.t === this.local && (step.id === 'guard' || step.id === 'dodge')) {
        coach.missingDefence(step.fail, now);
      }
    } else if (e.k === 'miss') {
      if (e.i === this.local && (step.id === 'strike' || step.id === 'read') && e.far) {
        coach.warn(
          this.coarse ? 'Step closer — your blade needs to reach your rival.' : 'Step closer — sword range is short.',
          now
        );
      }
    }
  }

  /// Switches the training drill between the freehand sword fight and the
  /// quadrant lane duel, clearing anything left over from the other style.
  switchTutorialMode(grid) {
    this.gridMode = !!grid;
    this.swordMode = this.gridMode ? 'grid' : 'free';
    this.sim.swordMode = this.swordMode;
    this.aimQuad = 0;
    for (const f of this.sim.fighters) {
      f.swing = null;
      f.wind = 0;
      f.stun = 0;
      f.cutCd = 0;
      f.bladeCd = 0;
      f.deflect = 0;
      f.parry = 0;
      f.riposte = 0;
    }
    this.resetTutorialDrill();
    if (this.gridMode) this.sim.gridSetInput(1, 0, 0, Math.floor(Math.random() * 4));
    else this.sim.setInput(1, 0, 0, 0.85, 1.55, 0.55);
    this.layout(this.scale.gameSize);
  }

  /// Restarts the current lesson from zero reps, with a fresh dummy and an
  /// empty movement and swing tracker.
  resetTutorialDrill() {
    this.tut.resetLesson();
    this.tutMoved = 0;
    this.tutAims.clear();
    this.tutSwingMoved = 0;
    this.tutCursorPrev = null;
    this.tutDummyAtkTimer = 1.8;
    this.tutDummyAimTimer = 2.2;
    this.tutDummy.reset();
  }

  updateTutorial(dt) {
    const coach = this.tut;
    if (this.tutorialComplete || coach.done) return;
    const step = coach.step;
    if (!step) {
      this.finishTutorial();
      return;
    }
    if (this.tutorial && !!step.grid !== this.gridMode) this.switchTutorialMode(!!step.grid);
    const s = this.state[this.local];
    if (this.tutLastX === null) {
      this.tutLastX = s.x;
      this.tutLastZ = s.z;
    }
    const active =
      this.phase === 'fight' && !this.paused && !this.matchOverShown && !this.opponentLeft && !s.dead;
    if (active) {
      const d = Math.hypot(s.x - this.tutLastX, s.z - this.tutLastZ);
      if (d < 3) this.tutMoved += d;
      if (this.gridMode) {
        // Grid drill: the dummy shifts its lane and, on the guard, dodge and
        // finish steps, throws slow telegraphed cuts down the aimed lane.
        this.tutAims.add(this.aimQuad | 0);
        this.tutDummyAimTimer -= dt;
        if (this.tutDummyAimTimer <= 0) {
          const cur = this.sim.fighters[1].input.aimQ | 0;
          let nq = Math.floor(Math.random() * 4);
          if (nq === cur) nq = (nq + 1 + Math.floor(Math.random() * 3)) % 4;
          this.sim.gridSetInput(1, 0, 0, nq);
          this.tutDummyAimTimer = 2.4 + Math.random() * 1.4;
        }
        if (step.id === 'guard' || step.id === 'dodge' || step.id === 'read') {
          this.tutDummyAtkTimer -= dt;
          if (this.tutDummyAtkTimer <= 0) {
            this.tutDummyAtkTimer = this.sim.gridStrike(1) ? 2.9 + Math.random() * 0.7 : 0.35;
          }
        }
      } else {
        // Freehand drill: how far the sword cursor has travelled, for the
        // swinging step.
        if (this.tutCursorPrev) {
          const cd = Math.hypot(this.swordCursor.x - this.tutCursorPrev.x, this.swordCursor.y - this.tutCursorPrev.y);
          if (cd < 200) this.tutSwingMoved += cd;
        }
        this.tutCursorPrev = { x: this.swordCursor.x, y: this.swordCursor.y };
        // The sparring dummy holds its guard while the player practises
        // swinging and cutting, and lunges with telegraphed cuts from
        // alternating sides and heights on the parry and dodge lessons.
        this.tutDummy.update(dt, this.sim, step.id === 'guard' || step.id === 'dodge');
      }
      // Lessons measured by walking or by sweeping the blade fill their reps
      // as the player keeps at it.
      if (step.id === 'move') {
        coach.setCount(this.tutMoved / 1.5, this.time.now);
      } else if (step.id === 'aim') {
        coach.setCount(this.gridMode ? this.tutAims.size : this.tutSwingMoved / 220, this.time.now);
      }
    }
    this.tutLastX = s.x;
    this.tutLastZ = s.z;
    if (!active) return;
    if (!coach.complete) return;

    if (coach.advance()) {
      this.resetTutorialDrill();
      haptic('tick');
      sfx('guard');
    } else {
      this.finishTutorial();
    }
  }

  finishTutorial() {
    if (this.tutorialComplete) return;
    this.tutorialComplete = true;
    haptic('parry');
    sfx('win');
    this.time.delayedCall(450, () => {
      if (!this.leaving && this.tutorialComplete) this.showTutorialOverlay();
    });
  }

  showTutorialOverlay() {
    if (this.leaving) return;
    this.paused = false;
    this.matchOverShown = true;
    this.updatePauseOverlay();
    this.endTitle.setText('TRAINING DONE').setColor('#ffe08a');
    this.endSub.setText('You practised moving, swinging, cutting, parrying and dodging. Ready for a real duel?');
    this.endRecord.setText('Free Sword · Grid Sword · Cut · Parry & Clash · Riposte · Dodge');
    this.endDim.setVisible(true);
    this.endTitle.setVisible(true);
    this.endSub.setVisible(true);
    this.endRecord.setVisible(true);
    this.layoutOverlays();
    this.refreshEndButtons();
  }

  continueToAIDuel() {
    if (!this.tutorial) return;
    this.tutorial = false;
    this.tutorialComplete = false;
    this.sim.endless = false;
    const level = session.aiLevel === 'blitz' ? 'blitz' : session.aiLevel === 'omega' ? 'omega' : 'normal';
    this.ai = this.gridMode ? new DuelAIGrid(level) : new DuelAI(level);
    if (level === 'blitz') this.sim.setQuickness(1, 1.5, 1.55, 0.55);
    else if (level === 'omega') this.sim.setQuickness(1, 1.24, 1.36, 0.74);
    else this.sim.setQuickness(1, 1.12, 1.2, 0.86);
    this.profiles[1] = {
      username: 'Computer',
      loadout: this.profiles[1].loadout,
      team: this.profiles[1].team === 1 ? 1 : 0
    };
    this.nameTexts[1].setText('Computer');
    this.pauseButtons[2].setLabel('Quit Duel');
    this.pauseSub.setText('Catch your breath. Your rival waits.');
    this.resetMatch();
    this.sim.paused = false;
    this.sim.startCountdown(COUNTDOWN_MS);
    this.phase = 'countdown';
    this.countdownLeft = COUNTDOWN_MS;
    this.phaseChangedAt = this.time.now;
    this.syncStateFromSim();
    haptic('guard');
    sfx('swing');
  }

  drawTutorial(time) {
    const g = this.tutG;
    if (!g) return;
    const coach = this.tut;
    const step = this.tutorial ? coach.step : null;
    const show = !!step && !this.matchOverShown && !this.tutorialComplete;
    const L = this.layoutInfo;
    const nudgeOn = show && time < coach.nudgeUntil && !!coach.nudgeText;
    const key =
      show && L
        ? `${coach.index}|${coach.count}|${coach.need}|${Math.round(L.W)}|${Math.round(L.arenaTop)}|${
            Math.round(L.arenaH)
          }|${nudgeOn ? `${coach.nudgeGood ? '+' : '-'}${coach.nudgeText}` : ''}`
        : 'hidden';
    if (key === this.tutKey) return;
    this.tutKey = key;
    if (!show || !L) {
      g.clear();
      this.tutStepText.setVisible(false);
      this.tutTitle.setVisible(false);
      this.tutBody.setVisible(false);
      this.tutNudge.setVisible(false);
      return;
    }
    const W = L.W;
    const compact = L.arenaH < 260;
    const pad = compact ? 7 : Math.max(10, Math.min(14, W * 0.035));
    const cardW = compact ? Math.min(W - 16, 680) : Math.min(Math.max(220, W - 20), 480);
    const x = (W - cardW) / 2;
    const y = L.arenaTop + (compact ? 2 : 4);
    const stepSize = Math.round(Math.max(9, Math.min(11, W * 0.028)));
    const titleSize = compact ? 12 : Math.round(Math.max(13, Math.min(16, W * 0.042)));
    const bodySize = compact ? 10 : Math.round(Math.max(11, Math.min(13, W * 0.034)));
    const wrap = Math.max(120, cardW - pad * 2);

    let cursorY = y + pad;
    let bodyY;
    if (compact) {
      this.tutStepText.setVisible(false);
      this.tutTitle
        .setFontSize(`${titleSize}px`)
        .setText(
          `${step.section ? `${step.section} · ` : ''}STEP ${coach.index + 1}/${coach.total} · ${step.title} · ${coach.count}/${coach.need}`
        )
        .setPosition(x + pad, cursorY)
        .setVisible(true);
      cursorY += titleSize * 1.35 + 2;
      bodyY = cursorY;
    } else {
      this.tutStepText
        .setFontSize(`${stepSize}px`)
        .setText(
          `TUTORIAL${step.section ? ` · ${step.section}` : ''} · STEP ${coach.index + 1} / ${coach.total}`
        )
        .setPosition(x + pad, cursorY)
        .setVisible(true);
      cursorY += stepSize * 1.35 + 1;
      this.tutTitle
        .setFontSize(`${titleSize}px`)
        .setText(`${step.title} · ${coach.count}/${coach.need}`)
        .setPosition(x + pad, cursorY)
        .setVisible(true);
      cursorY += titleSize * 1.35 + 2;
      bodyY = cursorY;
    }

    const body = this.tutBody;
    body
      .setFontSize(`${bodySize}px`)
      .setText(this.coarse ? step.touch : step.desk)
      .setWordWrapWidth(wrap)
      .setPosition(x + pad, bodyY)
      .setVisible(true);

    let cardH = bodyY - y + body.height + pad + (compact ? 4 : 6);
    if (nudgeOn) {
      const nudge = this.tutNudge;
      nudge
        .setFontSize(`${Math.max(10, bodySize - 1)}px`)
        .setColor(coach.nudgeGood ? '#9dffb0' : '#ffd166')
        .setText(coach.nudgeText)
        .setWordWrapWidth(wrap)
        .setPosition(x + pad, bodyY + body.height + 4)
        .setVisible(true);
      cardH += 4 + nudge.height;
    } else {
      this.tutNudge.setVisible(false);
    }

    g.clear();
    g.fillStyle(0x070414, 0.84);
    g.fillRoundedRect(x, y, cardW, cardH, 14);
    g.lineStyle(2, 0xffd166, 0.6);
    g.strokeRoundedRect(x, y, cardW, cardH, 14);
    const barW = cardW - pad * 2;
    if (barW > 40) {
      // One pip per rep the lesson asks for, filled gold as each rep lands.
      const barY = y + cardH - (compact ? 6 : 8);
      const pipR = compact ? 2.4 : 3;
      const gap = pipR * 2.8;
      const pips = Math.max(1, Math.min(coach.need, 12));
      for (let i = 0; i < pips; i++) {
        const px = x + pad + pipR + i * gap;
        if (i < coach.count) {
          g.fillStyle(0xffd166, 0.95);
          g.fillCircle(px, barY, pipR);
        } else {
          g.fillStyle(0x2b2148, 0.95);
          g.fillCircle(px, barY, pipR);
          g.lineStyle(1.2, 0xffd166, 0.55);
          g.strokeCircle(px, barY, pipR);
        }
      }
    }
  }

  // --- rematch / leave ------------------------------------------------------

  resetMatch() {
    this.tweens.killAll();
    this.applyTimeScale(1);
    for (const fx of this.fxList) {
      if (fx && fx.destroy) fx.destroy();
    }
    this.fxList = [];
    for (const em of Object.values(this.sparkEmitters)) {
      if (em && em.killAll) em.killAll();
    }
    this.matchOverShown = false;
    this.recorded = false;
    this.omegaUnlockedNow = false;
    this.blitzUnlockedNow = false;
    this.disconnected = false;
    this.rematchWaiting = false;
    this.opponentLeft = false;
    this.paused = false;
    this.winner = null;
    this.overAt = 0;
    if (this.ai && this.ai.reset) this.ai.reset();
    this.seenEvents.clear();
    this.pendingEvents = [];
    this.wireEvents = [];
    this.nextEvId = 1;
    this.state = this.players.map(() => makeState());
    this.sim.events = [];
    this.aimQuad = 0;
    this.lastCoverAt = 0;
    this.hideEndOverlay();
    this.updatePauseOverlay();
    this.countdownText.setVisible(false).setAlpha(1).setScale(1);
    this.lastCountdownText = '';
    this.swordCursor = { x: this.W / 2, y: this.H * 0.45 };
    this.fpAimDir = null;
    this.aimPointerId = null;
    this.swordDownAt = 0;
    this.swordMoved = false;
    this.lastEvadeAt = 0;
    this.joyVec.x = 0;
    this.joyVec.y = 0;
    this.joyPointerId = null;
    this.lastSentInput = { f: 0, s: 0, tx: 1.1, ty: 1.45, tz: 0, at: 0 };
    this.camPos = null;
    this.camLook = null;
    this.lastCamKey = '';
    this.hitStopUntil = 0;
    this.resetVisualsToSpawn();
  }

  requestRematch() {
    if (!this.matchOverShown || this.disconnected || this.opponentLeft) return;
    if (this.tutorial) {
      if (this.tutorialComplete) this.continueToAIDuel();
      return;
    }
    if (this.mode === 'ai') {
      this.resetMatch();
      this.sim.paused = false;
      this.sim.startCountdown(COUNTDOWN_MS);
      this.phase = 'countdown';
      this.countdownLeft = COUNTDOWN_MS;
      this.phaseChangedAt = this.time.now;
      this.syncStateFromSim();
      sfx('swing');
      return;
    }
    if (this.isClient) {
      if (this.rematchWaiting) return;
      this.rematchWaiting = true;
      this.refreshEndButtons();
      this.endSub.setText('Rematch requested — waiting for the host…');
      send({ t: 'rematch' });
      return;
    }
    this.resetMatch();
    this.sim.paused = false;
    this.sim.startCountdown(COUNTDOWN_MS);
    this.phase = 'countdown';
    this.countdownLeft = COUNTDOWN_MS;
    this.phaseChangedAt = this.time.now;
    this.wireEvents = [];
    this.syncStateFromSim();
    broadcast({ t: 'restart' });
    this.hostTickSend();
    sfx('swing');
  }

  leaveToMenu() {
    if (this.leaving) return;
    this.leaving = true;
    this.applyTimeScale(1);
    if (this.readyTimer) {
      this.readyTimer.remove();
      this.readyTimer = null;
    }
    if (this.wireTimer) {
      this.wireTimer.remove();
      this.wireTimer = null;
    }
    if (this.online) {
      try {
        send({ t: 'leave' });
      } catch (error) {
        // The channel may already be closing.
      }
      // The menu owns the room: for the host it hands the room to the player
      // who has been in it longest, then closes or releases the connection.
      const menu = this.scene.get('Menu');
      this.scene.stop();
      if (menu && menu.resetToHome) menu.resetToHome();
      return;
    }
    this.scene.start('Menu');
  }

  /// Host: ends the battle without closing the room and takes everyone back
  /// to the lobby, so more fighters can join before the next battle.
  backToLobby() {
    if (!this.online || !this.isHost || this.leaving) return;
    const menu = this.scene.get('Menu');
    if (menu && menu.hostRoom) {
      menu.hostRoom.status = 'lobby';
      menu.netPhase = 'lobby';
      menu.room = menu.hostRoom;
    }
    broadcast({ t: 'lobby' });
    if (menu && menu.broadcastRoom) menu.broadcastRoom();
    this.leaving = true;
    this.applyTimeScale(1);
    this.scene.stop();
    if (menu && menu.resumeLobby) menu.resumeLobby();
  }

  /// Client: the host has sent the room back to the lobby.
  returnToLobby() {
    if (this.leaving) return;
    this.leaving = true;
    this.applyTimeScale(1);
    const menu = this.scene.get('Menu');
    this.scene.stop();
    if (menu && menu.resumeLobby) menu.resumeLobby();
  }

  // --- combat events and effects --------------------------------------------

  handleEvent(e) {
    if (!e || typeof e !== 'object') return;
    if (this.tutorial && !this.tutorialComplete && (e.i === this.local || e.t === this.local)) {
      this.noteTutorialEvent(e);
    }
    switch (e.k) {
      case 'jump':
        this.playJumpFx(e.i);
        break;
      case 'slide':
        this.playSlideFx(e.i);
        break;
      case 'dash':
        this.playDashFx(e.i);
        break;
      case 'parryStance':
        this.playParryStanceFx(e.i);
        break;
      case 'parry':
        this.playParryFx(e);
        break;
      case 'block':
        this.playBlockFx(e);
        break;
      case 'clash':
        this.playClashFx(e);
        break;
      case 'wind':
        this.playWindup(e.i, !!e.fury);
        break;
      case 'swing':
        this.playSlash(e.i, !!e.fury, !!e.aimed);
        break;
      case 'hit':
        this.playHitFx(e);
        break;
      case 'miss':
        this.playMissFx(e);
        break;
      case 'ko':
        this.playKo(e.i);
        break;
      default:
        break;
    }
  }

  removeFx(obj) {
    if (!obj) return;
    const idx = this.fxList.indexOf(obj);
    if (idx >= 0) this.fxList.splice(idx, 1);
    if (obj.scene) obj.destroy();
  }

  feetScreen(i) {
    const v = this.fighters[i];
    if (!this.cam) return null;
    return projectPoint(this.cam, v.baseX, FLOOR_Y + 0.05, v.baseZ);
  }

  playJumpFx(i) {
    const v = this.fighters[i];
    const p = this.feetScreen(i);
    if (!p) return;
    const scale = clamp((this.cam.focal / p.depth) / 80, 0.7, 1.5);
    this.spawnRing(p.x, p.y, v.glowColor, 16 * scale, 70 * scale, 230);
    this.burst('cyan', p.x, p.y, 5);
    sfx('jump');
  }

  playSlideFx(i) {
    const v = this.fighters[i];
    const p = this.feetScreen(i);
    if (!p) return;
    const scale = clamp((this.cam.focal / p.depth) / 80, 0.7, 1.5);
    this.spawnRing(p.x, p.y, v.glowColor, 22 * scale, 96 * scale, 300);
    this.burst('white', p.x, p.y, 8);
    this.burst('cyan', p.x, p.y, 6);
    sfx('slide');
    if (i === this.local) haptic('guard');
  }

  playDashFx(i) {
    const v = this.fighters[i];
    const p = this.feetScreen(i);
    if (!p) return;
    const scale = clamp((this.cam.focal / p.depth) / 80, 0.7, 1.5);
    this.spawnRing(p.x, p.y, v.glowColor, 14 * scale, 110 * scale, 260);
    this.burst('cyan', p.x, p.y, 12);
    this.burst('white', p.x, p.y, 6);
    sfx('dash');
    if (i === this.local) haptic('tick');
  }

  playParryStanceFx(i) {
    const v = this.fighters[i];
    if (!v || !this.cam) return;
    const p = projectPoint(this.cam, v.baseX, v.baseY + 1.25, v.baseZ);
    if (p) {
      const scale = clamp(this.cam.focal / Math.max(1, p.depth) / 75, 0.7, 1.5);
      this.spawnRing(p.x, p.y, 0x9fe8ff, 10 * scale, 48 * scale, 190);
    }
    sfx('guard');
    if (i === this.local) haptic('guard');
  }

  playParryFx(e) {
    const d = this.fighters[e.i];
    const a = this.fighters[e.a];
    if (!this.cam) return;
    const perfect = !!e.perfect;
    const contact =
      typeof e.px === 'number' && typeof e.pz === 'number'
        ? projectPoint(this.cam, e.px, FLOOR_Y + (typeof e.py === 'number' ? e.py : 0), e.pz)
        : null;
    let px = this.W / 2;
    let py = this.H * 0.42;
    let depth = 6;
    if (contact) {
      px = contact.x;
      py = contact.y;
      depth = contact.depth;
    } else if (d) {
      const p = projectPoint(this.cam, d.baseX, d.baseY + 1.35, d.baseZ);
      if (p) {
        px = p.x;
        py = p.y;
        depth = p.depth;
      }
    }
    const scale = clamp(this.cam.focal / Math.max(1, depth) / 75, 0.75, 1.5);
    this.burst('gold', px, py, perfect ? 22 : 16);
    this.burst('cyan', px, py, perfect ? 16 : 12);
    this.burst('white', px, py, perfect ? 14 : 10);
    this.spawnRing(px, py, 0xffd166, 18 * scale, (perfect ? 210 : 178) * scale, 360);
    this.spawnRing(px, py, 0x9fe8ff, 12 * scale, 112 * scale, 270);
    if (perfect) this.spawnRing(px, py, 0xffffff, 10 * scale, 150 * scale, 300);
    this.floatText(
      perfect ? 'PERFECT PARRY!' : 'PARRY!',
      px,
      py - 46 * scale,
      perfect ? '#fff3c2' : '#ffe08a',
      Math.round((perfect ? 34 : 30) * Math.min(1.35, scale + 0.1)),
      950
    );
    this.cameras.main.shake(perfect ? 280 : 220, perfect ? 0.013 : 0.01);
    this.cameras.main.flash(perfect ? 170 : 140, 255, 232, 160);
    if (!this.online) this.hitStopUntil = this.time.now + (perfect ? 65 : 50);
    if (a && a.rig) {
      if (a.rigTween) {
        a.rigTween.stop();
        a.rigTween = null;
      }
      a.rigTween = this.tweens.add({
        targets: a.rig,
        lunge: -0.28,
        duration: 110,
        yoyo: true,
        hold: 40,
        ease: 'Power2.easeOut',
        onComplete: () => {
          a.rigTween = null;
          if (!a.fallen) a.rig.lunge = 0;
        }
      });
    }
    sfx('parry');
    haptic(e.i === this.local ? 'parry' : 'guard');
  }

  playClashFx(e) {
    const a = this.fighters[e.i];
    const d = this.fighters[typeof e.t === 'number' ? e.t : e.i];
    if (!this.cam) return;
    const contact =
      typeof e.px === 'number' && typeof e.pz === 'number'
        ? projectPoint(this.cam, e.px, FLOOR_Y + (typeof e.py === 'number' ? e.py : 0), e.pz)
        : null;
    let px = this.W / 2;
    let py = this.H * 0.42;
    let depth = 6;
    if (contact) {
      px = contact.x;
      py = contact.y;
      depth = contact.depth;
    } else if (a && d) {
      const p = projectPoint(
        this.cam,
        (a.baseX + d.baseX) / 2,
        FLOOR_Y + 1.25 + ((a.baseY - FLOOR_Y) + (d.baseY - FLOOR_Y)) * 0.5,
        (a.baseZ + d.baseZ) / 2
      );
      if (p) {
        px = p.x;
        py = p.y;
        depth = p.depth;
      }
    }
    const scale = clamp(this.cam.focal / Math.max(1, depth) / 75, 0.75, 1.5);
    this.burst('white', px, py, 18);
    this.burst('gold', px, py, 16);
    this.burst('cyan', px, py, 10);
    this.spawnRing(px, py, 0xffffff, 14 * scale, 165 * scale, 340);
    this.spawnRing(px, py, 0xffd166, 10 * scale, 120 * scale, 280);
    this.spawnRing(px, py, 0x9fe8ff, 8 * scale, 92 * scale, 240);
    this.floatText('CLASH!', px, py - 48 * scale, '#ffffff', Math.round(32 * Math.min(1.35, scale + 0.1)), 900);
    this.cameras.main.shake(240, 0.012);
    this.cameras.main.flash(130, 235, 245, 255);
    if (!this.online) this.hitStopUntil = this.time.now + 80;
    sfx('clash');
    if (e.i === this.local || e.t === this.local) haptic('clash');
    else haptic('guard');
  }

  playWindup(i, fury) {
    const v = this.fighters[i];
    if (!v || v.fallen) return;
    v.winding = true;
    v.furyBlade = fury;
    v.windToken = (v.windToken || 0) + 1;
    const token = v.windToken;
    this.stopPoseTweens(v);
    v.slashReturnId = (v.slashReturnId || 0) + 1;

    if (v.fpWindTween) v.fpWindTween.stop();
    if (v.fpSwingTween) v.fpSwingTween.stop();
    v.fpSwing = 0;
    v.fpWindTween = this.tweens.add({
      targets: v,
      fpWind: 1,
      duration: Math.max(60, ATTACK_WINDUP * 1000 - 20),
      ease: 'Power2.easeOut',
      onComplete: () => {
        v.fpWindTween = null;
      }
    });
    // Play a quiet blade-rise cue so an incoming strike is heard as well as seen.
    if (!fury) sfx('windup');
    if (fury) haptic('charge');

    this.time.delayedCall(ATTACK_WINDUP * 1000 + 540, () => {
      if (v.windToken !== token || !v.winding || v.fallen) return;
      v.winding = false;
      v.fpWind = 0;
      this.stopPoseTweens(v);
      this.returnToReady(i);
    });
  }

  playSlash(i, fury) {
    const v = this.fighters[i];
    if (!v || v.fallen) return;
    v.windToken = (v.windToken || 0) + 1;
    v.winding = false;
    v.furyBlade = fury;
    this.stopPoseTweens(v);
    v.slashReturnId = (v.slashReturnId || 0) + 1;
    const returnId = v.slashReturnId;

    v.rigTween = this.tweens.add({
      targets: v.rig,
      lunge: 0.24,
      duration: 75,
      yoyo: true,
      hold: 55,
      ease: 'Cubic.easeOut',
      onComplete: () => {
        v.rigTween = null;
        if (!v.fallen) v.rig.lunge = 0;
      }
    });
    // The burning edge of a fury cut cools once the sweep is through.
    this.time.delayedCall(320, () => {
      if (v.slashReturnId === returnId && !v.fallen) v.furyBlade = false;
    });

    // First-person sword sweep.
    if (v.fpWindTween) {
      v.fpWindTween.stop();
      v.fpWindTween = null;
    }
    if (v.fpSwingTween) {
      v.fpSwingTween.stop();
      v.fpSwingTween = null;
    }
    if (v.fpSwingTimer) {
      v.fpSwingTimer.remove();
      v.fpSwingTimer = null;
    }
    v.fpWind = 0;
    v.fpSwing = 0.001;
    v.fpSwingTween = this.tweens.add({
      targets: v,
      fpSwing: 1,
      duration: 150,
      ease: 'Cubic.easeOut',
      onComplete: () => {
        v.fpSwingTween = null;
        v.fpSwingTimer = this.time.delayedCall(120, () => {
          v.fpSwingTimer = null;
          if (!v.fallen) v.fpSwing = 0;
        });
      }
    });

    this.spawnSlashArc(i, fury);
    sfx('swing');
  }

  spawnSlashArc(i, fury) {
    if (!this.cam) return;
    const v = this.fighters[i];
    const oi = this.nearestEnemyIndex(i);
    const opp = this.fighters[oi >= 0 ? oi : i];
    const a = projectPoint(this.cam, v.baseX, FLOOR_Y + 1.25 + (v.baseY - FLOOR_Y) * 0.5, v.baseZ);
    const b = projectPoint(this.cam, opp.baseX, FLOOR_Y + 1.25 + (opp.baseY - FLOOR_Y) * 0.5, opp.baseZ);
    if (!a || !b) return;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const distPx = Math.hypot(dx, dy) || 1;
    const ang = Math.atan2(dy, dx);
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const baseScale = Math.max(0.65, (distPx * 1.45) / 128);
    const img = this.add
      .image(mx, my, 'slash-arc')
      .setDepth(12)
      .setBlendMode(Phaser.BlendModes.ADD)
      .setTint(fury ? 0xffd166 : fighterGlow(v.loadout))
      .setRotation(ang)
      .setScale(baseScale * 0.72)
      .setAlpha(0.95);
    this.fxList.push(img);
    this.tweens.add({
      targets: img,
      scaleX: baseScale * 1.22,
      scaleY: baseScale * 1.22,
      rotation: ang + 0.42,
      alpha: 0,
      duration: 230,
      ease: 'Cubic.easeOut',
      onComplete: () => this.removeFx(img)
    });
  }

  targetScreenPoint(e) {
    // Contact events carry the exact world point where the blades met or the
    // edge landed, so the sparks and marks appear right there.
    if (e && typeof e.px === 'number' && typeof e.pz === 'number' && this.cam) {
      const cp = projectPoint(this.cam, e.px, FLOOR_Y + (typeof e.py === 'number' ? e.py : 0), e.pz);
      if (cp) return cp;
    }
    let tx = e && typeof e.tx === 'number' ? e.tx : null;
    let tz = e && typeof e.tz === 'number' ? e.tz : null;
    let ty = e && typeof e.ty === 'number' ? e.ty : 0;
    if (tx === null || tz === null) {
      let ti = e && typeof e.t === 'number' ? e.t : 1 - (e ? e.i : 0);
      if (ti < 0 || ti >= this.n) ti = 0;
      const d = this.fighters[ti];
      tx = d.baseX;
      tz = d.baseZ;
      ty = Math.max(0, d.baseY - FLOOR_Y);
    }
    if (this.cam) {
      const p = projectPoint(this.cam, tx, FLOOR_Y + ty + 1.25, tz);
      if (p) return p;
    }
    return { x: this.W / 2, y: this.H * 0.45, depth: 6 };
  }

  screenScaleAtPoint(p) {
    if (!this.cam || !p) return 1;
    return clamp(this.cam.focal / Math.max(1, p.depth) / 75, 0.7, 1.5);
  }

  quadPanelCenter(q) {
    const box = this.getQuadBox();
    if (!box) return null;
    const col = q & 1;
    const row = q >> 1;
    return {
      x: (col === 0 ? box.left : box.cx) + box.halfW / 2,
      y: (row === 0 ? box.top : box.cy) + box.halfH / 2
    };
  }

  playMissFx(e) {
    const now = this.time.now;
    if (e.blocked) {
      if (now - (this.lastCoverAt || 0) < 420) return;
      this.lastCoverAt = now;
      const p = this.targetScreenPoint(e);
      const scale = this.screenScaleAtPoint(p);
      this.floatText('COVER', p.x, p.y - 12 * scale, '#ffd166', Math.round(20 * scale + 2), 650);
      return;
    }
    if (!e.evaded) return;
    if (now - (this.lastEvadeAt || 0) < 420) return;
    this.lastEvadeAt = now;
    const p = this.targetScreenPoint(e);
    const scale = this.screenScaleAtPoint(p);
    this.floatText('EVADED', p.x, p.y - 12 * scale, '#bfeaff', Math.round(20 * scale + 2), 650);
  }

  playBlockFx(e) {
    const point = this.targetScreenPoint(e);
    const scale = this.screenScaleAtPoint(point);
    const dIdx = typeof e.t === 'number' ? e.t : 1 - e.i;
    const d = this.fighters[dIdx];
    this.burst('cyan', point.x, point.y, 14);
    this.burst('white', point.x, point.y, 8);
    this.spawnRing(point.x, point.y, 0x9fe8ff, 16 * scale, 132 * scale, 280);
    this.floatText(
      'BLOCKED',
      point.x,
      point.y - 36 * scale,
      '#bfeaff',
      Math.round(28 * Math.min(1.35, scale + 0.1)),
      700
    );
    this.cameras.main.shake(150, 0.007);
    if (!this.online) this.hitStopUntil = this.time.now + 45;
    sfx('block');
    haptic(e.t === this.local ? 'guard' : 'tick');
    if (!d || d.fallen) return;
    if (d.rigTween) {
      d.rigTween.stop();
      d.rigTween = null;
    }
    d.rigTween = this.tweens.add({
      targets: d.rig,
      lunge: -0.16,
      duration: 90,
      yoyo: true,
      hold: 30,
      ease: 'Power2.easeOut',
      onComplete: () => {
        d.rigTween = null;
        if (!d.fallen) d.rig.lunge = 0;
      }
    });
  }

  playHitFx(e) {
    const point = this.targetScreenPoint(e);
    const scale = this.screenScaleAtPoint(point);
    const fury = !!e.fury;
    const riposte = !!e.riposte && !fury;
    const heavy = fury || riposte;
    const dmg = e.dmg || 0;
    const dIdx = typeof e.t === 'number' ? e.t : 1 - e.i;
    const d = this.fighters[dIdx];
    if (typeof e.wlx === 'number') this.addWoundAt(dIdx, e.wlx, e.wly || 1.4, e.wlz || 0, heavy);
    else if (typeof e.q === 'number') this.addWounds(dIdx, e.q, heavy);

    this.burst('rose', point.x, point.y, heavy ? 22 : 13);
    this.burst('gold', point.x, point.y, fury ? 18 : riposte ? 16 : 6);
    this.burst('white', point.x, point.y, heavy ? 14 : 8);
    this.spawnRing(
      point.x,
      point.y,
      heavy ? 0xffd166 : 0xff6b8a,
      (heavy ? 22 : 18) * scale,
      (fury ? 190 : riposte ? 168 : 128) * scale,
      fury ? 380 : 280
    );
    if (fury) {
      this.spawnRing(point.x, point.y, 0xffffff, 12 * scale, 102 * scale, 250);
      this.floatText('FURY STRIKE!', this.W / 2, point.y - 108 * scale, '#ffe08a', Math.round(28 * Math.min(1.3, scale + 0.1)));
    } else if (riposte) {
      this.spawnRing(point.x, point.y, 0x9fe8ff, 12 * scale, 120 * scale, 300);
      this.floatText('RIPOSTE!', this.W / 2, point.y - 96 * scale, '#ffe08a', Math.round(30 * Math.min(1.3, scale + 0.1)));
    } else if (e.broke) {
      this.floatText('GUARD BREAK!', this.W / 2, point.y - 88 * scale, '#ffb0c4', Math.round(26 * Math.min(1.3, scale + 0.1)));
    }
    const dmgSize = Math.round((heavy ? 44 : 34) * Math.min(1.35, scale + 0.1));
    this.floatText(`-${dmg}`, point.x, point.y - 34 * scale, heavy ? '#ffe08a' : '#ff8fa8', dmgSize);

    this.cameras.main.shake(heavy ? 300 : 185, heavy ? 0.015 : 0.0095);
    this.cameras.main.flash(heavy ? 170 : 110, 255, heavy ? 200 : 80, heavy ? 80 : 110);
    if (!this.online) this.hitStopUntil = this.time.now + (heavy ? 85 : 65);
    if (fury) {
      sfx('fury');
      haptic('fury');
    } else {
      sfx('hit');
      haptic('hit');
    }

    if (!d || d.fallen) return;
    if (d.flashTween) {
      d.flashTween.stop();
      d.flashTween = null;
    }
    d.hitFlash = 0.72;
    d.flashTween = this.tweens.add({
      targets: d,
      hitFlash: 0,
      duration: 140,
      ease: 'Sine.easeOut',
      onComplete: () => {
        d.flashTween = null;
        d.hitFlash = 0;
      }
    });
    if (d.rigTween) {
      d.rigTween.stop();
      d.rigTween = null;
    }
    d.rigTween = this.tweens.add({
      targets: d.rig,
      lunge: -0.22,
      duration: 95,
      yoyo: true,
      hold: 30,
      ease: 'Power2.easeOut',
      onComplete: () => {
        d.rigTween = null;
        if (!d.fallen) d.rig.lunge = 0;
      }
    });
  }

  playKo(loserIndex) {
    const v = this.fighters[loserIndex];
    if (!v || v.fallen) return;
    v.fallen = true;
    v.aimVisual = -1;
    v.windToken = (v.windToken || 0) + 1;
    v.winding = false;
    v.furyBlade = false;
    this.stopPoseTweens(v);
    v.slashReturnId = (v.slashReturnId || 0) + 1;
    if (v.fpWindTween) {
      v.fpWindTween.stop();
      v.fpWindTween = null;
    }
    if (v.fpSwingTween) {
      v.fpSwingTween.stop();
      v.fpSwingTween = null;
    }
    if (v.fpSwingTimer) {
      v.fpSwingTimer.remove();
      v.fpSwingTimer = null;
    }
    v.fpWind = 0;
    v.fpSwing = 0;
    if (v.flashTween) {
      v.flashTween.stop();
      v.flashTween = null;
    }
    v.hitFlash = 0;
    v.rig.lunge = 0;
    v.rig.crouch = 0;
    v.fall = 0;
    v.fallTween = this.tweens.add({
      targets: v,
      fall: 1,
      duration: 540,
      ease: 'Bounce.easeOut',
      onComplete: () => {
        v.fallTween = null;
      }
    });

    let fx = this.W / 2;
    let fy = this.H * 0.42;
    if (this.cam) {
      const p = projectPoint(this.cam, v.baseX, v.baseY + 1.1, v.baseZ);
      if (p) {
        fx = p.x;
        fy = p.y;
      }
    }
    const scale = 1;
    this.burst('gold', fx, fy, 26);
    this.burst('rose', fx, fy, 22);
    this.burst('white', fx, fy, 18);
    this.spawnRing(fx, fy, 0xffd166, 28 * scale, 245 * scale, 520);
    this.spawnRing(fx, fy, 0xff5f8f, 18 * scale, 165 * scale, 380);
    this.cameras.main.shake(360, 0.016);
    this.cameras.main.flash(200, 255, 235, 210);
    this.floatText('K.O.', this.W / 2, Math.max(this.H * 0.35, 140), '#ffe08a', Math.round(Math.max(56, Math.min(112, this.W * 0.22))), 900);
    sfx('ko');
    haptic('ko');
  }

  // --- particle and floating-text helpers -----------------------------------

  makeSparkEmitters() {
    const make = (tint) =>
      this.add
        .particles(0, 0, 'px-spark', {
          speed: { min: 140, max: 520 },
          angle: { min: 0, max: 360 },
          lifespan: { min: 280, max: 680 },
          scale: { start: 1.15, end: 0 },
          alpha: { start: 1, end: 0 },
          rotate: { min: 0, max: 360 },
          gravityY: 520,
          tint,
          blendMode: 'ADD',
          emitting: false,
          frequency: -1,
          maxParticles: 220
        })
        .setDepth(15);
    this.sparkEmitters = {
      white: make(0xffffff),
      cyan: make(0x7df6ff),
      gold: make(0xffd166),
      rose: make(0xff6b8a)
    };
  }

  burst(kind, x, y, count) {
    const em = this.sparkEmitters[kind] || this.sparkEmitters.white;
    if (em) em.explode(count, x, y);
    // Blade contact: a white-hot core, extra sparks and a shock ring at the
    // exact point the steel meets, so clashes and parries read as impacts.
    this.sparkEmitters.white.explode(Math.max(5, Math.round(count * 0.6)), x, y);
    const ringColor =
      kind === 'gold' ? 0xffd166 : kind === 'cyan' ? 0x7df6ff : kind === 'rose' ? 0xff6b8a : 0xfff4d6;
    this.spawnRing(x, y, ringColor, 24, 130 + count * 5, 190);
    this.spawnRing(x, y, 0xffffff, 12, 56, 110);
  }

  spawnRing(x, y, color, startSize, endSize, duration) {
    const img = this.add
      .image(x, y, 'ring-glow')
      .setDepth(13)
      .setBlendMode(Phaser.BlendModes.ADD)
      .setTint(color)
      .setAlpha(0.9)
      .setScale(startSize / 128);
    this.fxList.push(img);
    this.tweens.add({
      targets: img,
      scale: endSize / 128,
      alpha: 0,
      duration,
      ease: 'Cubic.easeOut',
      onComplete: () => this.removeFx(img)
    });
  }

  floatText(text, x, y, color, size = 28, duration = 860) {
    const label = this.add
      .text(x, y, text, {
        fontFamily: TITLE_FONT,
        fontSize: `${Math.round(size)}px`,
        fontStyle: '900',
        color,
        stroke: '#0a0518',
        strokeThickness: Math.max(5, Math.round(size * 0.2)),
        align: 'center'
      })
      .setOrigin(0.5)
      .setDepth(32)
      .setScale(0.72);
    this.fxList.push(label);
    this.tweens.add({
      targets: label,
      y: y - Math.max(34, size * 1.15),
      scale: 1.05,
      alpha: 0,
      duration,
      ease: 'Cubic.easeOut',
      onComplete: () => this.removeFx(label)
    });
  }
}
