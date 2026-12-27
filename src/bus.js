// A tiny shared event bus so the race and its HUD can talk without holding
// references to each other.

export const bus = new Phaser.Events.EventEmitter();
