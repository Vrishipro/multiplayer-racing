// Render-page controller for trailer-render.html: the cloud video render
// steps the deterministic trailer frame by frame on this canvas and pulls the
// synthesized soundtrack out as WAV, so the MP4 is built without a screen.

import { Stage, DW, DH } from './stage.js?v=20270301d';
import { renderScoreWav } from './score.js?v=20270301d';
import { DURATION } from './script.js?v=20270301d';

const canvas = document.getElementById('frame');
const stage = new Stage(canvas);
stage.resize(DW, DH);

// A neutral first frame so the canvas is never empty before frame 0.
stage.render(0, 0.016);
let lastT = -1;

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

window.__trailerRender = {
  ready: true,
  duration: DURATION,
  width: DW,
  height: DH,

  /// Renders the next frame at story time `t` and returns it as a JPEG data URL.
  frame(t) {
    const dt = lastT < 0 ? 0.016 : Math.max(0.001, Math.min(0.1, t - lastT));
    lastT = t;
    stage.render(t, dt);
    return canvas.toDataURL('image/jpeg', 0.93);
  },

  /// Renders the trailer's soundtrack offline and returns it as base64 WAV.
  async audio(seconds) {
    const bytes = await renderScoreWav(seconds || DURATION, 44100);
    return bytesToBase64(bytes);
  }
};
