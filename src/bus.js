// A tiny shared event bus so menus, the duel and networking can talk without
// holding references to each other.

export const bus = new Phaser.Events.EventEmitter();
