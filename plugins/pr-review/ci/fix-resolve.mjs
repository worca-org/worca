// Usage: node fix-resolve.mjs <start|finish> --worca-app <dir> --dir <merge worktree> --prepared <prepare.json> [the flags of the part]
import { parseArgs } from 'node:util';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { pipelineDirOf } from './outcome.mjs';
import { load as loadMerge } from './conflict/merge.mjs';
import { load as loadTexts } from './conflict/texts.mjs';

export const EDIT_ONLY_NOTE = [
  'This checkout has no shell and no network. The merge is already started: the files listed above hold the conflict markers',
  '(`<<<<<<<`, `=======`, `>>>>>>>`). Open each one, edit it so both sides\' changes keep working, and remove every marker.',
  'Do not run `git`, do not commit and do not edit any other file: Worca builds the merge commit from your edits itself.',
].join(' ');

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const SHA_RE = /^[0-9a-f]{40,64}$/i;
const STATUSES = new Set(['yes', 'refused', 'unknown']);
const SPECS = {
  start: { 'worca-app': { type: 'string' }, dir: { type: 'string' }, prepared: { type: 'string' }, 'prepare-exit': { type: 'string' }, event: { type: 'string' }, 'tests-file': { type: 'string' }, 'repo-dir': { type: 'string' }, out: { type: 'string' }, output: { type: 'string' } },
  finish: { 'worca-app': { type: 'string' }, dir: { type: 'string' }, prepared: { type: 'string' }, log: { type: 'string' }, exit: { type: 'string' }, out: { type: 'string' }, output: { type: 'string' } },
};
const NEEDS = { start: ['worca-app', 'dir', 'prepared', 'event', 'tests-file', 'repo-dir', 'out', 'output'], finish: ['worca-app', 'dir', 'prepared', 'log', 'exit', 'out', 'output'] };

class Stop extends Error {
  constructor(status, reason, detail = '', note = detail) { super(reason); this.status = status; this.reason = reason; this.detail = detail; this.note = note; }
}
const stop = (status, reason, detail = '', note = detail) => { throw new Stop(status, reason, detail, note); };
const oneLine = (text) => String(text ?? '').replace(/[\r\n]+/g, ' ').slice(0, 300);
const PREPARED_REF = 'refs/worca/prepared-merge';

const load = (app, file) => import(pathToFileURL(join(app, file)).href);
const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

async function realDeps(app) {
  const { resolvePipelineId, findPipelineRowById } = await load(app, 'src/core/runs/run-rows.mjs');
  const { membersOfRow } = await load(app, 'src/core/checkout.mjs');
  const { runVerdicts } = await load(app, 'src/core/pr-post.mjs');
  const idOf = (log) => { const dir = pipelineDirOf(log); return dir ? resolvePipelineId(dir) : null; };
  return {
    reviewsOf: (log) => { const id = idOf(log); return id ? runVerdicts(id) : null; },
    tipOf: (log) => {
      const row = findPipelineRowById(idOf(log));
      const member = row ? membersOfRow(row)[0] : null;
      return member?.br?.tipSha ?? null;
    },
    pauseOf: (log) => {
      try {
        const row = findPipelineRowById(idOf(log));
        return row?.status === 'paused' ? (JSON.parse(row.resume_point)?.pauseReason ?? null) : null;
      } catch { return null; }
    },
  };
}

