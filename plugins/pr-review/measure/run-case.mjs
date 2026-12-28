import { spawn as nodeSpawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main as writeTask } from '../ci/review-task.mjs';
import { main as exportVerdict } from '../ci/export-verdict.mjs';
import { pipelineDirOf } from '../ci/outcome.mjs';
import { issuesOfVerdict, scoreRow } from './score.mjs';

const APP_ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const HOST_TOKENS = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'AZURE_DEVOPS_EXT_PAT'];
const DEFAULT_TIMEOUT_MS = 30 * 60_000;
const HEAD_BRANCH = 'pr-review-measure';

export function silentEnv(env) {
  const out = { ...env, NO_COLOR: '1', GIT_TERMINAL_PROMPT: '0' };
  delete out.FORCE_COLOR;
  for (const k of Object.keys(out)) {
    if (HOST_TOKENS.includes(k) || k.startsWith('WORCA_GITHUB_') || k.startsWith('WORCA_ADO_')) delete out[k];
  }
  return out;
}

function exec(spawn, cmd, args, { env, timeoutMs } = {}) {
  return new Promise((done) => {
    let stdout = '';
    let stderr = '';
    let timer = null;
    let settled = false;
    const finish = (code, timedOut = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done({ code, stdout, stderr, timedOut });
    };
    let child;
    try { child = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true }); } catch (e) { stderr = String(e?.message ?? e); finish(127); return; }
    if (timeoutMs) {
      timer = setTimeout(() => {
        try { if (child.pid > 0) process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} }
        finish(255, true);
      }, timeoutMs);
    }
    child.stdout?.on('data', (d) => { stdout += d; });
    child.stderr?.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { stderr += String(e?.message ?? e); finish(127); });
    child.on('close', (code) => finish(code ?? 255));
  });
}

function lensesOf(pipelineDir) {
  try {
    const cycle = (n) => Number(/^pr-issues-cycle(\d+)\.json$/.exec(n)[1]);
    const name = readdirSync(pipelineDir).filter((n) => /^pr-issues-cycle\d+\.json$/.test(n)).sort((a, b) => cycle(a) - cycle(b)).at(-1);
    const list = JSON.parse(readFileSync(join(pipelineDir, name), 'utf8')).issues;
    return Object.fromEntries(list.filter((i) => i.id && i.lens).map((i) => [i.id, String(i.lens)]));
  } catch { return {}; }
}

function gateSkipOf(pipelineDir) {
  try {
    const cycle = (n) => Number(/^pr-scan-cycle(\d+)\.json$/.exec(n)[1]);
    const name = readdirSync(pipelineDir).filter((n) => /^pr-scan-cycle\d+\.json$/.test(n)).sort((a, b) => cycle(a) - cycle(b)).at(-1);
    const skip = JSON.parse(readFileSync(join(pipelineDir, name), 'utf8')).skip;
    return skip !== null && typeof skip === 'object' && typeof skip.reason === 'string' && skip.reason.length > 0;
  } catch { return false; }
}

