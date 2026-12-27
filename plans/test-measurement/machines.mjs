// The result file of each machine: read here and from GitHub, checked, and sent as a pull request.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, hostname, totalmem } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = 'worca-org/worca';
const BASE = 'docs/test-measurement';
const FOLDER = 'plans/test-measurement/machines';
const HERE = dirname(fileURLToPath(import.meta.url));
const DIR = join(HERE, 'machines');
const SYSTEMS = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' };
const SYSTEM = SYSTEMS[process.platform] ?? process.platform;
const ID = `${SYSTEM.toLowerCase()}-${createHash('sha256').update(hostname()).digest('hex').slice(0, 6)}`;
export const myFile = join(DIR, `${ID}.json`);
// Raise it when a change to the command makes older red tests not comparable.
const METHOD = 2;

const options = { encoding: 'utf8', cwd: HERE, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } };
const git = (...a) => execFileSync('git', a, options);
const gh = (...a) => execFileSync('gh', a, options).trim();

const text = (v) => typeof v === 'string' && v.length < 1000;
const number = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const sound = (m) => [m.system, m.cpu, m.node, m.date, m.old, m.small].every(text) && [m.cores, m.memoryGb].every(number)
  && Array.isArray(m.runs) && m.runs.every((r) => ['before', 'after'].includes(r.suite) && [r.tests, r.minutes, r.computerMinutes].every(number) && Array.isArray(r.red) && r.red.every(text))
  && Object.entries(m.bugs).every(([n, b]) => /^\d+$/.test(n) && ['caught', 'missed'].includes(b.result))
  && Array.isArray(m.tdd ?? []) && (m.tdd ?? []).every((t) => text(t.task) && ['with', 'without'].includes(t.arm) && typeof t.passed === 'boolean' && text(t.model) && [t.testsLeft, t.costUsd, t.minutes].every(number));

export function readMine({ old, small }) {
  const cpu = cpus();
  const info = { system: SYSTEM, cpu: cpu[0].model.trim(), cores: cpu.length, memoryGb: Math.round(totalmem() / 2 ** 30), node: process.version, date: new Date().toISOString().slice(0, 10), method: METHOD, old, small, runs: [], bugs: {}, tdd: [] };
  if (!existsSync(myFile)) return info;
  const saved = JSON.parse(readFileSync(myFile, 'utf8'));
  const same = saved.method === METHOD && saved.old === old && saved.small === small;
  return { ...info, ...(same ? { runs: saved.runs, bugs: saved.bugs } : {}), tdd: saved.tdd ?? [] };
}

export function saveMine(info) {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(myFile, `${JSON.stringify(info, null, 2)}\n`);
}

// Files on the measurement branch, then the ones people sent, then this folder: the last one wins.
export function collect() {
  const found = new Map(); const add = (name, body, where) => {
    try { const m = JSON.parse(body); if (!sound(m)) throw new Error('unexpected content'); found.set(name, { ...m, tdd: m.tdd ?? [] }); } catch (e) { console.log(`Left out ${name} from ${where}: ${e.message}`); }
  };
  try {
    const url = `https://github.com/${REPO}.git`;
    const heads = git('ls-remote', url, `refs/heads/${BASE}`, 'refs/heads/measurement/*').trim().split('\n').filter(Boolean).map((l) => l.split('\t')).sort(([, a], [, b]) => Number(a.includes('/measurement/')) - Number(b.includes('/measurement/')));
    if (heads.length) git('fetch', '-q', '--no-tags', '--no-write-fetch-head', url, ...heads.map(([sha]) => sha));
    for (const [sha, ref] of heads) {
      const files = git('ls-tree', '--name-only', '--full-tree', sha, `${FOLDER}/`).split('\n').filter((f) => f.endsWith('.json'));
      const own = ref.startsWith('refs/heads/measurement/') ? files.filter((f) => f.endsWith(`/${ref.split('/').at(-1)}.json`)) : files;
      for (const f of own) add(f.split('/').at(-1), git('show', `${sha}:${f}`), ref);
    }
  } catch (e) { console.log(`Could not read the results on GitHub, using only the files here: ${e.message.split('\n')[0]}`); }
  for (const f of existsSync(DIR) ? readdirSync(DIR).filter((n) => n.endsWith('.json')) : []) add(f, readFileSync(join(DIR, f), 'utf8'), 'machines/');
  return [...found].sort(([a], [b]) => a.localeCompare(b)).map(([, m]) => m);
}

// Opens or updates one draft pull request with this machine's file. Works through GitHub, so no branch changes here.
export function send() {
  if (!existsSync(myFile)) throw new Error('There is no result on this machine yet. Run the measurement first.');
  const m = JSON.parse(readFileSync(myFile, 'utf8'));
  if (!Object.keys(m.bugs).length && !m.tdd?.length) throw new Error('The measurement on this machine has not finished yet.');
  try { gh('auth', 'status'); } catch { throw new Error(`This needs a signed-in gh. Without it, send this file by hand: ${myFile}`); }
  const branch = `measurement/${ID}`; const path = `${FOLDER}/${ID}.json`;
  const has = (...a) => { try { return gh(...a); } catch (e) { if (/404/.test(String(e.stderr))) return ''; throw e; } };
  if (!has('api', `repos/${REPO}/git/ref/heads/${branch}`, '--jq', '.object.sha')) {
    const sha = gh('api', `repos/${REPO}/git/ref/heads/${BASE}`, '--jq', '.object.sha');
    gh('api', `repos/${REPO}/git/refs`, '-f', `ref=refs/heads/${branch}`, '-f', `sha=${sha}`);
  }
  const before = has('api', `repos/${REPO}/contents/${path}?ref=${branch}`, '--jq', '.sha');
  // Without [skip ci] every result would start the full CI.
  gh('api', '-X', 'PUT', `repos/${REPO}/contents/${path}`, '-f', `message=docs(plans): add the measurement from ${ID} [skip ci]`, '-f', `branch=${branch}`, '-f', `content=${Buffer.from(JSON.stringify(m, null, 2) + '\n').toString('base64')}`, ...(before ? ['-f', `sha=${before}`] : []));
  const open = gh('pr', 'list', '-R', REPO, '--head', branch, '--state', 'open', '--json', 'url', '--jq', '.[0].url // ""');
  return open || gh('pr', 'create', '-R', REPO, '--draft', '--base', BASE, '--head', branch, '--title', `[Measurement only] Test results from ${m.system}, ${m.cores} cores`, '--body', 'Adds one result file for the test measurement. It goes into the measurement branch, never into dev.');
}
