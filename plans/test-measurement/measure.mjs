#!/usr/bin/env node
// Usage: node measure.mjs          times both suites on this machine and puts the saved bugs back, for everyone
//        node measure.mjs --try    the same with a few test files, about a minute, nothing saved
//        node measure.mjs tdd      two agents repair the same bug, with and without TDD; costs money, asks for --yes
//        node measure.mjs send     sends this machine's results as a draft pull request, needs gh
//        node measure.mjs report   writes the report from every machine, also from the ones sent to GitHub
//        node measure.mjs shared   reads the CI times from GitHub again, needs gh
// Writes only beside this file. Only send changes anything on GitHub.
import { execFile, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chartCss, pairGraph, replayGraph, stateOf } from './charts.mjs';
import { replayAll, runTests, withCopies } from './copies.mjs';
import { collect, readMine, REPO, saveMine, send } from './machines.mjs';
import { ARMS, nextTask, tddPair } from './tdd.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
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
const idOf = (b) => String(b.issue ?? b.pr);
const range = (xs, unit = '') => { const [a, b] = [Math.min(...xs), Math.max(...xs)]; return a === b ? `${a}${unit}` : `${a} to ${b}${unit}`; };
const mean = (xs) => (xs.length ? round(xs.reduce((n, x) => n + x, 0) / xs.length) : null);
const some = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Everything the report says comes from here: the machines that measured these two commits, and every TDD run.
function gather() {
  const all = collect(); const { compare, replay, tdd } = results;
  const machines = all.filter((m) => m.old === compare.old && m.small === compare.small && m.runs.length);
  const bugs = replay.map((b) => {
    const seen = machines.map((m) => m.bugs[idOf(b)]?.result).filter(Boolean); const missed = seen.filter((s) => s === 'missed').length;
    // One miss is enough: a test that notices a bug only on some machines does not protect us.
    return { ...b, seen: seen.length, missed, now: !seen.length ? null : missed ? (b.accepted ? 'accepted' : 'missed') : 'caught' };
  });
  const runs = all.flatMap((m) => m.tdd).filter((t) => t.model === tdd.model && tdd.tasks.some((k) => k.id === t.task));
  return { machines, bugs, runs };
}

function suiteVerdict(bugs) {
  const { nightly, goals } = results;
  const missed = bugs.filter((b) => b.missed).length; const open = bugs.filter((b) => !b.now).length;
  if (nightly.serious) return ['bad', `Not yet: the old suite alone found ${nightly.serious} serious`];
  if (nightly.other > goals.nightlyOther) return ['bad', `Not yet: the old suite alone found ${nightly.other} other bugs`];
  if (missed > goals.firstMissed) return ['bad', `Not yet: the small suite misses ${missed} of ${bugs.length} bugs`];
  if (bugs.some((b) => b.now === 'missed')) return ['bad', `Not yet: ${missed} missed, add a test or accept the risk`];
  if (open) return ['wait', `Not decided: ${bugs.length - open} of ${bugs.length} bugs tried`];
  if (nightly.weeks < goals.nightlyWeeks || nightly.serious === null || nightly.other === null) return ['wait', `The small suite can take over. Side by side: week ${nightly.weeks} of ${goals.nightlyWeeks}`];
  return ['ok', 'The old tests can go'];
}

function tddVerdict(tdd) {
  const { tasks } = results.tdd; let open = 0;
  for (const { id } of tasks) {
    const [a, b] = ARMS.map((arm) => tdd.filter((t) => t.task === id && t.arm === arm));
    const tries = Math.min(a.length, b.length); const failed = (list) => list.slice(0, tries).filter((t) => !t.passed).length;
    const extra = failed(b) - failed(a);
    if (tries >= 6 && extra >= 3) return ['bad', `Keep TDD: #${id} fails more often without it`];
    if (tries < 3 || (extra >= 2 && tries < 6)) open++;
  }
  if (!tdd.length) return ['wait', 'Not measured yet'];
  return open ? ['wait', `Not decided: ${some(tdd.length, 'run')} so far, ${some(open, 'task')} of ${tasks.length} need more`] : ['ok', 'TDD can be optional'];
}

