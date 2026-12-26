import { appendAuditById } from '../../../src/core/runs/run-record.mjs';
import { countPipelines } from '../../../src/core/runs/run-history.mjs';
import { findPipelineRowById } from '../../../src/core/runs/run-rows.mjs';
import { actorOf, byActor, startedByOf } from '../../../src/core/identity.mjs';
import { unreadCount } from '../../../src/core/notifications.mjs';
import { countProjects } from '../../../src/core/projects.mjs';
import { changeLabels, deleteLabel, editRunLabels, labelVocabulary, readLabelsFor, renameLabel } from '../../../src/core/run-labels-store.mjs';
import { editRunTags, changeRunTag, tagVocabulary } from '../../../src/core/run-tags-store.mjs';
import { scheduleCounts } from '../../../src/core/scheduler.mjs';
import { projectKey } from '../../../src/core/store.mjs';
import { allTagDimensions, dimensionsForTarget, prefillSources, teamTagPolicy } from '../../../src/core/tag-dimensions.mjs';
import { countWorkspaces } from '../../../src/core/workspaces.mjs';
import { autoFillTags } from '../../../src/shared/cost-tag-suggest.mjs';
import { BULK_MAX } from '../../../src/shared/run-bulk.mjs';
import { describeTagChange } from '../../../src/shared/run-tags.mjs';
import { prefillTags } from '../../../src/shared/tag-dimensions.mjs';
import { requireFlag } from '../../../src/core/flags.mjs';
import { badRequest } from '../http.mjs';

const labelsOn = requireFlag('runLabels');

