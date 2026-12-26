import { existsSync } from 'node:fs';
import { mkdtemp, cp, rm, stat, lstat, readdir, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename, extname } from 'node:path';
import { findPipelineRowById, runDirForRow } from '../runs/run-rows.mjs';
import { openArtifactUnder, listRunArtifacts, resolveIndexedArtifactForRow, resolveIndexedArtifactFileForRow } from '../runs/artifact-index.mjs';
import { readPipelineStateById } from '../runs/run-lookup.mjs';
import { worcaHome } from '../projects.mjs';
import { RESULTS_FILE, DIFF_PATCH_FILE } from '../results.mjs';
import { WORK_ARTIFACT_KIND } from '../no-project-work.mjs';
import { runBenchOnce } from '../script-bench.mjs';
import { readScript } from '../script-store.mjs';
import { CONNECTOR_CALLS_FILE } from './connectors.mjs';
import { scratchTryLog, isSettingsIgnoredFile } from './try-guard-env.mjs';
import { runShellStep, readTrySetup, tryShellEnv, firstLine } from './shell-step.mjs';
import { DEFAULT_TIMEOUT_MS } from '../../shared/graph/script-meta.mjs';
import { runCheck, judgeTry, wordCount, checkLabel, TEXT_KINDS, SCOPE_KINDS, SOURCE_KINDS, NETWORK_KINDS, commandSummary, testsSummary } from '../../shared/workflow-tests/checks.mjs';
import { exampleSourcesText } from './sources-text.mjs';
import { checkLinks as realCheckLinks } from './link-check.mjs';
import { readRegularText } from '../regular-file.mjs';
import { parseJsonOr } from '../json-file.mjs';
import { sleep } from '../async-util.mjs';
import { createTestOutputParser } from './test-output.mjs';
import { beforeAfter, commandMet } from '../../shared/workflow-tests/before-after.mjs';

export const TEXT_EXTS = Object.freeze(new Set(['.md', '.markdown', '.txt', '.html', '.htm', '.csv', '.json', '.yaml', '.yml', '.xml']));
export const RESULT_TEXT_MAX = 2 * 1024 * 1024;
const BUSY_RETRIES = 5;
const BUSY_WAIT_MS = 3000;
export const SCRIPT_CHECK_MARGIN_MS = 60 * 1000;
const NONE = Object.freeze({ name: null, text: null, source: null });
const isText = (p) => TEXT_EXTS.has(extname(String(p || '')).toLowerCase());
const clip = (t) => (typeof t === 'string' && t.length > RESULT_TEXT_MAX ? t.slice(0, RESULT_TEXT_MAX) : t);
export function isProjectRow(row) {
  const br = row && typeof row.branch === 'string' ? parseJsonOr(row.branch, null) : null;
  return !!(br && typeof br.baseSha === 'string' && br.baseSha);
}

const STATUS_WORD = { A: 'added', C: 'added', M: 'changed', T: 'changed', R: 'renamed', D: 'removed' };
export function projectChanges(results, { max = 50 } = {}) {
  const r = results && typeof results === 'object' ? results : {};
  const rows = [...(Array.isArray(r.newFiles) ? r.newFiles : []), ...(Array.isArray(r.changedFiles) ? r.changedFiles : [])]
    .map((f) => ({ status: STATUS_WORD[String(f.status || 'M')[0]] || 'changed', path: String(f.path || ''), ...(f.from ? { from: String(f.from) } : {}),
      added: Number(f.added || 0), removed: Number(f.removed || 0), ...(f.binary ? { binary: true } : {}) }))
    .filter((f) => f.path)
    .sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
  const counts = { added: rows.filter((f) => f.status === 'added').length,
    changed: rows.filter((f) => f.status === 'changed' || f.status === 'renamed').length,
    removed: rows.filter((f) => f.status === 'removed').length };
  const s = r.summary && typeof r.summary === 'object' ? r.summary : {};
  return { files: rows.slice(0, max), paths: rows.filter((f) => f.status !== 'removed').map((f) => f.path), total: rows.length, counts,
    touched: [...new Set(rows.flatMap((f) => (f.from && f.status === 'renamed' ? [f.from, f.path] : [f.path])))].sort(),
    added: Number(s.linesAdded || 0), removed: Number(s.linesRemoved || 0) };
}

