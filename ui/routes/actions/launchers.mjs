import { builtinLaunch, detectBuiltins, findOnPath } from '../../../src/core/actions/builtins.mjs';
import { buildLauncherCommand, installedLaunchers, launchAndWatch, launcherExamples, lineForPickedApp } from '../../../src/core/actions/launcher.mjs';
import { findPipelineRowById } from '../../../src/core/runs/run-rows.mjs';
import { bareWorkspaceKey } from '../../../src/core/runs/run-state.mjs';
import { nativeDialogAvailable, pickAppNative } from '../../../src/core/folder-dialog.mjs';
import { spawn } from 'node:child_process';
import os from 'node:os';
import process from 'node:process';
import { badRequest } from '../http.mjs';

export function register(app, ctx) {
let launchersFound = null;
app.get('/api/actions/launchers', (req, res) => {
  launchersFound ??= installedLaunchers({ findOnPath: (n) => findOnPath(n) });
  res.json({ platform: process.platform, ...launchersFound, examples: launcherExamples(), detected: ctx.autoDetectedBuiltins(),
    browse: !ctx.REMOTE_MODE && nativeDialogAvailable() });
});

app.post('/api/actions/launchers/browse', async (req, res) => {
  if (!ctx.requireActions(req, res)) return;
  const kind = req.body?.kind;
  if (kind !== 'editor' && kind !== 'terminal') return badRequest(res, 'kind must be editor or terminal');
  const r = await pickAppNative({ kind });
  if (r.status !== 'picked') return res.json(r);
  try { res.json({ status: 'picked', path: r.path, ...lineForPickedApp(r.path, { kind }) }); }
  catch (e) { res.json({ status: 'canceled', error: e.message }); }
});

// Why: This runs a command line from the request: without requireActions
// anyone signed in to a hosted worca runs programs on it.
app.post('/api/actions/launchers/try', async (req, res) => {
  if (!ctx.requireActions(req, res)) return;
  const kind = req.body?.kind;
  if (kind !== 'editor' && kind !== 'terminal') return badRequest(res, 'kind must be editor or terminal');
  const line = typeof req.body?.line === 'string' ? req.body.line.trim() : '';
  if (line.length > 2000) return badRequest(res, 'the command is too long');
  const folder = os.homedir();
  let l;
  try {
    l = line ? buildLauncherCommand(line, { folder }) : builtinLaunch(kind, folder, detectBuiltins({ overrides: {} }));
  } catch (e) { return res.status(409).json({ error: e.message, code: e.code || 'NOT_AVAILABLE' }); }
  const r = await launchAndWatch(l, { spawn });
  if (!r.ok) return res.status(409).json({ error: r.error, code: 'LAUNCH_FAILED' });
  res.json({ ok: true, folder });
});

app.get('/api/actions/running', (req, res) => {
  const rowOf = new Map();
  res.json(ctx.actions.running().map((s) => {
    if (!rowOf.has(s.runId)) rowOf.set(s.runId, findPipelineRowById(s.runId) || null);
    const row = rowOf.get(s.runId);
    const ws = row ? bareWorkspaceKey(row) : null;
    return { ...s, workspaceId: ws, histKey: row ? (ws ? `workspaces/${ws}` : row.project_key) : null, runTitle: row?.title || null };
  }));
});

app.post('/api/actions/instances/:instanceId/stop', async (req, res) => {
  if (!ctx.noRawCommand(req, res)) return;
  const id = String(req.params.instanceId || '');
  if (!ctx.actions.get(id)) return res.status(404).json({ error: 'no such running action', code: 'NOT_FOUND' });
  await ctx.actions.stop(id);
  res.json({ ok: true });
});
}
