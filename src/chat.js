// Room chat log, shared by the lobby panel and the duel overlay.
//
// Messages are relayed by the host: a client sends {t:'chat', text}, the host
// stamps the sender's name from the room roster and broadcasts
// {t:'chat', name, text} to everyone in the room (the sender included, so
// every device shows exactly one copy).

import { bus } from './bus.js?v=20270301d';

const MAX_LINES = 60;
const MAX_LENGTH = 140;

export const chatLog = [];

export function clearChat() {
  chatLog.length = 0;
}

/// Adds a line to the log and tells both screens a message arrived.
export function pushChat(name, text) {
  const clean = String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_LENGTH);
  if (!clean) return null;
  const line = {
    name: String(name || 'Fighter').trim().slice(0, 14) || 'Fighter',
    text: clean
  };
  chatLog.push(line);
  while (chatLog.length > MAX_LINES) chatLog.shift();
  bus.emit('chatLine', line);
  return line;
}

/// Tidies text typed into a chat box, before it is sent.
export function cleanChatText(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_LENGTH);
}
