import { statSync } from 'node:fs';
import { rename, rm, stat } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';

import { atomicTmpName } from './fs-atomic.mjs';
import { realOnDisk } from './fs-scope.mjs';
import { copyRegularFile } from './regular-file.mjs';
import { normalizeProjectPath, getProjectByPath, enclosingRepoOf, indexOfFolder, nestedInRepoMessage } from './projects.mjs';
import { ownRepoProblem, probeContext } from './workspace-import.mjs';
import { workModeForStart, normalizeVcs, effectiveWorkMode } from './project-kind.mjs';
import { canonicalProjectRoot, projectKey, workspaceStorePath, isNoProjectWorkDir, gitMarker, noRepoFrom, primeGitFacts, canonicalRootKnown, gitMarkerTargetOk, repoFromFiles } from './store.mjs';
import { NO_PROJECT_ERRORS } from '../shared/no-project.mjs';
import { NO_ANSWER_MS, SYNC_GIT_LIMIT, gitAnswered, gitAvailable } from './git-available.mjs';
import { blockedGitFile } from './git-pointer.mjs';
import { teamOverHttps, teamRepoState } from './git-free/team-repo.mjs';
import { slugify } from '../shared/slug.mjs';
import { retainedWorkFor, checkoutRecordsFor, folderApplyRetainFor } from './runs/run-state.mjs';
import { runDirForRow } from './runs/run-rows.mjs';
import { keepSavedPatches } from './checkout.mjs';
import { getDb, prepare, tx } from './db.mjs';
import { pruneWorkspaceGraph } from './workspace-map/graph.mjs';
import { WORKSPACE_MAX_PROJECTS, scanDescriptionBudget } from '../shared/workspace-size.mjs';
import { KINDS, checkOverrides, checkSynthesis } from '../shared/workspace-map/schema.mjs';
import { LIMITS } from '../shared/workspace-map/limits.mjs';
import {
  emptyOverrides, effectiveEdges, setEdgeState, addManualEdge, removeManualEdge, rekeyOverrides, liveEdges,
} from '../shared/workspace-map/overrides.mjs';
import { changeOrder } from '../shared/workspace-map/order.mjs';
import { renderWorkspaceDescription } from '../shared/workspace-map/render.mjs';
import { mapSummary } from '../shared/workspace-map/summary.mjs';
import { parseJsonOr } from './json-file.mjs';
import { andList } from '../shared/text.mjs';

function err(message, code) { return Object.assign(new Error(message), { code }); }

function memberPathFor(paths, candidate, field = 'metricsProject') {
  if (candidate == null || candidate === '') return null;
  if (typeof candidate !== 'string') throw err(`${field} must be a project path or null`, 'BAD_REQUEST');
  const want = normalizeProjectPath(candidate);
  if (!want) throw err(`${field} must be a project path or null`, 'BAD_REQUEST');
  const hit = paths[indexOfFolder(paths, want, canonicalProjectRoot)];
  if (!hit) throw err(`${field} must be one of the workspace projects`, 'BAD_REQUEST');
  return hit;
}

// Why: A matching id becomes a folder name in the store: one that lets / or .. through would escape it.
export const WORKSPACE_KEY_RE = /^wks-[a-z0-9][a-z0-9-]*-[0-9a-f]{8}$/;

const WORKSPACE_COLUMNS =
  'id, name, description, metrics_project, policy_project, map_json, map_overrides_json, description_origin, actions_json, scan_models_json, created_at, updated_at';

const DESCRIPTION_ORIGINS = new Set(['generated', 'edited']);

function isDir(p) {
  try { return statSync(p).isDirectory(); } catch { return false; }
}

// Why: A "no" can be cured without a change of .git (safe.directory), so it is kept only for a moment.
const _isGitRepoCache = new Map();
const known = (hit, marker) => !!hit && hit.marker === marker && !(hit.until <= Date.now())
  && (hit.ok ? gitMarkerTargetOk(marker) : Date.now() - hit.at < IS_GIT_NO_MS);
const IS_GIT_REPO_MAX = 512;
const IS_GIT_NO_MS = 5_000;
let _isGitRepoSpawns = 0;
export const _isGitRepoTesting = { reset() { _isGitRepoCache.clear(); _isGitRepoSpawns = 0; }, spawns: () => _isGitRepoSpawns };

export function isGitRepo(p) {
  if (!isDir(p) || !gitAvailable()) return false;
  const dir = resolve(p);
  const marker = gitMarker(dir);
  if (noRepoFrom(dir, marker)) { _isGitRepoCache.delete(dir); return false; }
  const hit = _isGitRepoCache.get(dir);
  if (known(hit, marker)) return hit.ok;
  let ok = false;
  let held = blockedGitFile(dir) !== null;
  if (!held) {
    _isGitRepoSpawns += 1;
    try {
      execFileSync('git', ['rev-parse', '--is-inside-work-tree'],
        { ...SYNC_GIT_LIMIT, cwd: dir, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
      ok = true;
    } catch (err) {
      held = !!err?.signal;
      // Why: Git that could not start said nothing: kept as a "no", it would hide a repository.
      if (!held && !gitAnswered(err)) { _isGitRepoCache.delete(dir); return false; }
    }
  }
  if (held) ok = repoFromFiles(marker) !== null;
  if (_isGitRepoCache.size >= IS_GIT_REPO_MAX && !_isGitRepoCache.has(dir)) _isGitRepoCache.delete(_isGitRepoCache.keys().next().value);
  _isGitRepoCache.set(dir, { marker, ok, at: Date.now(), ...(held ? { until: Date.now() + NO_ANSWER_MS } : {}) });
  return ok;
}

export async function primeGitRepoFacts(paths, { concurrency = 4 } = {}) {
  const want = [...new Set((Array.isArray(paths) ? paths : []).filter((p) => typeof p === 'string' && p).map((p) => resolve(p)))]
    .filter((dir) => {
      if (!isDir(dir) || !gitAvailable()) return false;
      const marker = gitMarker(dir);
      if (noRepoFrom(dir, marker)) return false;
      return !known(_isGitRepoCache.get(dir), marker) || !canonicalRootKnown(dir);
    });
  let next = 0;
  const worker = async () => {
    while (next < want.length) {
      const dir = want[next++];
      let r = null;
      try { r = await primeGitFacts(dir); } catch { r = null; }
      if (!r || r.marker !== gitMarker(dir)) continue;
      _isGitRepoSpawns += 1;
      if (_isGitRepoCache.size >= IS_GIT_REPO_MAX && !_isGitRepoCache.has(dir)) _isGitRepoCache.delete(_isGitRepoCache.keys().next().value);
      _isGitRepoCache.set(dir, { marker: r.marker, ok: r.ok, at: Date.now() });
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, want.length) }, worker));
}

