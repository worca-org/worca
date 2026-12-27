#!/usr/bin/env node
// Usage: node measure.mjs          measures everything, replays the saved bugs, writes the report
//        node measure.mjs report   only writes the report again
// Reads git and GitHub. Writes results.json and report.html beside this file, nothing else.
import { execFile, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chartCss, pairGraph, replayGraph, stateOf } from './charts.mjs';
import { replayAll } from './replay.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = 'worca-org/worca';
const FILE = join(HERE, 'results.json');
const BIG = { maxBuffer: 1 << 30, encoding: 'utf8', cwd: HERE };
const results = JSON.parse(readFileSync(FILE, 'utf8'));
const save = () => writeFileSync(FILE, `${JSON.stringify(results, null, 2)}\n`);
const git = (...a) => execFileSync('git', a, BIG);
const gh = (...a) => new Promise((ok, no) => execFile('gh', a, BIG, (e, out) => (e ? no(e) : ok(out))));
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
const minutes = (from, to) => (Date.parse(to) - Date.parse(from)) / 60000;
const round = (n) => (n === null ? null : Math.round(n * 10) / 10);

async function pool(items, size, fn) {
  const out = []; let next = 0;
  await Promise.all(Array.from({ length: size }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } }));
  return out;
}

function size(ref) {
  const sha = git('rev-parse', `${ref}^{commit}`).trim();
  const files = git('ls-tree', '-r', '-l', '--full-tree', sha).split('\n').map((l) => l.match(/ (\d+)\t(test\/.*\.test\.mjs)$/)).filter(Boolean);
  const tests = git('grep', '-hE', '^\\s*(await )?(t\\.)?(test|it)\\(', sha, '--', ':(top)test/*.test.mjs').split('\n').filter(Boolean).length;
  return { sha: sha.slice(0, 9), files: files.length, tests, megabytes: round(files.reduce((n, m) => n + Number(m[1]), 0) / 1e6) };
}

async function ci({ branch, skip, runs: want }) {
  const runs = [];
  for (let page = 1; runs.length < want; page++) {
    const q = `repos/${REPO}/actions/workflows/ci.yml/runs?status=completed&per_page=100&page=${page}${branch ? `&branch=${encodeURIComponent(branch)}` : ''}`;
    const got = JSON.parse(await gh('api', q)).workflow_runs;
    runs.push(...got.filter((r) => r.head_branch !== skip && ['success', 'failure'].includes(r.conclusion)));
    if (got.length < 100) break;
  }
  runs.length = Math.min(runs.length, want);
  const timed = await pool(runs.filter((r) => r.conclusion === 'success').slice(0, 40), 8, async (r) => {
    const { jobs } = JSON.parse(await gh('api', `repos/${REPO}/actions/runs/${r.id}/jobs?per_page=100`));
    const ran = jobs.filter((j) => j.started_at && j.completed_at && j.conclusion !== 'skipped');
    if (!ran.some((j) => /tests/i.test(j.name))) return null;
    const starts = ran.map((j) => j.started_at).sort(); const ends = ran.map((j) => j.completed_at).sort();
    return { wait: minutes(starts[0], ends.at(-1)), machine: ran.reduce((n, j) => n + minutes(j.started_at, j.completed_at), 0) };
  });
  const full = timed.filter(Boolean);
  return { from: runs.at(-1)?.created_at.slice(0, 10), to: runs[0]?.created_at.slice(0, 10), runs: runs.length, red: runs.filter((r) => r.conclusion === 'failure').length,
    timedRuns: full.length, waitMinutes: round(median(full.map((t) => t.wait))), machineMinutes: round(median(full.map((t) => t.machine))) };
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const num = (n, unit = '') => (n === null || n === undefined ? '<span class="none">not measured</span>' : `${Number(n).toLocaleString('en-US')}${unit}`);
const table = (head, rows) => `<div class="scroll"><table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const LISTS = { picked: 'Bugs that did the most harm', drawn: 'Bugs drawn by a fixed rule', stopped: 'Mistakes that CI stopped before merge' };
const ARMS = ['with', 'without'];
const NUMBERS = ['findings', 'testsLeft', 'costUsd', 'minutes'];

// A typing mistake in results.json must stop the report, never turn into a yes.
function check() {
  const wrong = [];
  for (const b of results.replay) {
    const id = `#${b.issue ?? b.pr}`;
    if (!LISTS[b.list]) wrong.push(`${id}: list`);
    if (![null, 'caught', 'missed'].includes(b.first)) wrong.push(`${id}: first`);
    if (![null, 'caught', 'missed', 'accepted'].includes(b.now) || (b.now === null) !== (b.first === null)) wrong.push(`${id}: now`);
    if (b.first && !b.proof) wrong.push(`${id}: proof`);
    if (b.now === 'accepted' && !b.note) wrong.push(`${id}: note, why we accept the risk`);
  }
  results.tdd.forEach((t, i) => {
    if (!t.task || !ARMS.includes(t.arm) || typeof t.passed !== 'boolean' || NUMBERS.some((k) => typeof t[k] !== 'number')) wrong.push(`tdd run ${i + 1}: incomplete`);
  });
  if (wrong.length) { console.error(`Fix results.json first:\n${wrong.join('\n')}`); process.exit(1); }
}

