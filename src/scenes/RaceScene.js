// The race: two cars on one top-down circuit, first to three laps wins.
//
// Local play: P1 steers with A/D and P2 with the arrows, each with their own
// touch buttons. Online play: the host runs the simulation and streams car
// state to the guest, who streams back their steering.

import { TRACK, buildTrack, addTrackTexture } from '../track.js';
import { input, resetInput } from '../inputState.js';
import { bus } from '../bus.js';
import { haptic } from '../haptics.js';
import { session } from '../session.js';
import { net, send, closeNet } from '../net.js';

const TOTAL_LAPS = 3;
const MAX_SPEED = 420;
const OFFROAD_SPEED = 260;
const TURN_RATE = 3.3;
const EDGE_MARGIN = 34;
const STATE_INTERVAL = 40;

export class RaceScene extends Phaser.Scene {
  constructor() {
    super('Race');
  }

  create() {
    this.mode = session.mode;
    this.online = this.mode !== 'local';
    this.finished = false;
    this.paused = false;
    this.restarting = false;
    this.leaving = false;
    this.opponentLeft = false;
    this.winner = null;
    this.raceState = 'countdown';
    this.countdown = 3;
    this.bumpAt = 0;
    this.camZoom = undefined;
    this.camX = undefined;
    this.camY = undefined;
    this.remoteSteer = 0;
    this.netPhase = undefined;
    this.netCountdown = undefined;
    this.lastSentSteer = 0;
    this.lastSentAt = 0;
    resetInput();

    this.track = buildTrack(TRACK.waypoints);
    addTrackTexture(this, this.track);
    this.cameras.main.setBackgroundColor(0x16382a);
    this.cars = this.buildCars();

    this.keys = this.input.keyboard.addKeys('A,D,LEFT,RIGHT');
    this.keyHandlers = [
      ['keydown-R', () => this.requestRestart()],
      ['keydown-ENTER', () => this.requestRestart()],
      ['keydown-P', () => this.togglePause()],
      ['keydown-ESC', () => this.togglePause()],
      [
        'keydown-M',
        () => {
          if (this.online) this.leaveToMenu();
        }
      ]
    ];
    for (const [event, fn] of this.keyHandlers) this.input.keyboard.on(event, fn);

    this.busHandlers = [
      ['restart', () => this.requestRestart()],
      ['pauseToggle', () => this.togglePause()],
      ['leave', () => this.leaveToMenu()],
      ['netData', (message) => this.onNetData(message)],
      ['netClosed', () => this.onOpponentLost()]
    ];
    for (const [event, fn] of this.busHandlers) bus.on(event, fn);

    this.scale.on('resize', this.onResize, this);

    this.events.once('shutdown', () => {
      this.scale.off('resize', this.onResize, this);
      for (const [event, fn] of this.keyHandlers) this.input.keyboard.off(event, fn);
      for (const [event, fn] of this.busHandlers) bus.off(event, fn);
      if (this.countdownTimer) this.countdownTimer.remove();
      if (this.stateTimer) this.stateTimer.remove();
    });

    this.time.delayedCall(60, () => bus.emit('raceReset'));

    if (this.mode === 'client') {
      // The host drives the clock and the cars; the guest only steers and
      // mirrors the snapshots that arrive.
      return;
    }

    this.time.delayedCall(140, () => {
      if (this.raceState === 'countdown') bus.emit('countdown', 3);
    });
    this.countdownTimer = this.time.addEvent({
      delay: 1000,
      repeat: 2,
      callback: () => {
        if (this.raceState !== 'countdown') return;
        if (this.countdown > 1) {
          this.countdown--;
          bus.emit('countdown', this.countdown);
        } else {
          this.raceState = 'racing';
          bus.emit('go');
        }
      }
    });

    if (this.mode === 'host') {
      this.stateTimer = this.time.addEvent({
        delay: STATE_INTERVAL,
        loop: true,
        callback: () => this.broadcastState()
      });
    }
  }

  buildCars() {
    const tr = this.track;
    const start = tr.points[0];
    const angle = tr.angles[0];
    const tx = Math.cos(angle);
    const ty = Math.sin(angle);
    const nx = -ty;
    const ny = tx;

    const grid = [
      { key: 'car-red', back: 40, lateral: -52 },
      { key: 'car-blue', back: 112, lateral: 52 }
    ];

    return grid.map((slot, index) => {
      const x = start.x - tx * slot.back + nx * slot.lateral;
      const y = start.y - ty * slot.back + ny * slot.lateral;
      const sprite = this.add.sprite(x, y, slot.key).setDepth(5).setRotation(angle);
      return {
        index,
        sprite,
        x,
        y,
        angle,
        speed: 0,
        lap: 0,
        lastIndex: undefined,
        bumpedAt: 0,
        target: null
      };
    });
  }