export async function runCase(c, { worcaBin = 'worca', workflow, scratch, env = process.env, spawn = nodeSpawn, timeoutMs = DEFAULT_TIMEOUT_MS, worcaApp = APP_ROOT, tolerance, judgements } = {}) {
  const row = {
    id: c.id, kind: c.kind, pr: c.pr ?? null, evidence: Boolean(c.evidence), outcome: null, reason: null, runId: null, pipelineDir: null,
    costUsd: null, wallMs: 0, verdict: null, review: null, issues: [], warnings: [], error: null,
  };
  const end = (error) => { if (error) row.error = error; return scoreRow(row, c, { tolerance, judgements }); };
  const silent = silentEnv(env);
  const [bin, ...lead] = Array.isArray(worcaBin) ? worcaBin : String(worcaBin).trim().split(/\s+/);
  const worca = (args, opts = {}) => exec(spawn, bin, [...lead, ...args], { env: silent, ...opts });
  const dir = join(scratch, c.id);
  const repo = join(dir, 'repo');
  const git = (...args) => execFileSync('git', ['-c', 'maintenance.auto=false', '-c', 'gc.auto=0', ...args], { env: silent, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const tried = (...args) => { try { git(...args); return true; } catch { return false; } };

  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  if (c.evidence) {
    if (!existsSync(c.evidence)) return end(`evidence folder not found: ${c.evidence}`);
    if (!existsSync(join(c.evidence, 'evidence.json'))) return end(`evidence folder has no evidence.json: ${c.evidence}`);
  }
  const local = !c.repo.startsWith('https://');
  if (!tried('clone', '--quiet', '--no-checkout', ...(local ? ['--no-hardlinks'] : []), '--', c.repo, repo)) return end(`${c.repo} could not be cloned`);
  const commit = `${c.head}^{commit}`;
  if (!tried('-C', repo, 'cat-file', '-e', commit) && !(tried('-C', repo, 'fetch', '--quiet', 'origin', c.head) && tried('-C', repo, 'cat-file', '-e', commit))) {
    return end(`head ${c.head} not found in ${c.repo}`);
  }
  if (!tried('-C', repo, 'checkout', '--quiet', '-B', HEAD_BRANCH, c.head)) return end(`head ${c.head} could not be checked out`);
  if (!tried('-C', repo, 'fetch', '--quiet', 'origin', `+refs/heads/${c.base}:refs/remotes/origin/${c.base}`)) return end(`base ${c.base} not found in ${c.repo}`);

  const event = { pull_request: { number: 0, title: c.title, body: c.body ?? '', draft: false, base: { ref: c.base }, head: { sha: git('-C', repo, 'rev-parse', 'HEAD') } } };
  const task = join(dir, 'task.md');
  writeFileSync(join(dir, 'event.json'), JSON.stringify(event));
  if (await writeTask(['--worca-app', worcaApp, '--event', join(dir, 'event.json'), '--out', task, ...(c.evidence ? ['--evidence-dir', c.evidence] : [])]) !== 0) return end('the task text could not be written');

  const started = Date.now();
  const ran = await worca(['--project', repo, '--file', task, '--workflow', workflow, '--no-human', '--yes', '--no-checkout-settings', '--guardrails', 'confined'], { timeoutMs });
  row.wallMs = Date.now() - started;
  const log = join(dir, 'run.log');
  writeFileSync(log, `${ran.stdout}\n${ran.stderr}`);
  if (ran.timedOut) return end('timed out');

  await exportVerdict(['--worca-app', worcaApp, '--log', log, '--exit', String(ran.code), '--out', dir]);
  const outcome = JSON.parse(readFileSync(join(dir, 'outcome.json'), 'utf8'));
  row.outcome = outcome.outcome;
  row.reason = outcome.reason;
  row.pipelineDir = pipelineDirOf(ran.stdout);
  if (row.outcome === 'none' && row.pipelineDir && gateSkipOf(row.pipelineDir)) row.outcome = 'skipped';

  if (row.pipelineDir) {
    row.runId = /-([0-9a-f]{8})$/i.exec(basename(row.pipelineDir))?.[1]?.toLowerCase() ?? null;
    const shown = row.runId ? await worca(['runs', row.runId, '--json']) : { code: 1, stderr: 'the pipeline directory names no run id' };
    let cost;
    try { cost = shown.code === 0 ? JSON.parse(shown.stdout).costUsd : undefined; } catch {}
    if (typeof cost === 'number' && Number.isFinite(cost)) row.costUsd = cost;
    else row.warnings.push(`the cost could not be read: ${String(shown.stderr || 'worca runs gave no costUsd').trim().split('\n')[0]}`);
  }

  const verdictFile = join(dir, 'verdict.json');
  if (row.outcome !== 'verdict' || !existsSync(verdictFile)) return end();
  const rendered = await worca(['pr', 'post', '--verdict', verdictFile, '--dry-run', '--json']);
  let review;
  try { review = rendered.code === 0 ? JSON.parse(rendered.stdout).review : undefined; } catch {}
  if (!review) return end(rendered.code === 2 ? 'the verdict did not validate' : 'the review could not be rendered');
  const verdict = JSON.parse(readFileSync(verdictFile, 'utf8'));
  const lenses = lensesOf(row.pipelineDir);
  row.verdict = { verdict: verdict.verdict ?? null, score: verdict.score ?? null, summary: verdict.summary ?? '' };
  row.review = review;
  row.issues = issuesOfVerdict(verdict).map((i) => (lenses[i.id] ? { ...i, lens: lenses[i.id] } : i));
  return end();
}
