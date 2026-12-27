// Main menu: local two-player, host an online room, or join one by code.

import { session } from '../session.js';
import { bus } from '../bus.js';
import { hostRoom, joinRoom, closeNet } from '../net.js';

const FONT = '-apple-system, system-ui, sans-serif';

export class MenuScene extends Phaser.Scene {
  constructor() {
    super('Menu');
  }

  create() {
    this.phase = 'home';
    this.starting = false;
    this.cameras.main.setBackgroundColor(0x0e1f17);

    this.title = this.add
      .text(0, 0, 'MULTIPLAYER RACING', {
        fontFamily: FONT,
        fontSize: '32px',
        fontStyle: '800',
        color: '#ffffff',
        stroke: '#0b0f16',
        strokeThickness: 6
      })
      .setOrigin(0.5);

    this.subtitle = this.add
      .text(0, 0, 'Two cars · One circuit · First to 3 laps', {
        fontFamily: FONT,
        fontSize: '16px',
        fontStyle: '600',
        color: '#b8c4bd'
      })
      .setOrigin(0.5);

    this.localBtn = this.makeButton('LOCAL 2 PLAYERS', 0x2f7bf6, () =>
      this.startLocal()
    );
    this.createBtn = this.makeButton('CREATE ONLINE ROOM', 0xe63946, () =>
      this.startHosting()
    );
    this.joinBtn = this.makeButton('JOIN ONLINE ROOM', 0x1f9d55, () =>
      this.startJoining()
    );
    this.enterBtn = this.makeButton('JOIN', 0x1f9d55, () => this.submitCode());
    this.backBtn = this.makeButton('BACK', 0x4b5563, () => this.goHome());

    this.codeText = this.add
      .text(0, 0, '', {
        fontFamily: FONT,
        fontSize: '60px',
        fontStyle: '800',
        color: '#ffd166',
        stroke: '#0b0f16',
        strokeThickness: 6
      })
      .setOrigin(0.5);

    this.statusText = this.add
      .text(0, 0, '', {
        fontFamily: FONT,
        fontSize: '18px',
        fontStyle: '600',
        color: '#f2f4f8',
        align: 'center',
        wordWrap: { width: 320 }
      })
      .setOrigin(0.5);

    // A DOM field for the room code: the only text entry in the game.
    this.inputEl = document.createElement('input');
    this.inputEl.setAttribute('maxlength', '4');
    this.inputEl.setAttribute('autocapitalize', 'characters');
    this.inputEl.setAttribute('autocomplete', 'off');
    this.inputEl.setAttribute('spellcheck', 'false');
    this.inputEl.placeholder = 'CODE';
    Object.assign(this.inputEl.style, {
      position: 'fixed',
      width: '170px',
      height: '58px',
      textAlign: 'center',
      fontSize: '30px',
      fontWeight: '800',
      letterSpacing: '8px',
      textTransform: 'uppercase',
      color: '#ffffff',
      background: 'rgba(11, 15, 22, 0.85)',
      border: '2px solid rgba(255, 255, 255, 0.65)',
      borderRadius: '14px',
      outline: 'none',
      display: 'none',
      zIndex: '5'
    });
    document.body.appendChild(this.inputEl);
    this.onInputKey = (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.submitCode();
      }
    };
    this.inputEl.addEventListener('keydown', this.onInputKey);

    this.netHandlers = [
      ['netReady', ({ code }) => this.onHostReady(code)],
      ['netConnected', () => this.onConnected()],
      ['netError', ({ message }) => this.onNetError(message)]
    ];
    for (const [event, fn] of this.netHandlers) bus.on(event, fn);

    this.scale.on('resize', this.layout, this);

    this.events.once('shutdown', () => {
      for (const [event, fn] of this.netHandlers) bus.off(event, fn);
      this.scale.off('resize', this.layout, this);
      this.inputEl.removeEventListener('keydown', this.onInputKey);
      if (this.inputEl.parentNode) this.inputEl.parentNode.removeChild(this.inputEl);
    });