const minutesOf = (m, suite, key = 'minutes') => mean(m.runs.filter((r) => r.suite === suite).map((r) => r[key]));

// What the numbers say, in sentences. Written new from the data every time.
function conclusion({ machines, bugs, runs }, suite, method) {
  const out = []; const tried = bugs.filter((b) => b.now);
  const both = machines.filter((m) => minutesOf(m, 'before') && minutesOf(m, 'after'));
  if (both.length) out.push(`<b>Speed:</b> the small suite takes ${range(both.map((m) => minutesOf(m, 'after')), ' minutes')} instead of ${range(both.map((m) => minutesOf(m, 'before')))}. That is ${range(both.map((m) => Math.round(minutesOf(m, 'before') / minutesOf(m, 'after'))))} times faster, measured on ${some(both.length, 'machine')}.`);
  if (tried.length) {
    const lost = tried.filter((b) => b.missed); const harm = lost.filter((b) => b.list === 'picked').length;
    out.push(lost.length ? `<b>Protection:</b> it does not notice ${lost.length} of ${tried.length} past bugs, ${harm} of them among the ${bugs.filter((b) => b.list === 'picked').length} that did the most harm. The old suite notices all of them.` : `<b>Protection:</b> it notices all ${tried.length} past bugs that were tried.`);
    const shared = tried.filter((b) => b.seen > 1); const same = shared.filter((b) => !b.missed || b.missed === b.seen).length;
    out.push(shared.length ? `<b>Consistency:</b> the machines agree on ${same} of ${shared.length} bugs${same < shared.length ? '. Where they differ, we count a miss' : ', so the result does not depend on the machine'}.` : '<b>Consistency:</b> only one machine so far. A second one shows whether the result depends on the machine.');
  }
  if (runs.length) {
    const part = (arm) => { const t = runs.filter((r) => r.arm === arm); return `${t.filter((r) => r.passed).length} of ${t.length}`; };
    out.push(`<b>TDD:</b> agents repaired the bug in ${part('with')} runs with TDD and in ${part('without')} without it.${method[0] === 'wait' ? ' That is too few runs for an answer.' : ''}`);
  } else out.push('<b>TDD:</b> not measured yet, so nothing here says whether agents need it.');
  if (suite[0] === 'bad') out.push('<b>What to do:</b> keep the old tests for now. Bring back a test for each missed bug, then measure again with newly drawn bugs, because tests written for these ones prove little about others.');
  else if (suite[0] === 'ok') out.push('<b>What to do:</b> the old tests can be deleted.');
  else if (tried.length === bugs.length) out.push('<b>What to do:</b> let the small suite decide on merges and run both side by side.');
  return `<ul>${out.map((s) => `<li>${s}</li>`).join('')}</ul><p class="soft">This measures bugs we already had. It cannot show bugs nobody has seen yet.</p>`;
}

