// Usage: node budget.mjs, with the settings in the environment (see main). Exit: 0 allowed or reached, 1 unreadable or a bad setting.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';

const MAX_PAGES = 10;
const MAX_RUNS = 1000;
const MAX_COST_FILE_BYTES = 1024;
const MAX_ZIP_BYTES = 1024 * 1024;
const MAX_TALLY_BYTES = MAX_ZIP_BYTES;
const TALLY_CANDIDATES = 3;
const MAX_COST_USD = 1000;
const MAX_HELD_BYTES = 1024;
const ISO = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/;
const LIMIT_NAME = /^[a-z_]{1,40}$/;
const WORKFLOW_FILE = /^[A-Za-z0-9_.-]{1,100}$/;

export const TALLY_NAME = 'pr-review-budget-tally';

const isMissingWorkflow = (e) => e instanceof BudgetReadError && e.status === 404;

export const PLUGIN_WORKFLOWS = Object.freeze([
  Object.freeze({ file: 'pr-review.yml', event: ['pull_request_target', 'workflow_run'], job: 'Review', decide: 'Budget', countsWaiting: true }),
  Object.freeze({ file: 'pr-review-reply.yml', event: 'workflow_run', job: 'Answer', decide: 'Is an answer needed?', countsWaiting: false }),
  Object.freeze({ file: 'pr-review-fix.yml', event: 'issue_comment', job: 'Resolve', decide: 'Can a conflict fix start?', countsWaiting: false }),
]);

export class BudgetReadError extends Error {
  constructor(message, { status = null, kind = 'api', limit = null, resetsAt = null } = {}) {
    super(message);
    this.name = 'BudgetReadError';
    this.status = status;
    this.kind = kind;
    if (kind === 'limit') {
      this.limit = limit;
      this.resetsAt = resetsAt;
    }
  }
}

const HELD_SETTINGS = ['PR_REVIEW_MONTHLY_BUDGET_USD', 'PR_REVIEW_COST_LIMIT_USD'];

export function parseUsd(text, name) {
  const raw = String(text ?? '');
  const n = Number(raw);
  if (!/^[0-9]+(\.[0-9]+)?$/.test(raw) || !Number.isFinite(n)) {
    throw Object.assign(new Error(`PR review: ${name} is not a valid amount. No review was started.`), { setting: name });
  }
  return n;
}

export function monthOf(nowMs) {
  const d = new Date(nowMs);
  const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  return { startIso: new Date(start).toISOString(), nextIso: new Date(next).toISOString(), startDate: new Date(start).toISOString().slice(0, 10) };
}

export function parseCostFile(text) {
  const raw = String(text ?? '');
  if (Buffer.byteLength(raw, 'utf8') > MAX_COST_FILE_BYTES) return null;
  let obj;
  try { obj = JSON.parse(raw); } catch { return null; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  if (Object.keys(obj).sort().join(',') !== 'costUsd,version' || obj.version !== 1) return null;
  const c = obj.costUsd;
  return typeof c === 'number' && Number.isFinite(c) && c >= 0 && c <= MAX_COST_USD ? c : null;
}

export function readZipEntry(buf, name, { maxBytes = 1024 } = {}) {
  try {
    if (!Buffer.isBuffer(buf) || buf.length < 22) return null;
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
      if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) return null;
    const count = buf.readUInt16LE(eocd + 10);
    let pos = buf.readUInt32LE(eocd + 16);
    for (let n = 0; n < count; n++) {
      if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) return null;
      const method = buf.readUInt16LE(pos + 10);
      const compSize = buf.readUInt32LE(pos + 20);
      const size = buf.readUInt32LE(pos + 24);
      const nameLen = buf.readUInt16LE(pos + 28);
      const extraLen = buf.readUInt16LE(pos + 30);
      const commentLen = buf.readUInt16LE(pos + 32);
      const local = buf.readUInt32LE(pos + 42);
      const entryName = buf.toString('utf8', pos + 46, pos + 46 + nameLen);
      pos += 46 + nameLen + extraLen + commentLen;
      if (entryName !== name) continue;
      if (size > maxBytes || compSize > maxBytes * 2 + 64) return null;
      if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) return null;
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      if (start + compSize > buf.length) return null;
      const data = buf.subarray(start, start + compSize);
      let out;
      if (method === 0) out = Buffer.from(data);
      else if (method === 8) out = inflateRawSync(data, { maxOutputLength: maxBytes });
      else return null;
      return out.length === size ? out : null;
    }
    return null;
  } catch { return null; }
}