  onResize(size) {
    this.cameras.resize(size.width, size.height);
  }

  readOwnSteer() {
    const k = this.keys;
    const slot = this.mode === 'client' ? 'p2' : 'p1';
    const left = k.A.isDown || k.LEFT.isDown || input[slot].left;
    const right = k.D.isDown || k.RIGHT.isDown || input[slot].right;
    return (right ? 1 : 0) - (left ? 1 : 0);
  }

  update(time, delta) {
    const dt = Math.min(delta / 1000, 0.05);
    if (this.paused) return;

    if (this.mode === 'client') {
      this.updateClient(dt, time);
      return;
    }

    let steer0;
    let steer1;
    if (this.mode === 'local') {
      const k = this.keys;
      steer0 =
        (k.D.isDown || input.p1.right ? 1 : 0) - (k.A.isDown || input.p1.left ? 1 : 0);
      steer1 =
        (k.RIGHT.isDown || input.p2.right ? 1 : 0) -
        (k.LEFT.isDown || input.p2.left ? 1 : 0);
    } else {
      steer0 = this.readOwnSteer();
      steer1 = this.remoteSteer;
    }

    this.driveCar(this.cars[0], steer0, dt, time);
    this.driveCar(this.cars[1], steer1, dt, time);
    this.separateCars(time);
    this.updateCamera(dt);
  }

  updateClient(dt, time) {
    const steer = this.readOwnSteer();
    if (steer !== this.lastSentSteer || time - this.lastSentAt > 150) {
      this.lastSentSteer = steer;
      this.lastSentAt = time;
      send({ t: 'in', s: steer });
    }

    const follow = 1 - Math.exp(-16 * dt);
    const maxTurn = 14 * dt;
    for (const car of this.cars) {
      if (!car.target) continue;
      car.x = Phaser.Math.Linear(car.x, car.target.x, follow);
      car.y = Phaser.Math.Linear(car.y, car.target.y, follow);
      const diff = Phaser.Math.Angle.Wrap(car.target.angle - car.angle);
      car.angle = Phaser.Math.Angle.Wrap(
        car.angle + Phaser.Math.Clamp(diff, -maxTurn, maxTurn)
      );
      car.speed = car.target.speed;
      car.sprite.setPosition(car.x, car.y).setRotation(car.angle);
    }
    this.updateCamera(dt);
  }

  driveCar(car, steer, dt, time) {
    const tr = this.track;

    if (this.raceState === 'racing') {
      const near = tr.nearest(car.x, car.y);
      const nx = -Math.sin(near.angle);
      const ny = Math.cos(near.angle);
      const lateral = (car.x - near.x) * nx + (car.y - near.y) * ny;
      const offroad = Math.abs(lateral) > tr.halfWidth - 8;

      const top = offroad ? OFFROAD_SPEED : MAX_SPEED;
      const response = offroad ? 2.6 : 2.2;
      car.speed += (top - car.speed) * Math.min(1, response * dt);

      const grip =
        Phaser.Math.Clamp(car.speed / 110, 0, 1) * (1 - 0.18 * (car.speed / MAX_SPEED));
      car.angle += steer * TURN_RATE * grip * dt;
      car.x += Math.cos(car.angle) * car.speed * dt;
      car.y += Math.sin(car.angle) * car.speed * dt;
    } else if (this.raceState === 'finished') {
      car.speed *= Math.max(0, 1 - 1.8 * dt);
      car.x += Math.cos(car.angle) * car.speed * dt;
      car.y += Math.sin(car.angle) * car.speed * dt;
    }

    // Keep the car inside the run-off strip beside the road.
    const after = tr.nearest(car.x, car.y);
    const outX = -Math.sin(after.angle);
    const outY = Math.cos(after.angle);
    const latAfter = (car.x - after.x) * outX + (car.y - after.y) * outY;
    const limit = tr.halfWidth + EDGE_MARGIN;
    if (Math.abs(latAfter) > limit) {
      const sign = Math.sign(latAfter);
      car.x = after.x + outX * sign * limit;
      car.y = after.y + outY * sign * limit;
      if (car.speed > 280) {
        car.speed = 280;
        if (time - car.bumpedAt > 450) {
          car.bumpedAt = time;
          haptic('crash');
        }
      }
    }

    car.sprite.setPosition(car.x, car.y).setRotation(car.angle);

    if (this.raceState === 'racing' && car.speed > 0 && car.lastIndex !== undefined) {
      const n = tr.count;
      // Forward across the start line: the last sample wraps from the end of
      // the loop back to the beginning.
      if (car.lastIndex >= n * 0.8 && after.index <= n * 0.2) {
        car.lap++;
        bus.emit('lap', { player: car.index, lap: car.lap, total: TOTAL_LAPS });
        haptic('tick');
        if (car.lap >= TOTAL_LAPS) this.finishRace(car.index);
      }
    }
    car.lastIndex = after.index;
  }

