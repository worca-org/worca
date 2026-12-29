import { basename, resolve } from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { ensureWeeklyScan, resumeRefusal, scanVerdict } from '../core/memory/hindsight.mjs';
import { readList } from '../core/memory/list.mjs';
import { HINDSIGHT_NAME, HINDSIGHT_WORKFLOW_ID, SCAN_WORDS, isScanSize, scanTask } from '../shared/hindsight.mjs';
import { ENDED_SET } from '../shared/run-status.mjs';
import { capabilitiesOf } from '../shared/workflow-capabilities.mjs';
import { flagArgs } from './args.mjs';
import { stopPaused } from './control.mjs';
import { projectAt } from './memory.mjs';

const HINDSIGHT_HELP = `worca hindsight: scan this project's finished runs and update its memory

  worca hindsight [--project <dir>] [--scan-runs 10|20|50|100] [--yes] [--json]

  --project <dir>   Target project directory (default: cwd)
  --scan-runs <n>   How many finished runs to scan. Without it you are asked; Enter takes 50, at the first scan 100
  --yes             Ask nothing (also without a terminal)
  --json            Machine-readable result; asks nothing

It corrects lines that are wrong and adds at most three new ones. See the lines: worca memory
On a schedule: worca --workflow ${HINDSIGHT_WORKFLOW_ID} --every "mon 09:00" [--scan-runs <n>]
Exit codes: 0 ok, also when there is nothing new · 1 failure, or a scan is already running · 2 usage · 3 paused with --yes.
`;

const EXIT_CODES = { NOTHING_NEW: 0, NO_RUNS: 0, SCAN_RUNNING: 1 };

export function scanRunsFrom({ scanRuns, workflow }, fail) {
  if (scanRuns === undefined) return undefined;
  if (!capabilitiesOf(workflow).scansRuns) fail(`--scan-runs belongs to the workflow ${HINDSIGHT_NAME}.`);
  const size = Number(scanRuns);
  if (!isScanSize(size)) fail(SCAN_WORDS.BAD_SIZE);
  return size;
}

function readableList(projectKey) {
  try { return readList(projectKey); } catch (err) {
    if (!err?.refused) throw err;
    return { lines: [], removed: [] };
  }
}

function changesSince(before, projectKey) {
  const { lines, removed } = readableList(projectKey);
  const isNew = ({ id }) => !before.has(id);
  const byHindsight = ({ was }) => !was || was.by === HINDSIGHT_NAME;
  return {
    added: lines.filter((line) => isNew(line) && line.from === 'hindsight').map(({ id, text }) => ({ id, text })),
    changed: lines.filter((line) => !isNew(line) && before.get(line.id) !== line.text && byHindsight(line))
      .map(({ id, text }) => ({ id, text, before: before.get(id) })),
    removed: removed.filter((line) => !isNew(line) && line.by === HINDSIGHT_NAME).map(({ id, text, why }) => ({ id, text, why })),
  };
}

const IGNORED = {
  '--prompt': ({ prompt }) => prompt,
  '--file': ({ file }) => file,
  '--title': ({ title }, isPlanned) => title && !isPlanned,
  '--extras': ({ extras }) => extras.length,
  '--branch': ({ featureBranch }) => featureBranch,
  '--on-source-branch': ({ onSourceBranch }) => onSourceBranch,
};

function noteIgnored(flags, isPlanned, scanTalk) {
  const names = Object.keys(IGNORED).filter((name) => IGNORED[name](flags, isPlanned));
  if (names.length) scanTalk.ignored(names);
}

export async function openScanDoor(flags, { projectDir, projectKey, isPlanned, scanTalk, fail }) {
  const project = await projectAt(projectDir);
  if (!project) fail(SCAN_WORDS.NO_PROJECT);
  noteIgnored(flags, isPlanned, scanTalk);
  Object.assign(flags, {
    prompt: scanTask(project.name ?? basename(projectDir)), file: null, extras: [], featureBranch: undefined, onSourceBranch: false,
    title: (isPlanned && flags.title) || HINDSIGHT_NAME,
  });
  let { scanRuns } = flags;
  const ask = () => {
    const { ok, size, code, say, pipelineId = null } = scanVerdict(projectKey, { size: scanRuns });
    if (ok) { scanRuns = size; return null; }
    const exitCode = EXIT_CODES[code] ?? 2;
    const refused = { code, say, pipelineId, exitCode, isEmpty: exitCode === 0 };
    scanTalk.refused(refused);
    return refused;
  };
  const refused = isPlanned ? null : ask();
  if (!isPlanned && !refused && flags.scanRuns === undefined && scanTalk.askScanRuns) scanRuns = await scanTalk.askScanRuns(scanRuns);
  return {
    refused,
    ask,
    runOptions: () => ({ title: HINDSIGHT_NAME, titleLocked: true, scanRuns }),
    watch() {
      const before = new Map(readableList(projectKey).lines.map(({ id, text }) => [id, text]));
      return ({ id, status, title }) => scanTalk.finished({ runId: id, status, title, ...changesSince(before, projectKey) });
    },
  };
}