export function parseTally(text, { month }) {
  const raw = String(text ?? '');
  if (Buffer.byteLength(raw, 'utf8') > MAX_TALLY_BYTES) return null;
  let obj;
  try { obj = JSON.parse(raw); } catch { return null; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  if (Object.keys(obj).sort().join(',') !== 'attempts,month,version' || obj.version !== 1 || obj.month !== month || !Array.isArray(obj.attempts)) return null;
  const files = PLUGIN_WORKFLOWS.map((w) => w.file);
  const keys = new Set();
  for (const a of obj.attempts) {
    if (!a || typeof a !== 'object' || Array.isArray(a) || Object.keys(a).sort().join(',') !== 'attempt,costUsd,runId,workflow') return null;
    if (!files.includes(a.workflow) || !Number.isSafeInteger(a.runId) || a.runId <= 0 || !Number.isInteger(a.attempt) || a.attempt < 1) return null;
    if (a.costUsd !== null && !(typeof a.costUsd === 'number' && Number.isFinite(a.costUsd) && a.costUsd >= 0 && a.costUsd <= MAX_COST_USD)) return null;
    const key = `${a.workflow}\n${a.runId}\n${a.attempt}`;
    if (keys.has(key)) return null;
    keys.add(key);
  }
  return { version: 1, month, attempts: obj.attempts };
}

export function createApi({ fetch, base, token, timeoutMs = 30000, now = Date.now }) {
  const root = new URL(base);
  const prefix = base.replace(/\/+$/, '');
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  const get = async (url, opts, what) => {
    let res;
    try { res = await fetch(url, { ...opts, signal: AbortSignal.timeout(timeoutMs) }); } catch (e) {
      throw new BudgetReadError(`${what} failed: ${e?.message ?? e}`, { kind: what });
    }
    if (res.status === 403 || res.status === 429) throwIfLimit(res, what);
    return res;
  };
  const throwIfLimit = (res, what) => {
    const header = (name) => res.headers?.get?.(name) ?? null;
    const reset = Number(header('x-ratelimit-reset'));
    const retry = header('retry-after');
    let limit = null;
    let resetsAt = null;
    if (header('x-ratelimit-remaining') === '0' && header('x-ratelimit-reset') !== null && Number.isFinite(reset)) {
      const resource = header('x-ratelimit-resource');
      limit = LIMIT_NAME.test(resource ?? '') ? resource : 'core';
      resetsAt = new Date(reset * 1000).toISOString();
    } else if (retry !== null && /^[0-9]+$/.test(retry)) {
      limit = 'secondary';
      resetsAt = new Date(now() + Number(retry) * 1000).toISOString();
    }
    if (limit) throw new BudgetReadError(`GitHub's rate limit (${limit}) was reached ${what}`, { status: res.status, kind: 'limit', limit, resetsAt });
  };
  const kindOf = (path) => (path.includes('/artifacts') ? 'listing artifacts' : path.includes('/jobs') ? 'listing jobs' : 'listing workflow runs');
  return {
    async getJson(path, what) {
      const res = await get(`${prefix}${path}`, { headers }, what);
      if (res.status < 200 || res.status > 299) throw new BudgetReadError(`HTTP ${res.status} ${what}`, { status: res.status, kind: what });
      try { return await res.json(); } catch { throw new BudgetReadError(`the answer to ${what} was not JSON`, { kind: what }); }
    },
    async listAll(path, key, { onePage = false } = {}) {
      const what = kindOf(path);
      let url = `${prefix}${path}`;
      let total = null;
      const items = [];
      for (let page = 0; page < MAX_PAGES; page++) {
        const res = await get(url, { headers }, what);
        if (res.status < 200 || res.status > 299) throw new BudgetReadError(`HTTP ${res.status} ${what}`, { status: res.status, kind: what });
        let json;
        try { json = await res.json(); } catch { throw new BudgetReadError(`the answer to ${what} was not JSON`, { kind: what }); }
        if (!json || !Array.isArray(json[key])) throw new BudgetReadError(`the answer to ${what} had no ${key}`, { kind: what });
        if (page === 0) total = typeof json.total_count === 'number' ? json.total_count : null;
        items.push(...json[key]);
        const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers?.get?.('link') ?? '')?.[1];
        if (!next || onePage) return { items, total };
        if (new URL(next).origin !== root.origin) throw new BudgetReadError(`a next page of ${what} left the API`, { kind: what });
        url = next;
      }
      throw new BudgetReadError(`more than ${MAX_PAGES} pages when ${what}`, { kind: what });
    },
    async getZip(path) {
      const what = 'downloading an artifact';
      let res = await get(`${prefix}${path}`, { headers, redirect: 'manual' }, what);
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers?.get?.('location');
        if (!location) throw new BudgetReadError(`HTTP ${res.status} ${what} without a location`, { status: res.status, kind: what });
        res = await get(location, {}, what);
      }
      if (res.status < 200 || res.status > 299) throw new BudgetReadError(`HTTP ${res.status} ${what}`, { status: res.status, kind: what });
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_ZIP_BYTES) throw new BudgetReadError('an artifact was too large', { kind: what });
      return buf;
    },
  };
}