  separateCars(time) {
    const [a, b] = this.cars;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy);
    const min = 46;
    if (dist > 0.001 && dist < min) {
      const nx = dx / dist;
      const ny = dy / dist;
      const push = (min - dist) / 2;
      a.x -= nx * push;
      a.y -= ny * push;
      b.x += nx * push;
      b.y += ny * push;
      const hard = a.speed > 250 || b.speed > 250;
      a.speed *= 0.93;
      b.speed *= 0.93;
      if (hard && time - this.bumpAt > 300) {
        this.bumpAt = time;
        haptic('crash');
      }
    }
  }

  updateCamera(dt) {
    const [a, b] = this.cars;
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    const { width, height } = this.scale.gameSize;

    const spanX = Math.abs(a.x - b.x) + 460;
    const spanY = Math.abs(a.y - b.y) + 460;
    const targetZoom = Phaser.Math.Clamp(
      Math.min(width / spanX, height / spanY),
      0.32,
      1.0
    );

    const cam = this.cameras.main;
    this.camZoom = Phaser.Math.Linear(
      this.camZoom ?? targetZoom,
      targetZoom,
      1 - Math.exp(-4 * dt)
    );
    this.camX = Phaser.Math.Linear(this.camX ?? midX, midX, 1 - Math.exp(-6 * dt));
    this.camY = Phaser.Math.Linear(this.camY ?? midY, midY, 1 - Math.exp(-6 * dt));

    cam.setZoom(this.camZoom);
    cam.centerOn(this.camX, this.camY);
  }

  finishRace(winner) {
    if (this.finished) return;
    this.finished = true;
    this.raceState = 'finished';
    this.winner = winner;
    bus.emit('finish', { winner });
    this.cameras.main.flash(280, 255, 255, 255);
  }

  requestRestart() {
    if (this.opponentLeft || !this.finished || this.restarting) return;
    if (this.mode === 'client') {
      // Ask the host for a rematch; the new countdown resets this side.
      this.restarting = true;
      send({ t: 'rematch' });
      this.time.delayedCall(1500, () => {
        this.restarting = false;
      });
      return;
    }
    this.restarting = true;
    this.scene.restart();
  }

  togglePause() {
    if (this.online || this.finished) return;
    this.paused = !this.paused;
    if (this.countdownTimer) this.countdownTimer.paused = this.paused;
    bus.emit('paused', this.paused);
  }

  leaveToMenu() {
    if (this.leaving) return;
    this.leaving = true;
    closeNet();
    this.scene.stop('Hud');
    this.scene.start('Menu');
  }

  onNetData(message) {
    if (!message || typeof message !== 'object') return;
    if (this.mode === 'client') {
      if (message.t === 'st') this.applyState(message);
    } else if (this.mode === 'host') {
      if (message.t === 'in') this.remoteSteer = message.s | 0;
      else if (message.t === 'rematch') this.requestRestart();
    }
  }

  onOpponentLost() {
    if (this.leaving || this.opponentLeft) return;
    this.opponentLeft = true;
    this.paused = true;
    if (this.countdownTimer) this.countdownTimer.paused = true;
    bus.emit('opponentLeft');
  }

  broadcastState() {
    if (this.opponentLeft) return;
    const ph =
      this.raceState === 'countdown' ? 'c' : this.raceState === 'racing' ? 'r' : 'f';
    send({
      t: 'st',
      ph,
      cd: this.countdown,
      w: this.winner,
      c: this.cars.map((car) => [
        Math.round(car.x * 10) / 10,
        Math.round(car.y * 10) / 10,
        Math.round(car.angle * 1000) / 1000,
        Math.round(car.speed),
        car.lap
      ])
    });
  }

  applyState(message) {
    if (message.ph === 'c') {
      if (this.netPhase !== 'c') {
        bus.emit('raceReset');
        this.finished = false;
        this.netCountdown = undefined;
      }
      if (message.cd !== this.netCountdown) {
        this.netCountdown = message.cd;
        bus.emit('countdown', message.cd);
      }
    } else if (message.ph === 'r') {
      if (this.netPhase !== 'r') bus.emit('go');
    } else if (message.ph === 'f') {
      if (this.netPhase !== 'f') {
        this.finished = true;
        bus.emit('finish', { winner: message.w ?? 0 });
      }
    }
    this.netPhase = message.ph;

    if (!Array.isArray(message.c)) return;
    for (let i = 0; i < this.cars.length; i++) {
      const data = message.c[i];
      if (!data) continue;
      const car = this.cars[i];
      car.target = { x: data[0], y: data[1], angle: data[2], speed: data[3] };
      if (car.lap !== data[4]) {
        car.lap = data[4];
        bus.emit('lap', { player: i, lap: car.lap, total: TOTAL_LAPS });
      }
    }
  }
}
