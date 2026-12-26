import { rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { worcaHome } from '../home.mjs';
import { hasSqliteTable, mainDbFile, tableCols, usableBackup } from '../sqlite.mjs';

export const OLD_SHAPER_IDS = Object.freeze(['wf_shape', 'wf_shape_ux', 'wf_shape_req', 'wf_shape_ux_req',
  'wf_shape_slice_req', 'wf_shape_ux_slice_req', 'wf_shape_verify']);
const OLD_SHAPER_AGENTS = Object.freeze(['featureVerifier', 'requirementsDrafter', 'requirementsReviewer', 'requirementsRefiner']);

export function oldShaperWork(db) {
  const colsOf = (table) => {
    try { return hasSqliteTable(db, table) ? new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name)) : null; }
    catch { return null; }
  };
  const has = (table, ...cols) => { const c = colsOf(table); return !!c && cols.every((n) => c.has(n)); };
  // Why: A throw in one of these reads would stop the schema upgrade, so Worca would not start.
  const read = (ok, fn) => { if (!ok) return []; try { return fn(); } catch { return []; } };
  const OLD = `(${OLD_SHAPER_IDS.map((id) => `'${id}'`).join(', ')})`;
  const named = (x) => `(json_valid(${x}) AND (json_extract(${x}, '$.shape') IS NOT NULL OR json_extract(${x}, '$.workflowId') IN ${OLD}))`;
  const shipCols = has('shape_features', 'ship_mode');
  const features = read(has('shape_features', 'id', 'title', 'status'), () => db.prepare(`SELECT id, title, status FROM shape_features
    WHERE status IN ('active', 'replanning')${shipCols ? ' AND ship_mode IS NULL' : ''} ORDER BY id`).all()
    .map((r) => ({ id: r.id, title: r.title, status: r.status })));
  const runs = read(has('pipelines', 'id', 'status', 'shape_stats'), () => db.prepare(`SELECT id, status FROM pipelines
    WHERE shape_stats IS NOT NULL AND status NOT IN ('done', 'stopped', 'error') ORDER BY id`).all()
    .map((r) => ({ id: r.id, status: r.status })));
  const tickets = read(has('scheduled_runs', 'id', 'status', 'request'), () => db.prepare(`SELECT id, status FROM scheduled_runs
    WHERE status IN ('scheduled', 'firing', 'missed') AND ${named('request')} ORDER BY id`).all()
    .map((r) => ({ id: r.id, status: r.status })));
  const schedules = read(has('schedules', 'id', 'title', 'status', 'request'), () => db.prepare(`SELECT id, title FROM schedules
    WHERE status NOT IN ('ended', 'paused') AND ${named('request')} ORDER BY id`).all()
    .map((r) => ({ id: r.id, title: r.title })));
  const presets = read(has('run_presets', 'id', 'name', 'setup'), () => db.prepare(`SELECT id, name, json_extract(setup, '$.workflowId') AS wf
    FROM run_presets WHERE json_valid(setup) AND json_extract(setup, '$.workflowId') IN ${OLD} ORDER BY id`).all()
    .map((r) => ({ id: r.id, name: r.name, workflowId: r.wf })));
  const projects = read(has('project_config', 'project_key', 'active_workflow_id'), () => db.prepare(`SELECT project_key, active_workflow_id
    FROM project_config WHERE active_workflow_id IN ${OLD} ORDER BY project_key`).all()
    .map((r) => ({ key: r.project_key, workflowId: r.active_workflow_id })));
  const releases = read(shipCols && has('shape_features', 'release_version', 'release_at', 'ship_pr_url'), () => {
    const runCols = colsOf('pipelines');
    const byPr = runCols && runCols.has('pr_url') && runCols.has('release_version')
      ? db.prepare('SELECT id, release_version FROM pipelines WHERE pr_url = ? ORDER BY id LIMIT 1') : null;
    const viaTicket = has('shape_feature_slices', 'ticket_id') && has('scheduled_runs', 'id', 'pipeline_id');
    const sliceRun = viaTicket ? 'COALESCE(s.pipeline_id, (SELECT r.pipeline_id FROM scheduled_runs r WHERE r.id = s.ticket_id))' : 's.pipeline_id';
    const bySlice = byPr && has('shape_feature_slices', 'feature_id', 'idx', 'pipeline_id')
      ? db.prepare(`SELECT p.id, p.release_version FROM shape_feature_slices s JOIN pipelines p ON p.id = ${sliceRun}
          WHERE s.feature_id = ? AND p.pr_url IS NOT NULL ORDER BY s.idx DESC LIMIT 1`) : null;
    return db.prepare(`SELECT id, release_version, ship_pr_url FROM shape_features
      WHERE release_version IS NOT NULL AND ship_mode IS NOT NULL AND release_at IS NULL ORDER BY id`).all().map((f) => {
      let run = null;
      try { run = (f.ship_pr_url && byPr ? byPr.get(f.ship_pr_url) : null) || (bySlice ? bySlice.get(f.id) : null) || null; } catch { run = null; }
      return { featureId: f.id, version: f.release_version, runId: run && run.release_version == null ? run.id : null };
    });
  });
  const workflows = read(has('workflows', 'id', 'name', 'graph', 'archived_at'), () => db.prepare(`SELECT id, name, graph FROM workflows
    WHERE archived_at IS NULL AND graph IS NOT NULL ORDER BY id`).all().flatMap((r) => {
    let nodes = [];
    try { const g = JSON.parse(r.graph); nodes = Array.isArray(g?.nodes) ? g.nodes : []; } catch { nodes = []; }
    const agents = [...new Set(nodes.map((n) => n && n.key).filter((k) => OLD_SHAPER_AGENTS.includes(k)))];
    return agents.length ? [{ id: r.id, name: r.name, agents }] : [];
  }));
  return { features, runs, tickets, schedules, presets, projects, releases, workflows,
    total: features.length + runs.length + tickets.length + schedules.length };
}