export function memberWorkMode(path, { rowOf = getProjectByPath, gitOn = gitAvailable } = {}) {
  return workModeForStart({ projectDir: path }, { getProjectByPath: rowOf, gitAvailable: gitOn });
}

export function memberHasTeamRepo(path) {
  return memberWorkMode(path) === 'git' || (teamOverHttps(path) && ['origin', 'typed'].includes(teamRepoState(path).kind));
}

export function memberKind(path, { rowOf = getProjectByPath } = {}) {
  return normalizeVcs(rowOf(path)?.vcs);
}

// Why: Never a blocking git call here: one that hangs would freeze the whole server.
export async function scanMemberProblems(projectPaths, { modeOf = memberWorkMode } = {}) {
  const ctx = await probeContext([]);
  const out = [];
  for (const p of Array.isArray(projectPaths) ? projectPaths : []) {
    if (!(await stat(p).catch(() => null))?.isDirectory()) { out.push(`${p} does not exist`); continue; }
    if (modeOf(p) !== 'git') continue;
    const why = await ownRepoProblem(p, ctx, { notOwn: 'is not its own git repository', noCommit: 'has no commit' });
    if (why) out.push(`${p} ${why}`);
  }
  return out;
}

export function rootsHash(projectPaths, rootOf = canonicalProjectRoot) {
  const roots = (Array.isArray(projectPaths) ? projectPaths : [])
    .map((p) => rootOf(p))
    .sort();
  return createHash('sha1').update(roots.join('\n')).digest('hex').slice(0, 8);
}

export function workspaceKey(ws) {
  const name = ws && typeof ws.name === 'string' ? ws.name : '';
  const paths = ws && Array.isArray(ws.projectPaths) ? ws.projectPaths : [];
  return `wks-${slugify(name)}-${rootsHash(paths)}`;
}

