#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path, { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SHOT_DIR = 'docs/changelog/shots/unreleased/runs-redesign';
export const SURFACES = ['runs', 'run', 'group', 'card'];

export function shotPlan() {
  const out = [];
  for (const surface of SURFACES) for (const phase of ['before', 'after']) for (const theme of ['light', 'dark']) for (const width of [1440, 375]) {
    out.push({ surface, phase, theme, width, mobile: width === 375, height: width === 375 ? 812 : 900,
      file: `${SHOT_DIR}/${surface}-${phase}-${theme}-${width}.jpg` });
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function openChrome() {
  const CHROME_PATHS = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium-browser', '/usr/bin/chromium'];
  const CHROME = process.env.CHROME_BIN || CHROME_PATHS.find((p) => existsSync(p)) || CHROME_PATHS[0];
  if (!existsSync(CHROME)) throw new Error(`no Chrome at ${CHROME} - set CHROME_BIN`);
  const SANDBOX = process.env.CHROME_NO_SANDBOX === '1' || process.getuid?.() === 0 ? ['--no-sandbox', '--disable-dev-shm-usage'] : [];
  const PORT = Number(process.env.CDP_PORT || 9338);
  const profile = await mkdtemp(path.join(tmpdir(), 'worca-shots-profile-'));
  const chrome = spawn(CHROME, ['--headless=new', ...SANDBOX, `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
    '--window-size=1440,900', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', 'about:blank'],
  { stdio: ['ignore', 'pipe', 'pipe'] });
  let wsUrl = null;
  const deadline = Date.now() + 60_000;
  while (!wsUrl && Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) wsUrl = page.webSocketDebuggerUrl; else await sleep(200);
    } catch { await sleep(250); }
  }
  if (!wsUrl) { chrome.kill('SIGKILL'); throw new Error('no devtools target after 60s'); }
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let msgId = 0; const pending = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id != null) { const p = pending.get(m.id); pending.delete(m.id); if (p) (m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result)); }
  };
  function cdp(method, params = {}, ms = 15000) {
    const id = ++msgId;
    return new Promise((res, rej) => {
      const to = setTimeout(() => { pending.delete(id); rej(new Error(`CDP TIMEOUT ${method}`)); }, ms);
      pending.set(id, { res: (v) => { clearTimeout(to); res(v); }, rej: (er) => { clearTimeout(to); rej(er); } });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async function close() {
    try { ws.close(); } catch {}
    chrome.kill('SIGKILL');
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  }
  return { cdp, close };
}

async function main(argv) {
  const arg = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : null; };
  const phase = arg('--phase');
  const base = arg('--base');
  if (!['before', 'after'].includes(phase) || !base || !arg('--routes')) {
    console.error('usage: --phase before|after --base URL --routes routes.json'); process.exit(2);
  }
  const routes = JSON.parse(readFileSync(arg('--routes'), 'utf8'));
  const { cdp, close } = await openChrome();
  try {
    await cdp('Page.enable');
    let n = 0;
    for (const s of shotPlan().filter((x) => x.phase === phase)) {
      await cdp('Emulation.setDeviceMetricsOverride', { width: s.width, height: s.height, deviceScaleFactor: 2, mobile: s.mobile });
      await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: s.theme }] });
      await cdp('Page.navigate', { url: `${base}/?shot=${++n}${routes[s.surface]}` });
      await sleep(1500);
      await cdp('Runtime.evaluate', { expression: `document.documentElement.dataset.theme=${JSON.stringify(s.theme)};0` });
      await sleep(800);
      const { data } = await cdp('Page.captureScreenshot', { format: 'jpeg', quality: 80 });
      mkdirSync(dirname(s.file), { recursive: true });
      writeFileSync(s.file, Buffer.from(data, 'base64'));
      process.stderr.write(`${s.file}\n`);
    }
  } finally { await close(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
