import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { writeFileAtomicSync } from './fs-atomic.mjs';

export const agentGroupsDir = (home) => join(home, 'agent-groups');

let cachedBootId;
export function currentBootId() {
  if (cachedBootId === undefined) {
    try { cachedBootId = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() || null; } catch { cachedBootId = null; }
  }
  return cachedBootId;
}

export function processStartTicks(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // Why: The process name can hold spaces and brackets: count the fields only after its last ')'.
    const v = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[22 - 3]);
    return Number.isSafeInteger(v) ? v : null;
  } catch { return null; }
}

export function createGroupTracker({ dir, ownerPid = process.pid, bootId = currentBootId, now = Date.now, startTicks = processStartTicks }) {
  const rows = new Map();
  let ownerTicks;
  const fileOf = () => join(dir(), `${ownerPid}.json`);
  const write = () => {
    try {
      const file = fileOf();
      if (!rows.size) { rmSync(file, { force: true }); return; }
      mkdirSync(dir(), { recursive: true });
      writeFileAtomicSync(file, JSON.stringify([...rows.values()]));
    } catch {}
  };
  return {
    add(pgid, { bin = null } = {}) {
      if (ownerTicks === undefined) ownerTicks = startTicks(ownerPid);
      rows.set(pgid, { pgid, ownerPid, bootId: bootId(), startTicks: startTicks(pgid), ownerStartTicks: ownerTicks, startedAt: now(), bin });
      write();
    },
    delete(pgid) {
      if (rows.delete(pgid)) write();
    },
    clear() {
      if (!rows.size) return;
      rows.clear();
      write();
    },
  };
}

const defaultAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
async function defaultGroupLeader(pid) {
  const r = spawnSync('ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' });
  return r.status === 0 && Number(r.stdout.trim()) === pid;
}
const defaultKill = (pgid) => { try { process.kill(-pgid, 'SIGKILL'); } catch {} };

export async function reapAgentGroups({ dir, ownerPid = process.pid, bootId = currentBootId(),
  isAlive = defaultAlive, isGroupLeader = defaultGroupLeader, kill = defaultKill, startTicks = processStartTicks } = {}) {
  const sameProcess = (pid, ticks) => isAlive(pid) && (ticks == null || startTicks(pid) === ticks);
  let names = [];
  try { names = readdirSync(dir); } catch { return { reaped: 0, files: 0 }; }
  let reaped = 0;
  let files = 0;
  for (const name of names) {
    const m = /^(\d+)\.json$/.exec(name);
    if (!m) continue;
    const owner = Number(m[1]);
    if (owner === ownerPid) continue;
    const file = join(dir, name);
    let list = [];
    try { const rows = JSON.parse(readFileSync(file, 'utf8')); if (Array.isArray(rows)) list = rows; } catch {}
    const sameBoot = (r) => !bootId || !r?.bootId || r.bootId === bootId;
    const fromEarlierBoot = list.length > 0 && !list.some(sameBoot);
    if (!fromEarlierBoot && sameProcess(owner, list[0]?.ownerStartTicks)) continue;
    for (const r of list) {
      const pgid = Number(r?.pgid);
      if (!Number.isSafeInteger(pgid) || pgid <= 1 || !sameBoot(r)) continue;
      try {
        if (sameProcess(pgid, r.startTicks) && await isGroupLeader(pgid)) { kill(pgid); reaped++; }
      } catch {}
    }
    try { rmSync(file, { force: true }); files++; } catch {}
  }
  return { reaped, files };
}

export async function reapAgentGroupsAtBoot({ home, log = console.log, error = console.error, ...opts }) {
  try {
    const r = await reapAgentGroups({ dir: agentGroupsDir(home()), ...opts });
    if (r.reaped) log(`[worca-ui] stopped ${r.reaped} orphaned agent process group(s) left by a process that was killed`);
    return r;
  } catch (err) {
    error(`[worca-ui] agent process-group sweep failed: ${err?.message || err}`);
    return { reaped: 0, files: 0 };
  }
}