const cents = (n) => Math.round(n * 100) / 100;

async function attemptCost(api, repo, run, attempt) {
  const { items } = await api.listAll(`/repos/${repo}/actions/runs/${run.id}/artifacts?per_page=100`, 'artifacts');
  const started = Date.parse(attempt.startedAt);
  const ended = Date.parse(attempt.completedAt);
  if (!Number.isFinite(ended)) return { cost: null, readFailed: false };
  const candidates = items
    .filter((a) => a && a.name === `pr-review-cost-${attempt.number}` && a.expired === false
      && Date.parse(a.created_at) >= started && Date.parse(a.created_at) <= ended);
  let largest = null;
  let readFailed = false;
  for (const a of candidates) {
    let zip;
    try {
      zip = await api.getZip(`/repos/${repo}/actions/artifacts/${a.id}/zip`);
    } catch (e) {
      if (e.kind === 'limit') throw e;
      readFailed = true;
      continue;
    }
    const entry = readZipEntry(zip, 'cost.json', { maxBytes: MAX_COST_FILE_BYTES });
    const cost = entry ? parseCostFile(entry.toString('utf8')) : null;
    if (cost !== null && (largest === null || cost > largest)) largest = cost;
  }
  return { cost: largest, readFailed };
}

const REVIEW_DECIDE = 'Is a review needed?';
const fromFork = (run) => run.repository?.id != null && run.head_repository?.id != null && run.repository.id !== run.head_repository.id;

