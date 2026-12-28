import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { quarantinedPaths, readQuarantine } from './quarantine.mjs';

const SHA = /^[0-9a-f]{40}$/;

export function isSuperseded({ event, runSha, prHeadSha }) {
  return event === 'pull_request' && SHA.test(String(prHeadSha ?? '')) && prHeadSha !== runSha;
}

export function gateVerdict(needs, { superseded = false } = {}) {
  const ids = Object.keys(needs || {}).sort();
  if (ids.length === 0) return { ok: false, superseded: false, rows: [{ job: '(none)', result: 'no jobs', verdict: 'fail' }] };
  let excused = false;
  const rows = ids.map((job) => {
    const result = needs[job]?.result;
    let verdict = 'fail';
    if (result === 'success' || result === 'skipped') verdict = 'pass';
    else if (result === 'cancelled' && superseded) { verdict = 'pass'; excused = true; }
    return { job, result: result == null ? 'missing' : String(result), verdict };
  });
  const ok = rows.every((r) => r.verdict === 'pass');
  return { ok, superseded: ok && excused, rows };
}

const TIERS = ['fast', 'slow', 'all'];
const SHARD = /^\d+\/\d+$/;
const isRecord = (r) => r?.version === 1 && TIERS.includes(r.tier) && typeof r.shard === 'string' && SHARD.test(r.shard)
  && typeof r.node === 'string' && Array.isArray(r.files) && r.files.every((f) => typeof f === 'string');

export function readFailureRecords(dir) {
  const records = [], unreadable = [];
  const list = (d) => { try { return readdirSync(d, { withFileTypes: true }); } catch { return []; } };
  const names = [];
  for (const e of list(dir)) {
    if (e.isDirectory()) for (const f of list(join(dir, e.name))) { if (f.isFile() && f.name.endsWith('.json')) names.push(join(e.name, f.name)); }
    else if (e.isFile() && e.name.endsWith('.json')) names.push(e.name);
  }
  for (const name of names.sort()) {
    let r;
    try { r = JSON.parse(readFileSync(join(dir, name), 'utf8')); } catch { r = null; }
    if (isRecord(r)) records.push(r); else unreadable.push(name);
  }
  return { records, unreadable };
}

const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const nodeParts = (v) => v.split('.').map((n) => Number.parseInt(n, 10) || 0);
const compareNode = (a, b) => {
  const x = nodeParts(a), y = nodeParts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
};
const shardParts = (s) => s.split('/').map(Number);
const NO_FILE = 'no failing test file recorded (see the job log)';

export function failureLines(records, { quarantined = new Set(), needs = {} } = {}) {
  const sorted = [...records].sort((a, b) => TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier) || compareNode(a.node, b.node)
    || shardParts(a.shard)[0] - shardParts(b.shard)[0] || shardParts(a.shard)[1] - shardParts(b.shard)[1]);
  const out = [];
  for (const r of sorted) {
    const label = `${r.tier} (Node ${r.node.split('.')[0]}, shard ${r.shard})`;
    if (!r.files.length) { out.push(`${label}: failed, ${NO_FILE}`); continue; }
    for (const f of [...new Set(r.files)].sort(byCodeUnit)) out.push(`${label}: \`${f}\` failed${quarantined.has(f) ? ' (quarantined)' : ''}`);
  }
  for (const [job, tier] of [['test-fast', 'fast'], ['test-slow', 'slow']])
    if (needs[job]?.result === 'failure' && !records.some((r) => r.tier === tier)) out.push(`${job}: failure, ${NO_FILE}`);
  return out;
}

export function quarantinedTests(root) {
  return quarantinedPaths(readQuarantine(root), 'test');
}

export function renderSummary(verdict, { prHeadSha, lines = [] } = {}) {
  let heading = 'CI gate: passed';
  if (!verdict.ok) heading = 'CI gate: failed';
  else if (verdict.superseded) heading = `CI gate: superseded by ${String(prHeadSha ?? '').slice(0, 7)} (no verdict)`;
  const failing = !verdict.ok && lines.length ? ['### Failing tests', '', ...lines.map((l) => `- ${l}`), ''] : [];
  const out = [heading, '', ...failing, '| Job | Result |', '|---|---|', ...verdict.rows.map((r) => `| ${r.job} | ${r.result} |`)];
  return out.join('\n') + '\n';
}

function summaryLines(needs, { failuresDir, quarantineRoot }) {
  let records = [];
  if (failuresDir) {
    const got = readFailureRecords(failuresDir);
    records = got.records;
    for (const name of got.unreadable) process.stderr.write(`ci-gate: ${join(failuresDir, name)} is not a failure record; skipped\n`);
  }
  let quarantined = new Set();
  if (quarantineRoot) {
    try { quarantined = quarantinedTests(quarantineRoot); } catch (e) {
      process.stderr.write(`ci-gate: the base quarantine list is unreadable (${e.message}); nothing is marked quarantined\n`);
    }
  }
  return failureLines(records, { quarantined, needs });
}

function main() {
  const { NEEDS, EVENT_NAME, RUN_SHA, PR_HEAD_SHA, GITHUB_STEP_SUMMARY, FAILURES_DIR, BASE_QUARANTINE_ROOT } = process.env;
  let needs;
  try {
    needs = JSON.parse(NEEDS);
    if (!needs || typeof needs !== 'object' || Array.isArray(needs)) throw new Error('not an object');
  } catch {
    process.stderr.write('ci-gate: NEEDS is not set or not JSON; set NEEDS: ${{ toJSON(needs) }}\n');
    return 2;
  }
  const superseded = isSuperseded({ event: EVENT_NAME, runSha: RUN_SHA, prHeadSha: PR_HEAD_SHA });
  const verdict = gateVerdict(needs, { superseded });
  const lines = verdict.ok ? [] : summaryLines(needs, { failuresDir: FAILURES_DIR, quarantineRoot: BASE_QUARANTINE_ROOT });
  const summary = renderSummary(verdict, { prHeadSha: PR_HEAD_SHA, lines });
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, summary);
  process.stdout.write(summary);
  return verdict.ok && !verdict.superseded ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
