// Renders promo.html to ../mind-promo.gif and ../mind-promo.mp4. Needs ffmpeg and Google Chrome (or CHROME=<path>).
// node docs/assets/promo/render.mjs            the GIF and the video
// node docs/assets/promo/render.mjs 3 8.5      only those moments, as PNG files in the temp folder
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const FPS = 15;
const here = dirname(fileURLToPath(import.meta.url));
const dir = await mkdtemp(join(tmpdir(), 'mind-promo-'));
const chrome = spawn(process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${join(dir, 'profile')}`, '--hide-scrollbars', '--no-first-run', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const moments = process.argv.slice(2).map(Number);

try {
  const port = await new Promise((done, fail) => {
    let text = '';
    chrome.on('error', fail);
    chrome.on('exit', () => fail(new Error(`Chrome ended: ${text}`)));
    chrome.stderr.on('data', (d) => { const m = /ws:\/\/[^:]+:(\d+)\//.exec((text += d)); if (m) done(m[1]); });
  });
  const page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let next = 0;
  const waiting = new Map();
  ws.addEventListener('message', (m) => { const r = JSON.parse(m.data); waiting.get(r.id)?.(r); waiting.delete(r.id); });
  const send = (method, params = {}) => new Promise((done, fail) => { const id = ++next; waiting.set(id, (r) => (r.error ? fail(new Error(`${method}: ${r.error.message}`)) : done(r.result))); ws.send(JSON.stringify({ id, method, params })); });
  const run = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;

  await send('Emulation.setDeviceMetricsOverride', { width: 960, height: 540, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${pathToFileURL(join(here, 'promo.html'))}?still` });
  while (!(await run('typeof draw === "function" && document.readyState === "complete"'))) await new Promise((r) => setTimeout(r, 50));
  const times = moments.length > 0 ? moments : Array.from({ length: Math.round((await run('duration')) * FPS) }, (_, i) => i / FPS);
  for (const [i, t] of times.entries()) {
    await run(`draw(${t})`);
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(dir, `f${String(i).padStart(4, '0')}.png`), Buffer.from(data, 'base64'));
  }
  if (moments.length > 0) console.log(dir);
  else {
    const input = ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', join(dir, 'f%04d.png')];
    execFileSync('ffmpeg', [...input, '-filter_complex', 'split[a][b];[a]palettegen=max_colors=64:stats_mode=full[p];[b][p]paletteuse=dither=none:diff_mode=rectangle', '-loop', '0', join(here, '..', 'mind-promo.gif')]);
    execFileSync('ffmpeg', [...input, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-movflags', '+faststart', join(here, '..', 'mind-promo.mp4')]);
  }
} finally {
  chrome.removeAllListeners('exit');
  const gone = new Promise((r) => chrome.once('exit', r));
  chrome.kill();
  await gone;
  await rm(moments.length > 0 ? join(dir, 'profile') : dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
