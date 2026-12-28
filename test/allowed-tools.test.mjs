import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { effectiveAllowedTools } from '../src/core/phases.mjs';
import { resolveGraph, writeGraphWorkflow } from '../src/core/workflows.mjs';
import { _resetForTests } from '../src/core/db.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const BASE = ['Read', 'Write', 'Edit', 'Bash', 'Grep', 'Glob', 'Skill'];
const WEBUI_BROWSER_TOOL = 'mcp__plugin_playwright_playwright__browser_navigate';

test('effectiveAllowedTools: union in base order, de-duped, blanks ignored, base never mutated', async () => {
  await checkRows([
    { name: 'union: declared MCP tools are appended to the base list', run: async () => {
      const declared = ['Read', 'Bash', WEBUI_BROWSER_TOOL];
      const out = effectiveAllowedTools(BASE, declared);
      assert.ok(out.includes('Write'), 'keeps base Write');
      assert.ok(out.includes(WEBUI_BROWSER_TOOL), 'adds browser tool');
    } },
    { name: 'dedup: a tool in both base and frontmatter appears once, base order first', run: async () => {
      const out = effectiveAllowedTools(BASE, ['Read', 'mcp__x__y']);
      assert.deepEqual(out, [...BASE, 'mcp__x__y']);
      assert.equal(out.filter((t) => t === 'Read').length, 1);
    } },
    { name: 'no declared tools (clarify path: ctx.node undefined) -> base unchanged', run: async () => {
      assert.deepEqual(effectiveAllowedTools(BASE, undefined), BASE);
      assert.deepEqual(effectiveAllowedTools(BASE, []), BASE);
    } },
    { name: 'ignores empty / whitespace-only declared entries', run: async () => {
      assert.deepEqual(effectiveAllowedTools(BASE, ['', '  ', 'mcp__a__b']), [...BASE, 'mcp__a__b']);
    } },
    { name: 'returns a fresh array; never mutates the base constant', run: async () => {
      const before = [...BASE];
      const out = effectiveAllowedTools(BASE, ['mcp__a__b']);
      assert.notEqual(out, BASE, 'fresh array, not the same reference');
      assert.deepEqual(BASE, before, 'base constant untouched');
    } },
  ]);
});

test('effectiveAllowedTools fanOut: adds Task+Agent once, off by default', async () => {
  await checkRows([
    { name: 'fanOut=true appends Task and Agent to the allow-list', run: async () => {
      const out = effectiveAllowedTools(BASE, [], true);
      assert.ok(out.includes('Task'), 'grants Task');
      assert.ok(out.includes('Agent'), 'grants Agent');
      assert.equal(out.length, BASE.length + 2);
    } },
    { name: 'fanOut defaults to false: third arg omitted leaves the base unchanged', run: async () => {
      assert.deepEqual(effectiveAllowedTools(BASE, []), BASE);
      assert.deepEqual(effectiveAllowedTools(BASE, [], false), BASE);
      const out = effectiveAllowedTools(BASE, []);
      assert.ok(!out.includes('Task') && !out.includes('Agent'));
    } },
    { name: 'fanOut de-dupes Task/Agent already present', run: async () => {
      const out = effectiveAllowedTools([...BASE, 'Task'], [], true);
      assert.equal(out.filter((t) => t === 'Task').length, 1);
      assert.ok(out.includes('Agent'));
    } },
  ]);
});

test('resolved manualWebUiTesting node + base union grants browser tools AND keeps Write', async () => {
  const home = tmpDir('worca-cc-home-');
  const proj = tmpDir('worca-cc-proj-');
  const prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = home;
  _resetForTests();
  try {
    const REGISTRY = {
      planner: {
        key: 'planner', runnerType: 'producer', agentFile: 'worca-cc-planner.md',
        metaVersion: 2, inputs: [{ id: 'task', type: 'md' }],
        outputs: [{ id: 'plan', type: 'md', filename: '{base}.md' }],
      },
      manualWebUiTesting: {
        key: 'manualWebUiTesting', runnerType: 'verifier',
        agentFile: 'worca-cc-manual-web-ui-testing.md',
        metaVersion: 2, inputs: [{ id: 'plan', type: 'md' }],
        outputs: [{ id: 'review', type: 'md', when: 'blocking', filename: '{base}.md' }, { id: 'pass', type: 'void', when: 'clean' }],
      },
    };
    await writeGraphWorkflow({
      id: 'wf_webui', name: 'WebUI',
      nodes: [
        { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
        { id: 'n_plan', kind: 'agent', key: 'planner', x: 240, y: 0, config: {} },
        { id: 'n_web', kind: 'agent', key: 'manualWebUiTesting', x: 480, y: 0, config: {} },
        { id: 'n_end', kind: 'end', x: 720, y: 0, config: {} },
      ],
      wires: [],
    });
    const resolved = await resolveGraph(proj, 'wf_webui', REGISTRY);
    const web = resolved.nodes.n_web;
    assert.ok(web.tools.includes(WEBUI_BROWSER_TOOL), 'frontmatter browser tool reached the node');
    const browserTools = web.tools.filter((t) => t.startsWith('mcp__plugin_playwright_playwright__browser_'));
    assert.equal(browserTools.length, 14, 'all 14 declared browser tools reached the node');

    const allowed = effectiveAllowedTools(BASE, web.tools);
    assert.ok(allowed.includes(WEBUI_BROWSER_TOOL), 'browser tool is on the allow-list');
    assert.ok(allowed.includes('Write'), 'still allowed to write its verdict JSON');
  } finally {
    _resetForTests();
    if (prevHome === undefined) delete process.env.WORCA_HOME;
    else process.env.WORCA_HOME = prevHome;
    await rm(home, { recursive: true, force: true });
    await rm(proj, { recursive: true, force: true });
  }
});
