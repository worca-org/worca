import { getDb, prepare } from './db.mjs';
import { PR_OPEN } from '../shared/pr-auto.mjs';
import { resolveMany } from './settings-cascade.mjs';
import { readWorkspace } from './workspaces.mjs';
import { readWorkspaceSettings } from './workspace-settings.mjs';
import { resolveWorkspacePolicy } from './policy/sync.mjs';
import { fieldsForRun } from './policy/effective.mjs';
import { findPipelineRowById, runDirForRow } from './runs/run-rows.mjs';
import { appendRunLog } from './run-log.mjs';
import { readRunSequence, sequenceOfPipeline } from './run-sequences.mjs';

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const parse = (text) => { try { const v = JSON.parse(text); return isObj(v) ? v : null; } catch { return null; } };

export function checkRunPrBody(raw) {
  if (raw === undefined || raw === null) return { ok: true, pr: null };
  if (!isObj(raw)) return { ok: false, error: 'pr must be an object like { "open": "draft" }' };
  for (const key of Object.keys(raw)) if (key !== 'open' && key !== 'slices') return { ok: false, error: `pr: unknown key "${key}"` };
  if (raw.open !== undefined && !PR_OPEN.includes(raw.open)) return { ok: false, error: 'pr.open must be one of none | draft | ready' };
  return { ok: true, pr: raw.open !== undefined ? { open: raw.open } : null };
}

async function workspaceTeamOpen(ws) {
  try {
    const r = await resolveWorkspacePolicy(ws, { discover: false });
    if (!r.ok) return undefined;
    const entry = fieldsForRun(r.doc, { workspaceRun: true })['pr.open'];
    return entry && entry.kind === 'default' && PR_OPEN.includes(entry.value) ? entry.value : undefined;
  } catch { return undefined; }
}

export async function scopePrSetting({ projectDir = null, workspaceId = null } = {}) {
  try {
    if (workspaceId) {
      const own = readWorkspaceSettings(workspaceId)?.['pr.open'];
      if (PR_OPEN.includes(own)) return { scope: 'workspace', open: { value: own, source: 'workspace' } };
      const team = await workspaceTeamOpen(await readWorkspace(workspaceId));
      return { scope: 'workspace', open: team ? { value: team, source: 'team' } : { value: 'none', source: 'default' } };
    }
    if (projectDir) {
      const r = resolveMany(['pr.open'], { projectDir });
      return { scope: 'project', open: { value: r['pr.open'].value, source: r['pr.open'].source } };
    }
  } catch {}
  return { scope: 'none', open: { value: 'none', source: 'default' } };
}

export async function workspacePrView(id) {
  const settings = readWorkspaceSettings(id);
  if (!settings) return null;
  const own = PR_OPEN.includes(settings['pr.open']) ? settings['pr.open'] : null;
  const team = (await workspaceTeamOpen(await readWorkspace(id))) ?? null;
  const effective = own ? { value: own, source: 'workspace' } : team ? { value: team, source: 'team' } : { value: 'none', source: 'default' };
  return { own: own ? { 'pr.open': own } : {}, effective: { 'pr.open': effective }, team: { 'pr.open': team } };
}

export async function resolveRunPr({ pr = null, projectDir = null, workspaceId = null, noProject = false, exempt = null } = {}) {
  const scope = workspaceId ? 'workspace' : projectDir && !noProject ? 'project' : 'none';
  const kind = noProject ? 'no-project' : exempt;
  if (kind) return { open: 'none', exempt: kind, scope, source: { open: 'default' } };
  const base = await scopePrSetting({ projectDir, workspaceId });
  const out = { open: base.open.value, scope: base.scope, source: { open: base.open.source } };
  if (pr?.open) { out.open = pr.open; out.source.open = 'run'; }
  return out;
}

export function readRunPrAuto(pipelineId) {
  getDb();
  const row = prepare('SELECT pr_auto FROM pipelines WHERE id = ?').get(String(pipelineId));
  return row?.pr_auto ? parse(row.pr_auto) : null;
}

export function setRunPrOutcome(pipelineId, outcome) {
  getDb();
  return prepare(`UPDATE pipelines SET pr_auto = json_set(pr_auto, '$.outcome', json(?)) WHERE id = ? AND pr_auto IS NOT NULL
    AND COALESCE(json_extract(pr_auto, '$.outcome.final'), 0) = 0`).run(JSON.stringify(outcome), String(pipelineId)).changes > 0;
}

export function prAutoView(pipelineId) {
  const pa = readRunPrAuto(pipelineId);
  if (!pa) return null;
  const seq = sequenceOfPipeline(pipelineId);
  const v = seq ? readRunSequence(seq.id) : null;
  if (v) {
    const position = v.grow ? seq.position - 1 : seq.position;
    return { ...pa, open: v.pr.open, source: { open: 'sequence' }, readOnly: true,
      sequence: { id: seq.id, title: seq.title, position, total: seq.total, ...(v.grow && position === 0 ? { plans: true } : {}) } };
  }
  return { ...pa, readOnly: true };
}

export async function logToRun(pipelineId, level, text) {
  try {
    const row = findPipelineRowById(pipelineId);
    if (row) await appendRunLog(await runDirForRow(row), { source: 'pr', level, text, ts: new Date().toISOString() });
  } catch {}
}
