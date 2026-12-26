import { createHash } from 'node:crypto';
import { lstat, mkdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join, sep } from 'node:path';
import { bareWorkspaceKey } from './runs/run-state.mjs';
import { findPipelineRowById, runDirForRow } from './runs/run-rows.mjs';
import { openArtifactUnder, resolveIndexedArtifactFileForRow } from './runs/artifact-index.mjs';
import { openRegular, readAtMost, readRegularText, safeRelPath } from './folder-copy.mjs';
import { runFileNames, stageRunFiles } from './run-inherit.mjs';
import { readWorkspace } from './workspaces.mjs';
import { RERUN_ENDED } from '../shared/run-rerun.mjs';
import {
  RUN_PLAN_ERRORS, RUN_PLAN_FILES_MAX, RUN_PLAN_MAX_CHARS, RUN_PLAN_PATH_MAX, planCopyName,
} from '../shared/plan-input.mjs';

export class RunPlanError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RunPlanError';
    this.code = code;
  }
}

const E = RUN_PLAN_ERRORS;
const RUN_ID_RE = /^[0-9a-f]{8}$/;
const FILE_NAME_MAX = 255;
export const RUN_PLAN_MAX_BYTES = 4 * RUN_PLAN_MAX_CHARS;
const MAX_BYTES = RUN_PLAN_MAX_BYTES;
const PLAN_KEYS = ['artifact', 'file', 'text'];

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const sha256Of = (buf) => createHash('sha256').update(buf).digest('hex');

function artifactPathOk(p) {
  if (typeof p !== 'string' || !p || p.length > RUN_PLAN_PATH_MAX) return false;
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.includes('\\') || p.includes('\0')) return false;
  return !p.split('/').includes('..');
}

const plainName = (n) => typeof n === 'string' && !!n && n.length <= FILE_NAME_MAX && n !== '.' && n !== '..'
  && !n.includes('/') && !n.includes('\\') && !n.includes('\0');

const bad = (code) => ({ ok: false, code, error: E[code] });

export function normalizeRunPlan(raw) {
  if (raw === null || raw === undefined) return { ok: true, plan: null };
  if (!isObject(raw)) return bad('shape');
  const keys = Object.keys(raw);
  if (keys.some((k) => k !== 'files' && !PLAN_KEYS.includes(k))) return bad('shape');
  const given = PLAN_KEYS.filter((k) => keys.includes(k));
  if (given.length !== 1) return bad('shape');
  const [kind] = given;
  if ('files' in raw && kind !== 'artifact') return bad('filesShape');
  if (kind === 'text') return typeof raw.text === 'string' ? { ok: true, plan: { text: raw.text } } : bad('shape');
  if (kind === 'file') {
    const f = raw.file;
    return typeof f === 'string' && f.length <= RUN_PLAN_PATH_MAX && safeRelPath(f) ? { ok: true, plan: { file: f } } : bad('filePath');
  }
  const a = raw.artifact;
  if (!isObject(a) || Object.keys(a).some((k) => k !== 'run' && k !== 'path')) return bad('artifactShape');
  if (typeof a.run !== 'string' || !RUN_ID_RE.test(a.run) || !artifactPathOk(a.path)) return bad('artifactShape');
  const plan = { artifact: { run: a.run, path: a.path } };
  if ('files' in raw) {
    const files = raw.files;
    if (!Array.isArray(files) || files.length > RUN_PLAN_FILES_MAX) return bad('filesShape');
    if (!files.every(plainName) || new Set(files).size !== files.length) return bad('filesShape');
    if (files.length) plan.files = [...files];
  }
  return { ok: true, plan };
}

const refuse = (code, ...args) => {
  const t = E[code];
  return new RunPlanError(code, typeof t === 'function' ? t(...args) : t);
};

// Why: Agents can write these folders: a link or hard link planted there would hand them a file they cannot read.
async function readHandle(fh, notThere) {
  try {
    const st = await fh.stat();
    if (!st.isFile() || st.nlink !== 1) throw notThere();
    if (st.size > MAX_BYTES) throw refuse('tooBig');
    // Why: A file can grow after its stat: without the bound a huge one is read into memory whole.
    const buf = await readAtMost(fh, MAX_BYTES + 1, st.size);
    if (buf.length > MAX_BYTES) throw refuse('tooBig');
    const text = buf.toString('utf8');
    if (!text.trim()) throw refuse('empty');
    if (text.length > RUN_PLAN_MAX_CHARS) throw refuse('tooLong', text.length);
    return { text, bytes: buf.length, sha256: sha256Of(buf) };
  } catch (err) {
    throw err instanceof RunPlanError ? err : notThere();
  } finally {
    await fh.close().catch(() => {});
  }
}

