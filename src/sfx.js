// Synthesized sound effects: every slash, clash and knockout is built from
// oscillators and filtered noise, so the game needs no audio files.

let ctx = null;
let master = null;
let noiseBuffer = null;

function ensureContext() {
  if (ctx) return ctx;
  const AudioCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtor) return null;
  try {
    ctx = new AudioCtor();
    master = ctx.createGain();
    master.gain.value = 0.34;
    master.connect(ctx.destination);
    const length = Math.floor(ctx.sampleRate * 0.6);
    noiseBuffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
  } catch (error) {
    ctx = null;
  }
  return ctx;
}

/// Call from a real tap or key press so iOS lets the audio context start.
export function unlockAudio() {
  const c = ensureContext();
  if (c && c.state === 'suspended') c.resume().catch(() => {});
}

function tone({ freq, to, dur = 0.18, type = 'sine', gain = 0.3, attack = 0.006, delay = 0 }) {
  if (!ctx) return;
  const t0 = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(Math.max(20, freq), t0);
  if (to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g);
  g.connect(master);
  osc.start(t0);
  osc.stop(t0 + dur + 0.04);
}

function noise({ dur = 0.18, gain = 0.25, from = 800, to = 300, q = 1, type = 'bandpass', delay = 0 }) {
  if (!ctx || !noiseBuffer) return;
  const t0 = ctx.currentTime + delay;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer;
  const filter = ctx.createBiquadFilter();
  filter.type = type;
  filter.Q.value = q;
  filter.frequency.setValueAtTime(Math.max(40, from), t0);
  filter.frequency.exponentialRampToValueAtTime(Math.max(40, to), t0 + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(filter);
  filter.connect(g);
  g.connect(master);
  src.start(t0);
  src.stop(t0 + dur + 0.03);
}

function play(name) {
  if (!ctx) return;
  switch (name) {
    case 'tap':
      tone({ freq: 720, to: 980, dur: 0.07, type: 'triangle', gain: 0.16 });
      break;
    case 'guard':
      tone({ freq: 260, to: 390, dur: 0.06, type: 'triangle', gain: 0.15 });
      noise({ dur: 0.06, gain: 0.08, from: 1800, to: 3200, q: 2 });
      break;
    case 'swing':
      noise({ dur: 0.2, gain: 0.32, from: 480, to: 2600, q: 1.6 });
      tone({ freq: 300, to: 130, dur: 0.16, type: 'sawtooth', gain: 0.08 });
      break;
    case 'windup':
      tone({ freq: 520, to: 760, dur: 0.18, type: 'triangle', gain: 0.11 });
      noise({ dur: 0.16, gain: 0.1, from: 2600, to: 4400, q: 2.2 });
      break;
    case 'jump':
      tone({ freq: 220, to: 520, dur: 0.16, type: 'sine', gain: 0.2 });
      noise({ dur: 0.1, gain: 0.12, from: 900, to: 1800, q: 1.4 });
      break;
    case 'slide':
      noise({ dur: 0.34, gain: 0.26, from: 1700, to: 380, q: 1.1 });
      tone({ freq: 180, to: 92, dur: 0.28, type: 'triangle', gain: 0.14 });
      break;
    case 'dash':
      noise({ dur: 0.17, gain: 0.34, from: 600, to: 3400, q: 1.8 });
      tone({ freq: 420, to: 160, dur: 0.14, type: 'sine', gain: 0.16 });
      break;
    case 'clash':
      noise({ dur: 0.16, gain: 0.42, from: 5200, to: 1500, q: 1.2, type: 'highpass' });
      tone({ freq: 1380, to: 1120, dur: 0.22, type: 'triangle', gain: 0.25 });
      tone({ freq: 2090, to: 1860, dur: 0.2, type: 'sine', gain: 0.16, delay: 0.01 });
      tone({ freq: 340, to: 180, dur: 0.12, type: 'square', gain: 0.08 });
      break;
    case 'parry':
      tone({ freq: 1980, to: 2480, dur: 0.16, type: 'triangle', gain: 0.28 });
      tone({ freq: 2960, to: 3630, dur: 0.22, type: 'sine', gain: 0.22, delay: 0.05 });
      tone({ freq: 4430, to: 4200, dur: 0.28, type: 'sine', gain: 0.12, delay: 0.09 });
      noise({ dur: 0.12, gain: 0.36, from: 6400, to: 2600, type: 'highpass', q: 0.8 });
      break;
    case 'block':
      tone({ freq: 980, to: 760, dur: 0.08, type: 'square', gain: 0.12 });
      noise({ dur: 0.12, gain: 0.28, from: 3800, to: 1400, q: 1.4 });
      tone({ freq: 210, to: 120, dur: 0.1, type: 'triangle', gain: 0.16 });
      break;
    case 'hit':
      noise({ dur: 0.2, gain: 0.5, from: 1900, to: 240, q: 0.8, type: 'lowpass' });
      tone({ freq: 150, to: 46, dur: 0.3, type: 'sine', gain: 0.5 });
      tone({ freq: 92, to: 40, dur: 0.36, type: 'triangle', gain: 0.32, delay: 0.02 });
      break;
    case 'fury':
      tone({ freq: 180, to: 880, dur: 0.26, type: 'sawtooth', gain: 0.16 });
      noise({ dur: 0.3, gain: 0.28, from: 500, to: 4200, q: 1.4 });
      tone({ freq: 96, to: 38, dur: 0.46, type: 'sine', gain: 0.52, delay: 0.24 });
      noise({ dur: 0.3, gain: 0.46, from: 2600, to: 300, q: 0.7, type: 'lowpass', delay: 0.24 });
      break;
    case 'ko':
      tone({ freq: 90, to: 28, dur: 0.85, type: 'sine', gain: 0.6 });
      tone({ freq: 190, to: 52, dur: 0.6, type: 'sawtooth', gain: 0.14, delay: 0.02 });
      noise({ dur: 0.7, gain: 0.42, from: 1600, to: 90, q: 0.6, type: 'lowpass' });
      break;
    case 'win':
      [523, 659, 784, 1047].forEach((f, i) =>
        tone({ freq: f, dur: 0.34, type: 'triangle', gain: 0.22, delay: i * 0.1 })
      );
      break;
    case 'lose':
      [392, 330, 262, 196].forEach((f, i) =>
        tone({ freq: f, dur: 0.4, type: 'triangle', gain: 0.2, delay: i * 0.13 })
      );
      break;
    default:
      break;
  }
}

export function sfx(name) {
  if (!ctx) return;
  try {
    play(name);
  } catch (error) {
    // Audio is polish; a failed sound must never interrupt a duel.
  }
}
