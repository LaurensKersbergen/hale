#!/usr/bin/env node
// Render the SVG masters and the HTML social cover at their published sizes.
//
//   node scripts/render-png.mjs
//
// Needs Google Chrome or Chromium, and Node 22 or newer. Set CHROME=/path/to/chrome if it is not found.
// App tiles are RGB. Marks and lockups retain real coverage on transparent backgrounds.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, readJson, decodePng, encodePngRgb, fingerprints, exportPaths } from './lib.mjs';

const brand = readJson('brand.json');

const chromePath = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find((p) => p && existsSync(p));
if (!chromePath) { console.error('Chrome was not found. Set CHROME=/path/to/chrome.'); process.exit(1); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const work = mkdtempSync(join(tmpdir(), 'basie-icon-'));
const profile = join(work, 'profile');
writeFileSync(join(work, 'icon.css'), 'html, body { margin: 0; overflow: hidden; } img { display: block; width: 100vw; height: 100vh; }');

// Port 0 lets Chrome pick a free port; it writes the port to a file in its profile folder.
const chrome = spawn(chromePath, [
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
  '--hide-scrollbars', '--force-color-profile=srgb', '--allow-file-access-from-files', 'about:blank',
], { stdio: 'ignore' });

try {
  let port;
  for (let i = 0; i < 100 && !port; i++) {
    await sleep(100);
    const file = join(profile, 'DevToolsActivePort');
    if (existsSync(file)) port = readFileSync(file, 'utf8').split('\n')[0];
  }
  if (!port) throw new Error('Chrome did not start');
  let page;
  for (let i = 0; i < 50 && !page; i++) {
    try { page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch { await sleep(100); }
  }
  if (!page) throw new Error('Chrome has no page to draw on');

  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0;
  const waiting = new Map();
  let loaded;
  socket.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.method === 'Page.loadEventFired') loaded?.();
    if (waiting.has(msg.id)) {
      const { resolve, reject } = waiting.get(msg.id);
      waiting.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    waiting.set(++id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  await send('Page.enable');
  await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
  for (const { width, height, path, source, transparent } of brand.exportsPng) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    let url = pathToFileURL(join(ROOT, source)).href;
    if (source.endsWith('.svg')) {
      const wrapper = join(work, `${id}.html`);
      writeFileSync(wrapper, `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="icon.css"><img src="${url}" alt="">`);
      url = pathToFileURL(wrapper).href;
    }
    const complete = new Promise((resolve) => { loaded = resolve; });
    const nav = await send('Page.navigate', { url });
    if (nav.errorText) throw new Error(`${source}: ${nav.errorText}`);
    await Promise.race([complete, new Promise((_, reject) => {
      setTimeout(() => reject(new Error(`Timed out: ${source}`)), 10000).unref();
    })]);
    const ready = await send('Runtime.evaluate', {
      expression: `Promise.all([document.fonts.ready, ...Array.from(document.images, i => i.decode())]).then(() => {
        if ([...document.fonts].some(f => f.status === 'error')) throw Error('Missing font');
        return document.documentElement.scrollWidth === innerWidth && document.documentElement.scrollHeight === innerHeight;
      })`,
      awaitPromise: true, returnByValue: true,
    });
    if (!ready.result?.value) throw new Error(`Content failed to load or overflowed: ${source}`);
    const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 } });
    const raw = Buffer.from(shot.data, 'base64');
    const png = decodePng(raw);
    if (png.width !== width || png.height !== height) throw new Error(`Wrong dimensions for ${source}`);
    if (transparent) {
      if (png.channels !== 4 || png.at(0, 0)[3] !== 0) throw new Error(`No transparency: ${source}`);
      writeFileSync(join(ROOT, path), raw);
    } else {
      const rgb = Buffer.alloc(width * height * 3);
      for (let i = 0; i < width * height; i++) {
        if (png.channels === 4 && png.pixels[i * 4 + 3] !== 255) throw new Error(`${source} has see-through pixels`);
        png.pixels.copy(rgb, i * 3, i * png.channels, i * png.channels + 3);
      }
      writeFileSync(join(ROOT, path), encodePngRgb(width, height, rgb));
    }
    console.log(`wrote ${path}`);
  }
  writeFileSync(join(ROOT, 'src/exports.json'), JSON.stringify({ sha256: fingerprints(exportPaths(brand)) }, null, 2) + '\n');
  socket.close();
} finally {
  chrome.kill();
  await sleep(300);
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
