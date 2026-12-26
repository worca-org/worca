import assert from 'node:assert/strict';
import { basename } from 'node:path';
import { gitDir } from './git-dir.mjs';
import { createOrchestrator } from '../../src/core/orchestrator.mjs';
import { BRIEF_DIVIDER, SHARED_SESSION_PREAMBLE, SHARED_ROLE_HEADING } from '../../src/core/engines/session-dispatch.mjs';
import { runClaude } from '../../src/core/claude-runner.mjs';
import { _testing as execT } from '../../src/core/graph/executor.mjs';
import { _testing as hostT } from '../../src/core/session-host.mjs';
import { projectKey } from '../../src/core/store.mjs';

export async function runOnce(workflowId) {
  const facts = { starts: [], tokens: [], raw: [], hostedOk: [], sharedOk: [] };
  const projectDir = gitDir(workflowId);
  const orch = createOrchestrator({ projectDir, workflowId, prompt: 'demo', auto: true, claude: { mock: true } });
  orch.on('exec', (e) => { if (e.status === 'start') facts.starts.push([e.nodeId, e.executionId]); });
  orch.on('token', (e) => facts.tokens.push([e.from.node, e.from.port]));
  execT.runClaude = async (opts) => { facts.raw.push(opts.systemPrompt + BRIEF_DIVIDER + opts.prompt); return runClaude(opts); };
  hostT.onDefinitions = (defs, memberOpts, member) => {
    const [type, def] = Object.entries(defs).find(([k]) => k.startsWith('worca-x-'));
    facts.hostedOk.push([member.executionId, def.prompt === memberOpts.systemPrompt + BRIEF_DIVIDER + memberOpts.prompt, type]);
    facts.raw.push(def.prompt);
  };
  hostT.onSharedTurn = (turnOpts, memberOpts, member) => {
    facts.sharedOk.push([member.executionId, turnOpts.systemPrompt === SHARED_SESSION_PREAMBLE
      && turnOpts.prompt === `${SHARED_ROLE_HEADING}${memberOpts.systemPrompt}\n\n${memberOpts.prompt}`]);
    facts.raw.push(memberOpts.systemPrompt + BRIEF_DIVIDER + memberOpts.prompt);
  };
  try { assert.equal((await orch.run()).status, 'done'); } finally { execT.runClaude = null; hostT.onDefinitions = null; hostT.onSharedTurn = null; }
  const st = orch.getState();
  const norm = (s) => [[st.pipelineDir, '<P>'], [st.branch?.worktreeDir, '<W>'], [projectDir, '<D>'], [projectKey(projectDir), '<K>'],
    [basename(projectDir), '<B>'], [orch.checkpointRef, '<C>'], [st.id, '<R>'], [workflowId, '<WF>']]
    .reduce((acc, [from, to]) => (from ? acc.split(from).join(to) : acc), String(s));
  const { listArtifacts } = await import('../../src/core/artifacts.mjs');
  return { ...facts, briefs: facts.raw.map(norm).sort(), rows: st.steps.filter((s) => s.executionId && !s.executionId.startsWith('x:preflight') && !s.executionId.startsWith('x:done')).length,
    deliveries: st.wireDeliveries, artifacts: (await listArtifacts(st.id)).map((a) => norm(a.relPath || a.path)).sort() };
}
