import { presetRefusals } from '../../../src/core/run-presets-check.mjs';
import { createPreset, deletePreset, duplicatePreset, listPresets, readPreset, updatePreset } from '../../../src/core/run-presets-store.mjs';
import { projectDirForKey } from '../../../src/core/run-resume.mjs';
import { badRequest } from '../http.mjs';

export function register(app, ctx) {


app.get('/api/presets', (req, res) => {
  res.json({ presets: listPresets({ owner: ctx.askViewer(req) }) });
});

app.post('/api/presets', async (req, res) => {
  try {
    const body = req.body || {};
    const scope = await ctx.presetScopeOf(body.scope);
    if (!scope) return badRequest(res, 'scope names a project or workspace worca does not know');
    const setup = await ctx.snapshotFor(body.setup && typeof body.setup === 'object' ? body.setup : {}, body.basis || {});
    res.status(201).json({ preset: createPreset({ name: body.name, scope, setup }, { owner: ctx.askViewer(req) }) });
  } catch (err) { ctx.sendPresetError(res, err); }
});

app.put('/api/presets/:id', async (req, res) => {
  try {
    const body = req.body || {};
    const patch = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.scope !== undefined) {
      patch.scope = await ctx.presetScopeOf(body.scope);
      if (!patch.scope) return badRequest(res, 'scope names a project or workspace worca does not know');
    }
    if (body.setup !== undefined) patch.setup = await ctx.snapshotFor(body.setup && typeof body.setup === 'object' ? body.setup : {}, body.basis || {});
    res.json({ preset: updatePreset(req.params.id, patch, { owner: ctx.askViewer(req) }) });
  } catch (err) { ctx.sendPresetError(res, err); }
});

app.post('/api/presets/:id/duplicate', (req, res) => {
  try { res.status(201).json({ preset: duplicatePreset(req.params.id, { name: req.body?.name, owner: ctx.askViewer(req) }) }); } catch (err) { ctx.sendPresetError(res, err); }
});

app.delete('/api/presets/:id', (req, res) => {
  if (!deletePreset(req.params.id, { owner: ctx.askViewer(req) })) return res.status(404).json({ error: 'preset not found' });
  res.json({ ok: true });
});

app.post('/api/presets/:id/check', async (req, res) => {
  try {
    const preset = readPreset(req.params.id, { owner: ctx.askViewer(req) });
    if (!preset) return res.status(404).json({ error: 'preset not found' });
    const target = preset.scope.kind === 'project' ? { projectDir: (await projectDirForKey(preset.scope.ref)) || '' }
      : preset.scope.kind === 'workspace' ? { workspaceId: preset.scope.ref }
      : { projectDir: req.body?.projectDir, workspaceId: req.body?.workspaceId };
    const checkCtx = await ctx.presetCheckCtx(preset.scope, target, preset.setup, { probeEngine: true });
    res.json({ broken: await presetRefusals(preset.setup, checkCtx) });
  } catch (err) { console.error('[presets] check', err); res.status(500).json({ error: 'could not check the preset' }); }
});
}
