// Usage: --worca-app <dir> --log <file> --exit <n> --out <dir>. Always exits 0.
import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { outcomeOfRun, pipelineDirOf } from './outcome.mjs';
import { NOT_FULLY_CHECKED_REASONS } from '../gate/evidence.mjs';

const MAX_CHECKED_BYTES = 1024 * 1024;
const UNREAD = { version: 1, notFullyChecked: true, reasons: ['result'] };

function arg(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

export function readChecked(pipelineDir) {
  try {
    if (!pipelineDir) return UNREAD;
    const last = readdirSync(pipelineDir)
      .map((f) => /^pr-issues-cycle(\d+)\.json$/.exec(f))
      .filter(Boolean)
      .sort((a, b) => Number(a[1]) - Number(b[1]))
      .at(-1);
    if (!last) return UNREAD;
    const file = join(pipelineDir, last[0]);
    if (statSync(file).size > MAX_CHECKED_BYTES) return UNREAD;
    const v = JSON.parse(readFileSync(file, 'utf8'));
    const ok = typeof v?.notFullyChecked === 'boolean' && Array.isArray(v.reasons)
      && v.reasons.every((r) => NOT_FULLY_CHECKED_REASONS.includes(r)) && new Set(v.reasons).size === v.reasons.length;
    return ok ? { version: 1, notFullyChecked: v.notFullyChecked, reasons: v.reasons } : UNREAD;
  } catch { return UNREAD; }
}

export async function main(argv) {
  const app = arg(argv, '--worca-app');
  const logFile = arg(argv, '--log');
  const out = arg(argv, '--out');
  const exitCode = Number.parseInt(arg(argv, '--exit') ?? '', 10);
  mkdirSync(out, { recursive: true });
  let pipelineDir = null;
  let verdicts = [];
  let dirFromLog = null;
  try { dirFromLog = pipelineDirOf(readFileSync(logFile, 'utf8')); } catch {}
  writeFileSync(join(out, 'checked.json'), JSON.stringify(readChecked(dirFromLog)));
  try {
    pipelineDir = dirFromLog;
    if (pipelineDir) {
      const base = resolve(app);
      const { resolvePipelineId } = await import(pathToFileURL(join(base, 'src/core/artifacts.mjs')).href);
      const { runVerdicts } = await import(pathToFileURL(join(base, 'src/core/pr-post.mjs')).href);
      const id = resolvePipelineId(pipelineDir);
      if (!id) throw new Error('the pipeline directory has no run id');
      verdicts = runVerdicts(id);
      const last = [...verdicts].sort((a, b) => (a.cycle ?? 0) - (b.cycle ?? 0)).at(-1);
      if (last) {
        const v = { summary: last.summary, issues: last.issues };
        if (last.verdict !== undefined) v.verdict = last.verdict;
        if (last.score !== undefined) v.score = last.score;
        writeFileSync(join(out, 'verdict.json'), JSON.stringify(v));
      }
    }
  } catch (e) {
    process.stderr.write(`pr-review: could not read the run's verdict: ${e?.message ?? e}\n`);
    pipelineDir = null;
    verdicts = [];
  }
  writeFileSync(join(out, 'outcome.json'), JSON.stringify(outcomeOfRun({ exitCode, pipelineDir, verdicts })));
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((c) => process.exit(c));
}