async function start(values, { env, lib }) {
  const { conflictGit, readFixConfig } = lib.conflict;
  const { resolveTask } = lib.resolve;
  const dir = resolve(values.dir);
  const out = resolve(values.out);
  const prepared = readJson(values.prepared);
  if (!prepared || !STATUSES.has(prepared.status)) stop('unknown', 'git-failed');
  if (prepared.status !== 'yes') stop(prepared.status, prepared.reason || 'git-failed', '', prepared.detail);
  if (!SHA_RE.test(prepared.headSha) || !SHA_RE.test(prepared.baseSha) || !Array.isArray(prepared.conflicted) || !prepared.refs?.base) stop('unknown', 'git-failed');
  if (!lib.isSafeBranchName(env.BASE_REF)) stop('refused', 'branch-names');
  const cfg = await readFixConfig({ dir: resolve(values['repo-dir']), baseSha: prepared.baseSha, path: values['tests-file'] });
  if (cfg.status !== 'yes') stop(cfg.status, cfg.reason, cfg.detail);
  const git = (args, opts = {}) => conflictGit(args, { cwd: dir, ...opts });
  const ok = async (args, opts) => { const r = await git(args, opts); if (!r.ok) stop('unknown', 'git-failed'); return String(r.stdout).trim(); };
  await ok(['add', '--', ...prepared.conflicted]);
  const t0 = await ok(['write-tree']);
  const snapshot = await ok(['commit-tree', t0, '-p', prepared.headSha, '-m', 'Conflict markers of the merge'], { env: lib.identityEnv });
  await ok(['merge', '--quit']);
  await ok(['update-ref', PREPARED_REF, snapshot]);
  await ok(['update-ref', `refs/heads/${prepared.branch}`, snapshot, prepared.headSha]);
  const title = readJson(values.event)?.issue?.title;
  const task = `${resolveTask({ pr: { title }, base: env.BASE_REF, ref: prepared.refs.base, conflicted: prepared.conflicted, tests: cfg.config })}\n\n${EDIT_ONLY_NOTE}`;
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'task.md'), `${task}\n`);
  return 'stage=ready\n';
}

async function finish(values, { env, lib, deps }) {
  const { conflictGit, conflictVerify } = lib.conflict;
  const dir = resolve(values.dir);
  const out = resolve(values.out);
  const prepared = readJson(values.prepared);
  if (!prepared || prepared.status !== 'yes' || !SHA_RE.test(prepared.headSha) || !SHA_RE.test(prepared.baseSha)) stop('unknown', 'git-failed');
  const { headSha, baseSha, conflicted } = prepared;
  if (!lib.isSafeBranchName(env.HEAD_REF) || !lib.isSafeBranchName(env.BASE_REF)) stop('refused', 'branch-names');
  let log = '';
  try { log = readFileSync(values.log, 'utf8'); } catch { stop('unknown', 'run-failed'); }
  if (Number.parseInt(values.exit, 10) !== 0) stop('unknown', (await deps.pauseOf(log)) === 'cost_pipeline' ? 'cost-cap' : 'run-failed');
  const outcome = lib.resolve.resolveOutcome(await deps.reviewsOf(log));
  if (!outcome.ok) stop('unknown', 'run-failed', outcome.why);
  const git = (args, opts = {}) => conflictGit(args, { cwd: dir, ...opts });
  const ok = async (args, opts) => { const r = await git(args, opts); if (!r.ok) stop('unknown', 'git-failed'); return String(r.stdout).trim(); };
  const prep = await git(['rev-parse', '--verify', `${PREPARED_REF}^{commit}`]);
  if (!prep.ok) stop('unknown', 'git-failed');
  const t0 = await ok(['rev-parse', `${String(prep.stdout).trim()}^{tree}`]);
  let tip = await deps.tipOf(log);
  if (!SHA_RE.test(String(tip ?? ''))) tip = await ok(['rev-parse', '--verify', `refs/heads/${prepared.branch}^{commit}`]);
  if (!(await git(['cat-file', '-e', `${tip}^{commit}`])).ok) stop('unknown', 'run-failed');
  const blobs = [];
  for (const path of conflicted) {
    const line = String(await ok(['ls-tree', '-z', tip, '--', path])).split('\0')[0];
    if (!line) { blobs.push({ path, remove: true }); continue; }
    const entry = /^(\d{6}) blob ([0-9a-f]{40,64})\t/.exec(line);
    if (!entry || (entry[1] !== '100644' && entry[1] !== '100755')) stop('refused', 'file-kind');
    if (Number(await ok(['cat-file', '-s', entry[2]])) > MAX_FILE_BYTES) stop('refused', 'binary');
    blobs.push({ path, mode: entry[1], blob: entry[2] });
  }
  const scratch = mkdtempSync(join(tmpdir(), 'fix-resolve-'));
  let tree;
  try {
    const indexEnv = { GIT_INDEX_FILE: join(scratch, 'index') };
    await ok(['read-tree', t0], { env: indexEnv });
    for (const b of blobs) {
      await ok(b.remove ? ['update-index', '--force-remove', '--', b.path] : ['update-index', '--add', '--cacheinfo', `${b.mode},${b.blob},${b.path}`], { env: indexEnv });
    }
    tree = await ok(['write-tree'], { env: indexEnv });
  } finally { rmSync(scratch, { recursive: true, force: true }); }
  const commit = await ok(['commit-tree', tree, '-p', headSha, '-p', baseSha, '-m', `Merge branch '${env.BASE_REF}' into ${env.HEAD_REF}`], { env: lib.identityEnv });
  const checked = await conflictVerify({ dir, headSha, baseSha, commit, prHead: headSha });
  if (checked.status !== 'yes') stop(checked.status, checked.reason || 'git-failed', '', checked.detail);
  await ok(['update-ref', 'refs/heads/worca-fix', commit]);
  mkdirSync(out, { recursive: true });
  await ok(['bundle', 'create', join(out, 'fix.bundle'), 'refs/heads/worca-fix', `^${headSha}`, `^${baseSha}`]);
  const allowed = new Set(conflicted);
  const result = { version: 1, commit, head: headSha, base: baseSha, baseRef: env.BASE_REF, headRef: env.HEAD_REF, conflicted, files: outcome.files.filter((f) => allowed.has(f.path)) };
  writeFileSync(join(out, 'result.json'), JSON.stringify(result));
  return `status=yes\ncommit=${commit}\nbase=${baseSha}\n`;
}

