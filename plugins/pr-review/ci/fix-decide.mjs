// Usage: node fix-decide.mjs --worca-app <dir> --event <event.json> --output <file>, with the settings in the environment (see main). Exit: 0 decided, 2 usage, 1 internal error.
import { parseArgs } from 'node:util';
import { appendFileSync, readFileSync, realpathSync } from 'node:fs';
import { spawn as nodeSpawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createApi, BudgetReadError } from './budget.mjs';
import { isFixCommand, isFreshComment } from './conflict/texts.mjs';

const MAX_RUNS = 1000;
const RETENTION_DAYS = 90;
const RESOLVE_JOB = 'Resolve';
const PUSH_JOB = 'Push';
const RUN_STATUSES = ['requested', 'waiting', 'pending', 'queued', 'in_progress', 'success', 'failure', 'cancelled', 'timed_out'];
const WRITE_PERMISSIONS = ['admin', 'write'];
const SHA_RE = /^[0-9a-f]{40,64}$/;
const LOGIN_RE = /^[A-Za-z0-9_-]{1,39}(\[bot\])?$/;
export const COUNT_EXTRA = 'I could not count the earlier fixes';

export function gateOf(event, { isCommand, isFreshComment }) {
  if (!event?.issue?.pull_request || !Number.isInteger(event.issue.number)) return { ok: false, why: 'not-a-pr' };
  if (event.action !== 'created' || !isCommand(event.comment?.body)) return { ok: false, why: 'not-the-command' };
  if (!isFreshComment(event.comment)) return { ok: false, why: 'edited' };
  const login = event.comment?.user?.login;
  if (typeof login !== 'string' || !LOGIN_RE.test(login)) return { ok: false, why: 'login' };
  if (event.comment.user.type === 'Bot' || login.endsWith('[bot]')) return { ok: false, why: 'bot' };
  return { ok: true, number: event.issue.number, login };
}

const dayStart = (ms) => new Date(Math.floor(ms / 86400000) * 86400000);

export function workflowFileOf(workflowRef) {
  const file = String(workflowRef ?? '').split('@')[0].split('/').pop();
  if (!/^[\w.-]+\.ya?ml$/.test(file)) throw new Error('PR review: the workflow file could not be read from GITHUB_WORKFLOW_REF');
  return file;
}

export async function permissionOf({ fetch, base, token, repo, login }) {
  const url = `${base.replace(/\/+$/, '')}/repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`;
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  let res;
  try { res = await fetch(url, { headers, signal: AbortSignal.timeout(30000) }); } catch (e) { throw new BudgetReadError(`reading the permission failed: ${e?.message ?? e}`, { kind: 'reading the permission' }); }
  if (res.status === 404) return { ok: true, role: '', permission: '' };
  if (res.status < 200 || res.status > 299) throw new BudgetReadError(`HTTP ${res.status} reading the permission`, { status: res.status, kind: 'reading the permission' });
  let json;
  try { json = await res.json(); } catch { throw new BudgetReadError('the permission answer was not JSON', { kind: 'reading the permission' }); }
  return { ok: true, role: String(json?.role_name ?? json?.permission ?? '').toLowerCase(), permission: String(json?.permission ?? '').toLowerCase() };
}

const DECIDE_JOB = 'Can a conflict fix start?';
const updatedAt = (run) => Date.parse(run?.updated_at) || 0;
const keepNewer = (byId, run) => {
  const held = byId.get(run.id);
  if (!held || updatedAt(run) > updatedAt(held)) byId.set(run.id, run);
};
const FIX_TITLE = /^Fix conflicts of PR #\d+$/;

