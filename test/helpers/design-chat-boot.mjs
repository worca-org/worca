import { rm } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { WebSocket } from 'ws';
import { _resetForTests as closeDbForTests } from '../../src/core/db.mjs';
import { tmpDir } from './tmp.mjs';
import { sleep, waitFor as pollFor } from './wait.mjs';

const JSONH = { 'Content-Type': 'application/json' };
const ENV_KEYS = ['WORCA_HOME', 'HOME', 'USERPROFILE', 'WORCA_MOCK', 'WORCA_FLAGS'];
const WAIT_MS = process.platform === 'win32' ? 60000 : 10000;

function gitInit(dir) {
  const g = (a) => spawnSync('git', a, { cwd: dir });
  g(['init', '-q', '-b', 'main']); g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
  writeFileSync(join(dir, 'README.md'), '# x\n');
  g(['add', '-A']); g(['commit', '-qm', 'init']);
}

export async function bootDesignChat(after) {
  const origCwd = process.cwd();
  const prev = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  const sockets = [];
  let mod = null;
  let srv = null;
  const cwdSandbox = tmpDir('worca-cc-designchat-cwd-');
  const homeDir = tmpDir('worca-cc-designchat-');

  after(async () => {
    for (const ws of sockets) { try { ws.terminate(); } catch {} }
    if (mod) {
      for (const [, job] of mod._testing.askJobs) { try { job.turn?.stop?.(); } catch {} }
      for (const r of mod._testing.ctx.runs.values()) { try { r.orch?.stop?.(); } catch {} }
      mod._testing.ctx.runs.clear();
      if (mod._testing.ctx.designBuilds) { mod._testing.ctx.designBuilds.pauseAll(); await mod._testing.ctx.designBuilds.settled(); }
    }
    if (srv) {
      await Promise.race([
        new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }),
        new Promise((r) => { const t = setTimeout(r, 500); t.unref?.(); }),
      ]);
    }
    for (const k of ENV_KEYS) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
    process.chdir(origCwd);
    closeDbForTests();
    // Why: A stopped turn still writes here for a moment: a plain rm would fail the file now and then.
    const reap = (dir) => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => {});
    await reap(cwdSandbox);
    await reap(homeDir);
  });

  gitInit(cwdSandbox);
  process.chdir(cwdSandbox);
  // Why: settings.json lives under HOME, not WORCA_HOME: without HOME here a test reads the real one.
  Object.assign(process.env, { WORCA_HOME: homeDir, HOME: homeDir, USERPROFILE: homeDir, WORCA_MOCK: '1', WORCA_FLAGS: 'design' });
  closeDbForTests();
  mod = await import('../../ui/server.mjs');
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const base = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  async function call(method, path, body, headers = {}) {
    const r = await fetch(`${base}${path}`, {
      method,
      headers: { ...(body === undefined ? {} : JSONH), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await r.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    return { status: r.status, body: parsed };
  }

  function openWs(onFrame) {
    const ws = new WebSocket(wsUrl, { headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' } });
    sockets.push(ws);
    ws.on('message', (d) => {
      let frame;
      try { frame = JSON.parse(String(d)); } catch { return; }
      onFrame(frame);
    });
    return new Promise((res, rej) => { ws.once('open', () => res(ws)); ws.once('error', rej); });
  }

  const waitFor = (fn, ms = WAIT_MS) => pollFor(fn, { timeout: ms, step: 15 });
  const waitFrame = (frames, pred, ms = WAIT_MS) => waitFor(() => frames.find(pred), ms);

  async function settled(threadId) {
    for (let i = 0; i < 600; i++) {
      const s = await call('GET', `/api/ask/threads/${threadId}`);
      if (!s.body?.inFlight) return s.body;
      await sleep(15);
    }
    throw new Error('the turn never settled');
  }

  return { base, call, openWs, waitFrame, waitFor, settled, homeDir, mod };
}