export async function main(argv, { env = process.env, deps = null } = {}) {
  const part = argv[0];
  let values;
  try {
    if (!SPECS[part]) throw new Error(`unknown part "${part ?? ''}" (start or finish)`);
    ({ values } = parseArgs({ args: argv.slice(1), options: SPECS[part], strict: true, allowPositionals: false }));
    for (const n of NEEDS[part]) if (!values[n]) throw new Error(`--${n} is required`);
  } catch (err) { process.stderr.write(`pr-review fix-resolve: ${err.message}\n`); return 2; }
  const write = (text) => appendFileSync(values.output, text);
  try {
    const app = resolve(values['worca-app']);
    const conflict = await loadMerge(app);
    const resolveLib = await loadTexts(app);
    const { isSafeBranchName } = await load(app, 'src/shared/branch-name.mjs');
    const who = resolveLib.WORCA_IDENTITY;
    const lib = {
      conflict, resolve: resolveLib, isSafeBranchName,
      identityEnv: { GIT_AUTHOR_NAME: who.name, GIT_AUTHOR_EMAIL: who.email, GIT_COMMITTER_NAME: who.name, GIT_COMMITTER_EMAIL: who.email },
    };
    const testsFile = part === 'start' ? `tests-file=${/^[A-Za-z0-9._/-]{1,250}$/.test(values['tests-file']) ? values['tests-file'] : ''}\n` : '';
    try {
      if (part === 'start') write(`${await start(values, { env, lib })}${testsFile}`);
      else write(await finish(values, { env, lib, deps: deps ?? await realDeps(app) }));
    } catch (err) {
      if (!(err instanceof Stop)) throw err;
      const detail = err.detail ? `detail=${oneLine(err.detail)}\n` : '';
      write(part === 'start' ? `stage=done\nstatus=${err.status}\nreason=${err.reason}\n${detail}${testsFile}` : `status=${err.status}\nreason=${err.reason}\n${detail}`);
      process.stdout.write(`fix-resolve ${part}: ${err.status}: ${err.reason}${err.note ? `: ${oneLine(err.note)}` : ''}\n`);
    }
    return 0;
  } catch (err) {
    process.stderr.write(`pr-review fix-resolve: ${err?.message ?? err}\n`);
    return 1;
  }
}

const isMain = () => {
  try { return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};

if (isMain()) {
  main(process.argv.slice(2)).then((c) => process.exit(c));
}
