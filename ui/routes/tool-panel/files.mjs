import { findPipelineRowById } from '../../../src/core/runs/run-rows.mjs';
import { readRunArtifactText } from '../../../src/core/runs/artifact-index.mjs';
import { readRunResultsById } from '../../../src/core/runs/run-state.mjs';
import { ASK_ID_RE, getThread as askGetThread } from '../../../src/core/ask/store.mjs';
import { gitAvailable } from '../../../src/core/git-available.mjs';
import { PROJECT_KEY_RE as TM_PROJECT_KEY_RE } from '../../../src/core/metrics/read.mjs';
import { previewPrefix } from '../../../src/core/preview-proxy.mjs';
import { listProjects } from '../../../src/core/projects.mjs';
import { DIFF_PATCH_FILE } from '../../../src/core/results.mjs';
import { terminalTargets } from '../../../src/core/terminal/context.mjs';
import { cleanRel, listFolder, openFolderFile, readFolderFile, workingTreeChanges } from '../../../src/core/tool-folder.mjs';
import { isTabScope, tabScope } from '../../../src/core/tool-tabs-mirror.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { ENDED_SET } from '../../../src/shared/run-status.mjs';
import { createFrameCheck } from '../../../src/core/frame-check.mjs';
import { badRequest, sendMapped } from '../http.mjs';

const TOOL_RUN_ENDED = ENDED_SET;

