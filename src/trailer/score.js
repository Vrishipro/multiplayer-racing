// Synthesized trailer score: a dark drone that builds into a 120 BPM beat,
// metallic blade sounds on every impact, and a big title hit. Everything is
// made from oscillators and filtered noise, and every sound is scheduled at
// an absolute time shared with the picture.

import { T } from './script.js?v=20270301a';

const BEAT = 0.5; // 120 BPM

export class TrailerScore {
  constructor() {
    this.ctx = null;
    this.out = null;
    this.recordDest = null;
    this.sources = [];
    this.t0 = 0;
  }

  /// Builds the master chain, reverb and noise inside any audio context
  /// (a live AudioContext or an OfflineAudioContext for the video render).
  buildGraph(ctx) {
    this.ctx = ctx;

    const master = ctx.createGain();
    master.gain.value = 0.82;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.knee.value = 24;
    comp.ratio.value = 5;
    comp.attack.value = 0.004;
    comp.release.value = 0.24;
    master.connect(comp);
    comp.connect(ctx.destination);
    this.out = comp;

    // Two seconds of white noise, reused by every percussive and windy sound.
    const noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const nd = noise.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    this.noiseBuf = noise;

    // A short decaying-noise impulse gives pads and chimes a hall to sit in.
    const len = Math.floor(ctx.sampleRate * 2.1);
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.7);
      }
    }
    const conv = ctx.createConvolver();
    conv.buffer = ir;
    const wet = ctx.createGain();
    wet.gain.value = 0.6;
    conv.connect(wet);
    wet.connect(comp);
    this.reverbIn = conv;

    return ctx;
  }

  /// Creates the live audio graph once. Call from a tap so iOS lets it start.
  ensure() {
    if (this.ctx) return this.ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    let ctx;
    try {
      ctx = new AC();
    } catch (error) {
      return null;
    }
    this.buildGraph(ctx);
    try {
      const dest = ctx.createMediaStreamDestination();
      this.out.connect(dest);
      this.recordDest = dest;
    } catch (error) {
      this.recordDest = null;
    }
    return ctx;
  }

  async resume() {
    const ctx = this.ensure();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch (error) {
        // The score still plays silently scheduled; the picture is unaffected.
      }
    }
    return true;
  }

  stop() {
    for (let i = 0; i < this.sources.length; i++) {
      const s = this.sources[i];
      try {
        s.stop();
      } catch (error) {
        // Already finished.
      }
      try {
        s.disconnect();
      } catch (error) {
        // Not connected.
      }
    }
    this.sources = [];
  }

  // --- low-level voices ------------------------------------------------------

  track(src, t, dur) {
    this.sources.push(src);
    try {
      src.start(t);
      src.stop(t + dur + 0.05);
    } catch (error) {
      // A source can only be started once.
    }
    return src;
  }

  route(node, wet) {
    node.connect(this.out);
    if (wet > 0 && this.reverbIn) {
      const send = this.ctx.createGain();
      send.gain.value = wet;
      node.connect(send);
      send.connect(this.reverbIn);
    }
  }

  tone(t, opts) {
    const ctx = this.ctx;
    if (!ctx) return null;
    const {
      freq,
      to,
      dur = 0.2,
      type = 'sine',
      gain = 0.2,
      attack = 0.006,
      wet = 0,
      detune = 0,
      cutoff = 0
    } = opts;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freq), t);
    if (to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + dur);
    if (detune) osc.detune.value = detune;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let tail = osc;
    if (cutoff > 0) {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(Math.max(60, cutoff), t);
      osc.connect(lp);
      tail = lp;
    }
    tail.connect(g);
    this.route(g, wet);
    this.track(osc, t, dur);
    return g;
  }

  noise(t, opts) {
    const ctx = this.ctx;
    if (!ctx) return null;
    const {
      dur = 0.2,
      gain = 0.2,
      from = 900,
      to = 300,
      q = 1,
      type = 'bandpass',
      attack = 0.008,
      wet = 0
    } = opts;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(Math.max(40, from), t);
    filter.frequency.exponentialRampToValueAtTime(Math.max(40, to), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(filter);
    filter.connect(g);
    this.route(g, wet);
    this.track(src, t, dur);
    return g;
  }

  // --- instruments -----------------------------------------------------------

  kick(t, gain = 0.7) {
    this.tone(t, { freq: 155, to: 42, dur: 0.24, type: 'sine', gain });
    this.noise(t, { dur: 0.03, gain: gain * 0.25, from: 2600, to: 900, q: 0.8 });
  }

  snare(t, gain = 0.34) {
    this.noise(t, { dur: 0.16, gain, from: 2400, to: 1400, q: 0.9, wet: 0.25 });
    this.tone(t, { freq: 210, to: 150, dur: 0.1, type: 'triangle', gain: gain * 0.5 });
  }

  hat(t, gain = 0.09, open = false) {
    this.noise(t, { dur: open ? 0.16 : 0.04, gain, from: 7200, to: 9000, q: 0.7, type: 'highpass' });
  }

  bass(t, freq, dur, gain = 0.3) {
    const ctx = this.ctx;
    if (!ctx) return;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, t);
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(freq / 2, t);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 4;
    lp.frequency.setValueAtTime(900, t);
    lp.frequency.exponentialRampToValueAtTime(160, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(lp);
    sub.connect(lp);
    lp.connect(g);
    g.connect(this.out);
    this.track(osc, t, dur);
    this.track(sub, t, dur);
  }

  pad(t0, t1, freqs, gain = 0.1, wet = 0.6, type = 'sawtooth') {
    const ctx = this.ctx;
    if (!ctx) return;
    const dur = t1 - t0;
    if (dur <= 0.05) return;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(620, t0);
    lp.frequency.linearRampToValueAtTime(1100, t0 + dur * 0.5);
    lp.frequency.linearRampToValueAtTime(520, t1);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + Math.min(0.9, dur * 0.35));
    g.gain.setValueAtTime(gain, Math.max(t0 + 0.1, t1 - 0.5));
    g.gain.linearRampToValueAtTime(0.0001, t1);
    lp.connect(g);
    this.route(g, wet);
    for (let i = 0; i < freqs.length; i++) {
      for (const det of [-7, 7]) {
        const osc = ctx.createOscillator();
        osc.type = type;
        osc.frequency.value = freqs[i];
        osc.detune.value = det;
        osc.connect(lp);
        this.track(osc, t0, dur);
      }
    }
  }

  pluck(t, freq, gain = 0.12, wet = 0.35) {
    this.tone(t, { freq, dur: 0.26, type: 'triangle', gain, wet });
    this.tone(t, { freq: freq * 2, dur: 0.16, type: 'sine', gain: gain * 0.35, wet });
  }

  chime(t, freq, gain = 0.2, dur = 1.2) {
    this.tone(t, { freq, dur, type: 'sine', gain, wet: 0.9 });
    this.tone(t, { freq: freq * 2.01, dur: dur * 0.6, type: 'sine', gain: gain * 0.35, wet: 0.9 });
    this.tone(t, { freq: freq * 3.02, dur: dur * 0.35, type: 'triangle', gain: gain * 0.16, wet: 0.9 });
  }

  heartbeat(t, gain = 0.42) {
    this.tone(t, { freq: 62, to: 40, dur: 0.16, type: 'sine', gain, attack: 0.01 });
    this.tone(t + 0.15, { freq: 54, to: 36, dur: 0.14, type: 'sine', gain: gain * 0.72, attack: 0.01 });
  }

  // --- effects ---------------------------------------------------------------

  swing(t, gain = 0.3, pitch = 1) {
    this.noise(t, { dur: 0.2, gain, from: 460 * pitch, to: 2700 * pitch, q: 1.5 });
    this.tone(t, { freq: 290 * pitch, to: 140 * pitch, dur: 0.15, type: 'sawtooth', gain: gain * 0.22 });
  }

  clash(t, gain = 0.42) {
    this.noise(t, { dur: 0.17, gain, from: 5200, to: 1600, q: 1.1, type: 'highpass', wet: 0.35 });
    this.tone(t, { freq: 1420, to: 1150, dur: 0.22, type: 'triangle', gain: gain * 0.6, wet: 0.4 });
    this.tone(t, { freq: 2110, to: 1880, dur: 0.2, type: 'sine', gain: gain * 0.4, wet: 0.4 });
    this.tone(t, { freq: 350, to: 190, dur: 0.13, type: 'square', gain: gain * 0.22 });
  }

  parry(t, gain = 0.4) {
    this.tone(t, { freq: 1960, to: 2470, dur: 0.17, type: 'triangle', gain: gain * 0.7, wet: 0.5 });
    this.tone(t + 0.045, { freq: 2950, to: 3620, dur: 0.23, type: 'sine', gain: gain * 0.55, wet: 0.5 });
    this.tone(t + 0.085, { freq: 4400, to: 4200, dur: 0.28, type: 'sine', gain: gain * 0.3, wet: 0.5 });
    this.noise(t, { dur: 0.13, gain: gain * 0.8, from: 6300, to: 2500, q: 0.8, type: 'highpass' });
  }

  hit(t, gain = 0.5, heavy = false) {
    this.noise(t, { dur: heavy ? 0.28 : 0.2, gain: gain * 1.15, from: 1900, to: 220, q: 0.8, type: 'lowpass' });
    this.tone(t, { freq: heavy ? 130 : 150, to: 44, dur: heavy ? 0.42 : 0.3, type: 'sine', gain });
    if (heavy) this.tone(t, { freq: 70, to: 34, dur: 0.5, type: 'square', gain: gain * 0.35, cutoff: 260 });
  }

  thud(t, gain = 0.5) {
    this.tone(t, { freq: 96, to: 38, dur: 0.34, type: 'sine', gain });
    this.noise(t, { dur: 0.2, gain: gain * 0.45, from: 900, to: 180, q: 0.7, type: 'lowpass' });
  }

  whoosh(t, dur = 0.55, gain = 0.3) {
    this.noise(t, { dur, gain, from: 260, to: 2600, q: 1.1, attack: dur * 0.7 });
    this.noise(t, { dur: dur * 0.8, gain: gain * 0.5, from: 3200, to: 420, q: 0.9, attack: dur * 0.3 });
  }

  riser(t0, t1, gain = 0.26) {
    const ctx = this.ctx;
    if (!ctx) return;
    const dur = t1 - t0;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.2;
    filter.frequency.setValueAtTime(260, t0);
    filter.frequency.exponentialRampToValueAtTime(6200, t1);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain, t1 - 0.05);
    g.gain.exponentialRampToValueAtTime(0.0001, t1 + 0.12);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.out);
    this.track(src, t0, dur + 0.15);
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(110, t0);
    osc.frequency.exponentialRampToValueAtTime(880, t1);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.0001, t0);
    og.gain.exponentialRampToValueAtTime(gain * 0.4, t1 - 0.05);
    og.gain.exponentialRampToValueAtTime(0.0001, t1 + 0.1);
    osc.connect(og);
    og.connect(this.out);
    this.track(osc, t0, dur + 0.12);
  }

  braam(t, dur = 2.2, gain = 0.42) {
    const ctx = this.ctx;
    if (!ctx) return;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 2;
    lp.frequency.setValueAtTime(820, t);
    lp.frequency.exponentialRampToValueAtTime(110, t + dur * 0.8);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.05);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    lp.connect(g);
    this.route(g, 0.45);
    const roots = [36.7, 73.4, 110.2, 146.8];
    for (let i = 0; i < roots.length; i++) {
      for (const det of [-9, 9]) {
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.value = roots[i];
        osc.detune.value = det;
        osc.connect(lp);
        this.track(osc, t, dur);
      }
    }
  }

  // --- the score -------------------------------------------------------------

  schedule(t0) {
    this.t0 = t0;
    const at = (t) => t0 + t;

    // 1. Opening: drone, wind and a rising title hum.
    this.pad(at(0), at(8.1), [36.7, 73.4, 110.0], 0.1, 0.4);
    this.pad(at(2.0), at(8.0), [146.8, 220.0, 261.6], 0.045, 0.8, 'triangle');
    this.noise(at(0), { dur: 2.4, gain: 0.16, from: 320, to: 900, q: 0.6, attack: 1.4 });
    this.tone(at(0.5), { freq: 55, to: 42, dur: 1.6, type: 'sine', gain: 0.34, attack: 0.5 });
    this.whoosh(at(1.9), 0.9, 0.3);
    this.tone(at(2.0), { freq: 73.4, to: 110, dur: 1.8, type: 'sawtooth', gain: 0.1, cutoff: 480, wet: 0.6 });
    this.chime(at(3.0), 587.3, 0.07, 1.8);
    for (let h = 3.0; h < 8.0; h += 0.55) this.heartbeat(at(h), 0.34 + (h - 3) * 0.03);
    for (let h = 5.0; h < 8.0; h += 0.25) this.hat(at(h), 0.035 + (h - 5) * 0.012);
    this.whoosh(at(5.86), 0.28, 0.24);

    // Close-up: a cold blade shimmer.
    this.chime(at(6.05), 1318.5, 0.1, 1.1);
    this.tone(at(6.0), { freq: 82, to: 62, dur: 2.0, type: 'sawtooth', gain: 0.16, cutoff: 300, wet: 0.4 });
    this.noise(at(7.3), { dur: 0.7, gain: 0.14, from: 1400, to: 5200, q: 2, attack: 0.5 });

    // 2. Beat groove: 8.0 → 17.25 (cut early for the slow-motion beat).
    this.groove(at, 8.0, 17.25, 0.9);
    this.pad(at(8.0), at(17.3), [146.8, 220.0, 261.6, 349.2], 0.055, 0.5);

    // Duel 1: swing, parry, clash, hit, fury strike.
    this.swing(at(8.3), 0.3);
    this.parry(at(T.parry1), 0.46);
    this.swing(at(9.5), 0.3, 0.92);
    this.clash(at(T.clash1), 0.44);
    this.swing(at(10.65), 0.28, 1.05);
    this.hit(at(T.hit1), 0.46);
    this.swing(at(11.72), 0.24, 0.85);
    this.riser(at(11.55), at(12.1), 0.16);
    this.swing(at(12.0), 0.34, 1.15);
    this.hit(at(T.fury1), 0.6, true);
    this.clash(at(T.fury1), 0.4);
    this.tone(at(T.fury1), { freq: 1174.7, dur: 0.7, type: 'triangle', gain: 0.1, wet: 0.7 });

    // Duel 2 montage: leap, dash and counter, blade trade, then slow motion.
    this.noise(at(13.05), { dur: 0.2, gain: 0.22, from: 700, to: 2400, q: 1.4 });
    this.thud(at(T.leapLand), 0.32);
    this.swing(at(13.62), 0.24, 0.9);
    this.whoosh(at(13.78), 0.26, 0.3);
    this.chime(at(T.evade1), 2260, 0.07, 0.4);
    this.swing(at(14.02), 0.3, 1.1);
    this.hit(at(T.hit2), 0.42);
    this.swing(at(14.42), 0.24, 1.0);
    this.clash(at(T.clash2), 0.36);
    this.swing(at(14.8), 0.24, 0.94);
    this.clash(at(T.clash3), 0.4);

    // Slow motion: everything drops away to a pulse and a stretched whoosh.
    this.tone(at(T.slowStart), { freq: 70, to: 36, dur: 2.2, type: 'sine', gain: 0.42, attack: 0.3 });
    this.noise(at(T.slowStart), { dur: 2.2, gain: 0.16, from: 120, to: 900, q: 1.6, attack: 1.6, wet: 0.4 });
    this.heartbeat(at(15.55), 0.38);
    this.heartbeat(at(16.25), 0.42);
    this.chime(at(16.3), 880, 0.045, 1.6);
    this.riser(at(16.7), at(T.snap), 0.22);
    this.whoosh(at(16.9), 0.42, 0.34);
    this.hit(at(T.snap), 0.68, true);
    this.clash(at(T.snap), 0.5);
    this.braam(at(T.snap), 1.6, 0.34);
    this.thud(at(T.koThud), 0.44);

    // 3. Showcase beat: 18.0 → 32.0.
    this.groove(at, 18.0, 32.0, 0.72);
    this.pad(at(18.0), at(22.5), [146.8, 220.0, 261.6, 329.6], 0.05, 0.6, 'triangle');
    this.pad(at(22.5), at(26.0), [110.0, 164.8, 220.0, 261.6], 0.055, 0.6);
    this.pad(at(26.0), at(32.0), [146.8, 220.0, 293.7, 349.2], 0.06, 0.55);
    const arp = [293.7, 349.2, 440.0, 587.3, 440.0, 349.2, 261.6, 349.2];
    for (let bar = 18.0; bar < 32.0; bar += 2.0) {
      for (let i = 0; i < 8; i++) {
        const t = bar + i * 0.25;
        if (t >= 22.5 && t < 26.0 && i % 2 === 1) continue;
        this.pluck(at(t), arp[(i + Math.round(bar * 2)) % arp.length], 0.06, 0.35);
      }
    }
    for (let c = 0; c < T.customCuts.length; c++) {
      const t = T.customCuts[c];
      this.whoosh(at(t - 0.08), 0.24, 0.22);
      this.chime(at(t), 880 + (c % 3) * 220, 0.06, 1.0);
    }
    for (let b = 0; b < T.bossCuts.length; b++) {
      const t = T.bossCuts[b];
      this.braam(at(t), 1.1, 0.26);
      this.clash(at(t), 0.26);
    }
    this.whoosh(at(T.blitzDash - 0.06), 0.3, 0.32);
    this.swing(at(T.blitzDash + 0.12), 0.3, 1.3);
    for (let c = 0; c < T.onlineClashes.length; c++) {
      const t = T.onlineClashes[c];
      this.swing(at(t - 0.16), 0.22, 1 + c * 0.06);
      if (c % 2 === 0) this.clash(at(t), 0.34);
      else this.parry(at(t), 0.3);
    }
    this.whoosh(at(T.onlineBig - 0.1), 0.3, 0.26);
    this.clash(at(T.onlineBig), 0.48);
    this.hit(at(T.onlineBig), 0.36);

    // 4. Finale: riser, clash, title hit and end chord.
    this.pad(at(32.0), at(34.05), [73.4, 146.8, 220.0], 0.08, 0.5);
    this.heartbeat(at(32.15), 0.4);
    this.heartbeat(at(32.6), 0.42);
    this.heartbeat(at(33.0), 0.44);
    this.heartbeat(at(33.4), 0.46);
    this.riser(at(32.05), at(34.0), 0.28);
    this.whoosh(at(33.2), 0.5, 0.3);
    this.swing(at(33.5), 0.3, 1.1);
    this.clash(at(T.finalClash), 0.55);
    this.hit(at(T.finalClash), 0.34);
    this.braam(at(T.finalClash), 2.6, 0.44);
    for (let k = 0; k < 8; k++) {
      this.noise(at(34.05 + k * 0.05), { dur: 0.05, gain: 0.2 - k * 0.02, from: 4200, to: 2000, q: 0.9, type: 'highpass' });
    }
    this.tone(at(T.title), { freq: 150, to: 36, dur: 1.4, type: 'sine', gain: 0.55 });
    this.chime(at(T.title), 587.3, 0.2, 2.4);
    this.chime(at(T.title + 0.04), 880, 0.12, 2.2);
    this.pad(at(T.title), at(39.6), [146.8, 220.0, 293.7, 349.2, 440.0], 0.1, 0.8);
    this.pad(at(T.title), at(39.6), [587.3, 698.5], 0.035, 0.9, 'triangle');
    this.chime(at(T.tagline), 698.5, 0.075, 1.8);
    this.chime(at(T.cta), 880, 0.09, 1.6);
    this.tone(at(T.cta), { freq: 73.4, to: 55, dur: 1.4, type: 'sine', gain: 0.28, attack: 0.06 });
    this.noise(at(39.2), { dur: 0.8, gain: 0.1, from: 1800, to: 240, q: 0.7, attack: 0.2, wet: 0.5 });
  }

  /// Drives the percussion, bass and arpeggio between two absolute story times.
  groove(at, start, end, level) {
    const roots = [73.4, 73.4, 87.3, 65.4];
    for (let bar = start; bar < end - 0.001; bar += 2.0) {
      const root = roots[Math.round((bar - start) / 2) % roots.length];
      for (let beat = 0; beat < 4; beat++) {
        const t = bar + beat * BEAT;
        if (beat === 0 || beat === 2) {
          if (t < end) this.kick(at(t), 0.62 * level);
        }
        if (beat === 1 || beat === 3) {
          if (t < end) this.snare(at(t), 0.3 * level);
        }
        for (let half = 0; half < 2; half++) {
          const ht = t + half * BEAT * 0.5;
          if (ht < end) this.hat(at(ht), (half === 1 ? 0.085 : 0.05) * level, beat === 3 && half === 1);
        }
      }
      for (let i = 0; i < 8; i++) {
        const t = bar + i * 0.25;
        if (t >= end) break;
        if (i === 2 || i === 5) continue;
        const step = [1, 1, 1.5, 1, 1, 0.75, 1, 1.5][i];
        this.bass(at(t), root * step, i === 3 ? 0.3 : 0.2, 0.26 * level);
      }
    }
  }

  /// Schedules the whole trailer from `t0` (an AudioContext time).
  play(t0) {
    this.stop();
    if (!this.ensure()) return;
    this.schedule(t0);
  }
}

/// Renders the whole score offline into 16-bit stereo WAV bytes. Used by the
/// cloud video render so the trailer's soundtrack is baked into the MP4.
export async function renderScoreWav(seconds, sampleRate) {
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OAC) return new Uint8Array(0);
  const rate = sampleRate || 44100;
  const ctx = new OAC(2, Math.ceil((seconds || 40) * rate), rate);
  const score = new TrailerScore();
  score.buildGraph(ctx);
  score.schedule(0);
  const buffer = await ctx.startRendering();
  return encodeWav(buffer);
}

function encodeWav(buffer) {
  const channels = Math.min(2, buffer.numberOfChannels);
  const frames = buffer.length;
  const sr = buffer.sampleRate;
  const dataBytes = frames * channels * 2;
  const out = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(out);
  const writeStr = (offset, text) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sr, true);
  view.setUint32(28, sr * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);
  const data = [];
  for (let c = 0; c < channels; c++) data.push(buffer.getChannelData(c));
  let offset = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) {
      let s = data[c][i];
      s = s < -1 ? -1 : s > 1 ? 1 : s;
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
  }
  return new Uint8Array(out);
}