// One pair of bars per machine, then the tests that do not end the same way everywhere.
function machinesSection(list) {
  if (!list.length) return '<p>No results yet. Everyone who runs the command and sends the result adds one machine here.</p>';
  const name = (m, i) => `${i + 1}. ${esc(m.system)}, ${m.cores} cores`;
  const label = (m, i) => `${name(m, i)}<small>${esc(m.cpu)}, ${m.memoryGb} GB, Node ${esc(m.node.slice(1))}</small>`;
  const bars = (key) => pairGraph(list.map((m, i) => ({ name: label(m, i), unit: ' min', a: minutesOf(m, 'before', key), b: minutesOf(m, 'after', key) })), ['Before', 'After']);
  const count = list.map((m, i) => { const s = Object.values(m.bugs); return [name(m, i), s.length ? `${s.filter((b) => b.result === 'caught').length} of ${s.length}` : 'not finished']; });
  const title = { before: 'Before', after: 'After' };
  // Results from the first version of the command have red tests that the command itself caused.
  const fair = list.map((m, i) => ({ m, at: i + 1 })).filter(({ m }) => m.method >= 2);
  const red = ['before', 'after'].flatMap((suite) => {
    const runs = fair.flatMap(({ m, at }) => m.runs.filter((r) => r.suite === suite).map((r) => ({ ...r, at })));
    return [...new Set(runs.flatMap((r) => r.red))].map((n) => { const hit = runs.filter((r) => r.red.includes(n)); return [title[suite], esc(n), `${hit.length} of ${runs.length}`, [...new Set(hit.map((r) => r.at))].join(', ')]; });
  });
  const early = list.length - fair.length;
  return `<h3>Time to run all tests</h3>${bars('minutes')}<h3>Computer time</h3><p class="soft">All cores added up, with everything else the machine did meanwhile.</p>${bars('computerMinutes')}
<h3>Bugs the small suite notices</h3>${table(['Machine', 'Noticed'], count)}
<h3>Tests that fail without a bug</h3>${!fair.length ? '<p>No machine has run the current version of the command yet.</p>' : red.length ? `<p>A test that fails in some runs only is unreliable, or depends on the machine.</p>${table(['Suite', 'Test', 'Red in runs', 'On machine'], red)}` : '<p>None. Both suites were green in every run.</p>'}${early ? `<p class="soft">${some(early, 'machine')} ran the first version of the command, which broke some old tests itself. Those red tests are left out.</p>` : ''}`;
}

function tddSection(runs) {
  const { tasks } = results.tdd;
  if (!runs.length) return `<p>Two agents repair the same bug, one with today's test-first rules and one without. Tests they never see decide who succeeded. ${tasks.length} tasks, three tries each way.</p><p>No runs yet.</p>`;
  const average = (arm, value) => { const t = runs.filter((x) => x.arm === arm); return t.length ? Math.round((t.reduce((n, x) => n + value(x), 0) / t.length) * 100) / 100 : null; };
  const rows = [['Repairs that work', (t) => (t.passed ? 100 : 0), '%', 0], ['Tests left behind', (t) => t.testsLeft, ''], ['Cost per run', (t) => t.costUsd, ' USD'], ['Time per run', (t) => t.minutes, ' min']]
    .map(([name, value, unit, whole]) => { const [a, b] = ARMS.map((arm) => average(arm, value)); return { name, unit, a: whole === 0 && a !== null ? Math.round(a) : a, b: whole === 0 && b !== null ? Math.round(b) : b }; });
  const cell = (id, arm) => { const t = runs.filter((r) => r.task === id && r.arm === arm); return t.length ? `${t.filter((r) => r.passed).length} of ${t.length}` : '–'; };
  return `<p>Two agents repair the same bug, one with today's test-first rules and one without. Tests they never see decide who succeeded. Averages per run.</p>${pairGraph(rows, ['With', 'Without'])}
<h3>Repairs that work, by task</h3>${table(['Task', 'With TDD', 'Without TDD'], tasks.map((t) => [`${esc(t.kind)}, #${t.id}`, cell(t.id, 'with'), cell(t.id, 'without')]))}`;
}

