// Boot: bake the painted arena sky, the effect textures and the Lucide
// control icons, then open the main menu.

import { ensureCoreTextures } from '../art.js?v=20261229a';
import { registerIcons } from '../icons.js?v=20261229a';

const ICONS = [
  'pause',
  'play',
  'rotate-ccw',
  'house',
  'sword',
  'swords',
  'flame',
  'shield',
  'trophy',
  'users',
  'user',
  'log-in',
  'palette',
  'save',
  'check',
  'copy',
  'plus',
  'x',
  'chevron-left',
  'wifi',
  'bot',
  'sparkles',
  'crown',
  'skull',
  'lock',
  'gamepad-2',
  'arrow-up',
  'wind',
  'chevrons-right',
  'crosshair',
  'camera'
];

export class BootScene extends Phaser.Scene {
  constructor() {
    super('Boot');
  }

  preload() {
    registerIcons(this, ICONS, 96, '#ffffff');
  }

  create() {
    ensureCoreTextures(this);
    this.scene.start('Menu');
  }
}