export async function countAttempts({ api, repo, workflowFile, number, nowMs, runId, runAttempt = 1, permission }) {
  if (!/^\d{1,15}$/.test(String(runId ?? ''))) throw new BudgetReadError('the id of this run is missing', { kind: 'reading the run id' });
  const thisRun = Number(runId);
  const since = new Date(nowMs - RETENTION_DAYS * 86400000).toISOString().slice(0, 10);
  const byId = new Map();
  for (const status of RUN_STATUSES) {
    const listed = await api.listAll(`/repos/${repo}/actions/workflows/${workflowFile}/runs?event=issue_comment&status=${status}&created=${encodeURIComponent(`>=${since}`)}&per_page=100`, 'workflow_runs');
    if ((listed.total ?? 0) > MAX_RUNS) throw new BudgetReadError(`more than ${MAX_RUNS} workflow runs`, { kind: 'listing workflow runs' });
    for (const run of listed.items) keepNewer(byId, run);
  }
  const newest = await api.listAll(`/repos/${repo}/actions/workflows/${workflowFile}/runs?event=issue_comment&created=${encodeURIComponent(`>=${since}`)}&per_page=100`, 'workflow_runs', { onePage: true });
  for (const run of newest.items) if (run.conclusion !== 'skipped') keepNewer(byId, run);
  const thisIsReRun = runAttempt > 1;
  const allowed = new Map();
  const canWrite = async (login) => {
    if (!allowed.has(login)) allowed.set(login, WRITE_PERMISSIONS.includes((await permission(login))?.permission));
    return allowed.get(login);
  };
  const midnight = dayStart(nowMs).getTime();
  const title = `Fix conflicts of PR #${number}`;
  let attemptsOnPr = 0;
  let today = 0;
  let running = 0;
  for (const run of byId.values()) {
    const onPr = run.display_title === title;
    const live = run.status !== 'completed';
    if (!onPr && !live && !(Date.parse(run.run_started_at ?? run.created_at) >= midnight)) continue;
    const { items: jobs } = await api.listAll(`/repos/${repo}/actions/runs/${run.id}/jobs?filter=all&per_page=100`, 'jobs');
    const seenStarts = new Set();
    const started = jobs.filter((j) => {
      if (j.name !== RESOLVE_JOB || !j.started_at || j.conclusion === 'skipped' || seenStarts.has(j.started_at)) return false;
      seenStarts.add(j.started_at);
      return true;
    });
    for (const j of started) {
      if (onPr) attemptsOnPr += 1;
      if (Date.parse(j.started_at) >= midnight) today += 1;
    }
    if (!live || run.id === thisRun) continue;
    const ended = new Set(jobs.filter((j) => j.name === PUSH_JOB && j.status === 'completed').map((j) => j.run_attempt ?? 1));
    if (started.some((j) => !ended.has(j.run_attempt ?? 1))) { running += 1; continue; }
    const latest = run.run_attempt ?? 1;
    const inLatest = jobs.filter((j) => (j.run_attempt ?? 1) === latest);
    if (!FIX_TITLE.test(run.display_title ?? '')) continue;
    if (inLatest.some((j) => j.name === RESOLVE_JOB && j.started_at && j.conclusion !== 'skipped')) continue;
    const decide = inLatest.find((j) => j.name === DECIDE_JOB);
    const resolve = inLatest.find((j) => j.name === RESOLVE_JOB);
    const endedWithoutGo = decide?.status === 'completed' && (decide.conclusion !== 'success' || resolve?.conclusion === 'skipped');
    if (endedWithoutGo) continue;
    const otherIsReRun = latest > 1;
    const yields = otherIsReRun !== thisIsReRun ? !thisIsReRun : run.id > thisRun;
    if (decide?.status !== 'completed' && yields) continue;
    const login = run.actor?.login;
    if (typeof login !== 'string' || !LOGIN_RE.test(login)) throw new BudgetReadError('a running fix has no usable actor', { kind: 'reading the run actor' });
    if (await canWrite(login)) running += 1;
  }
  return { attemptsOnPr, today, running };
}

export function decisionOf({ gate, check }) {
  const out = { go: 'false', answer: 'none', reason: '', asker: '', head: '', base: '', 'base-ref': '', 'head-ref': '', login: '', attempt: '' };
  if (!gate.ok) return out;
  out.asker = 'person';
  out.login = gate.login;
  if (check.status === 'yes') {
    out.go = 'true';
    out.head = check.pr?.head?.sha ?? '';
    out['base-ref'] = check.pr?.base?.ref ?? '';
    out['head-ref'] = check.pr?.head?.ref ?? '';
    return out;
  }
  out.reason = check.reason ?? '';
  if (check.status === 'refused') out.answer = check.reason === 'not-allowed' ? 'none' : 'refusal';
  else out.answer = 'failure';
  out['base-ref'] = check.pr?.base?.ref ?? '';
  return out;
}

const defaultSpawn = (args, env) => new Promise((done) => {
  const child = nodeSpawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  child.stdout.on('data', (b) => (stdout += b.toString()));
  child.stderr.on('data', (b) => process.stderr.write(b));
  child.on('error', () => done({ code: 1, stdout }));
  child.on('exit', (code) => done({ code: code ?? 1, stdout }));
});

