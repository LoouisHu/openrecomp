/**
 * Renders the /ad film to an MP4 (static/ad/recomp.mp4), its soundtrack for the player (static/ad/music.mp3) and
 * the link-preview image (static/ad/og.png), frame by frame in headless Chromium, with the soundtrack the page
 * synthesizes itself (ad.js renderMusic). Needs chromium and ffmpeg.
 *
 *   node scripts/render-ad.ts                    # MP4 (1080×1920, 30 fps) + music.mp3 + og.png
 *   node scripts/render-ad.ts --music            # only music.mp3
 *   node scripts/render-ad.ts --stills 3,12.5    # only PNG stills of those moments, into $TMPDIR/recomp-ad-stills
 *   node scripts/render-ad.ts --fps 24 --out /tmp/x.mp4
 *
 * It starts its own server on a free port with a throwaway data folder, so nothing touches real data.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const FPS = Number(opt('fps') ?? 30);
const OUT = path.resolve(opt('out') ?? path.join(ROOT, 'static/ad/recomp.mp4'));
const STILLS = opt('stills');
const MUSIC_ONLY = args.includes('--music');
const CHROME = process.env.CHROME ?? ['/usr/bin/chromium', '/usr/bin/google-chrome', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));
if (!CHROME) throw new Error('chromium not found (set CHROME=/path/to/chrome)');

// A private server for the page.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'recomp-ad-'));
process.env.RECOMP_DB = ':memory:';
process.env.RECOMP_DATA_DIR = tmp;
delete process.env.NODE_ENV;
const { createApp, init } = await import('../src/server.ts');
init();
const server = createApp();
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

// Chromium with the DevTools protocol.
const profile = path.join(tmp, 'chrome');
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--hide-scrollbars', '--mute-audio', '--force-device-scale-factor=1', '--force-color-profile=srgb', '--disable-gpu-vsync', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise<string>((resolve, reject) => {
  let buf = '';
  chrome.stderr!.on('data', (d: Buffer) => {
    buf += d.toString();
    const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
    if (m) resolve(m[1]!);
  });
  chrome.on('exit', (c) => reject(new Error(`chromium exited (${c})`)));
});
const port = new URL(wsUrl).port;
const target = (await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json()) as { webSocketDebuggerUrl: string };
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => {
  ws.onopen = r;
  ws.onerror = j;
});
let nextId = 1;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
ws.onmessage = (ev) => {
  const msg = JSON.parse(String(ev.data));
  const p = msg.id && pending.get(msg.id);
  if (!p) return;
  pending.delete(msg.id);
  if (msg.error) p.reject(new Error(msg.error.message));
  else p.resolve(msg.result);
};
const cdp = (method: string, params: Record<string, unknown> = {}): Promise<any> =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expression: string) => {
  const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
const open = async (url: string, width: number, height: number) => {
  await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url });
  for (let i = 0; i < 200; i++) {
    if (await evaluate('window.__ready === true').catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`page did not get ready: ${url}`);
};
const shot = async (format: 'png' | 'jpeg', clip?: { width: number; height: number }) => {
  const r = await cdp('Page.captureScreenshot', { format, quality: format === 'jpeg' ? 93 : undefined, ...(clip ? { clip: { x: 0, y: 0, scale: 1, ...clip } } : {}) });
  return Buffer.from(r.data, 'base64');
};

const run = (cmd: string, argv: string[]) =>
  new Promise<void>((resolve, reject) => spawn(cmd, argv, { stdio: 'inherit' }).on('exit', (c) => (c === 0 ? resolve() : reject(new Error(`${cmd} exited ${c}`)))));

await cdp('Page.enable');
await cdp('Runtime.enable');

try {
  await open(`${base}/ad?render=1`, 1080, 1920);
  const duration = Number(await evaluate("document.getElementById('stage').dataset.duration"));

  if (STILLS) {
    const dir = path.join(os.tmpdir(), 'recomp-ad-stills');
    fs.mkdirSync(dir, { recursive: true });
    for (const t of STILLS.split(',').map(Number)) {
      await evaluate(`window.__seek(${t})`);
      const file = path.join(dir, `t${String(t).replace('.', '_')}.png`);
      fs.writeFileSync(file, await shot('png', { width: 1080, height: 1920 }));
      console.log(file);
    }
  } else {
    // soundtrack
    console.log('▶ soundtrack');
    const wav = path.join(tmp, 'music.wav');
    fs.writeFileSync(wav, Buffer.from(await evaluate('window.__audioWav(48000)'), 'base64'));
    const mp3 = path.join(ROOT, 'static/ad/music.mp3');
    await run('ffmpeg', ['-y', '-loglevel', 'error', '-i', wav, '-c:a', 'libmp3lame', '-b:a', '192k', mp3]);
    console.log(`✓ ${path.relative(ROOT, mp3)}`);
  }
  if (!STILLS && !MUSIC_ONLY) {
    const wav = path.join(tmp, 'music.wav');
    // frames → ffmpeg
    const frames = Math.round(duration * FPS);
    console.log(`▶ ${frames} frames at ${FPS} fps → ${path.relative(ROOT, OUT)}`);
    const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-', '-i', wav, '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-preset', 'slow', '-crf', '24', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-tune', 'animation', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', '-shortest', OUT], { stdio: ['pipe', 'inherit', 'inherit'] });
    const done = new Promise<void>((resolve, reject) => ff.on('exit', (c) => (c === 0 ? resolve() : reject(new Error(`ffmpeg exited ${c}`)))));
    const started = Date.now();
    for (let f = 0; f < frames; f++) {
      await evaluate(`window.__seek(${(f / FPS).toFixed(5)})`);
      const img = await shot('jpeg', { width: 1080, height: 1920 });
      if (!ff.stdin!.write(img)) await new Promise((r) => ff.stdin!.once('drain', r));
      if (f % (FPS * 5) === 0) process.stdout.write(`  ${Math.round((f / frames) * 100)}% (${Math.round((Date.now() - started) / 1000)} s)\n`);
    }
    ff.stdin!.end();
    await done;
    console.log(`✓ ${path.relative(ROOT, OUT)} (${(fs.statSync(OUT).size / 1024 / 1024).toFixed(1)} MB)`);

    // link-preview image
    await open(`${base}/ad?poster=1`, 1200, 630);
    const og = path.join(ROOT, 'static/ad/og.png');
    fs.writeFileSync(og, await shot('png', { width: 1200, height: 630 }));
    console.log(`✓ ${path.relative(ROOT, og)}`);
  }
} finally {
  ws.close();
  chrome.kill();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
