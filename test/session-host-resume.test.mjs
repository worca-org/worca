import { test, after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { readPipelineForResume } from '../src/core/artifacts.mjs';
import { splitCarried } from '../src/core/session-cost.mjs';
import { SEED_TEMPLATES } from '../src/core/graph/seed-templates.mjs';
import { _testing as mockT } from '../src/core/engines/mock-session.mjs';
import { _testing as execT } from '../src/core/graph/executor.mjs';

useTempHome(after);
const SID = 's_aaaaaaaa';
before(async () => {
  process.env.WORCA_FLAGS = 'sessionGroups';
  const t = structuredClone(SEED_TEMPLATES.find((s) => s.id === 'wf_quick-fix'));
  for (const id of ['n_plan', 'n_impl', 'n_review']) t.nodes.find((n) => n.id === id).config.session = SID;
  await writeGraphWorkflow({ ...t, id: 'wf_sess_resume', name: 'Sess resume' });
});
beforeEach(() => { mockT.resetSessions(); mockT.behave = null; mockT.seen = []; delete process.env.WORCA_SESSIONS_DISABLE; execT.runClaude = null; });
const resumeOf = (orch, id, claude = { mock: true }) => createOrchestrator({ projectDir: orch.projectDir, workflowId: 'wf_sess_resume', auto: true, claude, resume: readPipelineForResume(id) });

test('REVIEW FOCUS 1 — a usage limit inside the child pauses as usage_limit; resumed from the DB row on the SAME host, cold, attempt 2', { timeout: 120000 }, async () => {
  mockT.behave = ({ agentType }) => (agentType === 'worca-x-n_impl-1-a1' ? 'usage-limit' : null);
  const o = createOrchestrator({ projectDir: gitDir('sess-limit'), workflowId: 'wf_sess_resume', prompt: 'demo', auto: true, claude: { mock: true } });
  const r1 = await o.run();
  assert.equal(r1.status, 'paused');
  const saved = readPipelineForResume(o.getState().id);
  assert.equal(saved.state.pauseReason, 'usage_limit');
  assert.ok(saved.state.limitResetAt, 'the reset time is parsed, as for an ungrouped step');
  const snap = saved.resumePoint.sessionHosts[SID];
  assert.match(snap.hostSessionId, /^mock-host-/);
  mockT.behave = null;
  const res = await resumeOf(o, o.getState().id).resume();
  assert.equal(res.status, 'done', res.error);
  const redispatch = mockT.seen.find((s) => s.agentType === 'worca-x-n_impl-1-a2');
  assert.ok(redispatch, 'attempt 2, unique type');
  assert.equal(redispatch.resumeSessionId, snap.hostSessionId, 'the same host session');
  assert.deepEqual(splitCarried({ deltaUsd: 5, cutUsd: 2 }), { carriedUsd: 2, restUsd: 3 }, 'the money of the turn that was cut is booked once');
});
