import { open, readFile, rm, stat, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { sleep } from '../async-util.mjs';
import { writeFileAtomic } from '../fs-atomic.mjs';

export const LOCK_STALE_MS = 2 * 60_000;
export const LOCK_HEARTBEAT_MS = 20_000;
const BREAK_STALE_MS = 30_000;

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

async function inspect(file, staleMs) {
  let raw;
  try { raw = await readFile(file, 'utf8'); } catch { return { stale: false, raw: null } }
  try {
    const { pid, at } = JSON.parse(raw);
    if (Number.isInteger(pid) && pid !== process.pid && !pidAlive(pid)) return { stale: true, raw };
    // Why: The pid of a dead holder can belong to another program by now, so the age counts as well.
    return { stale: Date.now() - Date.parse(at) > staleMs, raw };
  } catch {
    // Why: Empty or half a line: its creator may still be writing it, so only its age makes it stale.
    try { return { stale: Date.now() - (await stat(file)).mtimeMs > staleMs, raw }; } catch { return { stale: false, raw } }
  }
}

// Why: Two waiters see one dead lock: without `.break` the slower one deletes the new lock of the other.
async function breakStale(file, observed, mode) {
  const brk = `${file}.break`;
  let fh;
  try { fh = await open(brk, 'wx', mode); } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const st = await stat(brk).catch(() => null);
    if (st && Date.now() - st.mtimeMs > BREAK_STALE_MS) await rm(brk, { force: true });
    return false;
  }
  try {
    if ((await readFile(file, 'utf8').catch(() => null)) === observed) await rm(file, { force: true });
  } finally {
    await fh.close();
    await rm(brk, { force: true });
  }
  return true;
}

export async function acquireLock(file, { staleMs = LOCK_STALE_MS, heartbeatMs = LOCK_HEARTBEAT_MS, timeoutMs = 120_000, pollMs = 50, mode } = {}) {
  await mkdir(dirname(file), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  const token = randomBytes(8).toString('hex');
  const body = () => JSON.stringify({ pid: process.pid, token, at: new Date().toISOString() });
  for (;;) {
    try {
      const fh = await open(file, 'wx', mode);
      try { await fh.writeFile(body()).finally(() => fh.close()); } catch (err) {
        await rm(file, { force: true }).catch(() => {});
        throw err;
      }
      const ours = async () => {
        try { return JSON.parse(await readFile(file, 'utf8')).token === token; } catch { return false; }
      };
      let released = false;
      let beating = null;
      // Why: A beat that outlives release brings the lock back for minutes; release can wait for only one.
      const beat = setInterval(() => {
        if (released || beating) return;
        beating = ours()
          .then((y) => (y && !released ? writeFileAtomic(file, body(), { mode }) : null))
          .catch(() => {})
          .finally(() => { beating = null; });
      }, heartbeatMs);
      beat.unref?.();
      return async () => {
        if (released) return;
        released = true;
        clearInterval(beat);
        if (beating) await beating;
        if (await ours()) await rm(file, { force: true });
      };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const { stale, raw } = await inspect(file, staleMs);
      if (stale && raw != null && await breakStale(file, raw, mode)) continue;
      if (Date.now() > deadline) {
        throw Object.assign(new Error(`team metrics lock is busy: ${file}`), { code: 'LOCK_TIMEOUT' });
      }
      await sleep(pollMs + Math.floor(Math.random() * pollMs));
    }
  }
}

export async function withLock(file, fn, opts) {
  const release = await acquireLock(file, opts);
  try { return await fn(); } finally { await release(); }
}
