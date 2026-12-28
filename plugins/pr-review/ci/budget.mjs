// Usage: node budget.mjs, with the settings in the environment (see main). Exit: 0 allowed or reached, 1 unreadable or a bad setting.
import { appendFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';

const MAX_PAGES = 10;
const MAX_RUNS = 1000;
const MAX_COST_FILE_BYTES = 1024;
const MAX_ZIP_BYTES = 1024 * 1024;
const MAX_COST_USD = 1000;
const MAX_HELD_BYTES = 1024;
const REVIEW_JOB = 'Review';

export class BudgetReadError extends Error {
  constructor(message, { status = null, kind = 'api' } = {}) {
    super(message);
    this.name = 'BudgetReadError';
    this.status = status;
    this.kind = kind;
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

export function workflowFileOf(workflowRef) {
  const path = String(workflowRef ?? '').split('@')[0];
  const file = path.split('/').pop();
  if (!/^[\w.-]+\.ya?ml$/.test(file)) throw new Error('PR review: the workflow file could not be read from GITHUB_WORKFLOW_REF');
  return file;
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

export function createApi({ fetch, base, token, timeoutMs = 30000 }) {
  const root = new URL(base);
  const prefix = base.replace(/\/+$/, '');
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  const get = async (url, opts, what) => {
    let res;
    try { res = await fetch(url, { ...opts, signal: AbortSignal.timeout(timeoutMs) }); } catch (e) {
      throw new BudgetReadError(`${what} failed: ${e?.message ?? e}`, { kind: what });
    }
    return res;
  };
  const kindOf = (path) => (path.includes('/artifacts') ? 'listing artifacts' : path.includes('/jobs') ? 'listing jobs' : 'listing workflow runs');
  return {
    async listAll(path, key) {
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
        if (!next) return { items, total };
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
  if (!Number.isFinite(ended)) return null;
  const candidates = items
    .filter((a) => a && a.name === `pr-review-cost-${attempt.number}` && a.expired === false
      && Date.parse(a.created_at) >= started && Date.parse(a.created_at) <= ended);
  let largest = null;
  for (const a of candidates) {
    let zip;
    try { zip = await api.getZip(`/repos/${repo}/actions/artifacts/${a.id}/zip`); } catch { continue; }
    const entry = readZipEntry(zip, 'cost.json', { maxBytes: MAX_COST_FILE_BYTES });
    const cost = entry ? parseCostFile(entry.toString('utf8')) : null;
    if (cost !== null && (largest === null || cost > largest)) largest = cost;
  }
  return largest;
}

export async function monthState({ api, repo, workflowFile, runId, runAttempt, budgetUsd, capUsd, nowMs }) {
  const { startIso, startDate, nextIso } = monthOf(nowMs);
  const listRuns = (created) => api.listAll(`/repos/${repo}/actions/workflows/${workflowFile}/runs?event=pull_request_target&created=${encodeURIComponent(created)}&per_page=100`, 'workflow_runs');
  let listed = await listRuns(`>=${startDate}`);
  if ((listed.total ?? 0) > MAX_RUNS) {
    const items = [];
    const lastDay = new Date(nowMs).toISOString().slice(0, 10);
    for (let day = startDate; day <= lastDay; day = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10)) {
      const part = await listRuns(`${day}..${day}`);
      if ((part.total ?? 0) > MAX_RUNS) throw new BudgetReadError(`more than ${MAX_RUNS} workflow runs on ${day}`, { kind: 'listing workflow runs' });
      items.push(...part.items);
    }
    listed = { items };
  }
  const runs = [...new Map(listed.items.filter((r) => Date.parse(r.created_at) >= Date.parse(startIso)).map((r) => [r.id, r])).values()];
  let spent = 0;
  let unknown = 0;
  let inProgress = 0;
  for (const run of runs) {
    if (run.conclusion === 'skipped' && run.run_attempt === 1) continue;
    const repoId = run.repository?.id;
    const headId = run.head_repository?.id;
    if (repoId != null && headId != null && repoId !== headId) continue;
    const { items: jobs } = await api.listAll(`/repos/${repo}/actions/runs/${run.id}/jobs?filter=all&per_page=100`, 'jobs');
    const byNumber = new Map();
    let current = null;
    for (const j of jobs) {
      if (j.name !== REVIEW_JOB) continue;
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
    for (const attempt of attempts) {
      if (run.id === runId && attempt.number >= runAttempt) continue;
      if (attempt.status !== 'completed') {
        if (run.id < runId) { spent += capUsd; inProgress += 1; }
        continue;
      }
      const cost = await attemptCost(api, repo, run, attempt);
      if (cost === null) { spent += capUsd; unknown += 1; } else spent += cost;
    }
    if (run.status !== 'completed' && notStarted && !willNotReview && run.id < runId) { spent += capUsd; inProgress += 1; }
  }
  const spentUsd = cents(spent);
  return { spentUsd, limitUsd: budgetUsd, capUsd, unknown, inProgress, held: spentUsd >= budgetUsd, resetsAt: nextIso };
}

const usd = (n) => `$${Number(n).toFixed(2)}`;
const plural = (n, one, many) => (n === 1 ? one : many);

export function budgetCheck(held) {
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
    && typeof obj.resetsAt === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(obj.resetsAt)) return obj;
  if (obj.kind === 'unreadable' && keys === 'kind,message,version' && typeof obj.message === 'string' && obj.message.length <= 300) return obj;
  if (obj.kind === 'setting' && keys === 'kind,name,version' && HELD_SETTINGS.includes(obj.name)) return obj;
  throw new Error('the budget decision has an unknown shape');
}

export async function main(env, { fetch = globalThis.fetch, now = Date.now } = {}) {
  const write = (allowed, held) => {
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `allowed=${allowed}\nheld=${held}\n`);
  };
  let budgetUsd;
  let capUsd;
  let workflowFile;
  try {
    budgetUsd = parseUsd(env.PR_REVIEW_MONTHLY_BUDGET_USD, 'PR_REVIEW_MONTHLY_BUDGET_USD');
    capUsd = parseUsd(env.PR_REVIEW_COST_LIMIT_USD ?? '5', 'PR_REVIEW_COST_LIMIT_USD');
    workflowFile = workflowFileOf(env.GITHUB_WORKFLOW_REF);
  } catch (e) {
    if (HELD_SETTINGS.includes(e.setting)) write('false', JSON.stringify({ version: 1, kind: 'setting', name: e.setting }));
    process.stdout.write(`::error::${e.message}\n`);
    return 1;
  }
  const api = createApi({ fetch, base: env.GITHUB_API_URL || 'https://api.github.com', token: env.GH_TOKEN });
  try {
    const state = await monthState({ api, repo: env.GITHUB_REPOSITORY, workflowFile, runId: Number(env.GITHUB_RUN_ID),
      runAttempt: Number(env.GITHUB_RUN_ATTEMPT || 1), budgetUsd, capUsd, nowMs: now() });
    if (!state.held) { write('true', ''); return 0; }
    write('false', JSON.stringify({ version: 1, kind: 'reached', spentUsd: state.spentUsd, limitUsd: state.limitUsd, capUsd: state.capUsd,
      unknown: state.unknown, inProgress: state.inProgress, resetsAt: state.resetsAt }));
    process.stdout.write(`PR review: monthly budget reached, ${usd(state.spentUsd)} of ${usd(budgetUsd)}\n`);
    return 0;
  } catch (e) {
    const message = (e instanceof BudgetReadError ? e.message : `the review runs could not be read (${e?.message ?? e})`).replace(/[\r\n]+/g, ' ').slice(0, 200);
    write('false', JSON.stringify({ version: 1, kind: 'unreadable', message }));
    process.stdout.write(`::error::PR review: the monthly budget could not be checked: ${message}\n`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.env).then((c) => process.exit(c));
}
