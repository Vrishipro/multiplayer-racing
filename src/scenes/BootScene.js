// Boot: bake the two car sprites, then open the menu.

export class BootScene extends Phaser.Scene {
  constructor() {
    super('Boot');
  }

  create() {
    paintCar(this, 'car-red', 0xe63946);
    paintCar(this, 'car-blue', 0x2f7bf6);

    this.scene.start('Menu');
  }
}

// Top-down race car, 52 x 30, nose pointing along +x.
function paintCar(scene, key, bodyColor) {
  const g = scene.add.graphics();

  // Tyres.
  g.fillStyle(0x0a0d12, 1);
  g.fillRoundedRect(8, 1, 13, 6, 2);
  g.fillRoundedRect(8, 23, 13, 6, 2);
  g.fillRoundedRect(31, 1, 13, 6, 2);
  g.fillRoundedRect(31, 23, 13, 6, 2);

  // Chassis outline.
  g.fillStyle(0x0a0d12, 1);
  g.fillRoundedRect(2, 4, 48, 22, 8);

  // Body.
  g.fillStyle(bodyColor, 1);
  g.fillRoundedRect(4, 6, 44, 18, 7);

  // Nose sheen.
  g.fillStyle(0xffffff, 0.16);
  g.fillRoundedRect(5, 8, 16, 14, 5);

  // Racing stripe down the length.
  g.fillStyle(0xffffff, 0.88);
  g.fillRect(6, 13, 30, 4);

  // Cockpit and rear window.
  g.fillStyle(0x101a26, 0.95);
  g.fillRoundedRect(25, 8, 12, 14, 4);
  g.fillStyle(0x33465c, 0.9);
  g.fillRoundedRect(10, 10, 7, 10, 3);

  g.generateTexture(key, 52, 30);
  g.destroy();
}
