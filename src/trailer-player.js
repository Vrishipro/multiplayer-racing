// Custom video controls for the trailer page: a draggable seek bar for
// rewinding and fast-forwarding, play/pause, ±10 second jumps, a time
// readout, mute and full screen. Pointer events cover touch and mouse and the
// same actions have keyboard shortcuts.

const video = document.getElementById('video');
const wrap = document.getElementById('player');
const playBtn = document.getElementById('btn-play');
const backBtn = document.getElementById('btn-back');
const fwdBtn = document.getElementById('btn-fwd');
const muteBtn = document.getElementById('btn-mute');
const fsBtn = document.getElementById('btn-fs');
const seek = document.getElementById('seek');
const fill = document.getElementById('seek-fill');
const buffer = document.getElementById('seek-buffer');
const thumb = document.getElementById('seek-thumb');
const timeEl = document.getElementById('time');

const FALLBACK_DURATION = 40;
const JUMP = 10;

let dragging = false;
let resumeAfterDrag = false;
let lastScrub = 0;

function duration() {
  const d = video.duration;
  return Number.isFinite(d) && d > 0 ? d : FALLBACK_DURATION;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function fmt(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

function paint(frac) {
  const f = clamp(frac, 0, 1);
  const pct = (f * 100).toFixed(2) + '%';
  fill.style.width = pct;
  thumb.style.left = pct;
  const at = f * duration();
  seek.setAttribute('aria-valuenow', String(Math.round(at)));
  seek.setAttribute('aria-valuetext', fmt(at) + ' of ' + fmt(duration()));
}

function paintTime() {
  const t = dragging ? lastScrub * duration() : video.currentTime || 0;
  timeEl.textContent = fmt(t) + ' / ' + fmt(duration());
}

function paintBuffer() {
  const d = duration();
  let end = 0;
  try {
    for (let i = 0; i < video.buffered.length; i++) end = Math.max(end, video.buffered.end(i));
  } catch (error) {
    end = 0;
  }
  buffer.style.width = (clamp(end / d, 0, 1) * 100).toFixed(2) + '%';
}

function refresh() {
  if (!dragging) paint((video.currentTime || 0) / duration());
  paintTime();
  const playing = !video.paused && !video.ended;
  playBtn.classList.toggle('is-playing', playing);
  playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  const muted = video.muted || video.volume === 0;
  muteBtn.classList.toggle('is-muted', muted);
  muteBtn.setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
}

function togglePlay() {
  if (video.paused || video.ended) {
    if (video.ended) video.currentTime = 0;
    const p = video.play();
    if (p && p.catch) p.catch(() => {});
  } else {
    video.pause();
  }
}

function seekTo(seconds) {
  const d = duration();
  const at = clamp(seconds, 0, Math.max(0, d - 0.02));
  try {
    video.currentTime = at;
  } catch (error) {
    // Before metadata the time is not settable yet.
  }
  paint(at / d);
  paintTime();
}

function fracOf(event) {
  const rect = seek.getBoundingClientRect();
  if (rect.width <= 0) return 0;
  return clamp((event.clientX - rect.left) / rect.width, 0, 1);
}

function toggleMute() {
  video.muted = !video.muted;
  if (!video.muted && video.volume === 0) video.volume = 1;
  refresh();
}

function toggleFullscreen() {
  if (document.fullscreenElement || document.webkitFullscreenElement) {
    const exit = document.exitFullscreen || document.webkitExitFullscreen;
    if (exit) {
      const r = exit.call(document);
      if (r && r.catch) r.catch(() => {});
    }
    return;
  }
  if (wrap.requestFullscreen) {
    const r = wrap.requestFullscreen();
    if (r && r.catch) r.catch(() => {});
    return;
  }
  if (wrap.webkitRequestFullscreen) {
    wrap.webkitRequestFullscreen();
    return;
  }
  if (typeof video.webkitEnterFullscreen === 'function') video.webkitEnterFullscreen();
}

// --- seek bar: drag, tap and keyboard -------------------------------------------

seek.addEventListener('pointerdown', (event) => {
  dragging = true;
  try {
    seek.setPointerCapture(event.pointerId);
  } catch (error) {
    // Capture is a nicety; dragging still works inside the bar.
  }
  resumeAfterDrag = !video.paused && !video.ended;
  if (resumeAfterDrag) video.pause();
  lastScrub = fracOf(event);
  seekTo(lastScrub * duration());
  event.preventDefault();
});

seek.addEventListener('pointermove', (event) => {
  if (!dragging) return;
  const frac = fracOf(event);
  if (Math.abs(frac - lastScrub) < 0.003) return;
  lastScrub = frac;
  seekTo(frac * duration());
});

function endDrag(event) {
  if (!dragging) return;
  dragging = false;
  if (event && event.pointerId !== undefined) {
    try {
      seek.releasePointerCapture(event.pointerId);
    } catch (error) {
      // Already released.
    }
  }
  if (resumeAfterDrag) {
    const p = video.play();
    if (p && p.catch) p.catch(() => {});
  }
  resumeAfterDrag = false;
  refresh();
}

seek.addEventListener('pointerup', endDrag);
seek.addEventListener('pointercancel', endDrag);
seek.addEventListener('lostpointercapture', endDrag);

seek.addEventListener('keydown', (event) => {
  const key = event.key;
  if (key === 'ArrowLeft' || key === 'ArrowDown') {
    seekTo((video.currentTime || 0) - 5);
    event.preventDefault();
  } else if (key === 'ArrowRight' || key === 'ArrowUp') {
    seekTo((video.currentTime || 0) + 5);
    event.preventDefault();
  } else if (key === 'PageDown') {
    seekTo((video.currentTime || 0) - JUMP);
    event.preventDefault();
  } else if (key === 'PageUp') {
    seekTo((video.currentTime || 0) + JUMP);
    event.preventDefault();
  } else if (key === 'Home') {
    seekTo(0);
    event.preventDefault();
  } else if (key === 'End') {
    seekTo(duration() - 0.05);
    event.preventDefault();
  } else if (key === ' ' || key === 'Enter') {
    togglePlay();
    event.preventDefault();
  }
});

// --- buttons ------------------------------------------------------------------

playBtn.addEventListener('click', togglePlay);
video.addEventListener('click', togglePlay);
backBtn.addEventListener('click', () => seekTo((video.currentTime || 0) - JUMP));
fwdBtn.addEventListener('click', () => seekTo((video.currentTime || 0) + JUMP));
muteBtn.addEventListener('click', toggleMute);
fsBtn.addEventListener('click', toggleFullscreen);

if (!wrap.requestFullscreen && !wrap.webkitRequestFullscreen && typeof video.webkitEnterFullscreen !== 'function') {
  fsBtn.hidden = true;
}

// --- video events -------------------------------------------------------------

video.addEventListener('timeupdate', refresh);
video.addEventListener('seeked', refresh);
video.addEventListener('loadedmetadata', () => {
  seek.setAttribute('aria-valuemax', String(Math.round(duration())));
  paintBuffer();
  refresh();
});
video.addEventListener('durationchange', refresh);
video.addEventListener('progress', paintBuffer);
video.addEventListener('play', refresh);
video.addEventListener('pause', refresh);
video.addEventListener('ended', refresh);
document.addEventListener('fullscreenchange', refresh);

// --- page-wide keys -----------------------------------------------------------

window.addEventListener('keydown', (event) => {
  const tag = event.target && event.target.tagName ? event.target.tagName : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  const key = event.key;
  if (key === ' ' || key === 'k' || key === 'K') {
    if (tag === 'BUTTON' || event.target === seek) return;
    togglePlay();
    event.preventDefault();
  } else if (key === 'ArrowLeft' && event.target !== seek) {
    seekTo((video.currentTime || 0) - 5);
    event.preventDefault();
  } else if (key === 'ArrowRight' && event.target !== seek) {
    seekTo((video.currentTime || 0) + 5);
    event.preventDefault();
  } else if (key === 'm' || key === 'M') {
    toggleMute();
  } else if (key === 'f' || key === 'F') {
    toggleFullscreen();
  }
});

refresh();
