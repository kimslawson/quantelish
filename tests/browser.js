// The little that's needed to drive Chrome with no dependencies: a file server, and pages
// that each get their own private storage, so tests can run side by side.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, extname, normalize } from 'node:path';

const CHROME = process.env.CHROME || {
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  linux: 'google-chrome', win32: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
}[process.platform];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launch(root) {
  const server = createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\]|\.\.)+/, '') || 'index.html';
    try {
      const body = await readFile(join(root, path));
      res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'application/octet-stream' }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/`;

  const dir = await mkdtemp(join(tmpdir(), 'quantelish-test-'));
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--hide-scrollbars',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', 'about:blank']);
  const ws = new WebSocket(await new Promise((resolve, reject) => {
    let out = '';
    chrome.stderr.on('data', (d) => { const m = /ws:\/\/\S+/.exec(out += d); if (m) resolve(m[0]); });
    chrome.on('error', () => reject(new Error(`Can't start Chrome at ${CHROME}. Set CHROME to its path.`)));
    chrome.on('exit', () => reject(new Error('Chrome closed before it was ready')));
  }));
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0;
  const waiting = new Map(), listeners = new Map();
  ws.addEventListener('message', ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result); }
    else listeners.get(m.sessionId)?.(m);
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    waiting.set(++id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });

  async function page({ width = 1366, height = 1000 } = {}) {
    const { browserContextId } = await send('Target.createBrowserContext');
    const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId, newWindow: true });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const cdp = (m, p) => send(m, p, sessionId), errors = [];
    listeners.set(sessionId, ({ method, params: p }) => {
      if (method === 'Runtime.exceptionThrown') errors.push(p.exceptionDetails.exception?.description || p.exceptionDetails.text);
      if (method === 'Runtime.consoleAPICalled' && p.type === 'error') errors.push(p.args.map((a) => a.value ?? a.description).join(' '));
    });
    const run = async (expression) => {
      const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    const until = async (expression, what = expression) => {
      for (const end = Date.now() + 8000; Date.now() < end; await sleep(20)) if (await run(expression).catch(() => false)) return;
      throw new Error('timed out waiting for ' + what);
    };
    const size = async (w, h = height) => { await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: false }); await sleep(150); };
    const mouse = (type, x, y) => cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    const open = async () => { await cdp('Page.navigate', { url }); await until(`document.readyState === 'complete' && !!window.quantelish && !quantelish.busy`, 'the app to start'); };
    const p = {
      errors, run, until, size, open, cdp,
      async drag(...pts) {
        await mouse('mousePressed', ...pts[0]);
        for (const q of pts.slice(1)) await mouse('mouseMoved', ...q);
        await mouse('mouseReleased', ...pts.at(-1));
      },
      async clickAt(x, y) { await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); },
      // a real click, at the middle of the element (or `at` across it), scrolled into view first
      async click(sel, at = 0.5) {
        const b = await run(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null;
          if (e.closest('#mid')) e.scrollIntoView({ inline: 'nearest', block: 'nearest' });
          const r = e.getBoundingClientRect(); return [r.x + r.width * ${at}, r.y + r.height / 2]; })()`);
        if (!b) throw new Error('nothing to click: ' + sel);
        await p.clickAt(...b);
      },
      async type(text, key) {
        await cdp('Input.insertText', { text });
        await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: { Enter: 13, Escape: 27 }[key] });
      },
      async heap() {
        await cdp('HeapProfiler.collectGarbage');
        const { metrics } = await cdp('Performance.getMetrics');
        return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
      },
      close: () => send('Target.disposeBrowserContext', { browserContextId }),
    };
    await cdp('Runtime.enable'); await cdp('Page.enable'); await cdp('Performance.enable');
    await size(width); await open();
    return p;
  }

  async function close() {
    server.close(); ws.close();
    const gone = new Promise((r) => chrome.on('exit', r));
    chrome.kill(); await gone;
    await rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
  return { page, close };
}