function suiteVerdict({ replay, nightly, goals }) {
  const count = (test) => replay.filter(test).length;
  const missed = count((b) => b.now === 'missed'); const firstMissed = count((b) => b.first === 'missed'); const open = count((b) => !b.now);
  if (nightly.serious) return ['bad', `Not yet: the old suite alone found ${nightly.serious} serious`];
  if (nightly.other > goals.nightlyOther) return ['bad', `Not yet: the old suite alone found ${nightly.other} other bugs`];
  if (firstMissed > goals.firstMissed) return ['bad', `The cut is too deep: ${firstMissed} bugs missed the first time`];
  if (missed) return ['bad', `Not yet: ${missed} missed, add a test or accept the risk`];
  if (open) return ['wait', `Not decided: ${replay.length - open} of ${replay.length} replayed`];
  if (nightly.weeks < goals.nightlyWeeks || nightly.serious === null || nightly.other === null) return ['wait', `The small suite can take over. Side by side: week ${nightly.weeks} of ${goals.nightlyWeeks}`];
  return ['ok', 'The old tests can go'];
}

function tddVerdict({ tdd, goals }) {
  const tasks = [...new Set(tdd.map((t) => t.task))];
  const more = [];
  for (const task of tasks) {
    const [a, b] = ARMS.map((arm) => tdd.filter((t) => t.task === task && t.arm === arm));
    const tries = Math.min(a.length, b.length); const failed = (list) => list.slice(0, tries).filter((t) => !t.passed).length;
    const extra = failed(b) - failed(a);
    if (tries >= 6 && extra >= 3) return ['bad', `Keep TDD: "${esc(task)}" fails more often without it`];
    if (tries < 3 || (extra >= 2 && tries < 6)) more.push(task);
  }
  if (tasks.length < goals.tddTasks) return ['wait', `Not decided: ${tasks.length} of ${goals.tddTasks} tasks tried`];
  if (more.length) return ['wait', `Not decided: more runs needed for ${esc(more.join(', '))}`];
  return ['ok', 'TDD can be optional'];
}