function annotate(entry) {
  const pairs = entry.projectPaths.map((p) => ({ path: p, key: projectKey(p) }));
  pairs.sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
  return {
    id: entry.id,
    name: entry.name,
    description: entry.description,
    projectPaths: pairs.map((x) => x.path),
    projectKeys: pairs.map((x) => x.key),
    exists: pairs.map((x) => isDir(x.path)),
    vcs: pairs.map((x) => memberKind(x.path)),
    metricsProject: entry.metricsProject ?? null,
    policyProject: entry.policyProject ?? null,
    scanModels: entry.scanModels ?? null,
    mapSummary: mapSummary(entry.mapDoc ? entry.mapDoc.map : null, entry.overrides || emptyOverrides()),
    descriptionOrigin: entry.descriptionOrigin ?? null,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
}

export function isWorkspaceMap(map) {
  return !!map && typeof map === 'object' && !Array.isArray(map)
    && Array.isArray(map.members) && Array.isArray(map.edges);
}

function parseMapDoc(text) {
  const doc = parseJsonOr(text, null);
  if (!doc || typeof doc !== 'object' || !isWorkspaceMap(doc.map)) return null;
  const synthesis = doc.synthesis && typeof doc.synthesis === 'object' && !Array.isArray(doc.synthesis) ? doc.synthesis : null;
  return { map: doc.map, synthesis };
}

function parseOverrides(text) {
  const doc = parseJsonOr(text, null);
  return doc ? checkOverrides(doc).value : emptyOverrides();
}

export function graphLineFor(map) {
  const file = map && map.graph && typeof map.graph.file === 'string' ? map.graph.file : '';
  if (!file || !isAbsolute(file)) return null;
  return `Cross-project graph: ${file} — graphify query "<question>" --graph "${file}"`;
}

function renderFor(entry, mapDoc, overrides) {
  return renderWorkspaceDescription({
    name: entry.name,
    map: mapDoc.map,
    synthesis: mapDoc.synthesis,
    overrides,
    budget: scanDescriptionBudget(entry.projectPaths.length),
    graphLine: graphLineFor(mapDoc.map),
  });
}

function memberPaths(id) {
  return prepare(
    'SELECT project_key AS path FROM workspace_projects WHERE workspace_id = ? ORDER BY ordinal'
  ).all(id).map((r) => r.path);
}

// Why: Stays synchronous: a scan launch that awaits between check and reservation starts two scans.
export function workspaceSetHash(id) {
  getDb();
  if (!prepare('SELECT 1 FROM workspaces WHERE id = ?').get(id)) return null;
  return rootsHash(memberPaths(id));
}

function parseStacks(text) {
  if (typeof text !== 'string' || !text) return [];
  try { const v = JSON.parse(text); return Array.isArray(v?.stacks) ? v.stacks : []; } catch { return []; }
}

function rowToEntry(r) {
  return {
    id: r.id,
    name: r.name,
    description: typeof r.description === 'string' ? r.description : '',
    projectPaths: memberPaths(r.id),
    metricsProject: r.metrics_project ?? null,
    policyProject: r.policy_project ?? null,
    mapDoc: parseMapDoc(r.map_json),
    overrides: parseOverrides(r.map_overrides_json),
    descriptionOrigin: DESCRIPTION_ORIGINS.has(r.description_origin) ? r.description_origin : null,
    stacks: parseStacks(r.actions_json),
    scanModels: parseJsonOr(r.scan_models_json, null),
    createdAt: typeof r.created_at === 'string' ? r.created_at : '',
    updatedAt: typeof r.updated_at === 'string' ? r.updated_at : '',
  };
}

function readEntry(id) {
  getDb();
  const r = prepare(`SELECT ${WORKSPACE_COLUMNS} FROM workspaces WHERE id = ?`).get(id);
  return r ? rowToEntry(r) : null;
}

export function readWorkspaceStacks(id) {
  getDb();
  return readEntry(id)?.stacks || [];
}

export async function workspaceMembers(id) {
  const ws = await readWorkspace(id);
  if (!ws) return null;
  return ws.projectPaths.map((dir) => ({ projectKey: projectKey(dir), name: basename(dir), projectDir: dir }))
    .sort((a, b) => a.projectKey.localeCompare(b.projectKey));
}

export async function updateWorkspaceStacks(id, stacks) {
  getDb();
  if (!readEntry(id)) throw err(`workspace not found: ${id}`, 'NOT_FOUND');
  tx(() => {
    prepare('UPDATE workspaces SET actions_json = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify({ stacks }), new Date().toISOString(), id);
  });
  return readEntry(id).stacks;
}

export async function listWorkspaces() {
  getDb();
  const rows = prepare(`SELECT ${WORKSPACE_COLUMNS} FROM workspaces ORDER BY created_at, name`).all();
  return rows.map(rowToEntry).map(annotate);
}

export function countWorkspaces() {
  getDb();
  const row = prepare('SELECT COUNT(*) AS n FROM workspaces').get();
  return row ? Number(row.n) : 0;
}

export async function readWorkspace(id) {
  if (!id || typeof id !== 'string') return null;
  const entry = readEntry(id);
  return entry ? annotate(entry) : null;
}

function normalizeMembers(projectPaths, git = LIVE_GIT) {
  const out = [];
  const seenRoots = new Set();
  for (const raw of Array.isArray(projectPaths) ? projectPaths : []) {
    const norm = normalizeProjectPath(raw);
    if (!norm) continue;
    // Why: Before rootOf, which runs git in the folder: an agent can write in the work folder of a run.
    if (isNoProjectWorkDir(norm)) throw err(NO_PROJECT_ERRORS.register, 'BAD_REQUEST');
    const root = git.onDisk(git.rootOf(norm));
    if (seenRoots.has(root)) continue;
    seenRoots.add(root);
    out.push(norm);
  }
  return out;
}

export function memoGitProbe() {
  const memo = (fn) => { const m = new Map(); return (p) => { if (!m.has(p)) m.set(p, fn(p)); return m.get(p); }; };
  return { rootOf: memo(canonicalProjectRoot), onDisk: memo(realOnDisk), isRepo: memo(isGitRepo), rowOf: memo(getProjectByPath), gitOn: gitAvailable, nestedOf: memo(enclosingRepoOf) };
}
const LIVE_GIT = { rootOf: canonicalProjectRoot, onDisk: realOnDisk, isRepo: isGitRepo, rowOf: getProjectByPath, gitOn: gitAvailable, nestedOf: enclosingRepoOf };

function checkNewMembers(paths, git = LIVE_GIT) {
  const nested = (p) => { const enc = git.nestedOf?.(p); if (enc) throw err(`member ${nestedInRepoMessage(p, enc)}`, 'BAD_REQUEST'); };
  for (const p of paths) {
    if (!isDir(p)) throw err(`member path does not exist or is not a directory: ${p}`, 'BAD_REQUEST');
    const row = git.rowOf(p);
    if (row) {
      if (effectiveWorkMode(row.vcs ?? 'git', git.gitOn()) === 'git') {
        if (!git.isRepo(p)) throw err(`member path is not a git repository: ${p}`, 'BAD_REQUEST');
        nested(p);
      }
      continue;
    }
    if (!git.gitOn()) throw err(`member path is not a registered project: ${p}`, 'BAD_REQUEST');
    if (!git.isRepo(p)) throw err(`member path is not a git repository or a registered project: ${p}`, 'BAD_REQUEST');
    nested(p);
  }
}

function prepareCreate(input) {
  const name = (input && typeof input.name === 'string' ? input.name : '').trim();
  if (!name) throw err('workspace name is required', 'BAD_REQUEST');
  const members = normalizeMembers(input && input.projectPaths);
  if (members.length < 2) {
    throw err('a workspace needs at least 2 distinct member projects', 'BAD_REQUEST');
  }
  if (members.length > WORKSPACE_MAX_PROJECTS) {
    throw err(`a workspace holds at most ${WORKSPACE_MAX_PROJECTS} member projects (${members.length} given)`, 'BAD_REQUEST');
  }
  checkNewMembers(members, LIVE_GIT);
  return { name, members };
}

function assertUniqueSet(paths, selfId, rootOf = canonicalProjectRoot) {
  const hash = rootsHash(paths, rootOf);
  for (const row of prepare('SELECT id FROM workspaces').all()) {
    if (row.id !== selfId && rootsHash(memberPaths(row.id), rootOf) === hash) {
      throw err('a workspace over this exact project set already exists', 'DUPLICATE_SET');
    }
  }
}

function checkName(raw, selfId) {
  const name = (typeof raw === 'string' ? raw : '').trim();
  if (!name) throw err('workspace name is required', 'BAD_REQUEST');
  if (prepare('SELECT 1 FROM workspaces WHERE name = ? COLLATE NOCASE AND id <> ?').get(name, selfId ?? '')) {
    throw err(`a workspace named "${name}" already exists`, 'DUPLICATE_NAME');
  }
  return name;
}

// Why: When writing, call it inside tx(): else another process can take the name or the set in between.
function assertNoDuplicate(name, members) {
  checkName(name, null);
  assertUniqueSet(members, null);
  if (prepare('SELECT 1 FROM workspaces WHERE id = ?').get(workspaceKey({ name, projectPaths: members }))) {
    throw err(`a workspace with a name like "${name}" once spanned this project set; choose another name`, 'DUPLICATE_NAME');
  }
}

function entryOrThrow(id) {
  getDb();
  const entry = typeof id === 'string' && id ? readEntry(id) : null;
  if (!entry) throw err(`workspace not found: ${id}`, 'NOT_FOUND');
  return entry;
}

export function checkNewWorkspace(input = {}) {
  const { name, members } = prepareCreate(input);
  getDb();
  assertNoDuplicate(name, members);
  return { id: workspaceKey({ name, projectPaths: members }), name, projectPaths: members };
}

export function scanModelsPick(input) {
  const raw = input && typeof input === 'object' ? input : null;
  return raw
    ? {
      scanModel: raw.scanModel, scanEffort: raw.scanEffort ?? null, agentModel: raw.agentModel, agentEffort: raw.agentEffort,
      ...(typeof raw.engine === 'string' && raw.engine ? { engine: raw.engine } : {}),
      ...(raw.allowUnguardedEngine === true ? { allowUnguardedEngine: true } : {}),
    }
    : null;
}

export async function createWorkspace(input = {}) {
  const { name, members } = prepareCreate(input);
  const description = typeof input.description === 'string' ? input.description : '';
  const scanModels = scanModelsPick(input.scanModels);
  const scanModelsJson = scanModels ? JSON.stringify(scanModels) : null;

  const metricsProject = memberPathFor(members, input.metricsProject ?? null);
  const policyProject = memberPathFor(members, input.policyProject ?? null, 'policyProject');
  const id = workspaceKey({ name, projectPaths: members });
  const now = new Date().toISOString();
  getDb();
  tx(() => {
    assertNoDuplicate(name, members);
    prepare(
      'INSERT INTO workspaces (id, name, description, metrics_project, policy_project, scan_models_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, name, description, metricsProject, policyProject, scanModelsJson, now, now);
    const insMember = prepare(
      'INSERT INTO workspace_projects (workspace_id, project_key, ordinal) VALUES (?, ?, ?)'
    );
    members.forEach((p, i) => insMember.run(id, p, i));
  });

  return annotate({
    id, name, description, projectPaths: members, metricsProject, policyProject, scanModels, createdAt: now, updatedAt: now,
  });
}

// Why: The id never follows a rename: the store folder, runs and schedules hang off it.
export async function updateWorkspace(id, patch = {}) {
  const entry = entryOrThrow(id);

  let { name, description } = entry;
  let descriptionOrigin = null;
  let fresh = entry;
  if (patch && typeof patch.name === 'string') {
    const next = patch.name.trim();
    if (!next) throw err('workspace name is required', 'BAD_REQUEST');
    name = next;
  }
  if (patch && typeof patch.description === 'string') {
    description = patch.description;
  }
  const metricsProject = Object.prototype.hasOwnProperty.call(patch || {}, 'metricsProject')
    ? memberPathFor(entry.projectPaths, patch.metricsProject)
    : entry.metricsProject ?? null;
  const policyProject = Object.prototype.hasOwnProperty.call(patch || {}, 'policyProject')
    ? memberPathFor(entry.projectPaths, patch.policyProject, 'policyProject')
    : entry.policyProject ?? null;
  const now = new Date().toISOString();

  tx(() => {
    checkName(name, id);
    // Why: Read again under the lock: a scan in another process may have saved since the read above.
    fresh = readEntry(id);
    if (!fresh) throw err(`workspace not found: ${id}`, 'NOT_FOUND');
    if (patch && typeof patch.description === 'string') {
      descriptionOrigin = patch.description !== fresh.description ? 'edited' : (fresh.descriptionOrigin ?? null);
    } else {
      description = fresh.description;
      descriptionOrigin = fresh.descriptionOrigin ?? null;
    }
    if (name !== fresh.name && descriptionOrigin === 'generated' && fresh.mapDoc) {
      description = renderFor({ ...fresh, name }, fresh.mapDoc, fresh.overrides);
    }
    prepare(
      'UPDATE workspaces SET name = ?, description = ?, description_origin = ?, metrics_project = ?, policy_project = ?, updated_at = ? WHERE id = ?'
    ).run(name, description, descriptionOrigin, metricsProject, policyProject, now, id);
  });

  return annotate({ ...fresh, name, description, descriptionOrigin, metricsProject, policyProject, updatedAt: now });
}

export function planWorkspaceRename(id, name) {
  const entry = entryOrThrow(id);
  const next = checkName(name, id);
  if (next === entry.name) throw err(`the workspace is already named "${next}"`, 'BAD_REQUEST');
  return { entry, name: next };
}

export function planMembersAdd(id, projectPaths, git = LIVE_GIT) {
  const entry = entryOrThrow(id);
  const tooMany = (n) => err(`a workspace holds at most ${WORKSPACE_MAX_PROJECTS} member projects (${n} after this change)`, 'BAD_REQUEST');
  // Why: Before normalizeMembers: that runs git for each path, so a flood of paths would hang the server.
  const distinct = new Set((Array.isArray(projectPaths) ? projectPaths : []).map(normalizeProjectPath).filter(Boolean)).size;
  if (entry.projectPaths.length + distinct > WORKSPACE_MAX_PROJECTS) throw tooMany(entry.projectPaths.length + distinct);
  const current = new Set(entry.projectPaths.map((p) => git.onDisk(git.rootOf(p))));
  const added = normalizeMembers(projectPaths, git);
  if (!added.length) throw err('name at least one project to add', 'BAD_REQUEST');
  for (const p of added) {
    if (current.has(git.onDisk(git.rootOf(p)))) throw err(`already a member of this workspace: ${p}`, 'BAD_REQUEST');
  }
  const next = [...entry.projectPaths, ...added];
  checkNewMembers(added, git);
  assertUniqueSet(next, id, git.rootOf);
  return { entry, added, next };
}

export function planMemberRemove(id, projectPath, git = LIVE_GIT) {
  const entry = entryOrThrow(id);
  const want = typeof projectPath === 'string' ? normalizeProjectPath(projectPath) : null;
  if (!want) throw err('name the member project to remove', 'BAD_REQUEST');
  const removed = entry.projectPaths[indexOfFolder(entry.projectPaths, want, git.rootOf)];
  if (!removed) throw err(`not a member of this workspace: ${want}`, 'BAD_REQUEST');
  const next = entry.projectPaths.filter((p) => p !== removed);
  if (next.length < 2) throw err('a workspace needs at least 2 distinct member projects', 'BAD_REQUEST');
  assertUniqueSet(next, id, git.rootOf);
  return {
    entry, removed, next,
    metricsProject: entry.metricsProject === removed ? null : entry.metricsProject ?? null,
    policyProject: entry.policyProject === removed ? null : entry.policyProject ?? null,
  };
}

const STORED_GRAPH_FILE = 'workspace-graph.json';
const NO_GRAPH = Object.freeze({ mode: 'none', file: null, nodes: 0, bridges: 0 });

export const _testing = { beforeRemoveTx: null };

// Why: The map can name any path: only Worca's own copy may be rewritten or deleted.
function storedGraphFile(id, map) {
  const file = map && map.graph && typeof map.graph.file === 'string' ? map.graph.file : '';
  return file && file === join(workspaceStorePath(id), STORED_GRAPH_FILE) ? file : null;
}

const mapStamp = (map) => (map ? JSON.stringify([map.runId ?? null, map.scannedAt ?? null, map.resynthesizedAt ?? null]) : null);

function mapWithoutMember(mapDoc, overrides, key, graphAfter = undefined) {
  const names = (e) => e && (e.from === key || e.to === key);
  const edgeOverrides = {};
  for (const [id, o] of Object.entries((overrides && overrides.edges) || {})) if (!names(o)) edgeOverrides[id] = o;
  const nextOverrides = { ...overrides, edges: edgeOverrides, manual: ((overrides && overrides.manual) || []).filter((x) => !names(x)) };
  let doc = mapDoc;
  if (mapDoc && mapDoc.map) {
    const m = mapDoc.map;
    const members = m.members.filter((x) => x && x.key !== key);
    const edges = m.edges.filter((e) => !names(e));
    const { order, cycles } = changeOrder(members.map((x) => x.key), liveEdges(edges, nextOverrides));
    const syn = mapDoc.synthesis;
    let synthesis = syn;
    if (syn) {
      const roles = syn.roles ? { ...syn.roles } : null;
      if (roles) delete roles[key];
      synthesis = { ...syn, ...(roles ? { roles } : {}), ...(typeof syn.orderNotes === 'string' ? { orderNotes: '' } : {}) };
    }
    const graph = graphAfter === undefined ? m.graph : graphAfter ? { ...m.graph, ...graphAfter } : { ...NO_GRAPH };
    doc = { map: { ...m, members, edges, order, cycles, graph }, synthesis };
  }
  return { mapDoc: doc, overrides: nextOverrides };
}

export const RESCAN_CHOICES = Object.freeze(['none', 'partial', 'full']);
export const REMOVE_IMPACT_LIMITS = Object.freeze({ hubEdges: 8, hubPeers: 3, providerFor: 2, staleDays: 30 });

export function mapCoverage(map, keys) {
  const have = new Set((isWorkspaceMap(map) ? map.members : []).filter(Boolean).map((m) => m.key));
  const want = new Set(keys);
  return {
    missing: [...want].filter((k) => !have.has(k)).sort(),
    extra: [...have].filter((k) => !want.has(k)).sort(),
  };
}

export function resynthBlocker(map, keys) {
  if (!isWorkspaceMap(map)) return 'there is no stored map to re-synthesize';
  const { missing, extra } = mapCoverage(map, keys);
  return missing.length || extra.length ? 'the stored map does not cover the workspace\'s members (a scan never finished)' : null;
}

const RESCAN_RANK = { none: 0, partial: 1, full: 2 };
const DAY_MS = 24 * 60 * 60 * 1000;
const countOf = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const mentions = (text, word) => !!word && typeof text === 'string'
  && new RegExp(`(^|[^\\w-])${escapeRe(word)}($|[^\\w-])`, 'i').test(text);

export function memberRemoveImpact(mapDoc, overrides, key, { name = '', now = Date.now(), pendingRescan = null, remaining = null, limits = REMOVE_IMPACT_LIMITS } = {}) {
  const map = mapDoc && isWorkspaceMap(mapDoc.map) ? mapDoc.map : null;
  const raise = (level, lead, tail, partialAvailable, signals) => {
    const pending = RESCAN_RANK[pendingRescan] > RESCAN_RANK[level] ? pendingRescan : null;
    if (!pending) return { level, reason: `${lead}${tail}`, partialAvailable, signals };
    return { level: pending, partialAvailable, signals: { ...signals, pendingRescan },
      reason: `${lead}. A re-scan for an earlier member change is still running and this change replaces it, so a ${pending} re-scan is recommended.` };
  };
  if (!map) {
    return raise('full', `There is no stored map for ${name || key} to be pruned from`, '. A full re-scan is recommended so the map describes the members left.', false, { noMap: true });
  }
  const labelOf = new Map(map.members.filter(Boolean).map((m) => [m.key, String(m.name || m.key)]));
  if (Array.isArray(remaining)) {
    const { missing, extra } = mapCoverage(map, remaining.map((r) => r.key));
    const strays = extra.filter((k) => k !== key);
    if (missing.length || strays.length) {
      const nameOf = new Map(remaining.map((r) => [r.key, String(r.name || r.key)]));
      const uncovered = missing.map((k) => nameOf.get(k)).sort();
      return raise('full', uncovered.length
        ? `The map does not cover ${andList(uncovered)} yet (${uncovered.length === 1 ? 'its' : 'their'} scan never finished)`
        : 'The map still names members that left the workspace',
      '. A full re-scan is recommended so the map describes every member left.',
      false, { inMap: labelOf.has(key), uncovered, strays: strays.map((k) => labelOf.get(k)) });
    }
  }
  if (!labelOf.has(key)) {
    return raise('none', `${name || key} joined after the last scan, so the map has nothing of it to drop`, '. No re-scan is needed.', true, { inMap: false });
  }
  const me = labelOf.get(key);
  const others = (k) => k !== key && labelOf.has(k);
  const live = liveEdges(map.edges, overrides).filter((e) => e.from === key || e.to === key);
  const peerKeys = [...new Set(live.flatMap((e) => [e.from, e.to]).filter(others))].sort();
  const consumerKeys = [...new Set(live.filter((e) => e.to === key).map((e) => e.from).filter(others))].sort();
  const curated = live.filter((e) => e.state === 'confirmed' || e.state === 'manual').length;
  const inCycle = (Array.isArray(map.cycles) ? map.cycles : []).some((c) => Array.isArray(c) && c.includes(key));
  const mine = map.members.find((m) => m && m.key === key);
  const sharedNames = (Array.isArray(mine.aliases) ? mine.aliases : []).map((a) => ({
    name: a,
    with: map.members.filter((m) => m && m.key !== key && Array.isArray(m.aliases) && m.aliases.includes(a)).map((m) => labelOf.get(m.key)).sort(),
  })).filter((s) => s.with.length);
  const syn = mapDoc.synthesis || {};
  const notes = [syn.overview, ...(Array.isArray(syn.coordination) ? syn.coordination : [])];
  const mentioned = notes.some((t) => mentions(t, me) || mentions(t, key));
  const at = Date.parse(map.scannedAt);
  const ageDays = Number.isFinite(at) ? Math.floor((now - at) / DAY_MS) : null;
  const byConfidence = {};
  for (const e of live) if (e.confidence) byConfidence[e.confidence] = (byConfidence[e.confidence] || 0) + 1;
  const peers = peerKeys.map((k) => labelOf.get(k));
  const consumers = consumerKeys.map((k) => labelOf.get(k));
  const signals = { inMap: true, edges: live.length, peers, consumers, curated, inCycle, sharedNames, mentioned, ageDays, byConfidence };

  const facts = [live.length
    ? `had ${countOf(live.length, 'edge')} with ${countOf(peers.length, 'member')} (${andList(peers)})${curated ? `, ${curated} you reviewed by hand` : ''}`
    : 'had no edges in the map'];
  if (sharedNames.length) {
    const names = sharedNames.map((s) => `\`${s.name}\``);
    facts.push(`shared the ${names.length === 1 ? 'name' : 'names'} ${andList(names)} with ${andList([...new Set(sharedNames.flatMap((s) => s.with))].sort())}`);
  }
  if (inCycle) facts.push('was in a dependency cycle');
  const lead = `${me} ${andList(facts)}`;
  const hub = live.length >= limits.hubEdges || peers.length >= limits.hubPeers;
  const provider = consumers.length >= limits.providerFor;

  if (sharedNames.length) return raise('full', lead, '. A full re-scan is recommended so those uses get re-attributed.', true, signals);
  if (inCycle) return raise('full', lead, '. A full re-scan is recommended so uses that matched more than one member get matched again.', true, signals);
  if (provider) return raise('full', `${lead}; ${andList(consumers)} used it`, '. A full re-scan is recommended so what they used from it is matched again; another member may provide it.', true, signals);
  if (hub) return raise('full', lead, '. A full re-scan is recommended so the map and its notes are rebuilt around the members left.', true, signals);
  if (live.length && ageDays !== null && ageDays > limits.staleDays) {
    return raise('full', `${lead}, and the map is ${ageDays} days old`, '. A full re-scan is recommended over re-writing notes from old edges.', true, signals);
  }
  if (live.length || mentioned) {
    const why = live.length ? lead : `${me} had no edges but the overview or coordination notes mention it`;
    return raise('partial', why, '. A partial re-scan is recommended: one agent rewrites the overview and coordination notes from the pruned map.', true, signals);
  }
  return raise('none', `${lead} and the overview does not mention it`, '. No re-scan is needed: the pruned map is already complete.', true, signals);
}

export function removeImpactFor(id, projectPath, { pendingRescan = null, now = Date.now(), git = memoGitProbe() } = {}) {
  const p = planMemberRemove(id, projectPath, git);
  const key = projectKey(p.removed);
  const remaining = p.next.map((path) => ({ key: projectKey(path), name: basename(path) }));
  return { removed: p.removed, key, ...memberRemoveImpact(p.entry.mapDoc, p.entry.overrides, key, { name: basename(p.removed), now, pendingRescan, remaining }) };
}

export async function addWorkspaceMembers(id, projectPaths) {
  const now = new Date().toISOString();
  const git = memoGitProbe();
  // Why: Asks git and the disk before the write lock: under it a slow answer stalls every other writer.
  planMembersAdd(id, projectPaths, git);
  const { entry, next } = tx(() => {
    const plan = planMembersAdd(id, projectPaths, git);
    const base = prepare('SELECT COALESCE(MAX(ordinal), -1) AS m FROM workspace_projects WHERE workspace_id = ?').get(id).m;
    const ins = prepare('INSERT INTO workspace_projects (workspace_id, project_key, ordinal) VALUES (?, ?, ?)');
    plan.added.forEach((p, i) => ins.run(id, p, base + 1 + i));
    prepare('UPDATE workspaces SET updated_at = ? WHERE id = ?').run(now, id);
    return plan;
  });
  return annotate({ ...entry, projectPaths: next, updatedAt: now });
}

export async function removeWorkspaceMember(id, projectPath, { git = memoGitProbe() } = {}) {
  const now = new Date().toISOString();
  const keyOf = new Map(entryOrThrow(id).projectPaths.map((p) => [p, projectKey(p)]));
  const p0 = planMemberRemove(id, projectPath, git);
  const removedKey = keyOf.get(p0.removed) ?? projectKey(p0.removed);
  const map0 = p0.entry.mapDoc && p0.entry.mapDoc.map;
  const graphFile = storedGraphFile(id, map0);
  const stamp0 = mapStamp(map0);
  const tmpGraph = graphFile ? atomicTmpName(graphFile) : null;
  const pruned = graphFile
    ? await pruneWorkspaceGraph(graphFile, { keep: p0.next.map((p) => keyOf.get(p) ?? projectKey(p)), outPath: tmpGraph })
    : undefined;
  let out;
  try {
    if (_testing.beforeRemoveTx) await _testing.beforeRemoveTx();
    out = tx(() => {
      const p = planMemberRemove(id, p0.removed, git);
      const key = keyOf.get(p.removed) ?? projectKey(p.removed);
      const map = p.entry.mapDoc && p.entry.mapDoc.map;
      const lockGraph = storedGraphFile(id, map);
      // Why: A scan or another removal may commit after the prune: its map must not get this graph.
      const same = key === removedKey && mapStamp(map) === stamp0 && lockGraph === graphFile
        && p.next.length === p0.next.length && p.next.every((x, i) => x === p0.next[i]);
      const graphAfter = !graphFile && !lockGraph ? undefined : same ? pruned : null;
      const { mapDoc, overrides } = mapWithoutMember(p.entry.mapDoc, p.entry.overrides, key, graphAfter);
      const kept = { ...p.entry, projectPaths: p.next, mapDoc, overrides };
      const description = p.entry.descriptionOrigin === 'generated' && mapDoc ? renderFor(kept, mapDoc, overrides) : p.entry.description;
      prepare('DELETE FROM workspace_projects WHERE workspace_id = ? AND project_key = ?').run(id, p.removed);
      prepare('UPDATE workspaces SET metrics_project = ?, policy_project = ?, map_json = ?, map_overrides_json = ?, description = ?, updated_at = ? WHERE id = ?')
        .run(p.metricsProject, p.policyProject, mapDoc ? JSON.stringify(mapDoc) : null, JSON.stringify(overrides), description, now, id);
      return { ...kept, description, metricsProject: p.metricsProject, policyProject: p.policyProject, updatedAt: now,
        _graphAfter: graphAfter, _graphPath: lockGraph || graphFile };
    });
  } catch (e) {
    if (tmpGraph) await rm(tmpGraph, { force: true }).catch(() => {});
    throw e;
  }
  const { _graphAfter, _graphPath, ...entry } = out;
  if (_graphAfter) {
    // Why: On Windows a rename can fail where a copy works; a graph left here would name the removed member.
    const moved = await rename(tmpGraph, _graphPath).then(() => true, () => copyRegularFile(tmpGraph, _graphPath).then(() => true, () => false));
    if (!moved) await rm(_graphPath, { force: true }).catch(() => {});
  } else if (_graphAfter === null) {
    await rm(_graphPath, { force: true }).catch(() => {});
  }
  if (tmpGraph) await rm(tmpGraph, { force: true }).catch(() => {});
  return annotate(entry);
}

export async function readWorkspaceMap(id) {
  if (!id || typeof id !== 'string') return null;
  const entry = readEntry(id);
  if (!entry) return null;
  return {
    map: entry.mapDoc ? entry.mapDoc.map : null,
    synthesis: entry.mapDoc ? entry.mapDoc.synthesis : null,
    overrides: entry.overrides,
    descriptionOrigin: entry.descriptionOrigin,
  };
}

export async function saveWorkspaceScanResult(id, { description = '', map = null, synthesis = null, scanModels = null, replaceScanModels = null } = {}) {
  getDb();
  const memberKeys = memberPaths(id).map((p) => projectKey(p));
  // Why: The model may quote a credential it read in a checkout: checkSynthesis redacts it before it is stored.
  const checked = synthesis === null ? null : checkSynthesis(synthesis, { memberKeys }).value;
  const mapDoc = isWorkspaceMap(map) ? { map, synthesis: checked } : null;
  const now = new Date().toISOString();
  const pick = scanModelsPick(scanModels);
  const entry = tx(() => {
    const cur = readEntry(id);
    if (!cur) throw err(`workspace not found: ${id}`, 'NOT_FOUND');
    // Why: From the row under the lock: an override saved while the scan ran must not be lost.
    const overrides = mapDoc ? rekeyOverrides(cur.overrides, mapDoc.map) : cur.overrides;
    const text = mapDoc ? renderFor(cur, mapDoc, overrides) : (typeof description === 'string' ? description : '');
    prepare('UPDATE workspaces SET description = ?, map_json = ?, description_origin = ?, updated_at = ? WHERE id = ?')
      .run(text, mapDoc ? JSON.stringify(mapDoc) : null, 'generated', now, id);
    if (overrides !== cur.overrides) prepare('UPDATE workspaces SET map_overrides_json = ? WHERE id = ?').run(JSON.stringify(overrides), id);
    let savedScanModels = cur.scanModels;
    // Why: A pick saved while the scan ran must stay, so compare with the one the scan passed over.
    if (pick && (!cur.scanModels || (replaceScanModels && JSON.stringify(cur.scanModels) === JSON.stringify(scanModelsPick(replaceScanModels))))) {
      prepare('UPDATE workspaces SET scan_models_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(pick), now, id);
      savedScanModels = pick;
    }
    return { ...cur, scanModels: savedScanModels, overrides, description: text, mapDoc, descriptionOrigin: 'generated', updatedAt: now };
  });
  return annotate(entry);
}

export async function setWorkspaceScanPick(id, pick) {
  getDb();
  const stored = scanModelsPick(pick);
  const now = new Date().toISOString();
  const entry = tx(() => {
    const cur = readEntry(id);
    if (!cur) throw err(`workspace not found: ${id}`, 'NOT_FOUND');
    prepare('UPDATE workspaces SET scan_models_json = ?, updated_at = ? WHERE id = ?')
      .run(stored ? JSON.stringify(stored) : null, now, id);
    return { ...cur, scanModels: stored, updatedAt: now };
  });
  return annotate(entry);
}

// Why: Another pick may be saved while the scan starts: it must not inherit this consent.
export async function recordScanConsent(id, { engine, pick } = {}) {
  getDb();
  const bare = (x) => JSON.stringify(scanModelsPick(x && { ...x, allowUnguardedEngine: undefined }));
  const now = new Date().toISOString();
  const out = tx(() => {
    const cur = readEntry(id);
    if (!cur) throw err(`workspace not found: ${id}`, 'NOT_FOUND');
    const recorded = typeof engine === 'string' && engine !== 'claude'
      && !!cur.scanModels && cur.scanModels.engine === engine && bare(cur.scanModels) === bare(pick);
    if (!recorded) return { recorded, entry: cur };
    const stored = scanModelsPick({ ...cur.scanModels, allowUnguardedEngine: true });
    prepare('UPDATE workspaces SET scan_models_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(stored), now, id);
    return { recorded, entry: { ...cur, scanModels: stored, updatedAt: now } };
  });
  return { recorded: out.recorded, workspace: annotate(out.entry) };
}

export async function regenerateWorkspaceDescription(id) {
  getDb();
  const now = new Date().toISOString();
  const entry = tx(() => {
    const cur = readEntry(id);
    if (!cur) throw err(`workspace not found: ${id}`, 'NOT_FOUND');
    if (!cur.mapDoc) throw err('this workspace has no map yet: scan it first', 'BAD_REQUEST');
    const description = renderFor(cur, cur.mapDoc, cur.overrides);
    prepare('UPDATE workspaces SET description = ?, description_origin = ?, updated_at = ? WHERE id = ?')
      .run(description, 'generated', now, id);
    return { ...cur, description, descriptionOrigin: 'generated', updatedAt: now };
  });
  return annotate(entry);
}

export const AUTO_EDGE_ID_RE = /^x_[0-9a-f]{12}$/;
export const MANUAL_EDGE_ID_RE = /^m_[0-9a-f]{12}$/;
export const MANUAL_DISPLAY_MAX = 200;

// Why: Pass a function to change a part: a document built before the lock undoes another quick change.
export async function updateWorkspaceOverrides(id, next) {
  getDb();
  const paths = memberPaths(id);
  // Why: Not inside tx(): projectKey may start git, and a slow git would hold the lock other processes need.
  let memberKeys = paths.map((p) => projectKey(p));
  const now = new Date().toISOString();
  const { entry, rerendered } = tx(() => {
    const cur = readEntry(id);
    if (!cur) throw err(`workspace not found: ${id}`, 'NOT_FOUND');
    const nowPaths = memberPaths(id);
    if (nowPaths.join('\n') !== paths.join('\n')) memberKeys = nowPaths.map((p) => projectKey(p));
    const produced = typeof next === 'function'
      ? next(cur.overrides, { map: cur.mapDoc ? cur.mapDoc.map : null, memberKeys })
      : next;
    if (produced === cur.overrides) return { entry: cur, rerendered: false };
    const checked = checkOverrides(produced);
    if (!checked.ok) throw err(`invalid overrides: ${checked.errors.slice(0, 3).join('; ')}`, 'BAD_REQUEST');
    const overrides = checked.value;
    const rerender = cur.descriptionOrigin === 'generated' && !!cur.mapDoc;
    const description = rerender ? renderFor(cur, cur.mapDoc, overrides) : cur.description;
    prepare('UPDATE workspaces SET map_overrides_json = ?, description = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(overrides), description, now, id);
    return { entry: { ...cur, overrides, description, updatedAt: now }, rerendered: rerender };
  });
  return { workspace: annotate(entry), overrides: entry.overrides, rerendered };
}

export async function setWorkspaceEdgeState(id, edgeId, state) {
  if (typeof edgeId === 'string' && MANUAL_EDGE_ID_RE.test(edgeId)) {
    throw err('a manual edge cannot be confirmed or rejected: delete it instead', 'BAD_REQUEST');
  }
  if (typeof edgeId !== 'string' || !AUTO_EDGE_ID_RE.test(edgeId)) throw err(`bad edge id: ${edgeId}`, 'BAD_REQUEST');
  if (state !== null && state !== 'confirmed' && state !== 'rejected') {
    throw err('state must be "confirmed", "rejected" or null', 'BAD_REQUEST');
  }
  let edge = null;
  const res = await updateWorkspaceOverrides(id, (current, { map }) => {
    const present = effectiveEdges(map, current).find((e) => e.id === edgeId) || null;
    const stored = Object.prototype.hasOwnProperty.call(current.edges, edgeId) ? current.edges[edgeId] : null;
    if (!present && !stored) throw err(`edge not found: ${edgeId}`, 'NOT_FOUND');
    const target = present
      || { id: edgeId, from: stored.from, to: stored.to, kind: stored.kind, display: stored.display };
    const out = setEdgeState(current, target, state, new Date().toISOString());
    edge = effectiveEdges(map, out).find((e) => e.id === edgeId) || null;
    return out;
  });
  return { ...res, edge };
}

function oneLine(v) {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
}

export async function addWorkspaceManualEdge(id, input = {}) {
  const from = typeof input.from === 'string' ? input.from : '';
  const to = typeof input.to === 'string' ? input.to : '';
  if (!from || !to) throw err('from and to are required', 'BAD_REQUEST');
  if (from === to) throw err('from and to must be two different member projects', 'BAD_REQUEST');
  if (!KINDS.includes(input.kind)) throw err(`kind must be one of: ${KINDS.join(', ')}`, 'BAD_REQUEST');
  if (typeof input.display !== 'string') throw err('display is required', 'BAD_REQUEST');
  if (input.detail != null && typeof input.detail !== 'string') throw err('detail must be a string', 'BAD_REQUEST');
  const kind = input.kind;
  // Why: One line only: a line break would add sections to the description that every agent reads.
  const display = oneLine(input.display);
  const detail = oneLine(input.detail);
  if (!display) throw err('display is required', 'BAD_REQUEST');
  if (display.length > MANUAL_DISPLAY_MAX) throw err(`display is at most ${MANUAL_DISPLAY_MAX} characters`, 'BAD_REQUEST');
  if (detail.length > LIMITS.DETAIL_MAX) throw err(`detail is at most ${LIMITS.DETAIL_MAX} characters`, 'BAD_REQUEST');
  let edge = null;
  let created = false;
  const res = await updateWorkspaceOverrides(id, (current, { map, memberKeys }) => {
    if (!map) throw err('this workspace has no map yet: scan it first', 'BAD_REQUEST');
    if (!memberKeys.includes(from) || !memberKeys.includes(to)) {
      throw err('from and to must be member project keys of this workspace', 'BAD_REQUEST');
    }
    const same = current.manual.find((m) => m.from === from && m.to === to && m.kind === kind && m.display === display);
    if (same) {
      edge = effectiveEdges(map, current).find((e) => e.id === same.id) || same;
      return current;
    }
    const out = addManualEdge(current, { from, to, kind, display, detail }, new Date().toISOString());
    if (!out.edge) throw err(out.error || 'invalid manual edge', 'BAD_REQUEST');
    edge = effectiveEdges(map, out.overrides).find((e) => e.id === out.edge.id) || out.edge;
    created = true;
    return out.overrides;
  });
  return { ...res, edge, created };
}

export async function removeWorkspaceManualEdge(id, edgeId) {
  if (typeof edgeId === 'string' && AUTO_EDGE_ID_RE.test(edgeId)) {
    throw err('only manual edges can be deleted: reject a scanned edge instead', 'BAD_REQUEST');
  }
  if (typeof edgeId !== 'string' || !MANUAL_EDGE_ID_RE.test(edgeId)) throw err(`bad edge id: ${edgeId}`, 'BAD_REQUEST');
  return updateWorkspaceOverrides(id, (current) => {
    if (!current.manual.some((m) => m.id === edgeId)) throw err(`edge not found: ${edgeId}`, 'NOT_FOUND');
    return removeManualEdge(current, edgeId);
  });
}

export async function updateWorkspaceDescription(id, text) {
  return updateWorkspace(id, { description: typeof text === 'string' ? text : '' });
}

export async function renameWorkspace(id, name) {
  return updateWorkspace(id, { name: typeof name === 'string' ? name : '' });
}

export async function deleteWorkspace(id) {
  if (!id || typeof id !== 'string' || !WORKSPACE_KEY_RE.test(id)) {
    throw err(`workspace not found: ${id}`, 'NOT_FOUND');
  }
  getDb();
  if (!prepare('SELECT 1 FROM workspaces WHERE id = ?').get(id)) {
    throw err(`workspace not found: ${id}`, 'NOT_FOUND');
  }

  const memberRows = prepare(
    'SELECT * FROM pipelines WHERE workspace_key = ? AND archived_at IS NULL',
  ).all(id);
  for (const memberRow of memberRows) {
    if (retainedWorkFor(memberRow)) {
      throw err(`workspace has retained uncommitted work (pipeline ${memberRow.id}); recover or discard it first`, 'RETAINED_WORKTREE');
    }
    if (checkoutRecordsFor(memberRow)) {
      throw err(`workspace has a checked-out run (pipeline ${memberRow.id}); discard its checkout first`, 'RETAINED_WORKTREE');
    }
    if (folderApplyRetainFor(memberRow)) {
      throw err(
        `workspace has a run whose Folder changes are not applied yet (pipeline ${memberRow.id}); apply or discard them, or archive that run, first`,
        'RETAINED_WORKTREE',
      );
    }
  }

  const warnings = [];
  try {
    // Why: Before the rm: a saved patch can be all that is left of discarded work.
    for (const r of memberRows) { const at = await keepSavedPatches(r, await runDirForRow(r)); if (at) warnings.push(`the saved patches of run ${r.id} are kept in ${at}`); }
    await rm(workspaceStorePath(id), { recursive: true, force: true });
  } catch (e) {
    warnings.push(`store cleanup failed: ${e && e.message ? e.message : 'error'}`);
  }
  try {
    tx(() => {
      prepare('DELETE FROM workspaces WHERE id = ?').run(id);
    });
  } catch (e) {
    warnings.push(`registry write failed: ${e && e.message ? e.message : 'error'}`);
  }

  return { ok: true, warnings };
}