const OLD_SHAPER_GONE = 'started by the old Shaper, which this version of Worca no longer has';
const OLD_SHAPER_STOPPED = `Stopped: this run was ${OLD_SHAPER_GONE}. Its branch and its work stay.`;
const OLD_SHAPER_CLOSED_KEY = 'old-shaper-closed';

export const oldShaperActs = (w) => w.total + w.presets.length + w.projects.length + w.releases.filter((r) => r.runId).length > 0;

// Why: The id comes from a stored record: an uncut "../" in it would delete a folder outside scheduled/.
const featureStageDir = (id) => join(worcaHome(), 'scheduled', `feature-files-${id}`.replace(/[^A-Za-z0-9_-]/g, ''));

export function oldShaperClosedText(rec) {
  const count = (k, one, many) => `${k} ${k === 1 ? one : many}`;
  const parts = (list) => list.filter(([k]) => k > 0).map(([k, one, many]) => count(k, one, many));
  const out = [];
  const pieces = rec.features.length + rec.runs.length + rec.tickets.length + rec.schedules.length;
  if (pieces) {
    out.push(`Worca closed ${count(pieces, 'piece', 'pieces')} of old Shaper work: ${parts([
      [rec.features.length, 'feature', 'features'], [rec.runs.length, 'run stopped', 'runs stopped'],
      [rec.tickets.length, 'queued run canceled', 'queued runs canceled'], [rec.schedules.length, 'schedule paused', 'schedules paused'],
    ]).join(', ')}.`, 'Finished runs, their branches and pull requests are untouched.');
  }
  const naming = parts([[rec.presets.length, 'preset', 'presets'], [rec.projects.length, 'project default', 'project defaults']]);
  if (naming.length) out.push(`${naming.join(' and ')} now ${rec.presets.length + rec.projects.length === 1 ? 'uses' : 'use'} the default workflow.`);
  const moved = rec.releases.filter((r) => r.runId).length;
  if (moved) out.push(moved === 1 ? '1 draft release moved to the run its pull request belongs to.'
    : `${moved} draft releases moved to the run their pull request belongs to.`);
  if (rec.workflows.length) {
    out.push(`${count(rec.workflows.length, 'saved workflow uses', 'saved workflows use')} a step that is gone: ${rec.workflows.map((w) => w.name).join(', ')}.`);
  }
  if (rec.backup) out.push(`A copy of the database from before is at ${rec.backup}.`);
  return out.join(' ');
}

const keepShape = (col) => `CASE WHEN json_valid(${col}) AND json_extract(${col}, '$.shape') IS NOT NULL AND json_extract(${col}, '$.workflowId') IS NULL
    THEN json_set(${col}, '$.workflowId', 'wf_shape') ELSE ${col} END`;

function nameOldShapedSchedules(db) {
  const cols = tableCols(db, 'schedules');
  if (!cols.has('request') || !cols.has('status')) return;
  db.prepare(`UPDATE schedules SET request = ${keepShape('request')} WHERE status <> 'ended' AND json_valid(request)
    AND json_extract(request, '$.shape') IS NOT NULL AND json_extract(request, '$.workflowId') IS NULL`).run();
}