export function register(app, ctx) {

// Why: The check dials out directly: while the egress proxy is on it would go around the proxy and its policy.
const frameCheck = createFrameCheck({ proxied: () => (ctx.egressNow()?.status || 'off') !== 'off' });

const TOOL_FOLDER_STATUS = { BAD_PATH: 400, NOT_A_FOLDER: 400, NOT_A_FILE: 400, NOT_FOUND: 404, NO_FOLDER: 409, REFUSED: 403, TOO_LARGE: 413 };
function toolFolderError(res, e) {
  const status = TOOL_FOLDER_STATUS[e?.code];
  if (status) return sendMapped(res, e, status, { code: e.code });
  console.error(`[worca-ui] tools: ${e?.message || e}`);
  return res.status(500).json({ error: 'tools failed' });
}
const toolRefuse = (res, status, error, code) => { res.status(status).json({ error, code }); return null; };

function toolRunRow(req, res) {
  const id = typeof req.query.runId === 'string' ? req.query.runId : '';
  if (!id) return toolRefuse(res, 400, 'runId is required.', 'BAD_SCOPE');
  const archived = findPipelineRowById(id);
  if (archived && archived.archived_at) return toolRefuse(res, 404, 'This run is archived.', 'SCOPE_GONE');
  const scope = ctx.resolveRunScope(req, res); if (!scope) return null;
  const row = ctx.runRowForScope({ query: req.query, params: { id } }, res); if (!row) return null;
  return { row, key: scope.key };
}

async function toolFolderOf(req, res) {
  const q = req.query || {};
  if (q.scope === 'project') {
    const key = typeof q.projectKey === 'string' ? q.projectKey : '';
    if (!TM_PROJECT_KEY_RE.test(key)) return toolRefuse(res, 400, 'projectKey is required.', 'BAD_SCOPE');
    const p = (await listProjects()).find((x) => x.key === key);
    return p ? { scope: 'project', dir: p.path, label: p.name } : toolRefuse(res, 404, 'project not found', 'SCOPE_GONE');
  }
  if (q.scope === 'run') {
    const r = toolRunRow(req, res); if (!r) return null;
    const t = terminalTargets(r.row, { isLive: ctx.isLiveRun });
    const want = typeof q.member === 'string' && q.member ? q.member : null;
    const m = want ? t.members.find((x) => x.projectKey === want) : t.members[0];
    if (!m) return toolRefuse(res, 400, 'That project is not part of this run.', 'MEMBER_REQUIRED');
    if (!m.cwd) {
      return m.state === 'needs-checkout'
        ? toolRefuse(res, 409, 'Check out this run first to browse its files.', 'NOT_CHECKED_OUT')
        : toolRefuse(res, 409, m.reason || 'This run has no folder.', 'NO_FOLDER');
    }
    const members = t.members.map((x) => ({ projectKey: x.projectKey, projectName: x.projectName }));
    return { scope: 'run', dir: m.cwd, label: members.length > 1 ? `${r.row.title || r.row.id} · ${m.projectName}` : (r.row.title || r.row.id),
      members, member: m.projectKey };
  }
  if (q.scope === 'chat') {
    const id = ctx.askIdParam(res, q.threadId, 'thread'); if (!id) return null;
    if (typeof q.root === 'string' && q.root) {
      const r = await ctx.chatLinkRoots(id, req, { spec: q.root });
      if (r.gone) return toolRefuse(res, 404, 'This chat is gone or archived.', 'SCOPE_GONE');
      if (r.error) return toolRefuse(res, r.code === 'ROOT_REFUSED' ? 403 : 409, r.error, r.code);
      const want = typeof q.member === 'string' && q.member ? q.member : null;
      const root = want && r.roots.length > 1 ? r.roots.find((x) => x.member === want) : r.roots[0];
      if (!root) return toolRefuse(res, 400, 'That project is not part of this run.', 'MEMBER_REQUIRED');
      const label = `${r.label}${root.kind === 'branch' ? ' · branch' : ''}`;
      const members = r.roots.length > 1 ? { members: r.roots.map((x) => ({ projectKey: x.member, projectName: x.member })), member: root.member } : {};
      return root.kind === 'dir' ? { scope: 'chat', dir: root.dir, label, ...members } : { scope: 'chat', branch: root, label, ...members };
    }
    const f = await ctx.chatToolFolder(id, req, { member: typeof q.member === 'string' && q.member ? q.member : null });
    if (f.gone) return toolRefuse(res, 404, 'This chat is gone or archived.', 'SCOPE_GONE');
    if (f.error) return toolRefuse(res, 409, f.error, f.code);
    return { scope: 'chat', dir: f.dir, label: f.label };
  }
  return toolRefuse(res, 400, 'scope must be project, run or chat.', 'BAD_SCOPE');
}
const toolRoot = (f) => ({ scope: f.scope, label: f.label, ...(f.members && f.members.length > 1 ? { members: f.members, member: f.member } : {}) });

app.get('/api/tools/files', async (req, res) => {
  if (!ctx.terminalCallerOk(req, res)) return;
  try {
    const f = await toolFolderOf(req, res); if (!f) return;
    res.json({ root: toolRoot(f), ...(await (f.branch ? ctx.chatLinks.list(f.branch, req.query.path) : listFolder(f.dir, req.query.path))) });
  } catch (e) { toolFolderError(res, e); }
});

app.get('/api/tools/file', async (req, res) => {
  if (!ctx.terminalCallerOk(req, res)) return;
  try {
    const f = await toolFolderOf(req, res); if (!f) return;
    res.json({ root: toolRoot(f), ...(await (f.branch ? ctx.chatLinks.read(f.branch, req.query.path) : readFolderFile(f.dir, req.query.path))) });
  } catch (e) { toolFolderError(res, e); }
});

app.get('/api/tools/raw/:scope/*splat', async (req, res) => {
  if (!ctx.terminalCallerOk(req, res)) return;
  try {
    const query = Object.fromEntries(new URLSearchParams(String(req.params.scope || '')));
    // Why: A plain object here loses the request's headers: the caller then counts as local,
    // and one signed-in person could read the files of another's chat.
    const scoped = Object.create(req, { query: { value: query, enumerable: true } });
    const f = await toolFolderOf(scoped, res); if (!f) return;
    const rel = cleanRel(req.params.splat.join('/'));
    if (!rel) return toolRefuse(res, 400, 'Pick a file.', 'NOT_A_FILE');
    if (f.branch) {
      // Why: Open it only here: an unused handle that garbage collection closes ends the process.
      let blob = null;
      res.on('close', () => blob?.cleanup());
      return await ctx.sendRawFile(res, { rel, open: async () => (blob = await ctx.chatLinks.openRaw(f.branch, rel)).fh, notFound: 'file not found', ...ctx.rawOpts(req) });
    }
    await ctx.sendRawFile(res, { rel, open: () => openFolderFile(f.dir, rel), notFound: 'file not found', ...ctx.rawOpts(req) });
  } catch (e) { toolFolderError(res, e); }
});
app.get('/api/tools/changes', async (req, res) => {
  if (!ctx.terminalCallerOk(req, res)) return;
  try {
    if (req.query.scope === 'run') {
      const r = toolRunRow(req, res); if (!r) return;
      const entry = TOOL_RUN_ENDED.has(String(r.row.status || '')) ? null : ctx.liveRunEntry(r.row.id);
      if (entry && entry.orch && typeof entry.orch.liveDiff === 'function') {
        const out = await ctx.liveDiffOf(entry);
        return res.json({ source: 'run-live', results: out?.results || null, patch: out?.patch || '', untrackedCapped: !!out?.untrackedCapped });
      }
      const [results, patch] = await Promise.all([readRunResultsById(r.row.id), readRunArtifactText(r.key, r.row.id, DIFF_PATCH_FILE)]);
      return res.json({ source: 'run-final', results: results || null, patch: patch || '', untrackedCapped: false });
    }
    if (!gitAvailable()) return ctx.gitMissing(res);
    const f = await toolFolderOf(req, res); if (!f) return;
    if (f.branch) return toolRefuse(res, 409, 'A branch has no uncommitted changes.', 'NO_FOLDER');
    if (!fs.existsSync(path.join(f.dir, '.git'))) {
      return res.status(409).json({ error: 'This folder is not a git repository: there is no last commit to compare with.', code: 'NOT_A_REPO' });
    }
    res.json({ source: 'working-tree', root: toolRoot(f), ...(await workingTreeChanges(f.dir)) });
  } catch (e) { toolFolderError(res, e); }
});
app.post('/api/tools/frame-check', async (req, res) => {
  if (!ctx.terminalCallerOk(req, res)) return;
  const url = typeof req.body?.url === 'string' ? req.body.url : '';
  if (!url || url.length > 2048) return res.status(400).json({ error: 'url is required', code: 'BAD_INPUT' });
  try {
    let policy = null;
    if (ctx.REMOTE_MODE) {
      const id = typeof req.body.threadId === 'string' ? req.body.threadId : '';
      const t = id ? askGetThread(id) : null;
      policy = t && !t.archivedAt && ctx.askThreadVisible(t, req) ? ctx.askWebAccessFor(id, t.context) : { enabled: false };
    }
    const host = String(req.headers.host || '');
    // Why: Behind a proxy that rewrites Host, only the Origin header names the address the page is on.
    const origin = typeof req.headers.origin === 'string' && req.headers.origin ? [req.headers.origin] : [];
    res.json(await frameCheck.check(url, { pageOrigins: [...new Set([`http://${host}`, `https://${host}`, ...origin])], policy }));
  } catch (e) {
    console.error(`[worca-ui] frame check: ${e?.message || e}`);
    res.json({ framable: null, reason: 'error' });
  }
});
app.post('/api/preview/sessions', async (req, res) => {
  if (!ctx.requireActions(req, res)) return;
  const port = req.body?.port;
  const why = ctx.previewRefusal(typeof port === 'number' ? port : NaN);
  if (why) { const [status, text] = ctx.PREVIEW_REFUSED[why]; return res.status(status).json({ error: text(port), code: why }); }
  if (await ctx.previewProxy.worcaAt(port)) {
    return res.status(409).json({ error: 'This port runs a Worca. Open it in a browser tab of its own.', code: 'WORCA_INSTANCE' });
  }
  const token = ctx.previewTokens.issue(port);
  res.status(201).json({ port, token, base: previewPrefix(port, token) });
});

function toolTabsScopeOf(req, res) {
  const q = req.query || {};
  if (q.scope === 'chat') {
    const id = typeof q.threadId === 'string' && ASK_ID_RE.test(q.threadId) ? q.threadId : null;
    const t = id ? askGetThread(id) : null;
    if (!t || t.archivedAt || !ctx.askThreadVisible(t, req)) { res.status(404).json({ error: 'chat not found', code: 'SCOPE_GONE' }); return null; }
    return { owner: ctx.tabOwnerOf(t), scope: tabScope('chat', id) };
  }
  if (q.scope === 'project' && typeof q.projectKey === 'string' && isTabScope(tabScope('project', q.projectKey))) {
    return { owner: ctx.askViewer(req) || '', scope: tabScope('project', q.projectKey) };
  }
  badRequest(res, 'scope must be chat (threadId) or project (projectKey)');
  return null;
}
app.get('/api/tools/tabs', (req, res) => {
  if (!ctx.terminalCallerOk(req, res)) return;
  const s = toolTabsScopeOf(req, res);
  if (!s) return;
  res.json({ tabs: ctx.toolTabs.list(s.owner, s.scope) });
});
app.put('/api/tools/tabs', (req, res) => {
  if (!ctx.terminalCallerOk(req, res)) return;
  const s = toolTabsScopeOf(req, res);
  if (!s) return;
  const b = req.body || {};
  if (!Array.isArray(b.tabs) || b.tabs.length > 256 || (b.seen != null && !Array.isArray(b.seen))) return badRequest(res, 'tabs must be a list');
  res.json({ tabs: ctx.toolTabs.replace(s.owner, s.scope, b.tabs, { seen: b.seen || [] }) });
});
app.post('/api/tools/browser/pick', async (req, res) => {
  if (!ctx.terminalCallerOk(req, res) || !ctx.requireActions(req, res)) return;
  const b = req.body || {};
  try { res.json(await ctx.tabTools.pick({ url: b.url, selector: b.selector, viewport: b.viewport })); } catch (e) { ctx.tabFailure(res, e); }
});
}