function report() {
  check();
  const { before, after, replay, tdd, nightly, goals } = results;
  const suite = suiteVerdict(results); const method = tddVerdict(results);
  const cost = [['Tests in the repo', 'size', 'tests', ''], ['Time to wait for CI', 'ci', 'waitMinutes', ' min'], ['Computer time per CI run', 'ci', 'machineMinutes', ' min']]
    .map(([name, part, key, unit]) => ({ name, unit, a: before?.[part]?.[key] ?? null, b: after?.[part]?.[key] ?? null }));
  const average = (arm, value) => { const t = tdd.filter((x) => x.arm === arm); return t.length ? Math.round((t.reduce((n, x) => n + value(x), 0) / t.length) * 100) / 100 : null; };
  const runs = [['Runs that pass every check', (t) => (t.passed ? 100 : 0), '%'], ['Critical and major findings', (t) => t.findings, ''], ['Tests left behind', (t) => t.testsLeft, ''], ['Cost per run', (t) => t.costUsd, ' USD'], ['Time per run', (t) => t.minutes, ' min']]
    .map(([name, value, unit]) => ({ name, unit, a: average('with', value), b: average('without', value) }));
  const link = (b) => `<a href="https://github.com/${REPO}/${b.issue ? 'issues' : 'pull'}/${b.issue ?? b.pr}">#${b.issue ?? b.pr}</a>`;
  const row = (b) => { const [cls, , word] = stateOf(b); return [`${link(b)} ${esc(b.what)}`, b.first ? stateOf({ now: b.first })[2] : '', `<span class="${cls}">${word}</span>`, esc(b.note)]; };
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tests and TDD: before and after</title>
<style>:root{color-scheme:light dark;--fg:#1c1d1f;--bg:#fff;--soft:#64676d;--line:#dfe1e5;--ok:#1a7f45;--bad:#b3261e;--wait:#8a5a00}@media(prefers-color-scheme:dark){:root{--fg:#e8e9eb;--bg:#17181a;--soft:#a0a4ab;--line:#34363a;--ok:#5fcf8c;--bad:#ff8a80;--wait:#e8b04b}}
body{font:16px/1.5 system-ui,sans-serif;color:var(--fg);background:var(--bg);max-width:860px;margin:0 auto;padding:32px 20px 64px}h1{font-size:28px;margin:0}h2{font-size:20px;margin:48px 0 4px}p{margin:8px 0;max-width:70ch}small,.soft{color:var(--soft)}
.answers{border-top:1px solid var(--line);margin-top:24px}.answers div{display:grid;grid-template-columns:200px 1fr;gap:16px;padding:14px 0;border-bottom:1px solid var(--line)}.answers b{font-size:18px}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th{text-align:left;font-weight:600;color:var(--soft);font-size:14px}th,td{padding:8px 16px 8px 0;border-bottom:1px solid var(--line);vertical-align:top}a{color:inherit}.ok{color:var(--ok)}.bad{color:var(--bad)}.wait{color:var(--wait)}.none{color:var(--soft)}summary{cursor:pointer;margin:20px 0 8px}@media(max-width:560px){.answers div{grid-template-columns:1fr;gap:2px}}${chartCss}</style>
<h1>Tests and TDD: before and after</h1><p class="soft">Made ${new Date().toISOString().slice(0, 10)}. The change is not merged: "after" is measured on its branch.</p>
<div class="answers"><div><span>Remove the old tests?</span><b class="${suite[0]}">${suite[1]}</b></div><div><span>Make TDD optional?</span><b class="${method[0]}">${method[1]}</b></div></div>
<h2>What do we save?</h2><p>Before is the full suite on dev. After is the small suite. Shorter is better.</p>${pairGraph(cost, ['Before', 'After'])}
<p class="soft">CI times are medians: before from ${before?.ci?.timedRuns ?? 0} green runs, after from ${after?.ci?.timedRuns ?? 0}. Commits ${esc(before?.size?.sha)} and ${esc(after?.size?.sha)}.</p>
<h2>What do we lose?</h2><p>We break the product again in ways that already happened once. Caught means that the small suite goes red.</p>${replayGraph(replay, LISTS)}
<details><summary>What each number stands for</summary>${table(['What must keep working', 'First time', 'Now', 'Note'], replay.map(row))}</details>
<h2>Does TDD help?</h2>${tdd.length ? `<p>The same tasks, with and without mandatory TDD. Averages per run.</p>${pairGraph(runs, ['With', 'Without'])}` : '<p>No runs yet. The graph will compare the same tasks with and without mandatory TDD: checks passed, findings, tests left behind, cost and time.</p>'}
<h2>What does only the old suite find?</h2><p>Both suites run side by side for ${goals.nightlyWeeks} weeks. This is a safety net, not proof.</p>${table(['', 'So far', 'Limit'], [['Weeks', num(nightly.weeks), goals.nightlyWeeks], ['Serious bugs', num(nightly.serious), 0], ['Other bugs', num(nightly.other), goals.nightlyOther]])}</html>`;
  writeFileSync(join(HERE, 'report.html'), html);
  console.log([`Remove the old tests? ${suite[1]}`, `Make TDD optional? ${method[1]}`, '', ...cost.map((r) => `- ${r.name}: ${r.a} → ${r.b}${r.unit}`)].join('\n'));
}

async function all() {
  check();
  const { compare } = results;
  const fetched = (ref) => { git('fetch', '-q', '--no-tags', '--no-write-fetch-head', `https://github.com/${REPO}.git`, ref); return git('ls-remote', `https://github.com/${REPO}.git`, ref).split('\t')[0]; };
  fetched('refs/heads/dev');
  const small = fetched(compare.small);
  if (!small) throw new Error(`${compare.small} is not on GitHub`);
  console.log('Counting tests and reading CI…');
  const [beforeCi, afterCi] = await Promise.all([ci({ skip: compare.smallBranch, runs: 300 }), ci({ branch: compare.smallBranch, runs: 300 })]);
  results.before = { size: size(compare.old), ci: beforeCi };
  results.after = { size: size(small), ci: afterCi };
  replayAll({ replay: results.replay, repo: git('rev-parse', '--show-toplevel').trim(), oldSha: compare.old, smallSha: small, patches: join(HERE, 'bugs') });
  save();
  report();
  console.log(`\nReport: ${join(HERE, 'report.html')}`);
}

const [command] = process.argv.slice(2);
if (command === 'report') report();
else if (!command) await all();
else { console.error('Use: node measure.mjs [report]'); process.exit(1); }