async function readRun({ api, repo, entry, run, runId, runAttempt, capUsd }) {
  const { items: jobs } = await api.listAll(`/repos/${repo}/actions/runs/${run.id}/jobs?filter=all&per_page=100`, 'jobs');
  const byNumber = new Map();
  let current = null;
  for (const j of jobs) {
    if (j.name !== entry.job) continue;
    const number = j.run_attempt ?? 1;
    if (number === (run.run_attempt ?? 1) && (!current || Date.parse(j.started_at ?? 0) > Date.parse(current.started_at ?? 0))) current = j;
    if (!j.started_at || j.conclusion === 'skipped') continue;
    const cur = byNumber.get(number);
    if (!cur || Date.parse(j.started_at) > Date.parse(cur.startedAt)) byNumber.set(number, { number, startedAt: j.started_at, completedAt: j.completed_at ?? null, status: j.status });
  }
  const seenStarts = new Set();
  const attempts = [...byNumber.values()].sort((a, b) => a.number - b.number).filter((a) => {
    const at = Date.parse(a.startedAt);
    if (seenStarts.has(at)) return false;
    seenStarts.add(at);
    return true;
  });
  const willNotReview = current?.conclusion === 'skipped';
  const notStarted = !current || !current.started_at;
  let spent = 0;
  let unknown = 0;
  let inProgress = 0;
  let ended = run.status === 'completed' && run.id !== runId;
  const counted = new Map();
  for (const attempt of attempts) {
    if (run.id === runId && attempt.number >= runAttempt) continue;
    if (attempt.status !== 'completed') {
      ended = false;
      if (run.id < runId) { spent += capUsd; inProgress += 1; }
      continue;
    }
    const { cost, readFailed } = await attemptCost(api, repo, run, attempt);
    if (readFailed) ended = false;
    if (cost === null) { spent += capUsd; unknown += 1; } else spent += cost;
    counted.set(attempt.number, cost);
  }
  const decided = !fromFork(run) || jobs.some((j) => j.name === REVIEW_DECIDE && j.conclusion === 'success');
  if (decided && entry.countsWaiting && run.status !== 'completed' && notStarted && !willNotReview && run.id < runId) { spent += capUsd; inProgress += 1; }
  let slots = null;
  if (ended) {
    const numbers = new Set(counted.keys());
    for (let n = 1; n <= (run.run_attempt ?? 1); n++) numbers.add(n);
    slots = [...numbers].sort((x, y) => x - y).map((attempt) => ({ workflow: entry.file, runId: run.id, attempt, costUsd: counted.has(attempt) ? counted.get(attempt) : 0 }));
  }
  return { spent, unknown, inProgress, attempts: slots };
}

async function entryState({ api, repo, entry, runId, runAttempt, capUsd, nowMs, startIso, startDate, seen, known }) {
  const listRuns = (event, created) => api.listAll(`/repos/${repo}/actions/workflows/${entry.file}/runs?event=${event}&created=${encodeURIComponent(created)}&per_page=100`, 'workflow_runs');
  const listEvent = async (event) => {
    let part = await listRuns(event, `>=${startDate}`);
    if ((part.total ?? 0) > MAX_RUNS) {
      const items = [];
      const lastDay = new Date(nowMs).toISOString().slice(0, 10);
      for (let day = startDate; day <= lastDay; day = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10)) {
        const one = await listRuns(event, `${day}..${day}`);
        if ((one.total ?? 0) > MAX_RUNS) throw new BudgetReadError(`more than ${MAX_RUNS} workflow runs on ${day}`, { kind: 'listing workflow runs' });
        items.push(...one.items);
      }
      part = { items };
    }
    return part.items;
  };
  const listed = { items: [] };
  try {
    for (const event of [].concat(entry.event)) listed.items.push(...await listEvent(event));
  } catch (e) {
    if (isMissingWorkflow(e)) return { spent: 0, unknown: 0, inProgress: 0, attempts: [] };
    throw e;
  }
  const runs = [...new Map(listed.items.filter((r) => Date.parse(r.created_at) >= Date.parse(startIso)).map((r) => [r.id, r])).values()]
    .filter((r) => !seen.has(r.id));
  let spent = 0;
  let unknown = 0;
  let inProgress = 0;
  const attempts = [];
  for (const run of runs) {
    seen.add(run.id);
    if (run.conclusion === 'skipped' && run.run_attempt === 1) continue;
    if (entry.file !== 'pr-review.yml' && fromFork(run)) continue;
    const entries = known.get(`${entry.file}\n${run.id}`) ?? [];
    const covered = run.status === 'completed' && run.id !== runId
      && Array.from({ length: run.run_attempt ?? 1 }, (_, i) => i + 1).every((n) => entries.some((a) => a.attempt === n));
    if (covered) {
      for (const a of entries) {
        spent += a.costUsd ?? capUsd;
        if (a.costUsd === null) unknown += 1;
      }
      attempts.push(...entries);
      continue;
    }
    const part = await readRun({ api, repo, entry, run, runId, runAttempt, capUsd });
    spent += part.spent; unknown += part.unknown; inProgress += part.inProgress;
    if (part.attempts) attempts.push(...part.attempts);
  }
  return { spent, unknown, inProgress, attempts };
}