export function closeOldShaperWork(db) {
  const w = oldShaperWork(db);
  nameOldShapedSchedules(db);
  if (!oldShaperActs(w)) return null;
  const at = new Date().toISOString();
  const file = mainDbFile(db);
  const bak = file ? `${file}.pre-v116.bak` : '';
  const backup = bak && db.prepare('PRAGMA user_version').get().user_version < 116 && usableBackup(bak, 116) ? bak : null;
  const stageOf = (id) => { const dir = featureStageDir(id); return statSync(dir, { throwIfNoEntry: false })?.isDirectory() ? dir : null; };
  const ticketCols = tableCols(db, 'scheduled_runs');
  const cancelTicket = db.prepare(`UPDATE scheduled_runs SET status = 'canceled'${ticketCols.has('fail_reason') ? ', fail_reason = ?' : ''},
    request = ${keepShape('request')} WHERE id = ?`);
  for (const t of w.tickets) ticketCols.has('fail_reason') ? cancelTicket.run(OLD_SHAPER_GONE, t.id) : cancelTicket.run(t.id);
  const runCols = tableCols(db, 'pipelines');
  const stopRun = db.prepare(`UPDATE pipelines SET status = 'stopped'${runCols.has('resume_point') ? ', resume_point = NULL' : ''}`
    + `${runCols.has('updated_at') ? ', updated_at = ?' : ''} WHERE id = ?`);
  const event = hasSqliteTable(db, 'pipeline_events') ? db.prepare('INSERT INTO pipeline_events (pipeline_id, ts, text) VALUES (?, ?, ?)') : null;
  for (const r of w.runs) {
    runCols.has('updated_at') ? stopRun.run(at, r.id) : stopRun.run(r.id);
    if (event) event.run(r.id, at, OLD_SHAPER_STOPPED);
  }
  const cancelFeature = w.features.length ? db.prepare("UPDATE shape_features SET status = 'canceled' WHERE id = ?") : null;
  const features = w.features.map((f) => { cancelFeature.run(f.id); return { id: f.id, was: f.status, files: stageOf(f.id) }; });
  const schedCols = tableCols(db, 'schedules');
  const statusOf = db.prepare('SELECT status FROM schedules WHERE id = ?');
  const pause = db.prepare(`UPDATE schedules SET status = 'paused'${schedCols.has('pause_reason') ? ", pause_reason = 'user'" : ''},
    request = ${keepShape('request')} WHERE id = ?`);
  const schedules = w.schedules.map((s) => { const was = statusOf.get(s.id)?.status ?? null; pause.run(s.id); return { id: s.id, was }; });
  const unsetPreset = db.prepare("UPDATE run_presets SET setup = json_remove(setup, '$.workflowId') WHERE id = ?");
  for (const p of w.presets) unsetPreset.run(p.id);
  const unsetProject = db.prepare('UPDATE project_config SET active_workflow_id = NULL WHERE project_key = ?');
  for (const p of w.projects) unsetProject.run(p.key);
  const moving = w.releases.filter((r) => r.runId);
  if (moving.length) {
    const targetOf = tableCols(db, 'shape_features').has('release_target')
      ? db.prepare('SELECT release_target FROM shape_features WHERE id = ?') : null;
    const claim = db.prepare(`UPDATE pipelines SET release_version = ?${runCols.has('release_target') ? ', release_target = ?' : ''}
      WHERE id = ? AND release_version IS NULL`);
    const released = db.prepare('UPDATE shape_features SET release_at = ? WHERE id = ?');
    for (const r of moving) {
      const target = targetOf ? (targetOf.get(r.featureId)?.release_target ?? null) : null;
      runCols.has('release_target') ? claim.run(r.version, target, r.runId) : claim.run(r.version, r.runId);
      released.run(at, r.featureId);
    }
  }
  const rec = { at, backup, features, runs: w.runs.map((r) => ({ id: r.id, was: r.status })),
    tickets: w.tickets.map((t) => ({ id: t.id, was: t.status })), schedules,
    presets: w.presets.map((p) => ({ id: p.id, workflowId: p.workflowId })), projects: w.projects,
    releases: w.releases, workflows: w.workflows };
  if (hasSqliteTable(db, 'store_meta')) {
    db.prepare('INSERT OR IGNORE INTO store_meta (key, kind, data) VALUES (?, ?, ?)').run(OLD_SHAPER_CLOSED_KEY, 'migration', JSON.stringify(rec));
  }
  if (hasSqliteTable(db, 'notifications')) {
    db.prepare(`INSERT INTO notifications (scope, kind, severity, title, message, created_at)
      VALUES ('schedule', 'ended', 'problem', 'Old Shaper work closed', ?, ?)`).run(oldShaperClosedText(rec), at);
  }
  return rec;
}

export function removeClosedFeatureFiles(db) {
  if (!hasSqliteTable(db, 'store_meta')) return 0;
  let rec = null;
  try { rec = JSON.parse(db.prepare('SELECT data FROM store_meta WHERE key = ?').get(OLD_SHAPER_CLOSED_KEY)?.data || 'null'); }
  catch { return 0; }
  let removed = 0;
  for (const f of Array.isArray(rec?.features) ? rec.features : []) {
    if (!f || typeof f.id !== 'string' || typeof f.files !== 'string') continue;
    const dir = featureStageDir(f.id);
    if (dir !== f.files || !statSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
    try { rmSync(dir, { recursive: true, force: true }); removed += 1; } catch {}
  }
  return removed;
}