    this.setPhase('home');
  }

  makeButton(label, color, onClick) {
    const rect = this.add
      .rectangle(0, 0, 280, 58, color, 0.94)
      .setStrokeStyle(2, 0xffffff, 0.6)
      .setInteractive({ useHandCursor: true });
    const text = this.add
      .text(0, 0, label, {
        fontFamily: FONT,
        fontSize: '19px',
        fontStyle: '800',
        color: '#ffffff'
      })
      .setOrigin(0.5);

    rect.on('pointerdown', () => rect.setScale(0.96));
    rect.on('pointerup', () => {
      rect.setScale(1);
      onClick();
    });
    rect.on('pointerout', () => rect.setScale(1));

    return { rect, text };
  }

  showButton(button, visible) {
    button.rect.setVisible(visible);
    button.text.setVisible(visible);
    if (visible) button.rect.setInteractive();
    else button.rect.disableInteractive();
  }

  setPhase(phase) {
    this.phase = phase;
    const home = phase === 'home';
    const hosting = phase === 'hosting';
    const joining = phase === 'joining';

    this.showButton(this.localBtn, home);
    this.showButton(this.createBtn, home);
    this.showButton(this.joinBtn, home);
    this.showButton(this.enterBtn, joining);
    this.showButton(this.backBtn, hosting || joining);

    this.codeText.setVisible(hosting);
    if (!hosting) this.codeText.setText('');
    this.statusText.setText('');

    this.inputEl.style.display = joining ? 'block' : 'none';
    if (joining) {
      this.inputEl.value = '';
      setTimeout(() => this.inputEl.focus(), 80);
    } else {
      this.inputEl.blur();
    }

    this.layout(this.scale.gameSize);
  }

  layout(size) {
    const { width, height } = size;
    this.cameras.resize(width, height);

    const cx = width / 2;
    this.title.setPosition(cx, height * 0.2);
    this.subtitle.setPosition(cx, height * 0.2 + 42);

    this.placeButton(this.localBtn, cx, height * 0.42);
    this.placeButton(this.createBtn, cx, height * 0.54);
    this.placeButton(this.joinBtn, cx, height * 0.66);

    this.placeButton(this.enterBtn, cx, height * 0.56);
    this.placeButton(this.backBtn, cx, height * 0.82);

    this.codeText.setPosition(cx, height * 0.43);
    this.statusText.setPosition(cx, height * 0.68);

    if (this.phase === 'joining') this.placeInput(cx, height * 0.43);
  }

  placeButton(button, x, y) {
    button.rect.setPosition(x, y);
    button.text.setPosition(x, y);
  }

  placeInput(cx, cy) {
    const rect = this.game.canvas.getBoundingClientRect();
    const scaleX = rect.width / this.scale.gameSize.width;
    const scaleY = rect.height / this.scale.gameSize.height;
    this.inputEl.style.display = 'block';
    this.inputEl.style.left = `${rect.left + cx * scaleX}px`;
    this.inputEl.style.top = `${rect.top + cy * scaleY}px`;
    this.inputEl.style.transform = 'translate(-50%, -50%)';
  }

  startLocal() {
    session.mode = 'local';
    session.code = '';
    closeNet();
    this.launchRace();
  }

  startHosting() {
    this.starting = false;
    session.mode = 'host';
    this.setPhase('hosting');
    this.statusText.setText('Creating room…');
    hostRoom();
  }

  startJoining() {
    this.starting = false;
    this.setPhase('joining');
    this.statusText.setText('Enter the 4-letter room code');
  }

  submitCode() {
    if (this.phase !== 'joining') return;
    const code = (this.inputEl.value || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 4);
    if (code.length !== 4) {
      this.statusText.setText('Type the 4-character code');
      return;
    }
    session.mode = 'client';
    session.code = code;
    this.inputEl.blur();
    this.statusText.setText(`Joining room ${code}…`);
    joinRoom(code);
  }

  onHostReady(code) {
    if (this.phase !== 'hosting') return;
    this.codeText.setText(code);
    this.statusText.setText('Share this code.\nWaiting for an opponent…');
  }

  onConnected() {
    if (this.starting) return;
    this.starting = true;
    this.statusText.setText('Connected! Starting…');
    this.time.delayedCall(600, () => {
      if (this.starting) this.launchRace();
    });
  }

  onNetError(message) {
    this.statusText.setText(message);
  }

  goHome() {
    closeNet();
    this.starting = false;
    this.setPhase('home');
  }

  launchRace() {
    this.inputEl.blur();
    this.scene.launch('Hud');
    this.scene.start('Race');
  }
}