function madeInDecideJob(jobs, entry, artifact) {
  const made = Date.parse(artifact.created_at);
  return jobs.some((j) => j.name === entry.decide && j.started_at && j.completed_at
    && made >= Date.parse(j.started_at) && made <= Date.parse(j.completed_at));
}

export async function findTally({ api, repo, nowMs, workflows = PLUGIN_WORKFLOWS }) {
  const month = monthOf(nowMs).startIso.slice(0, 7);
  let listed;
  try {
    listed = await api.listAll(`/repos/${repo}/actions/artifacts?name=${TALLY_NAME}&per_page=10`, 'artifacts', { onePage: true });
  } catch (e) {
    if (e.kind === 'limit') throw e;
    return null;
  }
  const candidates = listed.items
    .filter((a) => a && a.name === TALLY_NAME && a.expired === false)
    .sort((a, b) => (Date.parse(b.created_at) - Date.parse(a.created_at)) || (b.id - a.id))
    .slice(0, TALLY_CANDIDATES);
  for (const artifact of candidates) {
    try {
      if (!(artifact.size_in_bytes <= MAX_TALLY_BYTES)) continue;
      const runIdOf = artifact.workflow_run?.id;
      if (!Number.isSafeInteger(runIdOf)) continue;
      const info = await api.getJson(`/repos/${repo}/actions/runs/${runIdOf}`, 'reading a workflow run');
      const entry = workflows.find((w) => w.decide && info?.path === `.github/workflows/${w.file}` && [].concat(w.event).includes(info?.event));
      if (!entry || info.repository?.full_name !== repo) continue;
      const { items: jobs } = await api.listAll(`/repos/${repo}/actions/runs/${runIdOf}/jobs?filter=all&per_page=100`, 'jobs');
      if (!madeInDecideJob(jobs, entry, artifact)) continue;
      const zip = await api.getZip(`/repos/${repo}/actions/artifacts/${artifact.id}/zip`);
      const file = readZipEntry(zip, 'tally.json', { maxBytes: MAX_TALLY_BYTES });
      const tally = file ? parseTally(file.toString('utf8'), { month }) : null;
      if (tally) return tally;
    } catch (e) {
      if (e.kind === 'limit') throw e;
    }
  }
  return null;
}

export async function monthState({ api, repo, workflows = PLUGIN_WORKFLOWS, runId, runAttempt, budgetUsd, capUsd, nowMs, tally = null }) {
  const { startIso, startDate, nextIso } = monthOf(nowMs);
  const seen = new Set();
  const known = new Map();
  for (const a of tally?.attempts ?? []) {
    const key = `${a.workflow}\n${a.runId}`;
    known.set(key, [...(known.get(key) ?? []), a]);
  }
  let spent = 0;
  let unknown = 0;
  let inProgress = 0;
  const attempts = [];
  for (const entry of workflows) {
    const part = await entryState({ api, repo, entry, runId, runAttempt, capUsd, nowMs, startIso, startDate, seen, known });
    spent += part.spent; unknown += part.unknown; inProgress += part.inProgress;
    attempts.push(...part.attempts);
  }
  const spentUsd = cents(spent);
  return { spentUsd, limitUsd: budgetUsd, capUsd, unknown, inProgress, held: spentUsd >= budgetUsd, resetsAt: nextIso, tally: { version: 1, month: startIso.slice(0, 7), attempts } };
}

