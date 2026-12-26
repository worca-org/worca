import { listAgents, listOpenBuilds, updateAgent, updateBuild } from './store.mjs';

const LIVE_AGENT = new Set(['starting', 'thinking', 'writing', 'reading', 'waiting', 'retrying']);

export function closeBuildRow(build, { status, reason, agentStatus }) {
  for (const a of listAgents(build.id)) if (LIVE_AGENT.has(a.status)) updateAgent(a.id, { status: agentStatus });
  const sections = build.sections.map((s) => (s?.status === 'writing' ? { ...s, status: 'stopped' } : s));
  updateBuild(build.id, { status, reason, sections });
}

export function recoverDesignBuilds({ isLive = () => false } = {}) {
  let n = 0;
  for (const build of listOpenBuilds()) {
    if (build.status === 'paused' || isLive(build.id)) continue;
    try {
      // Why: Without this catch, one bad row leaves every later build marked as running after a restart.
      closeBuildRow(build, { status: 'interrupted', reason: 'restart', agentStatus: 'interrupted' });
      n += 1;
    } catch (err) {
      console.error(`[design] build ${build.id} not recovered: ${err && err.message ? err.message : String(err)}`);
    }
  }
  return n;
}
