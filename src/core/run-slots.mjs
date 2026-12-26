import { mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { worcaHome } from './projects.mjs';
import { processAlive } from './ui-instance.mjs';
import { sleep } from './async-util.mjs';

const slotDir = () => join(worcaHome(), 'run-slots');
const POLL_MS = 2000;

export function liveRunSlots() {
  let names;
  try { names = readdirSync(slotDir()).filter((n) => n.endsWith('.json')); } catch { return []; }
  const live = [];
  for (const n of names) {
    const file = join(slotDir(), n);
    let s;
    // Why: Another process may be writing this file now: a throw or a delete here would break its slot.
    try { s = JSON.parse(readFileSync(file, 'utf8')); } catch { continue; }
    // Why: Another process may have removed it first; a throw here would end this run's start.
    if (!processAlive(s?.pid)) { try { unlinkSync(file); } catch {} continue; }
    live.push(s);
  }
  return live.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export async function acquireRunSlot({ id, max, signal, check, onWait, pollMs = POLL_MS }) {
  const file = join(slotDir(), `${id}.json`);
  // Why: A throw here would skip the rest of the run's close, the commit of its work included.
  const release = () => { try { unlinkSync(file); } catch {} };
  let waited = false;
  for (;;) {
    check?.();
    const others = liveRunSlots().filter((s) => s.id !== id);
    if (others.length < max) {
      mkdirSync(slotDir(), { recursive: true });
      writeFileSync(file, JSON.stringify({ id, pid: process.pid, at: Date.now() }));
      // Why: Another process can take the last slot at the same moment: count again after the write.
      // Why: Two processes can claim the last slot at once: without this second look both would run.
      if (liveRunSlots().findIndex((s) => s.id === id) < max) return { release, waited };
      release();
    }
    waited = true;
    onWait?.(others.length);
    await sleep(pollMs, signal);
  }
}
