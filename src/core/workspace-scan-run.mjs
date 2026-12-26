import { mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { copyRegularFile, readRegularText } from './regular-file.mjs';
import {
  checkNewWorkspace, createWorkspace, memberHasTeamRepo, readWorkspace, saveWorkspaceScanResult, isWorkspaceMap, rootsHash, scanModelsPick,
} from './workspaces.mjs';
import { workspaceStorePath } from './store.mjs';
import { autoMetricsHome } from './metrics/sync.mjs';
import { resolveProjectPolicy, autoPolicyHome } from './policy/sync.mjs';
import { assertWorkspaceScanInput } from './settings.mjs';
import { WORKSPACE_SCAN_DEFAULT_MODELS } from './graph/builtin-workflows.mjs';
import { scanDescriptionBudget } from '../shared/workspace-size.mjs';
import { subagentAliasLabel } from '../shared/model-roles.mjs';
import { engineLabel } from '../shared/engine-switch.mjs';
import { parseJsonOr } from './json-file.mjs';

export const WORKSPACE_SCAN_OUTPUT_FILE = 'workspace-scan.md';

export const WORKSPACE_MAP_FILE = 'workspace-map.json';
export const WORKSPACE_SYNTHESIS_FILE = 'synthesis.json';
export const WORKSPACE_GRAPH_FILE = 'workspace-graph.json';

export function scanRunTitle(name, { partial = false } = {}) {
  return partial ? `Workspace partial re-scan: ${name}` : `Workspace scan: ${name}`;
}

export function scanRunPrompt({ name, projectNames = [], rescan = false, partial = false } = {}) {
  const n = projectNames.length;
  const lines = [
    `Scan the interconnections of the workspace "${name}".`,
    `Member projects (${n}): ${projectNames.join(', ')}.`,
    `Head the description \`# Workspace: ${name}\`.`,
    `Length budget: up to ~${scanDescriptionBudget(n)} lines (${n} member projects) — an upper guideline, not a target: never pad to reach it, and never drop a real relation to stay under it.`,
  ];
  if (partial) lines.push('This is a partial re-scan after a member was removed: the map is the stored one, pruned; rewrite the overview and coordination notes for the members left.');
  else if (rescan) lines.push('This is a re-scan: describe the code as it is now.');
  return lines.join('\n\n');
}

export function describeScanModels(m) {
  const on = m.engine && m.engine !== 'claude' ? ` on ${engineLabel(m.engine)}` : '';
  const agents = m.agentModel ? `${subagentAliasLabel(m.agentModel)} · ${m.agentEffort}` : 'on the scan model';
  return `scan agent ${m.scanModel || 'the CLI default'}${m.scanEffort ? ` · ${m.scanEffort}` : ''}${on}, project agents ${agents}`;
}

export function pickEngine(pick) {
  return pick && typeof pick.engine === 'string' && pick.engine ? pick.engine : 'claude';
}

export function scanSignInMessage(models) {
  const tail = 'or sign in (run `claude`, then /login)';
  if (!models || !models.source || models.source === 'default') {
    return `Workspace scan: ${models?.scanModel || WORKSPACE_SCAN_DEFAULT_MODELS.scanModel} needs Claude Code sign-in and no other scan model is set; pick one in Settings › Runs › Workspaces, ${tail}`;
  }
  const where = models.source === 'explicit' ? "this scan's pick" : models.source === 'workspace' ? "the workspace's scan pick"
    : models.source === 'role' ? 'your Everyday tasks role' : 'Settings › Runs › Workspaces';
  return `Claude Code isn't signed in, and ${where} names ${models.scanModel}, which needs it; pick a routed model in Settings › Runs › Workspaces, ${tail}`;
}

function defaultScanModelsOrThrow(models, warning) {
  const d = WORKSPACE_SCAN_DEFAULT_MODELS;
  if (!Array.isArray(models) || models.length === 0) return { ...d, source: 'default', warning: warning ?? null };
  if (!models.some((m) => m && typeof m.id === 'string' && m.id.toLowerCase() === d.scanModel.toLowerCase())) {
    const available = models.map((m) => m.id).join(', ');
    throw new Error(
      `no workspace scan model is available: the default "${d.scanModel}" is not in this deployment's model catalog (available: ${available}); configure a scan model in Settings › Runs › Workspaces before scanning`
    );
  }
  return { ...d, source: 'default', warning: warning ?? null };
}

export function resolveScanModels({ engine = 'claude', explicit, stored = null, storedSource = 'settings', workspacePick = null, fallbacks = [], models = null } = {}) {
  const named = explicit && typeof explicit === 'object' && typeof explicit.engine === 'string' ? explicit.engine.trim() : '';
  if (named && named !== engine) throw new Error(`workspaceScan.engine "${named}" does not match this scan's engine "${engine}"`);
  const picked = assertWorkspaceScanInput(engine !== 'claude' && explicit && typeof explicit === 'object' ? { ...explicit, engine } : explicit, models);
  if (picked) return { ...picked, ...(engine !== 'claude' ? { engine } : {}), source: 'explicit', warning: null };

  let degraded = null;
  let skippedPick = null;
  const done = (answer) => (skippedPick ? { ...answer, replacesPick: true, skippedPick } : answer);
  const tryPick = (source, label, pick) => {
    try {
      return { ...assertWorkspaceScanInput(engine !== 'claude' ? { ...pick, engine } : pick, models, { allowNullScan: source === 'role' }), source, warning: null };
    } catch (err) {
      degraded = `${source === 'workspace' ? 'The workspace\'s scan pick' : 'Workspace scan models'} (${label}) no longer fit: ${err.message}. ${engine === 'claude' ? `This scan uses ${describeScanModels(WORKSPACE_SCAN_DEFAULT_MODELS)}` : 'This scan uses the next available model, or asks for one'}.`;
      return null;
    }
  };
  for (const [source, label, pick] of [
    ['workspace', 'the workspace\'s create-time scan pick', workspacePick],
    [storedSource, storedSource === 'role' ? 'your Everyday tasks role' : 'Settings › Runs › Workspaces', stored],
  ]) {
    if (!pick) continue;
    if (pickEngine(pick) !== engine) { if (source === 'workspace') skippedPick = pick; continue; }
    const hit = tryPick(source, label, pick);
    if (hit) return done(hit);
  }
  if (engine === 'claude') return done(defaultScanModelsOrThrow(models, degraded));
  for (const [source, pick] of fallbacks) {
    const hit = tryPick(source, source === 'engine-setting' ? `${engineLabel(engine)}'s Workspace scan setting` : source === 'role' ? 'your Everyday tasks role' : `${engineLabel(engine)}'s default`, pick);
    if (hit) return done(hit);
  }
  return { needsModel: true, engine, warning: degraded };
}

export async function createWorkspaceWithHomes({ name, projectPaths, description = '', metricsProject = null, policyProject = null, scanModels = null } = {}) {
  checkNewWorkspace({ name, projectPaths });
  const explicit = typeof metricsProject === 'string' && metricsProject ? metricsProject : null;
  const gitPaths = (Array.isArray(projectPaths) ? projectPaths : []).filter((p) => memberHasTeamRepo(p));
  const metrics = explicit ?? await autoMetricsHome(gitPaths);
  let policy = typeof policyProject === 'string' && policyProject ? policyProject : null;
  if (!policy) {
    const viaMetrics = metrics ? await resolveProjectPolicy(metrics, { discover: false }).catch(() => null) : null;
    policy = viaMetrics?.ok ? metrics : await autoPolicyHome({ projectPaths: gitPaths }).catch(() => null);
  }
  const workspace = await createWorkspace({ name, projectPaths, description, metricsProject: metrics, policyProject: policy, scanModels });
  return { workspace, metricsHomeAuto: !explicit && !!metrics };
}

async function readJsonFile(path) {
  try { return parseJsonOr(await readRegularText(path), null); } catch { return null; }
}

export async function readScanMap(pipelineDir) {
  if (typeof pipelineDir !== 'string' || !pipelineDir) return null;
  const map = await readJsonFile(join(pipelineDir, WORKSPACE_MAP_FILE));
  if (!isWorkspaceMap(map)) return null;
  const raw = await readJsonFile(join(pipelineDir, WORKSPACE_SYNTHESIS_FILE));
  const synthesis = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  return { map, synthesis };
}

const GRAPH_FILE_NAME_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;

export async function adoptGraphFile(map, { pipelineDir, storeDir, renameFile = rename }) {
  const graph = map.graph && typeof map.graph === 'object' && !Array.isArray(map.graph) ? map.graph : null;
  const name = graph && typeof graph.file === 'string' ? graph.file : '';
  const dest = join(storeDir, WORKSPACE_GRAPH_FILE);
  let copied = false;
  if (GRAPH_FILE_NAME_RE.test(name)) {
    try {
      await mkdir(storeDir, { recursive: true });
      await copyRegularFile(join(pipelineDir, name), dest, { renameFile });
      copied = true;
    } catch {}
  }
  if (!copied) await rm(dest, { force: true }).catch(() => {});
  return graph ? { ...map, graph: { ...graph, file: copied ? dest : null } } : map;
}

export async function finalizeWorkspaceScan({ workspaceId, name, projectPaths, pipelineDir, models = null }) {
  let description = '';
  try {
    description = (await readRegularText(join(pipelineDir, WORKSPACE_SCAN_OUTPUT_FILE))).trim();
  } catch {}
  const scan = await readScanMap(pipelineDir);
  if (!description && !scan) return { outcome: 'failed', workspaceId, error: 'the scan wrote no description', code: null };
  try {
    let id = workspaceId;
    let outcome = 'updated';
    const existing = await readWorkspace(workspaceId);
    if (existing && rootsHash(existing.projectPaths) !== rootsHash(projectPaths)) {
      return { outcome: 'failed', workspaceId, error: 'the workspace\'s members changed while the scan ran; nothing saved (a re-scan of the new set replaces it)', code: 'SET_CHANGED' };
    }
    const persist = Boolean(models) && (models.source === 'explicit' || models.replacesPick === true || models.allowUnguardedEngine === true);
    const resolvedPick = existing && persist ? scanModelsPick(models) : null;
    if (!existing) {
      const fresh = checkNewWorkspace({ name, projectPaths }).id;
      if (fresh !== workspaceId) {
        return { outcome: 'failed', workspaceId, error: `the project set now keys as ${fresh}, not ${workspaceId}: a member's repository root changed during the scan; nothing saved`, code: 'ID_MISMATCH' };
      }
      const scanModels = persist
        ? scanModelsPick(models)
        : null;
      const { workspace } = await createWorkspaceWithHomes({ name, projectPaths, description, scanModels });
      id = workspace.id;
      outcome = 'created';
    }
    const map = scan ? await adoptGraphFile(scan.map, { pipelineDir, storeDir: workspaceStorePath(id) }) : null;
    await saveWorkspaceScanResult(id, { description, map, synthesis: scan ? scan.synthesis : null, scanModels: resolvedPick, replaceScanModels: models?.replacesPick === true ? (models.skippedPick || null) : null });
    return { outcome, workspaceId: id };
  } catch (err) {
    return { outcome: 'failed', workspaceId, error: (err && err.message) || String(err), code: (err && err.code) || null };
  }
}

export function broadcastScanFinish(broadcast, entry, scanOutcome) {
  if (scanOutcome === 'created' || scanOutcome === 'updated') {
    broadcast({ type: 'workspaces-changed', action: `scan-${scanOutcome}`, workspaceId: entry.workspaceId || null });
  }
  if (entry.autoRescan && !entry.superseded) {
    const how = entry.status === 'done' ? (scanOutcome === 'updated' ? 'description' : 'rescan-failed')
      : entry.status === 'stopped' ? 'rescan-stopped' : entry.status === 'paused' ? 'rescan-paused' : 'rescan-failed';
    broadcast({ type: 'workspaces-changed', action: how, workspaceId: entry.workspaceId, runId: entry.id });
  }
}
