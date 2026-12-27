// The overlay above the race: lap counters, countdown, winner banner, the
// pause button, and steering buttons on a touch screen — four in local play,
// just the player's own pair online.

import { registerIcons } from '../icons.js';
import { input } from '../inputState.js';
import { bus } from '../bus.js';
import { session } from '../session.js';

const FONT = '-apple-system, system-ui, sans-serif';
const TOTAL_LAPS = 3;

export class HudScene extends Phaser.Scene {
  constructor() {
    super('Hud');
  }

  preload() {
    registerIcons(this, ['pause', 'play', 'chevron-left', 'chevron-right']);
  }

  create() {
    this.mode = session.mode;
    this.online = this.mode !== 'local';
    this.touch = window.matchMedia('(any-pointer: coarse)').matches;
    this.laps = [0, 0];
    this.finished = false;
    this.paused = false;
    this.opponentLeft = false;

    this.p1Lap = this.add.text(0, 0, '', {
      fontFamily: FONT,
      fontSize: '17px',
      fontStyle: '700',
      color: '#ffffff',
      backgroundColor: '#c1121f',
      padding: { x: 12, y: 8 }
    });

    this.p2Lap = this.add
      .text(0, 0, '', {
        fontFamily: FONT,
        fontSize: '17px',
        fontStyle: '700',
        color: '#ffffff',
        backgroundColor: '#1d4ed8',
        padding: { x: 12, y: 8 }
      })
      .setOrigin(1, 0);

    this.centerText = this.add
      .text(0, 0, '', {
        fontFamily: FONT,
        fontSize: '46px',
        fontStyle: '800',
        color: '#ffffff',
        stroke: '#0b0f16',
        strokeThickness: 8
      })
      .setOrigin(0.5);

    this.hintText = this.add
      .text(0, 0, '', {
        fontFamily: FONT,
        fontSize: '18px',
        fontStyle: '600',
        color: '#f2f4f8',
        stroke: '#0b0f16',
        strokeThickness: 5
      })
      .setOrigin(0.5);

    // Pause button, top centre (local play only: online the host runs the
    // clock and pausing would desync the two screens).
    this.pauseDisc = this.add
      .circle(0, 0, 26, 0x0b0f16, 0.55)
      .setStrokeStyle(2, 0xffffff, 0.75);
    this.pauseIcon = this.add.image(0, 0, 'icon-pause').setDisplaySize(26, 26);
    this.pauseHit = this.add
      .rectangle(0, 0, 76, 76, 0x000000, 0.001)
      .setInteractive({ useHandCursor: true });
    this.pauseHit.on('pointerdown', () => bus.emit('pauseToggle'));
    if (this.online) {
      this.pauseDisc.setVisible(false);
      this.pauseIcon.setVisible(false);
      this.pauseHit.setVisible(false).disableInteractive();
    }

    // Way back to the menu while online.
    if (this.online) {
      this.menuPill = this.add
        .text(0, 0, 'MENU', {
          fontFamily: FONT,
          fontSize: '15px',
          fontStyle: '800',
          color: '#ffffff',
          backgroundColor: 'rgba(11,15,22,0.72)',
          padding: { x: 12, y: 7 }
        })
        .setInteractive({ useHandCursor: true });
      this.menuPill.on('pointerdown', () => bus.emit('leave'));
    } else {
      this.menuPill = null;
    }

    this.controls = [];
    if (this.touch) {
      if (this.mode === 'local') {
        this.addHoldButton('p1', 'left', 'icon-chevron-left', 0xe63946);
        this.addHoldButton('p1', 'right', 'icon-chevron-right', 0xe63946);
        this.addHoldButton('p2', 'left', 'icon-chevron-left', 0x2f7bf6);
        this.addHoldButton('p2', 'right', 'icon-chevron-right', 0x2f7bf6);
      } else {
        const slot = this.mode === 'client' ? 'p2' : 'p1';
        const color = this.mode === 'client' ? 0x2f7bf6 : 0xe63946;
        this.addHoldButton(slot, 'left', 'icon-chevron-left', color);
        this.addHoldButton(slot, 'right', 'icon-chevron-right', color);
      }
    }

    this.input.on('pointerdown', (pointer, currentlyOver) => {
      const overUi =
        currentlyOver &&
        currentlyOver.some((obj) => obj === this.pauseHit || obj === this.menuPill);
      if (overUi) return;
      if (this.opponentLeft) {
        bus.emit('leave');
        return;
      }
      if (this.finished) bus.emit('restart');
    });

    bus.on('raceReset', this.onReset, this);
    bus.on('countdown', this.onCountdown, this);
    bus.on('go', this.onGo, this);
    bus.on('lap', this.onLap, this);
    bus.on('finish', this.onFinish, this);
    bus.on('paused', this.onPaused, this);
    bus.on('opponentLeft', this.onOpponentLeft, this);

    this.events.once('shutdown', () => {
      bus.off('raceReset', this.onReset, this);
      bus.off('countdown', this.onCountdown, this);
      bus.off('go', this.onGo, this);
      bus.off('lap', this.onLap, this);
      bus.off('finish', this.onFinish, this);
      bus.off('paused', this.onPaused, this);
      bus.off('opponentLeft', this.onOpponentLeft, this);
      this.scale.off('resize', this.layout, this);
    });

    this.scale.on('resize', this.layout, this);
    this.onReset();
    this.layout(this.scale.gameSize);
  }

