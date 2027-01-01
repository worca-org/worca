// Usage: --worca-app <dir> --log <file> --exit <n> --out <dir>. Always exits 0.
import { readFileSync, statSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { outcomeOfRun, pipelineDirOf } from './outcome.mjs';
import { checkedFrom } from '../gate/evidence.mjs';
import { STATES } from '../assemble/state.mjs';
import { isUnread } from '../gate/earlier.mjs';

const MAX_CHECKED_BYTES = 1024 * 1024;
const UNREAD = { version: 1, notFullyChecked: true, reasons: ['result'], failedNew: null, unread: null };

function arg(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

function scanOf(pipelineDir, cycle) {
  try {
    const file = join(pipelineDir, `pr-scan-cycle${cycle}.json`);
    return statSync(file).size > MAX_CHECKED_BYTES ? null : JSON.parse(readFileSync(file, 'utf8'));
  } catch { return null; }
}

function failedNewOf(scan) {
  const { fail, notCompared } = scan?.evidence?.counts ?? {};
  if (!Number.isInteger(fail) || !Number.isInteger(notCompared) || fail < 0 || notCompared < 0 || fail < notCompared) return null;
  return fail - notCompared;
}

function setAsideIn(pipelineDir, cycle) {
  try {
    const file = join(pipelineDir, `pr-issues-cycle${cycle}.json`);
    const list = statSync(file).size > MAX_CHECKED_BYTES ? null : JSON.parse(readFileSync(file, 'utf8'))?.setAside;
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

function skipRuleOf(pipelineDir) {
  try {
    const file = join(pipelineDir, 'pr-scan-cycle1.json');
    return statSync(file).size > MAX_CHECKED_BYTES ? null : JSON.parse(readFileSync(file, 'utf8'))?.skip?.rule ?? null;
  } catch { return null; }
}

export function readChecked(pipelineDir, cycle) {
  try {
    if (!pipelineDir || !Number.isInteger(cycle) || cycle < 0) return UNREAD;
    const file = join(pipelineDir, `pr-issues-cycle${cycle}.json`);
    if (statSync(file).size > MAX_CHECKED_BYTES) return UNREAD;
    const issues = JSON.parse(readFileSync(file, 'utf8'));
    const scan = scanOf(pipelineDir, cycle);
    return { version: 1, ...checkedFrom(issues), failedNew: failedNewOf(scan), unread: [issues?.unread, scan?.unread].find(isUnread) ?? null, ...(STATES.includes(issues?.state) ? { state: issues.state } : {}), ...(Number.isInteger(issues?.small) && issues.small > 0 ? { small: issues.small } : {}) };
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
  let lastCycle;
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
      lastCycle = last?.cycle;
      if (last) {
        const v = { summary: last.summary, issues: last.issues };
        if (last.verdict !== undefined) v.verdict = last.verdict;
        if (last.score !== undefined) v.score = last.score;
        if (last.openBefore !== undefined) v.openBefore = last.openBefore;
        if (last.ownText === true) v.ownText = true;
        writeFileSync(join(out, 'verdict.json'), JSON.stringify(v));
        try {
          const pointsFile = join(pipelineDir, `pr-points-cycle${last.cycle}.json`);
          if (statSync(pointsFile).size <= MAX_CHECKED_BYTES) copyFileSync(pointsFile, join(out, 'points.json'));
        } catch {}
      }
    }
  } catch (e) {
    process.stderr.write(`pr-review: could not read the run's verdict: ${e?.message ?? e}\n`);
    pipelineDir = null;
    verdicts = [];
  }
  writeFileSync(join(out, 'checked.json'), JSON.stringify(readChecked(dirFromLog, lastCycle)));
  const setAside = setAsideIn(dirFromLog, lastCycle);
  if (setAside.length) writeFileSync(join(out, 'set-aside.json'), `${JSON.stringify({ version: 1, points: setAside }, null, 2)}\n`);
  writeFileSync(join(out, 'outcome.json'), JSON.stringify(outcomeOfRun({ exitCode, pipelineDir, verdicts, skipRule: skipRuleOf(dirFromLog) })));
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((c) => process.exit(c));
}
