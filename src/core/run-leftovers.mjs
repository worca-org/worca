import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { readdir, readFile, readlink } from 'node:fs/promises';
import { dirname, join, basename } from 'node:path';
import { pathInside } from './fs-scope.mjs';
import { readUiInstance } from './ui-instance.mjs';
import { firstLine } from '../shared/error-text.mjs';

const GRACE_MS = 5000;
const POLL_MS = 100;
const CMD_OPTS = { encoding: 'utf8', timeout: 10_000, maxBuffer: 64 * 1024 * 1024 };

const output = (cmd, args, { accept = () => false } = {}) => new Promise((done, fail) => {
  execFile(cmd, args, CMD_OPTS, (err, out, stderr) => { if (err && !accept(err, out, stderr)) fail(err); else done(out); });
});

const someProcessesEnded = (err, out, stderr) => err.code === 1 && Boolean(out || !stderr);

const psRow = (line) => {
  const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
  return m ? { pid: Number(m[1]), ppid: Number(m[2]), text: m[3].trimEnd() } : null;
};

export function parsePsEnv(plain, withEnv) {
  const commands = new Map(plain.split('\n').map(psRow).filter(Boolean).map((r) => [r.pid, r.text]));
  return withEnv.split('\n').map(psRow).filter(Boolean).flatMap(({ pid, ppid, text }) => {
    const command = commands.get(pid);
    if (command === undefined || !text.startsWith(command)) return [];
    const env = text.slice(command.length);
    const at = env.lastIndexOf(' TMPDIR=');
    return [{ pid, ppid, tmp: at < 0 ? '' : env.slice(at + ' TMPDIR='.length) }];
  });
}

async function linuxRows() {
  const pids = (await readdir('/proc')).filter((n) => /^\d+$/.test(n));
  const rows = await Promise.all(pids.map(async (n) => {
    try {
      const stat = await readFile(`/proc/${n}/stat`, 'utf8');
      const env = (await readFile(`/proc/${n}/environ`, 'utf8').catch(() => '')).split('\0');
      return {
        pid: Number(n),
        ppid: Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]),
        tmp: env.find((e) => e.startsWith('TMPDIR='))?.slice('TMPDIR='.length) || '',
      };
    } catch { return null; }
  }));
  return rows.filter(Boolean);
}

async function listProcesses() {
  if (process.platform === 'linux') return linuxRows();
  if (process.platform !== 'darwin') return [];
  const columns = ['-ww', '-o', 'pid=,ppid=,command='];
  return parsePsEnv(...await Promise.all([output('ps', ['-A', ...columns]), output('ps', ['-A', '-E', ...columns])]));
}

async function workingFolders(pids) {
  if (process.platform === 'linux') {
    return new Map(await Promise.all(pids.map(async (pid) => [pid, (await readlink(`/proc/${pid}/cwd`).catch(() => '')).replace(/ \(deleted\)$/, '')])));
  }
  const found = new Map();
  let pid = null;
  for (const line of (await output('lsof', ['-a', '-d', 'cwd', '-p', pids.join(','), '-Fpn'], { accept: someProcessesEnded })).split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1));
    else if (line[0] === 'n') found.set(pid, line.slice(1));
  }
  return found;
}

function bothSpellings(runRoot) {
  try { return [...new Set([runRoot, join(realpathSync(dirname(runRoot)), basename(runRoot))])]; } catch { return [runRoot]; }
}

function sparedBy(keep, rows, marked) {
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const spared = new Set();
  const families = new Set();
  for (const pid of keep) {
    for (let p = pid; p > 0 && !spared.has(p); p = byPid.get(p)?.ppid ?? 0) spared.add(p);
    if (marked.has(pid)) families.add(pid);
  }
  for (let size = -1; size !== families.size;) {
    size = families.size;
    for (const r of rows) if (families.has(r.ppid)) families.add(r.pid);
  }
  return new Set([...spared, ...families]);
}

const defaultKill = (pid, sig) => { try { process.kill(pid, sig); } catch {} };

// Why: A browser or a server that an agent opened for a person also inherits TMPDIR, and killing it would lose their work:
// only a process that works inside the run's folder as well is a leftover.
export async function stopRunLeftovers(runRoot, scratchDir, { keep = [process.pid, readUiInstance()?.pid], list = listProcesses,
  cwds = workingFolders, kill = defaultKill, graceMs = GRACE_MS } = {}) {
  const roots = bothSpellings(runRoot);
  const scratches = roots.map((r) => join(r, basename(scratchDir)));
  const ofRun = (tmp) => scratches.some((d) => tmp.startsWith(d) && /^(?:$|[/\s])/.test(tmp.slice(d.length)));
  const find = async () => {
    const rows = await list();
    const marked = new Set(rows.filter((r) => ofRun(r.tmp)).map((r) => r.pid));
    const spared = sparedBy(keep.filter(Number.isInteger), rows, marked);
    const pids = [...marked].filter((pid) => !spared.has(pid));
    if (!pids.length) return [];
    const at = await cwds(pids);
    return pids.filter((pid) => at.get(pid) && roots.some((r) => pathInside(r, at.get(pid))));
  };
  const findOrWarn = () => find().catch((err) => {
    console.warn(`[worca] could not look for processes left behind in ${runRoot}, some may keep running: ${firstLine(err?.message || String(err))}`);
    return [];
  });
  const stopped = new Set();
  const signal = (pids, sig) => { for (const pid of pids) { stopped.add(pid); kill(pid, sig); } };
  let left = await findOrWarn();
  signal(left, 'SIGTERM');
  for (const end = Date.now() + graceMs; left.length && Date.now() < end;) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    left = await find().catch(() => left);
  }
  if (left.length) signal(await findOrWarn(), 'SIGKILL');
  return [...stopped];
}
