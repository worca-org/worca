import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_PORTS_PER_SIDE } from '../src/shared/graph/constants.mjs';
import { normalizeAgentMeta } from '../src/shared/graph/agent-meta.mjs';
import { MAX_TIMEOUT_MS, normalizeScriptMeta } from '../src/shared/graph/script-meta.mjs';
import { checkRows } from './helpers/rows.mjs';

const LOOK = { displayName: 'Shop check', description: 'Checks the shop.', color: 'green', icon: '<path d="M4 17l6-5"/>', domain: 'shop', order: 7 };
const PORTS = {
  inputs: [{ id: 'plan', type: 'md', label: 'Plan', description: 'What to check', required: true }],
  outputs: [{ id: 'report', type: 'md', when: 'always', filename: '{base}-{cycle}.md', store: 'project', artifactKind: 'review', extraFiles: [{ kind: 'shot', glob: 'shots/*.png' }] },
    { id: 'pass', type: 'void', when: 'clean' }],
  verdict: { filename: 'check-{cycle}.json' },
};
const AGENT = { metaVersion: 2, key: 'shopCheck', ...LOOK, ...PORTS,
  inputs: [{ ...PORTS.inputs[0], as: 'file', directive: 'Read it first.' }, { id: 'tasks', type: 'json', required: false, expands: true, as: 'file' },
    { id: 'fix', type: 'md', required: false, loop: true, as: 'fix-review' }],
  agentFile: 'shop-check.md', runnerType: 'verifier', scope: 'workspace-only', fanOut: true, asksQuestions: true, questionsLocked: true, questionsDefault: true,
  promptHints: 'Be short.', requiresSkills: ['prices'], requiresAssets: ['shop.css'], sideEffect: 'code', progressStage: 'review', humanEffort: { factor: 2, hours: 1 },
  iconImage: 'data:image/png;base64,iVBORw0KGgo=', mockRole: 'reviewer', wantsRequest: true, needsRepo: true, workspaceFanOut: true, workspaceStrategy: 'review',
  workspaceVariantOf: 'reviewer', placeable: false, writesProject: false,
  ask: { forms: { ready: { version: 1, title: 'Ready?', data: { type: 'object', properties: {} }, example: {},
    answer: { type: 'object', properties: { size: { type: 'string', enum: ['Small', 'Big'], default: 'Small' } } }, layout: [{ widget: 'select', field: 'size', label: 'Size' }] } } } };
const SCRIPT = { metaVersion: 2, key: 'shopPrices', ...LOOK, ...PORTS, runtime: 'shell', file: 'prices.sh', command: { default: 'npm test', win32: 'npm.cmd test' },
  timeoutMs: 5000, exitCodes: { clean: [0], blocking: [1, 2] }, placeable: false, createdBy: 'Ana', updatedBy: 'Ben', mock: { summary: 'ok', verdict: { issues: [] }, outputs: { report: { text: 'fine' } } },
  params: [{ id: 'days', type: 'number', required: false, label: 'Days', description: 'How far back', default: 7 }, { id: 'mode', type: 'enum', required: true, options: ['fast', 'full'], default: 'fast' }] };

const port = (id, over = {}) => ({ id, type: 'md', required: true, ...over });
const out = (over) => ({ outputs: [{ ...PORTS.outputs[0], ...over }] });
const BOTH = [
  ['an old version', { metaVersion: 1 }, 'metaVersion'],
  ['a port name with a capital letter', { inputs: [port('Plan')] }, '"Plan"'],
  ['the port name Worca keeps for itself', { inputs: [port('await')] }, '"await"'],
  ['two ports of one name', { inputs: [port('plan'), port('plan')] }, '"plan"'],
  ['too many ports', { inputs: Array.from({ length: MAX_PORTS_PER_SIDE + 1 }, (_, i) => port(`p${i}`)) }, 'inputs'],
  ['a port of no known kind', { inputs: [port('plan', { type: 'page' })] }, 'inputs.plan'],
  ['a result file with a path', out({ filename: '../report.md' }), 'outputs.report'],
  ['more files from outside the folder', out({ extraFiles: [{ kind: 'shot', glob: '../*.png' }] }), 'outputs.report'],
  ['a verdict file with a path', { verdict: { filename: 'a/b.json' }, ...out({}) }, 'verdict'],
];

test('what a plugin agent and a plugin script may say about themselves: one table', async () => {
  const kinds = {
    agent: { good: AGENT, read: normalizeAgentMeta, mistakes: [
      ['an instruction file with a path', { agentFile: '../x.md' }, 'agentFile'],
      ['a needed file with a path', { requiresAssets: ['../x.css'] }, 'requiresAssets'],
      ['a reviewer without a verdict file', { verdict: undefined }, 'verdict'],
    ] },
    script: { good: SCRIPT, read: normalizeScriptMeta, mistakes: [
      ['a program file with a path', { file: 'sub/x.sh' }, 'file'],
      ['a program file with a path on Windows', { file: { default: 'x.sh', win32: '..\\x.cmd' } }, 'file.win32'],
      ['a runtime Worca does not know', { runtime: 'ruby' }, 'runtime'],
      ['a shell script with nothing to run', { file: undefined, command: undefined }, 'command'],
      ['a program that is missing', { runtime: 'node', command: undefined, exitCodes: undefined, file: undefined }, 'file'],
      ['a time limit that is too long', { timeoutMs: MAX_TIMEOUT_MS + 1 }, 'timeoutMs'],
      ['one exit code in both lists', { exitCodes: { clean: [0, 1], blocking: [1] } }, 'exitCodes'],
      ['a default of the wrong kind', { params: [{ id: 'days', type: 'number', default: 'seven' }] }, 'params.days'],
    ] },
  };
  await checkRows(Object.entries(kinds).flatMap(([kind, { good, read, mistakes }]) => [
    { name: `a good ${kind} that uses every field comes out the same`, run: () => {
      const { errors, meta } = read(structuredClone(good));
      assert.deepEqual(errors, []);
      const { portSummary, ...said } = meta;
      assert.ok(portSummary);
      assert.deepEqual(said, good);
    } },
    ...[...BOTH, ...mistakes].map(([name, change, field]) => ({ name: `${kind}: ${name}`, run: () => {
      const { errors } = read({ ...structuredClone(good), ...change });
      assert.ok(errors.length > 0, 'it was taken');
      for (const e of errors) assert.ok(e.includes(field), e);
    } })),
  ]));
});