async function projectOutcome(row, dir) {
  const br = parseJsonOr(row.branch, null) || {};
  const results = dir ? parseJsonOr(await readRegularText(join(dir, RESULTS_FILE)).catch(() => ''), null) : null;
  const wt = typeof br.worktreeDir === 'string' && br.worktreeDir && existsSync(br.worktreeDir) ? br.worktreeDir : null;
  return { key: row.project_key, base: br.baseSha || null, branch: br.feature || null, ...projectChanges(results),
    // Why: An empty list here would pass every scope check; null says the change list is lost.
    ...(results && typeof results === 'object' ? {} : { touched: null }),
    patchFile: dir && existsSync(join(dir, DIFF_PATCH_FILE)) ? join(dir, DIFF_PATCH_FILE) : null,
    checkoutDir: wt, runRoot: join(worcaHome(), 'runs', row.id) };
}

export async function mainResult(pipelineId, { project } = {}) {
  try {
    const row = pipelineId ? findPipelineRowById(pipelineId) : null;
    if (!row) return { ...NONE };
    const result = readPipelineStateById(row.id)?.result || null;
    if (result && typeof result.path === 'string' && result.path && isText(result.path)) {
      const hit = await resolveIndexedArtifactForRow(row, result.path);
      if (hit) return { name: basename(hit.rel), text: clip(hit.text), source: 'end-file' };
    }
    if (result && result.value != null && result.value !== '') {
      return { name: null, text: clip(typeof result.value === 'string' ? result.value : JSON.stringify(result.value, null, 2)), source: 'end-value' };
    }
    if (project ?? isProjectRow(row)) return { ...NONE };
    const work = (await listRunArtifacts(row.id, { kind: WORK_ARTIFACT_KIND })).filter((a) => isText(a.relPath))
      .sort((x, y) => y.bytes - x.bytes || (x.relPath < y.relPath ? -1 : 1));
    for (const a of work) {
      const hit = await resolveIndexedArtifactForRow(row, a.relPath);
      if (hit) return { name: basename(hit.rel), text: clip(hit.text), source: 'work' };
    }
    return { ...NONE };
  } catch { return { ...NONE }; }
}

const sumDeliveries = (wd) => Object.values(wd && typeof wd === 'object' ? wd : {})
  .reduce((s, n) => s + (Number.isFinite(Number(n)) ? Number(n) : 0), 0);

export async function readTryOutcome(pipelineId, { help = [], failReason = null, loopLimit = null, asked = null, durationMs = null } = {}) {
  const row = pipelineId ? findPipelineRowById(pipelineId) : null;
  const state = row ? readPipelineStateById(row.id) : null;
  const facts = {
    status: row ? row.status : 'error',
    costUsd: row ? Number(row.total_cost_usd || 0) : 0,
    durationMs,
    sentBack: sumDeliveries(state && state.wireDeliveries),
    help,
    failReason: failReason || (row ? null : 'The try did not start.'),
    ...(loopLimit ? { loopLimit } : {}),
    ...(Array.isArray(asked) ? { asked } : {}),
  };
  const dir = row ? await runDirForRow(row).catch(() => null) : null;
  const projectRun = !!row && isProjectRow(row);
  const main = row ? await mainResult(row.id, { project: projectRun }) : { ...NONE };
  const project = projectRun ? await projectOutcome(row, dir) : null;
  const files = project ? project.paths : row ? (await listRunArtifacts(row.id, { kind: WORK_ARTIFACT_KIND })).map((a) => a.relPath) : [];
  const settingsIgnored = !!dir && (await readdir(dir).catch(() => [])).some(isSettingsIgnoredFile);
  return { pipelineId: row ? row.id : null, facts, ...main, files, project,
    setup: projectRun && dir ? await readTrySetup(dir) : null, logFile: dir ? join(dir, CONNECTOR_CALLS_FILE) : null,
    ...(settingsIgnored ? { settingsIgnored: true } : {}) };
}

