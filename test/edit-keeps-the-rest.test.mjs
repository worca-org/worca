import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { checkRows } from './helpers/rows.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { getDb } from '../src/core/db.mjs';
import { createRule, updateRule, normalizeFilter, normalizeLimits } from '../src/core/automations.mjs';
import { createPreset, updatePreset } from '../src/core/run-presets-store.mjs';
import { createSchedule, updateSchedule, createTicket, updateTicket } from '../src/core/scheduler.mjs';
import { createWorkspace, updateWorkspace } from '../src/core/workspaces.mjs';
import { setNodeModel } from '../src/core/config.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';

useTempHome(after);

const REQUEST = { prompt: 'Check the invoices', workflowId: 'wf_default', guardrailsId: 'secure', engine: 'codex', execEnv: 'docker', tags: ['kind:audit'], pr: { open: 'draft' } };
const parsed = (v) => { try { return JSON.parse(v); } catch { return v; } };

test('an edit of one field of a rule, a preset, a schedule, a waiting run, a workspace, a workflow of a plugin or a step keeps every other field it holds', async () => {
  const dir = tmpDir('worca-edit-proj-');
  const rule = createRule({ projectKey: 'proj-1', projectDir: '/repo', repo: 'o/r', event: 'issue.opened', action: 'run', workflowId: 'wf_mine', guardrailsId: 'normal', createdBy: 'ada',
    filter: normalizeFilter({ labels: ['bug'], excludeLabels: ['wontfix'], triggerLabel: 'go', allowLogins: ['carol'], untrustedLabels: ['source: users'] }),
    limits: normalizeLimits({ dailyRuns: 2, maxCostUsd: 1.5, maxConcurrent: 3 }), options: { comments: true, debounceMinutes: 7 } });
  const preset = createPreset({ name: 'Audit', scope: { kind: 'project', ref: 'api-12345678' }, setup: { ...REQUEST, sourceBranch: 'main', nightMode: true } }, { owner: 'ada' });
  const { schedule } = createSchedule({ title: 'Nightly', projectDir: dir, request: REQUEST, rule: { freq: 'daily', time: '02:00', tz: 'UTC', anchor: '2026-10-01' }, overlap: 'queue', maxFailures: 1, ifMissed: 'skip', graceMin: 15, presetId: preset.id, createdBy: 'ada' });
  const ticket = createTicket({ title: 'Once', projectDir: dir, request: REQUEST, runAtMs: Date.now() + 3_600_000, ifMissed: 'skip', graceMin: 15, presetId: preset.id, createdBy: 'ada' });
  const waits = createTicket({ title: 'Then', projectDir: dir, request: REQUEST, after: { kind: 'ticket', id: ticket.id }, afterPolicy: 'any', sourceFromPrevious: true });
  const [a, b] = [gitDir('edit-a'), gitDir('edit-b')];
  const workspace = await createWorkspace({ name: 'Team', projectPaths: [a, b], description: 'Two services', metricsProject: a, policyProject: b });
  await setNodeModel(dir, 'wf_mine', 'n_plan', { model: 'claude-opus-5-5', effort: 'high', fanOut: true, askQuestions: false, subagentModel: 'opus', roles: { security: { model: 'claude-opus-5-5' } } });

  const graph = { domain: 'coding', codeGraph: false, canvas: { x: 1, y: 2, zoom: 0.5 }, wires: [{ id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_end', port: 'result' } }],
    nodes: [{ id: 'n_task', kind: 'task', x: 0, y: 0, config: {} }, { id: 'n_end', kind: 'end', x: 300, y: 0, config: {} }] };
  const workflow = await writeGraphWorkflow({ ...graph, name: 'Shipped', id: 'wfp_acme_ship', origin: 'plugin:acme' });

  const EDITS = [
    ['automation_rules', rule.id, (id) => updateRule(id, { enabled: false }), ['enabled']],
    ['automation_rules', rule.id, (id) => updateRule(id, { workflowId: 'wf_other' }), ['workflow_id']],
    ['automation_rules', rule.id, (id) => updateRule(id, { options: { debounceMinutes: 9 } }), ['options'], (row) => assert.equal(row.options.comments, true, 'the other option')],
    ['run_presets', preset.id, (id) => updatePreset(id, { name: 'Audit 2' }, { owner: 'ada' }), ['name']],
    ['schedules', schedule.id, (id) => updateSchedule(id, { title: 'Weekly' }), ['title']],
    ['schedules', schedule.id, (id) => updateSchedule(id, { graceMin: 30 }), ['grace_min']],
    ['scheduled_runs', ticket.id, (id) => updateTicket(id, { graceMin: 30 }), ['grace_min']],
    ['scheduled_runs', ticket.id, (id) => updateTicket(id, { runAtMs: Date.now() + 7_200_000 }), ['run_at']],
    ['scheduled_runs', waits.id, (id) => updateTicket(id, { runAtMs: Date.now() + 7_200_000 }), ['run_at', 'after_kind', 'after_id', 'after_policy', 'source_from_previous']],
    ['workspaces', workspace.id, (id) => updateWorkspace(id, { name: 'Team 2' }), ['name']],
    ['workspaces', workspace.id, (id) => updateWorkspace(id, { policyProject: a }), ['policy_project']],
    ['workflows', workflow.id, (id) => writeGraphWorkflow({ ...graph, id, name: 'Shipped 2' }), ['name']],
    ['config_workflow_nodes', 'n_plan', () => setNodeModel(dir, 'wf_mine', 'n_plan', { model: 'claude-sonnet-5-5', effort: 'medium' }), ['model', 'effort']],
  ];
  const rowOf = (table, id) => Object.fromEntries(Object.entries(getDb().prepare(`SELECT * FROM ${table} WHERE ${table === 'config_workflow_nodes' ? 'node_id' : 'id'} = ?`).get(id))
    .filter(([column]) => column !== 'updated_at').map(([column, v]) => [column, parsed(v)]));
  await checkRows(EDITS.map(([table, id, edit, changes, also]) => ({ name: `${table}: ${changes}`, run: async () => {
    const was = rowOf(table, id);
    await edit(id);
    const now = rowOf(table, id);
    assert.deepEqual(Object.keys(now).filter((column) => JSON.stringify(now[column]) !== JSON.stringify(was[column])), changes);
    also?.(now);
  } })));
});