export function register(app, ctx) {

app.get('/api/counts', (req, res) => {
  res.json({
    pipelines: countPipelines(),
    archivedPipelines: countPipelines({ archived: true }),
    projects: countProjects(),
    workspaces: countWorkspaces(),
    schedules: { ...scheduleCounts(), unread: unreadCount('schedule', { reader: ctx.notifReader(req) }) },
  });
});

app.put('/api/runs/:id/tags', (req, res) => {
  const row = findPipelineRowById(req.params.id);
  if (!row) return res.status(404).json({ error: 'pipeline not found' });
  const body = req.body || {};
  const given = ['tags', 'set', 'remove'].filter((k) => body[k] !== undefined);
  if (given.length !== 1) return badRequest(res, 'tags must be a list of strings');
  if (given[0] === 'tags' && !Array.isArray(body.tags)) return badRequest(res, 'tags must be a list of strings');
  if (given[0] === 'set' && typeof body.set !== 'string') return badRequest(res, 'set must be key:value');
  if (given[0] === 'remove' && typeof body.remove !== 'string') return badRequest(res, 'remove must be a key');
  const actor = actorOf(req);
  let out;
  try { out = given[0] === 'tags' ? editRunTags(row.id, body.tags, { actor }) : changeRunTag(row.id, body, { actor }); }
  catch (e) { if (e?.code === 'BAD_TAGS') return badRequest(res, e.message); throw e; }
  if (out.changed) {
    appendAuditById(row.id, `Tags changed${byActor(actor)}: ${describeTagChange(out.before, out.tags)}.`, { actor });
    for (const r of ctx.runs.values()) if (r.pipelineId === row.id) r.tags = out.tags;
    ctx.emitChanged('pipelines-changed', 'tags');
  }
  res.json({ tags: out.tags, changed: out.changed });
});

app.get('/api/labels', labelsOn, (req, res) => res.json({ labels: labelVocabulary() }));

function syncLiveLabels(rows) {
  for (const { id, labels } of rows) for (const r of ctx.runs.values()) if (r.pipelineId === id) r.labels = labels;
}

app.put('/api/runs/:id/labels', labelsOn, (req, res) => {
  const row = findPipelineRowById(req.params.id);
  if (!row) return res.status(404).json({ error: 'pipeline not found' });
  if (!Array.isArray(req.body?.labels)) return badRequest(res, 'labels must be a list of strings');
  let out;
  try { out = editRunLabels(row.id, req.body.labels); }
  catch (e) { if (e?.code === 'BAD_LABELS') return badRequest(res, e.message); throw e; }
  if (out.changed) { syncLiveLabels([{ id: row.id, labels: out.labels }]); ctx.emitChanged('pipelines-changed', 'labels'); }
  res.json({ labels: out.labels, changed: out.changed });
});

app.post('/api/runs/bulk/labels', labelsOn, (req, res) => {
  const { pipelineIds, add = [], remove = [] } = req.body || {};
  if (!Array.isArray(pipelineIds) || !pipelineIds.length) return badRequest(res, 'pipelineIds must be a non-empty list');
  if (pipelineIds.length > BULK_MAX) return badRequest(res, `at most ${BULK_MAX} runs at once`);
  if (!Array.isArray(add) || !Array.isArray(remove) || !(add.length || remove.length)) return badRequest(res, 'add or remove a label');
  const found = [];
  const missing = [];
  for (const id of new Set(pipelineIds.map(String))) {
    const row = findPipelineRowById(id);
    if (row) found.push(row.id); else missing.push(id);
  }
  let out;
  try { out = found.length ? changeLabels(found, { add, remove }) : []; }
  catch (e) { if (e?.code === 'BAD_LABELS') return badRequest(res, e.message); throw e; }
  const changed = out.filter((r) => r.changed);
  if (changed.length) { syncLiveLabels(changed); ctx.emitChanged('pipelines-changed', 'labels'); }
  res.json({ runs: out, missing });
});

function labelsChangedEverywhere(ids) {
  if (!ids.length) return;
  const now = readLabelsFor(ids);
  syncLiveLabels(ids.map((id) => ({ id, labels: now.get(id) || [] })));
  ctx.emitChanged('pipelines-changed', 'labels');
}

app.post('/api/labels/rename', labelsOn, (req, res) => {
  let out;
  try { out = renameLabel(req.body?.from, req.body?.to); }
  catch (e) { if (e?.code === 'BAD_LABELS') return badRequest(res, e.message); throw e; }
  if (!out.ids.length && out.from !== out.label) return res.status(404).json({ error: 'label not found' });
  labelsChangedEverywhere(out.ids);
  res.json({ label: out.label, runs: out.ids.length, merged: out.merged });
});

app.delete('/api/labels/:label', labelsOn, (req, res) => {
  let out;
  try { out = deleteLabel(req.params.label); } catch (e) { if (e?.code === 'BAD_LABELS') return badRequest(res, e.message); throw e; }
  if (!out.ids.length) return res.status(404).json({ error: 'label not found' });
  labelsChangedEverywhere(out.ids);
  res.json({ label: out.label, runs: out.ids.length });
});

app.get('/api/tags', (req, res) => {
  const rawDir = typeof req.query.projectDir === 'string' && req.query.projectDir ? req.query.projectDir : null;
  if (rawDir && rawDir.includes('\0')) return badRequest(res, 'invalid projectDir');
  let key = null;
  if (rawDir) { try { key = projectKey(ctx.resolveProjectDir(rawDir)); } catch { key = null; } }
  res.json(tagVocabulary(key ? { projectKey: key } : {}));
});
app.get('/api/tag-dimensions', async (req, res) => {
  const rawDir = typeof req.query.projectDir === 'string' && req.query.projectDir ? req.query.projectDir : null;
  const workspaceId = typeof req.query.workspaceId === 'string' && req.query.workspaceId ? req.query.workspaceId : null;
  if (rawDir && rawDir.includes('\0')) return badRequest(res, 'invalid projectDir');
  const projectDir = rawDir ? ctx.resolveProjectDir(rawDir) : null;
  if (rawDir && !projectDir) return badRequest(res, 'invalid projectDir');
  if (projectDir || workspaceId) {
    const info = await dimensionsForTarget({ projectDir, workspaceId });
    const src = prefillSources({ projectDir, person: startedByOf(req) });
    const prefill = prefillTags(info.dims, [], src);
    const autofill = projectDir ? autoFillTags({ dims: info.dims, lastUsed: src.lastUsed, projectDefaults: src.projectDefaults }) : undefined;
    return res.json({ ...info, enforce: info.enforce === true, prefill, ...(autofill ? { autofill } : {}) });
  }
  res.json({ ...(await allTagDimensions()), team: await teamTagPolicy() });
});
}