let benchTail = Promise.resolve();
const declaredTimeout = async (key) => {
  try { const t = (await readScript(key))?.meta?.timeoutMs; return Number.isInteger(t) && t > 0 ? t : DEFAULT_TIMEOUT_MS; } catch { return DEFAULT_TIMEOUT_MS; }
};
const copyable = async (src) => { try { return !(await lstat(src)).isSymbolicLink(); } catch { return false; } };

export function runScriptCheck(check, { pipelineId, cwdDir = null, logFile = null, runBench = runBenchOnce, waitMs = BUSY_WAIT_MS, deadlineMs = null,
  timeoutOf = declaredTimeout } = {}) {
  const tryGuard = { logFile: logFile || scratchTryLog() };
  const notMet = (error) => ({ met: false, value: 'Not met', error });
  const notRun = (error) => ({ ...notMet(error), worcaProblem: true });
  const work = async (state, timeoutMs) => {
    let scratch = null;
    try {
      const row = pipelineId ? findPipelineRowById(pipelineId) : null;
      if (pipelineId && !row) return notMet('The try was not found.');
      let dir = cwdDir;
      if (!dir) {
        scratch = await mkdtemp(join(tmpdir(), 'worca-wft-'));
        dir = scratch;
        if (row) {
          const src = join(await runDirForRow(row), 'work');
          // Why: A try with no files has no such folder: its checks run in an empty one, not as Worca's fault.
          try { if ((await stat(src)).isDirectory()) await cp(src, scratch, { recursive: true, force: true, filter: copyable }); } catch {}
        }
      }
      for (let attempt = 0; ; attempt += 1) {
        try {
          const r = await runBench({ key: check.key, params: check.params || {}, inputs: {}, timeoutMs, cwd: { kind: 'dir', dir } }, { allowDirCwd: true, tryGuard });
          if (r && r.status === 'clean' && !r.verdict) return { met: false, value: 'The script checked nothing' };
          const met = !!r && r.status === 'clean';
          return { met, value: met ? 'Met' : String((r && (r.summary || r.status)) || 'Not met').split('\n')[0].slice(0, 120) };
        } catch (err) {
          if (err && err.code === 'BUSY' && attempt < BUSY_RETRIES && !state.timedOut) { await sleep(waitMs); continue; }
          if (err && err.code === 'NOT_FOUND') return { met: false, value: 'The script is no longer in the Library.' };
          return notRun(err && err.message ? err.message : String(err));
        }
      }
    } catch (err) {
      return notRun(err && err.message ? err.message : String(err));
    } finally { if (scratch) await rm(scratch, { recursive: true, force: true }).catch(() => {}); }
  };
  const job = async () => {
    const state = { timedOut: false };
    const timeoutMs = await timeoutOf(check.key);
    let timer;
    const deadline = new Promise((resolve) => {
      timer = setTimeout(() => { state.timedOut = true; resolve(notRun('timed out')); }, deadlineMs ?? timeoutMs + SCRIPT_CHECK_MARGIN_MS);
    });
    return Promise.race([work(state, timeoutMs), deadline]).finally(() => clearTimeout(timer));
  };
  // Why: One at a time: the bench refuses a second run of a script, and the check would end as not run.
  const p = benchTail.then(job, job);
  benchTail = p.catch(() => {});
  return p;
}

