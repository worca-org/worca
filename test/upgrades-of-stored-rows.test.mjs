import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { checkRows } from './helpers/rows.mjs';
import { changes, content, putRows, releasedDatabase, reopen } from './helpers/released-database.mjs';
import { getDb } from '../src/core/db.mjs';
import { projectStorePath } from '../src/core/store.mjs';
import { SHIPPED_SEEDS } from '../src/core/graph/shipped-seeds.mjs';
import { GRAPH_PRESENTATION_WORKFLOW as DECK, PRESENTATION_SHIPPED_FINGERPRINTS } from '../src/core/graph/presentation-workflow.mjs';

useTempHome(after);

const json = JSON.stringify;
const pins = (model) => ({ nodes: [{ id: 'n1', config: { model } }, { id: 'n2', config: { model: 'claude-opus-4-8' } }], wires: [] });
const steps = (model) => ({ planner: { model, effort: 'max' }, reviewer: { model: 'claude-opus-4-8' } });
const [oldNodes, oldWires] = PRESENTATION_SHIPPED_FINGERPRINTS[0].split('|').map((ids) => ids.split(',').map((id) => ({ id })));
const ownModel = (nodes) => nodes.map((n) => (n.id === 'n_build' ? { ...n, config: { ...n.config, model: 'mine' } } : n));
const pr = (n) => ({ project_key: 'm1', pr_url: `pull/${n}`, pr_number: n, pr_state: 'MERGED' });
const resolves = { runId: 'origin' };
const round = { pipelineId: 'origin', round: 2, request: 'fix', by: 'watch' };
const shippedBut = (...ids) => SHIPPED_SEEDS.map(({ graph }) => graph.id).filter((id) => !ids.includes(id)).map((id) => `new workflows ${id}`);
const LATE = shippedBut('wf_presentation', 'wf_architecture_c4', 'wf_promo_video');
const at = (node, port) => ({ node, port });
const [TASK, BUILD] = [{ id: 'n_task', kind: 'task', x: 0, y: 5, config: {} }, { id: 'n_impl', kind: 'agent', key: 'implementer', x: 280, y: 5, config: { model: 'mine' } }];
const BUILD_ONLY = { nodes: [TASK, BUILD, { id: 'n_end', kind: 'end', x: 560, y: 5, config: {} }],
  wires: [{ id: 'w1', from: at('n_task', 'task'), to: at('n_impl', 'plan') }, { id: 'w2', from: at('n_impl', 'done'), to: at('n_end', 'result') }] };
const BUILD_AND_DISCARD = { nodes: [TASK, BUILD, { id: 'n_discard', kind: 'script', key: 'discardTests', x: 560, y: 5, config: {} }, { ...BUILD_ONLY.nodes[2], x: 840 }],
  wires: [BUILD_ONLY.wires[0], { ...BUILD_ONLY.wires[1], to: at('n_discard', 'done') }, { id: 'w_discard', from: at('n_discard', 'pass'), to: at('n_end', 'result') }] };
const GUARDRAILS = 'new store_meta guardrails:default "permissive"';
const MEMORY = `new store_meta memory-fresh-start ${json({ state: 'removed', rows: 'closed', projects: [], ids: [], left: [] })}`;