const refusalText = ({ say, pipelineId }) => (say === SCAN_WORDS.SCAN_PAUSED ? `${say}\n  worca resume ${pipelineId}  or  worca stop ${pipelineId}\n` : `${say}\n`);

export const scanInTerminal = ({ out, c }) => ({
  ignored: (names) => out(c('yellow', `${HINDSIGHT_NAME} writes its own task: ${names.join(', ')} ignored for this run.`)),
  refused({ say, pipelineId, isEmpty }) {
    if (isEmpty) out(say);
    else process.stderr.write(`worca: ${refusalText({ say, pipelineId })}`);
  },
  finished({ status, title, added, changed, removed }) {
    if (status !== 'done') return;
    out(c('bold', title));
    for (const [word, lines] of [['Added', added], ['Fixed', changed], ['Removed', removed]]) {
      for (const { id, text } of lines) out(`  ${id}  ${word.padEnd(7)}  ${text}`);
    }
  },
});

const scanAsJson = ({ out }) => ({
  ignored: () => {},
  refused: ({ code, say, pipelineId }) => out(JSON.stringify({ started: false, code, say, ...(pipelineId ? { runId: pipelineId } : {}) }, null, 2)),
  finished: (result) => out(JSON.stringify({ started: true, ...result }, null, 2)),
});

function askLine(words) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((answer) => {
    rl.once('close', () => { process.stdout.write('\n'); process.exit(130); });
    rl.on('SIGINT', () => rl.close());
    rl.question(words, (text) => { rl.removeAllListeners('close'); rl.close(); answer(text.trim()); });
  });
}

const askScanRuns = ({ out, c }) => async (usual) => {
  for (;;) {
    const typed = await askLine(c('cyan', `How many finished runs? 10, 20, 50 or 100 [${usual}] `));
    const size = typed ? Number(typed) : usual;
    if (isScanSize(size)) return size;
    out(SCAN_WORDS.BAD_SIZE);
  }
};

export async function cmdHindsight(argv, { out, c, fail }) {
  if (argv[0] === 'help' || argv.some((word) => word === '--help' || word === '-h')) { process.stdout.write(HINDSIGHT_HELP); return 0; }
  const a = flagArgs(argv, { value: ['--project', '--scan-runs'], bool: ['--yes', '--json'] },
    ({ kind, flag, word }) => fail(kind === 'missing' ? `Flag ${flag} requires a value.` : `Unknown flag: ${word}`));
  if (a._.length) fail(`unexpected argument: ${a._[0]} (see: worca hindsight help)`);
  const asks = !!process.stdin.isTTY && !a.yes && !a.json;
  const scanTalk = a.json ? scanAsJson({ out }) : scanInTerminal({ out, c });
  const { bareRun } = await import('./bare-run.mjs');
  return bareRun([
    '--workflow', HINDSIGHT_WORKFLOW_ID, '--project', resolve(a.project ?? process.cwd()),
    ...(a['scan-runs'] === undefined ? [] : ['--scan-runs', a['scan-runs']]), ...(asks ? [] : ['--yes']),
  ], { out: a.json ? () => {} : out, c, fail, scanTalk: { ...scanTalk, ...(asks ? { askScanRuns: askScanRuns({ out, c }) } : {}) } });
}

export async function refusesScanResume({ row, resumePoint }, { out, c }) {
  const refused = capabilitiesOf(resumePoint.workflowId).scansRuns ? resumeRefusal(row, resumePoint.scan) : null;
  if (!refused) return false;
  process.stderr.write(`worca resume: ${refusalText(refused)}`);
  if (refused.code === 'SCAN_OVERTAKEN' && row.status === 'paused') await stopPaused(row, { out, c });
  return true;
}

export function planWeeklyScan({ isWorkspace, members, state }) {
  const { status, startedBy, startedBySource } = state ?? {};
  if (isWorkspace || !ENDED_SET.has(status)) return;
  try {
    ensureWeeklyScan(members?.[0]?.projectKey, { startedBy, startedBySource });
  } catch (err) {
    process.stderr.write(`worca: could not schedule ${HINDSIGHT_NAME}: ${err?.message || err}\n`);
  }
}
