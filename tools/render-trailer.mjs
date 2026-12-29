// Renders the Sword Clash trailer into assets/trailer.mp4: serves the repo
// locally, steps trailer-render.html frame by frame in headless Chrome, pulls
// the synthesized soundtrack out as WAV, and muxes both with ffmpeg.

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEPS = process.env.TRAILER_DEPS || path.join(os.tmpdir(), 'trailer-deps');
const requireFromDeps = createRequire(path.join(DEPS, 'noop.js'));
const puppeteer = requireFromDeps('puppeteer-core');

const FPS = 30;
const WIDTH = 1280;
const HEIGHT = 720;
const POSTER_FRAME = 1029; // the held blade lock, just before the title lands

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.json': 'application/json'
};

function startServer() {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      let rel = decodeURIComponent(url.pathname);
      if (rel.endsWith('/')) rel += 'index.html';
      const file = path.join(ROOT, rel);
      if (!file.startsWith(ROOT)) {
        res.writeHead(403);
        res.end();
        return;
      }
      const data = await fsp.readFile(file);
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    } catch (error) {
      res.writeHead(404);
      res.end('not found');
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ];
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  throw new Error('No Chrome binary found. Set CHROME_PATH.');
}

function run(cmd, args) {
  const res = spawnSync(cmd, args, { stdio: 'inherit' });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(cmd + ' exited with status ' + res.status);
}

async function main() {
  const work = process.env.RUNNER_TEMP || os.tmpdir();
  const framesDir = path.join(work, 'trailer-frames');
  await fsp.rm(framesDir, { recursive: true, force: true });
  await fsp.mkdir(framesDir, { recursive: true });
  const audioPath = path.join(work, 'trailer-audio.wav');

  const server = await startServer();
  const port = server.address().port;
  const browser = await puppeteer.launch({
    executablePath: findChrome(),
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--hide-scrollbars', '--mute-audio']
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: WIDTH, height: HEIGHT, deviceScaleFactor: 1 });
    page.on('pageerror', (error) => console.error('pageerror:', error.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') console.error('console:', msg.text());
    });
    await page.goto('http://127.0.0.1:' + port + '/trailer-render.html', { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction('window.__trailerRender && window.__trailerRender.ready === true', { timeout: 60000 });

    const info = await page.evaluate(() => ({
      duration: window.__trailerRender.duration,
      width: window.__trailerRender.width,
      height: window.__trailerRender.height
    }));
    console.log('trailer', info);
    const total = Math.round(info.duration * FPS);
    for (let i = 0; i < total; i++) {
      const t = i / FPS;
      const dataUrl = await page.evaluate((tt) => window.__trailerRender.frame(tt), t);
      const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
      const buf = Buffer.from(b64, 'base64');
      await fsp.writeFile(path.join(framesDir, 'f_' + String(i).padStart(5, '0') + '.jpg'), buf);
      if (i === POSTER_FRAME) {
        await fsp.mkdir(path.join(ROOT, 'assets'), { recursive: true });
        await fsp.writeFile(path.join(ROOT, 'assets', 'trailer-poster.jpg'), buf);
        console.log('poster saved from frame', i);
      }
      if (i % 150 === 0) console.log('frame', i, '/', total);
    }

    const audioB64 = await page.evaluate(() => window.__trailerRender.audio());
    await fsp.writeFile(audioPath, Buffer.from(audioB64, 'base64'));
    console.log('audio bytes', (await fsp.stat(audioPath)).size);
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }

  await fsp.mkdir(path.join(ROOT, 'assets'), { recursive: true });
  const out = path.join(ROOT, 'assets', 'trailer.mp4');
  run('ffmpeg', [
    '-y', '-hide_banner', '-loglevel', 'warning',
    '-framerate', String(FPS),
    '-i', path.join(framesDir, 'f_%05d.jpg'),
    '-i', audioPath,
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
    '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-level', '4.0',
    '-r', String(FPS),
    '-c:a', 'aac', '-b:a', '192k', '-ar', '44100',
    '-movflags', '+faststart',
    '-shortest',
    out
  ]);
  console.log('wrote', out, (await fsp.stat(out)).size, 'bytes');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