const UPGRADES = [
  { from: '1.2.0', fill: (db) => {
    const [plain, repo] = [tmpDir('worca-plain-'), tmpDir('worca-repo-')];
    mkdirSync(join(repo, '.git'));
    const run = join(projectStorePath('p-hours'), 'pipelines', '01-01-26-x-hours');
    mkdirSync(run, { recursive: true });
    writeFileSync(join(run, 'results.json'), json({ summary: { filesNew: 3, linesAdded: 400 } }));
    putRows(db, 'projects', [{ key: 'plain', path: plain }, { key: 'repo', path: repo }, { key: 'gone', path: join(plain, 'gone') }]);
    putRows(db, 'project_config', [{ project_key: 'p1', active_workflow_id: 'wf_mine', steps: steps('claude-opus-5') }]);
    putRows(db, 'config_workflow_nodes', ['claude-opus-5', 'claude-opus-4-8'].map((model, i) => ({ project_key: `p${i}`, workflow_id: 'wf', node_id: 'n', model })));
    putRows(db, 'workflows', [
      { id: 'wf_mine', version: 2, graph: pins('claude-opus-5') },
      { id: 'wf_presentation', version: 2, graph: { nodes: ownModel(oldNodes), wires: oldWires, canvas: { x: 4 } } },
      { id: 'wf_architecture_c4', version: 2, graph: pins('mine') },
      { id: 'wf_promo_video', version: 2, graph: pins('mine'), archived_at: 'then' },
    ]);
    putRows(db, 'pipelines', [
      { id: 'members', target: 'workspace', workspace_key: 'wks', ...pr(3) }, { id: 'alone', ...pr(4) },
      { id: 'hours', project_key: 'p-hours', status: 'done' }, { id: 'origin', branch: { feature: 'f' } },
      { id: 'watched', branch: { resolves, roundOf: round } }, { id: 'resolve', title: 'Resolve conflicts with dev: x', branch: { resolves } },
    ]);
    putRows(db, 'artifacts', ['deck.html', 'font.woff2'].map((file) => ({ pipeline_id: 'alone', kind: 'deck', rel_path: `deck/${file}` })));
  }, want: [
    'artifacts alone deck-asset deck/font.woff2 kind: deck-asset',
    'config_workflow_nodes p0 wf n model: claude-opus-5-5',
    'new pipelines hours human_hours: some',
    `pipelines resolve branch: ${json({ resolves, roundOf: { pipelineId: 'origin', round: 3, request: 'Resolve conflicts with dev', by: 'resolve' } })}`,
    'project_config p1 active_workflow_id: wf_auto',
    `project_config p1 steps: ${json(steps('claude-opus-5-5'))}`,
    'new projects gone vcs: git', 'new projects plain vcs: none', 'new projects repo vcs: git',
    `workflows wf_mine graph: ${json(pins('claude-opus-5-5'))}`,
    `workflows wf_presentation graph: ${json({ nodes: ownModel(DECK.nodes), wires: DECK.wires, canvas: { x: 4 } })}`,
    'workflows wf_presentation updated_at: now',
    'new pipeline_member_prs members m1 pull/3', GUARDRAILS, MEMORY, ...LATE,
  ] },
  { from: '1.4.0', fill: (db) => putRows(db, 'schedules', [{ id: 's1', request: { internal: { startedBy: 'ana' } } }, { id: 's2', request: { prompt: 'x' } }]),
    want: ['new schedules s1 created_by: ana', GUARDRAILS, MEMORY, ...shippedBut()] },
  { from: '1.19.0', fill: (db) => {
    putRows(db, 'ask_threads', [{ id: 'c1', mode: 'design' }, { id: 'c2', mode: 'plan' }]);
    putRows(db, 'workflows', [{ id: 'wf_auto_made', origin: 'auto', updated_at: 'then' }, { id: 'wf_edited', origin: 'auto', updated_at: 'later' }, { id: 'wf_own', origin: null, updated_at: 'then' }]
      .map((row) => ({ version: 2, created_at: 'then', archived_at: null, graph: BUILD_ONLY, ...row })));
  }, want: ['ask_threads c1 mode: null', `workflows wf_auto_made graph: ${json(BUILD_AND_DISCARD)}`, MEMORY, ...LATE] },
];

test('an upgrade changes the stored rows it is meant to change, once, and no other', async () => {
  await checkRows(UPGRADES.map(({ from, fill, want }) => ({ name: from, run: () => {
    const before = releasedDatabase(from, fill);
    const done = changes(before, getDb()).map((line) => line.replace(/: 20\d\d-\S+Z$/, ': now').replace(/(human_hours): [\d.]+$/, '$1: some'));
    assert.deepEqual(done, [...want].sort());
    const upgraded = content(getDb());
    assert.deepEqual(content(reopen()), upgraded);
  } })));
});