const usd = (n) => `$${Number(n).toFixed(2)}`;
const plural = (n, one, many) => (n === 1 ? one : many);

export function budgetCheck(held) {
  if (held.kind === 'limit') {
    const which = held.limit === 'secondary' ? 'secondary rate limit' : `API rate limit (${held.limit})`;
    return { title: 'GitHub API rate limit reached', summary: `GitHub's ${which} was reached while this month's review runs were read. It opens again at ${held.resetsAt.slice(0, 16).replace('T', ' ')} UTC. No review was started.` };
  }
  if (held.kind === 'workflow') {
    const names = PLUGIN_WORKFLOWS.map((w) => w.file);
    return { title: 'Workflow file not counted by the budget', summary: `This review runs from ${held.file}, but the monthly budget counts only ${names.slice(0, -1).join(', ')} and ${names.at(-1)}, so no review was started.` };
  }
  if (held.kind === 'unreadable') {
    return { title: 'Monthly review budget could not be checked', summary: `This month's review runs could not be read (${held.message}). No review was started.` };
  }
  if (held.kind === 'setting') {
    return { title: `${held.name} is not a valid amount`, summary: `${held.name} is not a valid amount. No review was started.` };
  }
  const parts = [`This month's reviews cost ${usd(held.spentUsd)} of the ${usd(held.limitUsd)} monthly budget (PR_REVIEW_MONTHLY_BUDGET_USD).`];
  if (held.unknown > 0) {
    parts.push(held.unknown === 1 ? `1 run's cost is not known and counts at ${usd(held.capUsd)}.`
      : `${held.unknown} runs' costs are not known and count at ${usd(held.capUsd)}.`);
  }
  if (held.inProgress > 0) parts.push(`${held.inProgress} ${plural(held.inProgress, 'run is', 'runs are')} still in progress and ${plural(held.inProgress, 'counts', 'count')} at ${usd(held.capUsd)}.`);
  parts.push(`Reviews start again on ${held.resetsAt.slice(0, 10)} 00:00 UTC.`);
  parts.push('To review now, raise the budget and add the trigger label again.');
  parts.push('Nothing was posted on the pull request.');
  return { title: 'Monthly review budget reached', summary: parts.join(' ') };
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isCount = (v) => Number.isInteger(v) && v >= 0;

export function parseHeld(text) {
  const raw = String(text ?? '');
  if (raw === '') return null;
  if (Buffer.byteLength(raw, 'utf8') > MAX_HELD_BYTES) throw new Error('the budget decision is larger than 1024 bytes');
  const obj = JSON.parse(raw);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || obj.version !== 1) throw new Error('the budget decision is not version 1');
  const keys = Object.keys(obj).sort().join(',');
  if (obj.kind === 'reached' && keys === 'capUsd,inProgress,kind,limitUsd,resetsAt,spentUsd,unknown,version'
    && isNum(obj.spentUsd) && isNum(obj.limitUsd) && isNum(obj.capUsd) && isCount(obj.unknown) && isCount(obj.inProgress)
    && typeof obj.resetsAt === 'string' && ISO.test(obj.resetsAt)) return obj;
  if (obj.kind === 'unreadable' && keys === 'kind,message,version' && typeof obj.message === 'string' && obj.message.length <= 300) return obj;
  if (obj.kind === 'limit' && keys === 'kind,limit,resetsAt,version' && typeof obj.limit === 'string' && LIMIT_NAME.test(obj.limit)
    && typeof obj.resetsAt === 'string' && ISO.test(obj.resetsAt)) return obj;
  if (obj.kind === 'workflow' && keys === 'file,kind,version' && typeof obj.file === 'string' && WORKFLOW_FILE.test(obj.file)) return obj;
  if (obj.kind === 'setting' && keys === 'kind,name,version' && HELD_SETTINGS.includes(obj.name)) return obj;
  throw new Error('the budget decision has an unknown shape');
}

