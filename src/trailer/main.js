// Trailer page controller: plays the 40 second trailer on the canvas, records
// the canvas together with the synthesized score using MediaRecorder, and
// offers the finished video for saving or sharing.

import { Stage, DW, DH } from './stage.js?v=20270214b';
import { TrailerScore } from './score.js?v=20270214b';
import { DURATION } from './script.js?v=20270214b';

const canvas = document.getElementById('trailer');
const cover = document.getElementById('cover');
const coverStart = document.getElementById('cover-start');
const coverEnd = document.getElementById('cover-end');
const playBtn = document.getElementById('play-btn');
const replayBtn = document.getElementById('replay-btn');
const saveBtn = document.getElementById('save-btn');
const endTitle = document.getElementById('end-title');
const endNote = document.getElementById('end-note');
const statusEl = document.getElementById('status');
const progressEl = document.getElementById('progress');

const stage = new Stage(canvas);
const score = new TrailerScore();

let playing = false;
let rafId = 0;
let recorder = null;
let videoTrack = null;
let chunks = [];
let recMime = '';
let recHandled = true;
let recSession = 0;
let lastBlob = null;
let lastUrl = '';
let lastExt = 'mp4';
let lastMb = '0';

const POSTER_T = 5.9;

function drawPoster() {
  stage.reset();
  stage.render(POSTER_T, 0);
}

function setStatus(text) {
  if (statusEl) statusEl.textContent = text;
}

function pickMime() {
  // Plain types first: let the browser pick its own codec and profile.
  // (A pinned avc1.42E01E profile is level 3.0, too small for 720p30.)
  const candidates = [
    'video/mp4',
    'video/mp4;codecs=avc1,mp4a.40.2',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm'
  ];
  for (let i = 0; i < candidates.length; i++) {
    const m = candidates[i];
    try {
      if (window.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) return m;
    } catch (error) {
      // Keep looking.
    }
  }
  return '';
}

/// Finishes the recording exactly once, whether MediaRecorder fired onstop or
/// the safety timeout got here first. `session` keeps a late callback from an
/// older run out of a newer one.
function finishRec(session) {
  if (session !== undefined && session !== recSession) return;
  if (recHandled) return;
  recHandled = true;
  recorder = null;
  if (!chunks.length) {
    showEnd(false);
    return;
  }
  const type = recMime || 'video/mp4';
  const blob = new Blob(chunks, { type });
  chunks = [];
  if (lastUrl) URL.revokeObjectURL(lastUrl);
  lastBlob = blob;
  lastUrl = URL.createObjectURL(blob);
  lastExt = /mp4/i.test(type) ? 'mp4' : 'webm';
  lastMb = Math.max(0.1, blob.size / 1048576).toFixed(1);
  if (window.__trailer) {
    window.__trailer.last = { size: blob.size, type: blob.type, url: lastUrl };
  }
  showEnd(true);
}

function showEnd(hasVideo) {
  cover.classList.remove('hidden');
  coverStart.hidden = true;
  coverEnd.hidden = false;
  drawPoster();
  if (hasVideo) {
    endTitle.textContent = 'Trailer ready';
    endNote.textContent = lastMb + ' MB · ' + lastExt.toUpperCase() + ' · ' + DURATION + ' seconds';
    saveBtn.hidden = false;
    setStatus('Recorded. Tap Save video to keep it.');
  } else {
    endTitle.textContent = 'Trailer finished';
    endNote.textContent = 'This browser cannot record the video — screen-record the trailer to save it.';
    saveBtn.hidden = true;
    setStatus('Finished.');
  }
  replayBtn.hidden = false;
}