export async function readCheckFile(outcome, rel) {
  const clean = String(rel || '').replace(/\\/g, '/');
  if (!clean || clean.startsWith('/') || /^[A-Za-z]:/.test(clean) || clean.split('/').includes('..')) return null;
  if (outcome.project) {
    const dir = outcome.project.checkoutDir;
    if (!dir) return null;
    const file = join(dir, ...clean.split('/'));
    try {
      return clip(await readRegularText(file, { root: await realpath(dir) }));
    } catch { return null; }
  }
  const row = outcome.pipelineId ? findPipelineRowById(outcome.pipelineId) : null;
  const hit = row ? await resolveIndexedArtifactForRow(row, `work/${clean}`) : null;
  return hit ? clip(hit.text) : null;
}

export async function runCommandCheck(check, { cwd, logFile = null, run = runShellStep } = {}) {
  const n = check.timeoutMin;
  const reader = createTestOutputParser();
  const r = await run({ command: check.cmd, cwd, env: tryShellEnv({ logFile }), timeoutMs: n * 60_000, onLine: (line) => reader.line(line) });
  const more = { output: r.tail, exitCode: r.exitCode ?? null, ms: r.ms ?? null, tests: reader.result() };
  if (r.timedOut) return { met: false, value: `Stopped after ${n} ${n === 1 ? 'minute' : 'minutes'}`, timedOut: true, ...more };
  return { met: r.ok, value: testsSummary(more.tests) || commandSummary(r.tail) || (r.ok ? 'Met' : 'Ended with an error'), ...more };
}