function report() {
  const { before, after, nightly, goals } = results; const data = gather(); const { machines, bugs, runs } = data;
  const suite = suiteVerdict(bugs); const method = tddVerdict(runs);
  const cost = [['Tests in the repo', 'size', 'tests', ''], ['Time to wait for CI', 'ci', 'waitMinutes', ' min'], ['Computer time per CI run', 'ci', 'machineMinutes', ' min']]
    .map(([name, part, key, unit]) => ({ name, unit, a: before?.[part]?.[key] ?? null, b: after?.[part]?.[key] ?? null }));
  const link = (b) => `<a href="https://github.com/${REPO}/${b.issue ? 'issues' : 'pull'}/${idOf(b)}">#${idOf(b)}</a>`;
  const row = (b) => { const [cls, , word] = stateOf(b); return [`${link(b)} ${esc(b.what)}`, `<span class="${cls}">${word}</span>`, esc(b.accepted || b.note)]; };
  const tried = bugs.some((b) => b.now);
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tests and TDD: before and after</title>
<style>:root{color-scheme:light dark;--fg:#1c1d1f;--bg:#fff;--soft:#64676d;--line:#dfe1e5;--ok:#1a7f45;--bad:#b3261e;--wait:#8a5a00}@media(prefers-color-scheme:dark){:root{--fg:#e8e9eb;--bg:#17181a;--soft:#a0a4ab;--line:#34363a;--ok:#5fcf8c;--bad:#ff8a80;--wait:#e8b04b}}
body{font:16px/1.5 system-ui,sans-serif;color:var(--fg);background:var(--bg);max-width:860px;margin:0 auto;padding:32px 20px 64px}h1{font-size:28px;margin:0}h2{font-size:20px;margin:48px 0 4px}p,ul{margin:8px 0;max-width:70ch}ul{padding-left:20px}li{margin:6px 0}small,.soft{color:var(--soft)}
.answers{border-top:1px solid var(--line);margin-top:24px}.answers div{display:grid;grid-template-columns:200px 1fr;gap:16px;padding:14px 0;border-bottom:1px solid var(--line)}.answers b{font-size:18px}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th{text-align:left;font-weight:600;color:var(--soft);font-size:14px}th,td{padding:8px 16px 8px 0;border-bottom:1px solid var(--line);vertical-align:top}a{color:inherit}.ok{color:var(--ok)}.bad{color:var(--bad)}.wait{color:var(--wait)}.none{color:var(--soft)}summary{cursor:pointer;margin:20px 0 8px}@media(max-width:560px){.answers div{grid-template-columns:1fr;gap:2px}}${chartCss}</style>
<h1>Tests and TDD: before and after</h1><p class="soft">Made ${new Date().toISOString().slice(0, 10)} from ${some(machines.length, 'machine')} and ${some(runs.length, 'TDD run')}. The change is not merged: "after" is measured on its branch.</p>
<div class="answers"><div><span>Remove the old tests?</span><b class="${suite[0]}">${suite[1]}</b></div><div><span>Make TDD optional?</span><b class="${method[0]}">${method[1]}</b></div></div>
<h2>Conclusion</h2>${conclusion(data, suite, method)}
<h2>What do we save in CI?</h2><p>Before is the full suite on dev. After is the small suite. Shorter is better.</p>${pairGraph(cost, ['Before', 'After'])}
<p class="soft">CI times are medians: before from ${before?.ci?.timedRuns ?? 0} green runs, after from ${after?.ci?.timedRuns ?? 0}. Commits ${esc(before?.size?.sha)} and ${esc(after?.size?.sha)}.</p>
<h2>What do we lose?</h2>${tried ? `<p>We break the product again in ways that already happened once. Caught means that the small suite goes red.</p>${replayGraph(bugs, LISTS)}
<details><summary>What each number stands for</summary>${table(['What must keep working', 'Result', 'Note'], bugs.map(row))}</details>` : '<p>No results yet.</p>'}
<h2>Is it the same on every machine?</h2>${machinesSection(machines)}
<h2>Does TDD help?</h2>${tddSection(runs)}
<h2>What does only the old suite find?</h2>${nightly.weeks ? table(['', 'So far', 'Limit'], [['Weeks', num(nightly.weeks), goals.nightlyWeeks], ['Serious bugs', num(nightly.serious), 0], ['Other bugs', num(nightly.other), goals.nightlyOther]]) : `<p>Not started. Once the small suite passes, both run side by side for ${goals.nightlyWeeks} weeks before any old test is deleted.</p>`}</html>`;
  writeFileSync(join(HERE, 'report.html'), html);
  console.log(`Remove the old tests? ${suite[1]}\nMake TDD optional? ${method[1]}\nFrom ${some(machines.length, 'machine')} and ${some(runs.length, 'TDD run')}.\nReport: ${join(HERE, 'report.html')}`);
}

// Everyone measures the same two commits, whatever their own checkout holds.
function commits() {
  const { old, small } = results.compare;
  git('fetch', '-q', '--no-tags', '--no-write-fetch-head', `https://github.com/${REPO}.git`, old, small);
  return { repo: git('rev-parse', '--show-toplevel').trim(), oldSha: old, smallSha: small };
}

async function machine(trial) {
  const info = { ...readMine(results.compare), runs: [], bugs: {} };
  console.log(trial ? 'A trial with a few test files.' : 'This takes a while and uses the whole machine. Close heavy apps and plug in a laptop.');
  const keep = () => { if (!trial) saveMine(info); };
  await withCopies(commits(), async ({ old, small, home }) => {
    for (const [suite, dir, files] of [['after', small, ['test/ask-schedules.test.mjs']], ['before', old, ['test/ask-schedule-card.test.mjs']], ['after', small, ['test/ask-schedules.test.mjs']]]) {
      const name = suite === 'before' ? 'Old suite' : 'Small suite';
      console.log(`${name}…`);
      const r = await runTests(dir, home, trial ? files : [], (n) => console.log(`  ${n} min`));
      info.runs.push({ suite, ...r, minutes: round(r.minutes), computerMinutes: round(r.computerMinutes) });
      console.log(`${name}: ${round(r.minutes)} min, ${r.tests} tests, ${r.skipped} skipped here, ${r.red.length} red`);
      keep();
    }
    console.log('Putting the saved bugs back…');
    const replay = results.replay.map((b) => ({ ...b })).filter((b) => !trial || b.issue === 1567);
    const wholeSuite = trial ? null : [...new Set(info.runs.filter((r) => r.suite === 'after').flatMap((r) => r.red))];
    await replayAll({ replay, wholeSuite, patches: join(HERE, 'bugs') }, { old, small, home });
    info.bugs = Object.fromEntries(replay.filter((b) => b.now).map((b) => [b.issue ?? b.pr, { result: b.now, by: b.caughtBy }]));
    keep();
  });
  if (trial) { console.log('The trial works. Nothing was saved.'); return; }
  report();
  console.log('\nThank you. Send your result with: node measure.mjs send');
}

async function tdd(yes) {
  const { tasks, model, limitUsd } = results.tdd; const task = nextTask(tasks, gather().runs);
  console.log(`Two agents repair bug #${task.id}, one with test-first rules and one without. They use your own claude login, ${model}, and stop at ${limitUsd} USD each.`);
  if (!yes) { console.log('Nothing was started. To start: node measure.mjs tdd --yes'); return; }
  await withCopies(commits(), async (copies) => {
    console.log('Both agents are working. This can take half an hour…');
    const pair = await tddPair({ task, model, limit: limitUsd, patches: join(HERE, 'bugs') }, copies);
    for (const r of pair) console.log(`${r.arm === 'with' ? 'With TDD' : 'Without TDD'}: ${r.passed ? 'the repair works' : 'the repair does not work'}, ${r.testsLeft} tests left, ${r.costUsd} USD, ${r.minutes} min`);
    const info = readMine(results.compare); info.tdd.push(...pair); saveMine(info);
  });
  report();
  console.log('\nThank you. Send your result with: node measure.mjs send');
}

async function shared() {
  const { compare } = results; commits();
  console.log('Counting tests and reading CI…');
  const [beforeCi, afterCi] = await Promise.all([ci({ skip: compare.smallBranch, runs: 300 }), ci({ branch: compare.smallBranch, runs: 300 })]);
  results.before = { size: size(compare.old), ci: beforeCi };
  results.after = { size: size(compare.small), ci: afterCi };
  save();
  report();
}

const [command, option] = process.argv.slice(2);
try {
  if (command === 'report') report();
  else if (command === 'shared') await shared();
  else if (command === 'tdd') await tdd(option === '--yes');
  else if (command === 'send') console.log(`Your results: ${send()}`);
  else if (!command || command === '--try') await machine(Boolean(command));
  else throw new Error('Use: node measure.mjs [--try | tdd | send | report | shared]');
} catch (e) { console.error(e.message); process.exitCode = 1; }