export async function main(argv, { spawn = defaultSpawn, fetch = globalThis.fetch, env = process.env, now = Date.now } = {}) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { 'worca-app': { type: 'string' }, event: { type: 'string' }, output: { type: 'string' } }, strict: true, allowPositionals: false }));
    for (const n of ['worca-app', 'event', 'output']) if (!values[n]) throw new Error(`--${n} is required`);
  } catch (err) { process.stderr.write(`pr-review fix-decide: ${err.message}\n`); return 2; }
  try {
    const app = resolve(values['worca-app']);
    const load = (file) => import(pathToFileURL(join(app, file)).href);
    const { isSafeBranchName } = await load('src/shared/branch-name.mjs');
    const write = (out) => {
      const clean = { ...out };
      if (!SHA_RE.test(clean.head)) clean.head = '';
      for (const k of ['base-ref', 'head-ref']) if (!isSafeBranchName(clean[k])) clean[k] = '';
      if (!/^[a-z-]{0,40}$/.test(clean.reason)) clean.reason = 'start-refused';
      appendFileSync(values.output, Object.entries(clean).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
    };
    let event;
    try { event = JSON.parse(readFileSync(values.event, 'utf8')); } catch { event = null; }
    const gate = gateOf(event, { isCommand: isFixCommand, isFreshComment });
    if (!gate.ok) {
      process.stdout.write(`fix-decide: not a command to answer (${gate.why})\n`);
      write({ ...decisionOf({ gate }), 'pr-url': '' });
      return 0;
    }
    const prUrl = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/pull/${gate.number}`;
    const attempt = /^\d{1,6}$/.test(env.GITHUB_RUN_ATTEMPT ?? '') ? env.GITHUB_RUN_ATTEMPT : '';
    const failure = (reason) => write({ ...decisionOf({ gate, check: { status: 'unknown', reason } }), attempt, 'pr-url': prUrl });
    const settings = { base: env.GITHUB_API_URL || 'https://api.github.com', token: env.GH_TOKEN };
    const none = { ...decisionOf({ gate: { ok: false } }), 'pr-url': '' };
    const answers = new Map();
    const permissionFor = (login) => {
      if (!answers.has(login)) answers.set(login, permissionOf({ fetch, ...settings, repo: env.GITHUB_REPOSITORY, login }));
      return answers.get(login);
    };
    let permission;
    try {
      permission = (await permissionFor(gate.login)).permission;
    } catch (err) {
      process.stdout.write(`fix-decide: the permission of ${gate.login} could not be read: ${String(err?.message ?? err).replace(/[\r\n]+/g, ' ').slice(0, 200)}\n`);
      write(none);
      return 1;
    }
    if (!['admin', 'write'].includes(permission)) {
      process.stdout.write(`fix-decide: ${gate.login} has no write access (permission ${permission || 'none'})\n`);
      write(none);
      return 0;
    }
    let counts;
    try {
      const api = createApi({ fetch, ...settings });
      counts = await countAttempts({ api, repo: env.GITHUB_REPOSITORY, workflowFile: workflowFileOf(env.GITHUB_WORKFLOW_REF), number: gate.number, nowMs: now(), runId: env.GITHUB_RUN_ID, runAttempt: Number(attempt) || 1, permission: permissionFor });
    } catch (err) {
      process.stdout.write(`fix-decide: the earlier fixes could not be counted: ${String(err?.message ?? err).replace(/[\r\n]+/g, ' ').slice(0, 200)}\n`);
      failure('start-refused');
      return 0;
    }
    const reached = env.FIX_BUDGET_SET === 'true' && env.FIX_BUDGET_ALLOWED !== 'true';
    const checkArgs = [join(dirname(fileURLToPath(import.meta.url)), 'conflict.mjs'), 'check', '--worca-app', app, '--pr', prUrl, '--login', gate.login,
      '--attempts', String(counts.attemptsOnPr), '--today', String(counts.today), '--running', String(counts.running), ...(reached ? ['--budget-reached'] : []), '--json'];
    const ran = await spawn(checkArgs, env);
    let check = null;
    if (ran.code === 0 || ran.code === 1 || ran.code === 3) { try { check = JSON.parse(ran.stdout); } catch { check = null; } }
    if (!check || typeof check.status !== 'string') { failure('pr-unread'); return 0; }
    write({ ...decisionOf({ gate, check }), attempt, 'pr-url': prUrl });
    return 0;
  } catch (err) {
    process.stderr.write(`pr-review fix-decide: ${err?.message ?? err}\n`);
    return 1;
  }
}

const isMain = () => {
  try { return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};

if (isMain()) {
  main(process.argv.slice(2)).then((c) => process.exit(c));
}
