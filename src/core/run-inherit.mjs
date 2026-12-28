import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { findPipelineRowById, runDirForRow } from './runs/run-rows.mjs';
import { listArtifacts, openArtifactUnder, resolveIndexedArtifactFileForRow } from './runs/artifact-index.mjs';
import { readRunSetup } from './run-presets-store.mjs';
import { scheduleStageDir } from './scheduler.mjs';
import { readWorkflow } from './workflows.mjs';

export const INHERITED_SETUP_KEYS = Object.freeze(['engine', 'mock', 'nightMode', 'mcpOptOut', 'humanInLoop']);

function manifestOf(pipelineId) {
  try {
    const raw = findPipelineRowById(pipelineId)?.stepper;
    const m = raw ? JSON.parse(raw) : null;
    return m && typeof m === 'object' && !Array.isArray(m) ? m : null;
  } catch { return null; }
}

function pickedOverlayOf(manifest) {
  const picked = manifest?.runOverlay;
  return picked && typeof picked === 'object' && !Array.isArray(picked) ? picked : null;
}

export function inheritedSetup(pipelineId, { workflow = false } = {}) {
  let setup = null;
  try { setup = readRunSetup(pipelineId)?.setup || null; } catch { setup = null; }
  if (!setup) return {};
  const out = {};
  for (const k of INHERITED_SETUP_KEYS) if (setup[k] !== undefined && setup[k] !== null) out[k] = structuredClone(setup[k]);
  if (workflow && typeof setup.workflowId === 'string' && setup.workflowId) {
    out.workflowId = setup.workflowId;
    const picked = pickedOverlayOf(manifestOf(pipelineId));
    if (picked) out.overlay = structuredClone(picked);
  }
  return out;
}

function keepsEngineConsent(pipelineId, body) {
  if (body.allowUnguardedEngine !== undefined) return false;
  if (manifestOf(pipelineId)?.allowUnguardedEngine !== true) return false;
  let setup = null;
  try { setup = readRunSetup(pipelineId)?.setup || null; } catch { setup = null; }
  if (!setup) return false;
  const engineOf = (v) => (typeof v === 'string' && v ? v : 'claude');
  if (engineOf(body.engine) !== engineOf(setup.engine)) return false;
  return body.guardrailsId === undefined || body.guardrailsId === setup.guardrailsId;
}

export async function runFileNames(row) {
  if (typeof row.extras_names === 'string') {
    try { const v = JSON.parse(row.extras_names); if (Array.isArray(v)) return v.filter((n) => typeof n === 'string' && n); } catch {}
  }
  return (await listArtifacts(row.id)).filter((a) => a.kind === 'extra' && a.relPath.startsWith('extras/')).map((a) => a.relPath.slice('extras/'.length));
}

export async function copyRunFiles(runDir, names, destDir) {
  const out = [];
  for (const name of Array.isArray(names) ? names : []) {
    if (typeof name !== 'string' || !name || name !== basename(name) || name === '.' || name === '..') continue;
    const fh = await openArtifactUnder(runDir, join('extras', name));
    if (!fh) continue;
    const dest = join(destDir, name);
    try {
      if ((await fh.stat()).nlink !== 1) continue;
      await mkdir(destDir, { recursive: true, mode: 0o700 });
      await pipeline(fh.createReadStream({ autoClose: false }), createWriteStream(dest, { mode: 0o600 }));
      out.push(dest);
    } catch { await rm(dest, { force: true }).catch(() => {}); }
    finally { await fh.close().catch(() => {}); }
  }
  return out;
}

export async function stageRunFiles(pipelineId, names, destDir) {
  const asked = Array.isArray(names) ? names : [];
  const paths = [];
  const missing = [];
  let row = null;
  let known = new Set();
  let runDir = null;
  try {
    row = typeof pipelineId === 'string' && pipelineId ? findPipelineRowById(pipelineId) : null;
    if (row && !row.deleted_at) {
      known = new Set(await runFileNames(row));
      runDir = await runDirForRow(row);
    }
  } catch { runDir = null; }
  for (const name of asked) {
    let copied = [];
    if (runDir && typeof name === 'string' && known.has(name)) {
      try { copied = await copyRunFiles(runDir, [name], destDir); } catch { copied = []; }
    }
    if (copied.length) paths.push(copied[0]);
    else missing.push(name);
  }
  return { paths, missing };
}

export async function stageInheritedFiles(pipelineId) {
  const none = { paths: [], drop: async () => {} };
  try {
    const row = typeof pipelineId === 'string' && pipelineId ? findPipelineRowById(pipelineId) : null;
    if (!row || row.deleted_at) return none;
    const names = await runFileNames(row);
    let runDir = null;
    for (const name of names) {
      const hit = await resolveIndexedArtifactFileForRow(row, `extras/${name}`);
      if (hit && typeof hit.file === 'string') { runDir = dirname(dirname(hit.file)); break; }
    }
    if (!runDir) return none;
    const dir = scheduleStageDir(`inherit-${randomUUID()}`);
    const drop = () => rm(dir, { recursive: true, force: true }).catch(() => {});
    const paths = await copyRunFiles(runDir, names, join(dir, 'extras'));
    if (!paths.length) { await drop(); return none; }
    return { paths, drop };
  } catch { return none; }
}

export async function inheritFromRun(body, pipelineId, { workflow = false } = {}) {
  if (!pipelineId) return { body, extrasPaths: [], drop: async () => {} };
  const setup = inheritedSetup(pipelineId, { workflow: workflow && !body.workflowId });
  if (setup.workflowId && !(await workflowExists(setup.workflowId))) { delete setup.workflowId; delete setup.overlay; }
  const merged = { ...setup, ...body };
  if (keepsEngineConsent(pipelineId, merged)) merged.allowUnguardedEngine = true;
  const files = await stageInheritedFiles(pipelineId);
  return { body: merged, extrasPaths: files.paths, drop: files.drop };
}

async function workflowExists(id) {
  try { return !!(await readWorkflow(id)); } catch { return false; }
}

export const stagedFilesOf = (paths) => (Array.isArray(paths) ? paths : []).map((p) => ({ name: basename(p), path: p }));
