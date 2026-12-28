import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { runClaude } from '../src/core/claude-runner.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const dirs = [];
after(async () => { await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))); });
async function tmp() { const d = tmpDir('worca-cc-skill-mock-'); dirs.push(d); return d; }

test('§7.6 the mock produces the three-part MCP labels the pills render', async () => {
  const dir = await tmp();
  const attr = { nodeId: 'n1', stepIndex: 0, cycle: 1, stepKey: '0:n1' };
  const orch = createOrchestrator({ projectDir: dir });
  orch.state.steps.push({ key: attr.stepKey, nodeId: attr.nodeId, cycle: attr.cycle, status: 'running' });
  await runClaude({ cwd: dir, mock: true, prompt: 'MOCK_ROLE: implementer',
    onEvent: (e) => orch._onAgentEvent('implementer', e, attr) });

  assert.deepEqual(orch.state.steps[0].skills, ['skill:graphify', 'mcp:playwright:browser_snapshot']);

  const rec = orch.state.subAgents.find((s) => Array.isArray(s.skills) && s.skills.length);
  assert.deepEqual(rec.skills,
    ['skill:brainstorming', 'mcp:playwright:browser_navigate', 'mcp:playwright:browser_click'],
    'per-tool granularity is visible offline: one server, two tools, two labels');
  assert.ok(!orch.state.steps[0].skills.concat(rec.skills).some((t) => t.startsWith('overflow:')),
    'a mock run stays well under the 64 cap -> no sentinel noise in smoke output');
});