export async function checkTry(example, outcome, { runScript = runScriptCheck, runCommand = runCommandCheck, readText = readCheckFile,
  scriptName = (k) => k, onCommand = () => {}, beforeOf = () => null, readSources = (ex) => exampleSourcesText(ex), checkLinks = realCheckLinks } = {}) {
  const checks = example.checks || [];
  const results = new Array(checks.length);
  const later = [];
  let sources = null;
  let sourcesFailed = false;
  for (const [i, check] of checks.entries()) {
    if (check.kind === 'script' || check.kind === 'command' || NETWORK_KINDS.includes(check.kind)) { later.push(i); continue; }
    const label = checkLabel(check);
    let text = outcome.text;
    if (TEXT_KINDS.includes(check.kind) && check.file) {
      text = await readText(outcome, check.file);
      if (text === null) { results[i] = { id: check.id, label, met: false, value: `No file named ${check.file}` }; continue; }
    }
    const scoped = SCOPE_KINDS.includes(check.kind);
    const scope = scoped
      ? { kind: check.kind, ...(check.kind === 'under' ? { dirs: check.dirs } : check.kind === 'unchanged' ? { patterns: check.patterns } : { max: check.max }) } : {};
    let changes = outcome.project ? { touched: outcome.project.touched, total: Number(outcome.project.total || 0) } : null;
    if (scoped && changes && !Array.isArray(changes.touched)) {
      if (outcome.facts.status === 'done') {
        results[i] = { id: check.id, label, met: false, value: 'Not run: the list of changed files is gone', ...scope, worcaProblem: true };
        continue;
      }
      changes = { touched: [], total: 0 };
    }
    if (SOURCE_KINDS.includes(check.kind) && sources === null && !sourcesFailed) {
      try { sources = readSources(example); } catch { sourcesFailed = true; }
    }
    if (SOURCE_KINDS.includes(check.kind) && sourcesFailed) {
      results[i] = { id: check.id, label, met: false, value: "Not run: the example's files could not be read", worcaProblem: true };
      continue;
    }
    const r = runCheck(check, { text, files: outcome.files, changes, sources: sources || '' });
    results[i] = { id: check.id, label, met: r.met, value: r.value, ...scope };
  }
  const cwdDir = outcome.project ? outcome.project.checkoutDir : null;
  for (const i of later) {
    const check = checks[i];
    const label = checkLabel(check, { scriptName: check.kind === 'script' ? scriptName(check.key) : null });
    const not = (value, extra = {}) => { results[i] = { id: check.id, label, met: false, value, ...extra }; };
    if (outcome.facts.status !== 'done') { not('Not run: the try did not finish'); continue; }
    if (check.kind === 'links') {
      let text = outcome.text;
      if (check.file) text = await readText(outcome, check.file);
      const r = typeof text === 'string' && text.trim() ? await checkLinks(text) : { met: false, value: 'No result' };
      results[i] = { id: check.id, label, met: r.met, value: r.value, ...(r.notChecked ? { notChecked: true } : {}) };
      continue;
    }
    if (outcome.project && !cwdDir) { not('Not run: the copy of the project is gone', { worcaProblem: true }); continue; }
    if (check.kind === 'command') {
      onCommand(check.cmd);
      let r;
      try { r = await runCommand(check, { cwd: cwdDir, logFile: outcome.logFile }); } catch (e) {
        r = { met: false, value: 'Ended with an error', error: firstLine(String((e && e.message) || e)), worcaProblem: true };
      }
      const fails = r.tests && r.tests.format && Array.isArray(r.tests.fail) && r.tests.fail.length ? r.tests.fail : null;
      let before = null;
      if (!r.worcaProblem) { try { before = beforeOf(check); } catch { before = null; } }
      const ba = before ? beforeAfter(before, { ok: !!r.met, exitCode: r.exitCode ?? null, timedOut: !!r.timedOut, tests: r.tests || null }) : null;
      const judged = commandMet({ metWhen: check.metWhen || 'passes', afterOk: !!r.met, afterTimedOut: !!r.timedOut, ba });
      const byRule = check.metWhen === 'breaks-nothing' ? { metWhen: 'breaks-nothing', ...(judged.why ? { metWhy: { why: judged.why,
        ...(judged.n != null ? { n: judged.n } : {}), ...(judged.before != null ? { before: judged.before, after: judged.after } : {}) } } : {}) } : {};
      results[i] = { id: check.id, kind: 'command', cmd: check.cmd, label, met: judged.met, value: r.value, ...(r.output ? { output: r.output } : {}),
        ...(r.timedOut ? { timedOut: true } : {}), ...(typeof r.ms === 'number' ? { ms: r.ms } : {}),
        ...(fails ? { failed: fails.slice(0, 3), failedCount: fails.length } : {}), ...byRule, ...(ba ? { before: ba } : {}),
        ...(r.worcaProblem ? { error: r.error, worcaProblem: true } : {}) };
      continue;
    }
    const r = await runScript(check, { pipelineId: outcome.pipelineId, cwdDir, logFile: outcome.logFile });
    results[i] = { id: check.id, label, met: !!r.met, value: r.value, ...(r.error ? { error: r.error } : {}), ...(r.worcaProblem ? { worcaProblem: true } : {}) };
  }
  return judgeTry(example, outcome.facts, results,
    { name: outcome.name, source: outcome.source, words: typeof outcome.text === 'string' ? wordCount(outcome.text) : null });
}

export async function readTryPatch(pipelineId, maxBytes) {
  const row = pipelineId ? findPipelineRowById(pipelineId) : null;
  const hit = row ? await resolveIndexedArtifactFileForRow(row, DIFF_PATCH_FILE) : null;
  if (!hit) return null;
  let fh = null;
  try {
    fh = await openArtifactUnder(hit.base, hit.rel);
    if (!fh) return null;
    const size = (await fh.stat()).size;
    const buf = Buffer.alloc(Math.min(size, maxBytes));
    const { bytesRead } = buf.length ? await fh.read(buf, 0, buf.length, 0) : { bytesRead: 0 };
    let bytes = buf.subarray(0, bytesRead);
    const cut = size > maxBytes;
    if (cut) { const nl = bytes.lastIndexOf(0x0a); if (nl >= 0) bytes = bytes.subarray(0, nl + 1); }
    return { patch: bytes.toString('utf8'), cut };
  } catch { return null; } finally { if (fh) await fh.close().catch(() => {}); }
}