  addHoldButton(player, dir, icon, color) {
    const disc = this.add
      .circle(0, 0, 40, 0x0b0f16, 0.4)
      .setStrokeStyle(3, color, 0.95);
    const glyph = this.add.image(0, 0, icon).setDisplaySize(34, 34);
    const hit = this.add
      .rectangle(0, 0, 92, 92, 0x000000, 0.001)
      .setInteractive();

    const press = () => {
      input[player][dir] = true;
      disc.setFillStyle(color, 0.55);
      disc.setScale(0.94);
    };
    const release = () => {
      input[player][dir] = false;
      disc.setFillStyle(0x0b0f16, 0.4);
      disc.setScale(1);
    };

    hit.on('pointerdown', press);
    hit.on('pointerup', release);
    hit.on('pointerout', release);
    hit.on('pointerupoutside', release);

    this.controls.push({ player, dir, disc, glyph, hit });
  }

  layout(size) {
    const { width, height } = size;
    this.cameras.resize(width, height);

    const pad = 14;
    this.p1Lap.setPosition(pad, pad);
    this.p2Lap.setPosition(width - pad, pad);
    if (this.menuPill) this.menuPill.setPosition(pad, pad + 44);
    this.centerText.setPosition(width / 2, height * 0.34);
    this.hintText.setPosition(width / 2, height * 0.34 + 74);

    const pauseY = pad + 26;
    this.pauseDisc.setPosition(width / 2, pauseY);
    this.pauseIcon.setPosition(width / 2, pauseY);
    this.pauseHit.setPosition(width / 2, pauseY);

    // Steering buttons sit in the bottom corners, clear of the home gesture.
    // Online there is one player per device, so their pair sits centred.
    const y = height - 66;
    for (const c of this.controls) {
      let x;
      if (this.mode === 'local') {
        if (c.player === 'p1') {
          x = c.dir === 'left' ? 66 : 162;
        } else {
          x = c.dir === 'right' ? width - 66 : width - 162;
        }
      } else {
        x = c.dir === 'left' ? width / 2 - 84 : width / 2 + 84;
      }
      c.disc.setPosition(x, y);
      c.glyph.setPosition(x, y);
      c.hit.setPosition(x, y);
    }
  }

  refreshLaps() {
    this.p1Lap.setText(
      `P1  LAP ${Math.min(this.laps[0] + 1, TOTAL_LAPS)}/${TOTAL_LAPS}`
    );
    this.p2Lap.setText(
      `P2  LAP ${Math.min(this.laps[1] + 1, TOTAL_LAPS)}/${TOTAL_LAPS}`
    );
  }

  onReset() {
    this.laps = [0, 0];
    this.finished = false;
    this.paused = false;
    this.opponentLeft = false;
    this.refreshLaps();
    this.centerText.setText('').setScale(1);
    this.hintText.setText('');
    this.pauseIcon.setTexture('icon-pause');
  }

  onCountdown(value) {
    if (this.finished || this.paused || this.opponentLeft) return;
    this.centerText.setText(String(value)).setScale(1.8);
    let hint = `First to ${TOTAL_LAPS} laps wins`;
    if (this.online) {
      const side = this.mode === 'host' ? 'P1 (red)' : 'P2 (blue)';
      hint = `You are ${side} · First to ${TOTAL_LAPS} laps`;
    }
    this.hintText.setText(hint);
  }

  onGo() {
    if (this.finished || this.paused || this.opponentLeft) return;
    this.centerText.setText('GO!').setScale(1.3);
    this.hintText.setText('');
    this.time.delayedCall(700, () => {
      if (!this.finished && !this.paused && this.centerText.text === 'GO!') {
        this.centerText.setText('').setScale(1);
      }
    });
  }

  onLap({ player, lap }) {
    this.laps[player] = lap;
    this.refreshLaps();
  }

  onFinish({ winner }) {
    this.finished = true;
    this.centerText.setText(`PLAYER ${winner + 1} WINS!`).setScale(1);
    this.hintText.setText(
      this.touch ? 'Tap to race again' : 'Press R or Enter to race again'
    );
  }

  onPaused(paused) {
    this.paused = paused;
    this.pauseIcon.setTexture(paused ? 'icon-play' : 'icon-pause');
    if (paused) {
      this.centerText.setText('PAUSED').setScale(1);
      this.hintText.setText(this.touch ? 'Tap play to resume' : 'Press P to resume');
    } else {
      this.centerText.setText('').setScale(1);
      this.hintText.setText('');
    }
  }

  onOpponentLeft() {
    this.opponentLeft = true;
    this.centerText.setText('OPPONENT LEFT').setScale(0.85);
    this.hintText.setText(
      this.touch ? 'Tap for the menu' : 'Tap or press M for the menu'
    );
  }
}
