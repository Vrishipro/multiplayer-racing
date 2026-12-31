// Entry point: the Phaser game configuration and nothing else. Gameplay lives
// in scenes under src/scenes/.

import { BootScene } from './scenes/BootScene.js?v=20271231a';
import { MenuScene } from './scenes/MenuScene.js?v=20271231a';
import { FightScene } from './scenes/FightScene.js?v=20271231j';

// On window so the running game can be inspected from outside the module graph.
window.game = new Phaser.Game({
  type: Phaser.AUTO,
  parent: 'stage',
  backgroundColor: '#07040f',
  // The canvas stays transparent so the WebGL 3D view underneath shows through
  // the HUD the battle scene draws on top of it.
  transparent: true,

  // Pixel-art fighters stay crisp at every scale, and the generated backdrop
  // keeps its painted look.
  pixelArt: true,

  scale: {
    // The panel can be any shape, a phone's or a wide window's, and can change
    // size, so the game fills whatever it is given rather than assuming a
    // fixed resolution. Scenes read this.scale.gameSize instead of hardcoding
    // width and height.
    mode: Phaser.Scale.RESIZE,
    autoCenter: Phaser.Scale.CENTER_BOTH
  },

  input: {
    // A guard button and the strike button can be touched at the same time.
    activePointers: 4
  },

  // Menu draws the moonlit arena behind the DOM screens; Fight draws the duel.
  scene: [BootScene, MenuScene, FightScene]
});