async function readArtifact({ artifact, files = [] }, { projectKey, workspaceId }) {
  const { run, path } = artifact;
  const notThere = () => refuse('notThere', run, path);
  const row = findPipelineRowById(run);
  if (!row || row.id !== run || row.deleted_at || row.is_test) throw notThere();
  const isWorkspaceRun = row.target === 'workspace' || !!row.workspace_key;
  const sameTarget = workspaceId
    ? bareWorkspaceKey(row) === workspaceId
    : !!projectKey && row.project_key === projectKey && !isWorkspaceRun;
  if (!sameTarget) throw refuse('otherProject');
  if (row.archived_at) throw refuse('archived', run);
  if (!RERUN_ENDED.has(row.status)) throw refuse('notEnded', run);
  const hit = await resolveIndexedArtifactFileForRow(row, path);
  if (!hit || hit.rel !== path) throw notThere();
  const fh = await openArtifactUnder(hit.base, hit.rel);
  if (!fh) throw notThere();
  const got = await readHandle(fh, notThere);
  const out = { ...got, name: basename(path), from: 'run', run, path, files: [] };
  if (files.length) {
    const known = new Set(await runFileNames(row));
    const unknown = files.find((n) => !known.has(n));
    if (unknown !== undefined) throw refuse('noFile', run, unknown);
    const runDir = await runDirForRow(row);
    out.files = files.map((name) => ({ name, path: join(runDir, 'extras', name) }));
  }
  return out;
}

async function readProjectFile(value, { projectDir, workspaceId }) {
  let dir = projectDir;
  let rel = value;
  if (workspaceId) {
    const at = value.indexOf(':');
    if (at <= 0) throw refuse('filePath');
    const key = value.slice(0, at);
    rel = value.slice(at + 1);
    const ws = await readWorkspace(workspaceId);
    const i = ws && Array.isArray(ws.projectKeys) ? ws.projectKeys.indexOf(key) : -1;
    if (i < 0) throw refuse('notMember', key);
    dir = ws.projectPaths[i];
  }
  if (typeof rel !== 'string' || rel.length > RUN_PLAN_PATH_MAX || !safeRelPath(rel)) throw refuse('filePath');
  if (typeof dir !== 'string' || !dir) throw refuse('noProject');
  const notThere = () => refuse('fileNotThere', value);
  let root;
  let abs;
  let st;
  try {
    // Why: An agent can put a link in the project folder's place, and its target would count as the
    // project. On Linux `root` below also catches a link swapped in above it.
    const base = await lstat(dir);
    if (base.isSymbolicLink() || !base.isDirectory()) throw notThere();
    root = await realpath(dir);
    const real = await stat(root);
    if (real.dev !== base.dev || real.ino !== base.ino) throw notThere();
    abs = join(root, rel);
    st = await lstat(abs);
  } catch { throw notThere(); }
  if (!st.isFile() || st.nlink !== 1) throw notThere();
  let real;
  try { real = await realpath(abs); } catch { throw notThere(); }
  if (!real.startsWith(root + sep)) throw notThere();
  let fh;
  try { fh = await openRegular(abs, st, { root }); } catch { fh = null; }
  if (!fh) throw notThere();
  const got = await readHandle(fh, notThere);
  return { ...got, name: basename(rel), from: 'file', path: value, files: [] };
}

export async function readRunPlan(plan, { projectDir = null, projectKey = null, workspaceId = null } = {}) {
  const n = normalizeRunPlan(plan);
  if (!n.ok) throw new RunPlanError(n.code, n.error);
  if (!n.plan) throw refuse('shape');
  const p = n.plan;
  if ('text' in p) {
    const text = p.text.trim();
    if (!text) throw refuse('empty');
    if (text.length > RUN_PLAN_MAX_CHARS) throw refuse('tooLong', text.length);
    const buf = Buffer.from(text, 'utf8');
    return { text, name: 'plan.md', bytes: buf.length, sha256: sha256Of(buf), from: 'text', files: [] };
  }
  if (!projectDir && !projectKey && !workspaceId) throw refuse('noProject');
  if ('artifact' in p) return readArtifact(p, { projectKey, workspaceId });
  return readProjectFile(p.file, { projectDir, workspaceId });
}

export async function stageRunPlan(read, dir) {
  const made = await mkdir(dir, { recursive: true, mode: 0o700 });
  const copyName = planCopyName(read.sha256);
  const planPath = join(dir, copyName);
  const written = [];
  const undo = async () => {
    if (made) await rm(made, { recursive: true, force: true }).catch(() => {});
    else for (const p of written) await rm(p, { force: true }).catch(() => {});
  };
  try {
    await writeFile(planPath, read.text, { mode: 0o600 });
    written.push(planPath);
    const names = (Array.isArray(read.files) ? read.files : []).map((f) => f.name).filter((name) => name !== copyName);
    if (!names.length) return { planPath, filePaths: [] };
    const { paths, missing } = await stageRunFiles(read.run, names, dir);
    written.push(...paths);
    if (missing.length) throw refuse('noFile', read.run, missing[0]);
    return { planPath, filePaths: paths };
  } catch (err) {
    await undo();
    throw err;
  }
}

export function planRefOf(read) {
  const { from, run, path, name, bytes, sha256 } = read;
  if (from === 'run') return { from, run, path, name, bytes, sha256 };
  if (from === 'file') return { from, path, name, bytes, sha256 };
  return { from, name, bytes, sha256 };
}

export async function readPlanCopy(pipeline, extras) {
  const ref = pipeline?.planRef;
  if (!ref) return null;
  const name = planCopyName(ref.sha256);
  const missing = () => new Error(`The copy of this run's plan is missing: extras/${name}.`);
  const copy = (Array.isArray(extras) ? extras : []).find((e) => e && e.name === name);
  if (!copy) throw missing();
  try {
    return { text: await readRegularText(copy.path, { maxBytes: MAX_BYTES }), name, path: copy.path };
  } catch {
    throw missing();
  }
}