async function play() {
  if (playing) return;
  playing = true;
  const session = ++recSession;
  cover.classList.add('hidden');
  progressEl.style.width = '0%';
  setStatus('Playing and recording…');
  // Start on the black opening frame, not the poster.
  stage.reset();
  stage.render(0, 0.016);

  // Any straggler from a previous run is shut down first.
  if (recorder) {
    const old = recorder;
    recorder = null;
    try {
      if (old.state !== 'inactive') old.stop();
    } catch (error) {
      // Already stopped.
    }
  }
  recHandled = false;

  // Audio must be resumed from inside the tap, before anything is scheduled.
  // Never let a slow resume hold the picture hostage: if it has not answered
  // in a moment, start the trailer anyway and let the score catch up.
  let audioOk = false;
  try {
    audioOk = await Promise.race([
      score.resume(),
      new Promise((resolve) => setTimeout(() => resolve(false), 350))
    ]);
  } catch (error) {
    audioOk = false;
  }

  chunks = [];
  recMime = '';
  recorder = null;
  videoTrack = null;
  if (typeof canvas.captureStream === 'function' && typeof window.MediaRecorder !== 'undefined') {
    try {
      // WebKit records black video from an automatic captureStream(frameRate)
      // on iOS. Capturing with no rate and pushing every painted frame with
      // requestFrame() records the real picture there (and everywhere else).
      const capture = canvas.captureStream();
      videoTrack = capture.getVideoTracks()[0] || null;
      const tracks = [];
      if (videoTrack) tracks.push(videoTrack);
      // Only include audio when the context is really running: an audio track
      // that never produces a sample can stall WebKit's recorder into
      // delivering nothing at all.
      if (score.recordDest && score.ctx && score.ctx.state === 'running') {
        const audioTracks = score.recordDest.stream.getAudioTracks();
        for (let i = 0; i < audioTracks.length; i++) tracks.push(audioTracks[i]);
      }
      void audioOk;
      const stream = new MediaStream(tracks);
      recMime = pickMime();
      const opts = { videoBitsPerSecond: 6000000 };
      if (recMime) opts.mimeType = recMime;
      const r = new MediaRecorder(stream, opts);
      recMime = r.mimeType || recMime;
      r.ondataavailable = (ev) => {
        if (ev.data && ev.data.size) chunks.push(ev.data);
      };
      r.onstop = () => finishRec(session);
      r.start(500);
      recorder = r;
      if (window.__trailer) window.__trailer.recLog = { tracks: tracks.length, state: score.ctx ? score.ctx.state : 'none' };
    } catch (error) {
      recorder = null;
      videoTrack = null;
      recHandled = true;
      if (window.__trailer) window.__trailer.recError = String((error && error.message) || error);
    }
  } else {
    recHandled = true;
  }

  const startAt = performance.now() + 90;
  const audioAt = score.ctx ? score.ctx.currentTime + 0.09 : 0;
  score.play(audioAt);

  stage.reset();
  let prevMs = startAt;
  let nextRender = startAt;

  const frame = () => {
    if (!playing) return;
    const nowMs = performance.now();
    const t = (nowMs - startAt) / 1000;
    if (t >= nextRender - 0.005) {
      const dt = Math.max(0.002, Math.min(0.08, (nowMs - prevMs) / 1000));
      prevMs = nowMs;
      nextRender = nowMs + 31;
      stage.render(Math.max(0, Math.min(t, DURATION)), dt);
      if (videoTrack && typeof videoTrack.requestFrame === 'function') {
        try {
          videoTrack.requestFrame();
        } catch (error) {
          // A dropped frame here only skips one picture; the next one lands.
        }
      }
      progressEl.style.width = Math.max(0, Math.min(100, (t / DURATION) * 100)).toFixed(1) + '%';
    }
    if (t >= DURATION) {
      endPlayback(session);
      return;
    }
    rafId = requestAnimationFrame(frame);
  };
  rafId = requestAnimationFrame(frame);
}

function endPlayback(session) {
  playing = false;
  cancelAnimationFrame(rafId);
  stage.render(DURATION, 0.016);
  progressEl.style.width = '100%';
  if (recorder) {
    const r = recorder;
    recorder = null;
    try {
      if (r.state !== 'inactive') r.stop();
    } catch (error) {
      finishRec(session);
      return;
    }
    // onstop finishes the job; this covers browsers that never deliver it.
    setTimeout(() => finishRec(session), 2500);
  } else {
    showEnd(false);
  }
}

async function saveVideo() {
  if (!lastBlob) return;
  const name = 'sword-clash-trailer.' + lastExt;
  const type = lastBlob.type || (lastExt === 'mp4' ? 'video/mp4' : 'video/webm');
  try {
    const file = new File([lastBlob], name, { type });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: 'Sword Clash — Trailer' });
      setStatus('Shared.');
      return;
    }
  } catch (error) {
    if (error && error.name === 'AbortError') return;
  }
  try {
    const a = document.createElement('a');
    a.href = lastUrl;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setStatus('Saved to your downloads.');
  } catch (error) {
    setStatus('Could not save the video here.');
  }
}

// --- wiring ---------------------------------------------------------------------

// Exposed for inspection, like window.game in the main game.
window.__trailer = { stage, score };

stage.resize(DW, DH);
drawPoster();
setStatus('Ready');

playBtn.addEventListener('click', () => {
  play();
});
replayBtn.addEventListener('click', () => {
  play();
});
saveBtn.addEventListener('click', () => {
  saveVideo();
});

window.addEventListener('keydown', (event) => {
  if (playing) return;
  if (event.key === ' ' || event.key === 'Enter') {
    const tag = event.target && event.target.tagName ? event.target.tagName : '';
    if (tag === 'BUTTON') return;
    event.preventDefault();
    play();
  }
});

window.addEventListener('pagehide', () => {
  if (lastUrl) URL.revokeObjectURL(lastUrl);
  lastUrl = '';
});
