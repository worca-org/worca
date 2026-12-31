// Usage: node confirm.mjs collect --log <file> --out <file>, or: apply --log <file> --answers <file> --checkout <dir> --head <sha> --result <dir>
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import assemble from '../../scripts/pr-review-assemble.mjs';
import { lensesOf } from '../../assemble/score.mjs';
import { readChecked } from '../export-verdict.mjs';
import { pipelineDirOf } from '../outcome.mjs';
import { LENS, MAX, parseAnswers } from './format.mjs';

const json = (file) => JSON.parse(readFileSync(file, 'utf8'));

export function runOf(log) {
  const dir = pipelineDirOf(readFileSync(log, 'utf8'));
  if (!dir) return null;
  for (let cycle = 9; cycle >= 0; cycle -= 1) if (existsSync(join(dir, `pr-assembled-cycle${cycle}.json`))) return { dir, cycle };
  return null;
}

export function collect(run) {
  const made = json(join(run.dir, `pr-assembled-cycle${run.cycle}.json`));
  if (json(made.inputs.scan.path).evidence?.tryout?.status !== 'done') return [];
  return json(made.outputs.issues.path).issues
    .filter((i) => !lensesOf(i).includes(LENS))
    .slice(0, MAX.points)
    .map(({ id, severity, title, detail, location, consequence }) => ({ id, severity, title, detail: String(detail ?? '').slice(0, 1200), location, consequence }));
}

export async function apply(run, { answers, checkout, result }) {
  const made = json(join(run.dir, `pr-assembled-cycle${run.cycle}.json`));
  const scan = json(made.inputs.scan.path);
  scan.evidence.tryout.points = answers;
  writeFileSync(made.inputs.scan.path, JSON.stringify(scan));
  await rebuild(run, { checkout, result });
}

export async function rebuild(run, { checkout, result, words }) {
  const made = json(join(run.dir, `pr-assembled-cycle${run.cycle}.json`));
  const { verdict, threads } = await assemble({ ...made, words, ctx: { cwd: existsSync(made.cwd) ? made.cwd : checkout, pipelineDir: run.dir }, log: (level, text) => console.log(`pr-review: ${text}`) });
  const { summary, issues, score, openBefore, ownText } = verdict;
  writeFileSync(join(result, 'verdict.json'), JSON.stringify({ summary, issues, verdict: verdict.verdict, ...(score === undefined ? {} : { score }), ...(openBefore === undefined ? {} : { openBefore }), ...(ownText === true ? { ownText } : {}) }));
  if (made.outputs.points) copyFileSync(made.outputs.points.path, join(result, 'points.json'));
  writeFileSync(join(result, 'checked.json'), JSON.stringify(readChecked(run.dir, run.cycle)));
  return { threads };
}

export async function main([what, ...argv]) {
  const { values: a } = parseArgs({ args: argv, options: Object.fromEntries(['log', 'out', 'answers', 'checkout', 'head', 'result'].map((k) => [k, { type: 'string' }])) });
  const run = runOf(a.log);
  if (!run) return 0;
  if (what === 'collect') {
    const points = collect(run);
    if (points.length) writeFileSync(a.out, JSON.stringify({ version: 1, points }));
    return 0;
  }
  const r = parseAnswers(readFileSync(a.answers, 'utf8'), { head: a.head });
  if (r.ok && r.points.length) await apply(run, { answers: r.points, checkout: a.checkout, result: a.result });
  else console.log(`pr-review: the points stay as the reviewers wrote them${r.ok ? '' : `: ${r.error}`}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(await main(process.argv.slice(2)));
