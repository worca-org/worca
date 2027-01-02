// Usage: node words.mjs collect --worca-app <dir> --log <file> --facts <dir> --limit <usd> --out <dir> [--extra <file>]...
// Usage: node words.mjs ask <prompt file>, or: apply --log <file> --answer <file> --checkout <dir> --result <dir>
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { main as exportCost } from '../export-cost.mjs';
import { rebuild, runOf } from '../tryout/confirm.mjs';

const MOST_USD = 0.5;
const LEAST_USD = 0.1;
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const maybe = (file) => { try { return json(file); } catch { return null; } };

export function withThreads(facts, earlier) {
  const known = new Map((earlier?.points ?? []).map((p) => [p.id, p]));
  const add = (p) => {
    const e = known.get(p.id);
    return e ? { ...p, asked: e.consequence, said: e.said ?? [], mine: e.answers } : p;
  };
  return { ...facts, points: facts.points.map(add), closed: facts.closed.map(add) };
}

export async function spentUsd({ app, log, extra }) {
  const out = mkdtempSync(join(tmpdir(), 'pr-review-spent-'));
  await exportCost(['--worca-app', app, '--log', log, '--out', out, ...extra.flatMap((f) => ['--extra', f])]);
  return json(join(out, 'cost.json')).costUsd;
}

async function collect(a) {
  const run = runOf(a.log);
  const facts = run && maybe(join(run.dir, `pr-facts-cycle${run.cycle}.json`));
  if (!facts || !(facts.statusWanted || facts.points.length || facts.closed.length)) return console.log('pr-review: nothing to word');
  const spent = await spentUsd({ app: a['worca-app'], log: a.log, extra: a.extra ?? [] });
  const usd = spent === null ? 0 : Math.floor(Math.min(MOST_USD, Number(a.limit) - spent) * 100) / 100;
  if (usd < LEAST_USD) return console.log('pr-review: the cost limit leaves no room to word the review');
  const pr = maybe(join(a.facts, 'pr.json'))?.pull_request;
  mkdirSync(a.out, { recursive: true });
  writeFileSync(join(a.out, 'task.json'), JSON.stringify({ pullRequest: { title: String(pr?.title ?? '').slice(0, 300), text: String(pr?.body ?? '').slice(0, 4000) }, ...withThreads(facts, maybe(join(a.facts, 'earlier', 'earlier.json'))) }, null, 1));
  writeFileSync(join(a.out, 'usd'), String(usd));
}

export function answerOf(text) {
  try {
    const result = String(JSON.parse(text).result ?? '');
    const answer = JSON.parse(result.slice(result.indexOf('{'), result.lastIndexOf('}') + 1));
    return answer && typeof answer === 'object' ? answer : null;
  } catch { return null; }
}

function ask(prompt) {
  const r = spawnSync('claude', ['-p', '--model', 'opus', '--tools', '', '--strict-mcp-config', '--permission-mode', 'dontAsk', '--setting-sources', '', '--no-session-persistence',
    '--max-budget-usd', String(Number(process.env.USD)), '--output-format', 'json', '--system-prompt-file', prompt], { input: readFileSync(0, 'utf8'), encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'], maxBuffer: 16 * 1024 * 1024 });
  process.stdout.write(r.stdout ?? '');
}

async function apply(a) {
  const answer = existsSync(a.answer) ? answerOf(readFileSync(a.answer, 'utf8')) : null;
  const run = answer && runOf(a.log);
  if (!run) return console.log('pr-review: the review keeps the text made from code');
  const { threads = {} } = await rebuild(run, { checkout: a.checkout, result: a.result, words: answer });
  writeFileSync(join(a.result, 'threads.json'), JSON.stringify({ version: 1, threads }));
}

export async function main([what, ...argv]) {
  if (what === 'ask') ask(argv[0]);
  else {
    const names = ['worca-app', 'log', 'facts', 'limit', 'out', 'answer', 'checkout', 'result'];
    const { values } = parseArgs({ args: argv, options: { ...Object.fromEntries(names.map((k) => [k, { type: 'string' }])), extra: { type: 'string', multiple: true } } });
    await (what === 'collect' ? collect : apply)(values);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(await main(process.argv.slice(2)));