export async function main(env, { fetch = globalThis.fetch, now = Date.now } = {}) {
  const write = (allowed, held) => {
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `allowed=${allowed}\nheld=${held}\n`);
  };
  if (env.GITHUB_WORKFLOW_REF) {
    const name = /\/\.github\/workflows\/([^@/]+)@/.exec(env.GITHUB_WORKFLOW_REF)?.[1] ?? '';
    if (!PLUGIN_WORKFLOWS.some((w) => w.file === name)) {
      const held = { version: 1, kind: 'workflow', file: WORKFLOW_FILE.test(name) ? name : 'unknown' };
      write('false', JSON.stringify(held));
      process.stdout.write(`::error::PR review: ${budgetCheck(held).summary}\n`);
      return 1;
    }
  }
  let budgetUsd;
  let capUsd;
  try {
    budgetUsd = parseUsd(env.PR_REVIEW_MONTHLY_BUDGET_USD, 'PR_REVIEW_MONTHLY_BUDGET_USD');
    capUsd = parseUsd(env.PR_REVIEW_COST_LIMIT_USD ?? '5', 'PR_REVIEW_COST_LIMIT_USD');
  } catch (e) {
    if (HELD_SETTINGS.includes(e.setting)) write('false', JSON.stringify({ version: 1, kind: 'setting', name: e.setting }));
    process.stdout.write(`::error::${e.message}\n`);
    return 1;
  }
  const api = createApi({ fetch, base: env.GITHUB_API_URL || 'https://api.github.com', token: env.GH_TOKEN, now });
  try {
    const nowMs = now();
    const tally = await findTally({ api, repo: env.GITHUB_REPOSITORY, nowMs });
    const state = await monthState({ api, repo: env.GITHUB_REPOSITORY, runId: Number(env.GITHUB_RUN_ID),
      runAttempt: Number(env.GITHUB_RUN_ATTEMPT || 1), budgetUsd, capUsd, nowMs, tally });
    if (env.PR_REVIEW_BUDGET_TALLY) {
      const text = JSON.stringify(state.tally);
      if (Buffer.byteLength(text, 'utf8') <= MAX_TALLY_BYTES) {
        try {
          mkdirSync(dirname(env.PR_REVIEW_BUDGET_TALLY), { recursive: true });
          writeFileSync(env.PR_REVIEW_BUDGET_TALLY, text);
        } catch (e) {
          process.stdout.write(`PR review: the budget tally could not be written (${e?.message ?? e})\n`);
        }
      }
    }
    if (!state.held) { write('true', ''); return 0; }
    write('false', JSON.stringify({ version: 1, kind: 'reached', spentUsd: state.spentUsd, limitUsd: state.limitUsd, capUsd: state.capUsd,
      unknown: state.unknown, inProgress: state.inProgress, resetsAt: state.resetsAt }));
    process.stdout.write(`PR review: monthly budget reached, ${usd(state.spentUsd)} of ${usd(budgetUsd)}\n`);
    return 0;
  } catch (e) {
    if (e instanceof BudgetReadError && e.kind === 'limit') {
      const held = { version: 1, kind: 'limit', limit: e.limit, resetsAt: e.resetsAt };
      write('false', JSON.stringify(held));
      process.stdout.write(`::error::PR review: ${budgetCheck(held).summary}\n`);
      return 1;
    }
    const message = (e instanceof BudgetReadError ? e.message : `the review runs could not be read (${e?.message ?? e})`).replace(/[\r\n]+/g, ' ').slice(0, 200);
    write('false', JSON.stringify({ version: 1, kind: 'unreadable', message }));
    process.stdout.write(`::error::PR review: the monthly budget could not be checked: ${message}\n`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.env).then((c) => process.exit(c));
}
