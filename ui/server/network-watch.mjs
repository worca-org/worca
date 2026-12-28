import { listNetworkWaitRuns } from '../../src/core/runs/run-ownership.mjs';
import { appendAuditById } from '../../src/core/runs/run-record.mjs';
import { createNetworkWatch, NETWORK_ACTOR } from '../../src/core/network-wait.mjs';
import { probeReachable, hostOf } from '../../src/core/upstream-probe.mjs';
import { resumeTicketsFor } from '../../src/core/scheduler.mjs';
import { effectiveNetworkWait } from '../../src/core/settings.mjs';
import { byActor } from '../../src/core/identity.mjs';

const NETWORK_WATCH_TICK_MS = 60_000;

export function createNetworkWatchRunner(ctx) {
  let probe = (origin) => probeReachable(origin);
  let watch = null;
  let timer = null;
  const current = () => (watch ||= createNetworkWatch({
    settings: () => effectiveNetworkWait(),
    listRuns: () => listNetworkWaitRuns(),
    hasResumeTicket: (id) => resumeTicketsFor(id).length > 0,
    probe: (origin) => probe(origin),
    resume: async (r) => {
      const out = await ctx.resumeRun(r.id, {
        by: NETWORK_ACTOR, auto: r.resumePoint.runAuto === true, resumeCause: 'network',
        mock: ctx.serverMockMode(),
      });
      const since = new Date(r.resumePoint.network.since);
      appendAuditById(r.id, `Network back: ${r.resumePoint.network.label ?? hostOf(r.resumePoint.network.origin)} answers again. Run resumed${byActor(NETWORK_ACTOR)} (waiting since ${since.toISOString().slice(11, 16)} UTC).`, { actor: NETWORK_ACTOR });
      return out;
    },
    log: (m) => console.warn(`[worca-ui] network watch: ${m}`),
  }));
  const tick = () => current().tick();
  return {
    tick,
    setProbe(fn) { probe = fn; },
    start() {
      if (timer) return;
      tick().catch(() => {});
      timer = setInterval(() => { tick().catch(() => {}); }, NETWORK_WATCH_TICK_MS);
      timer.unref();
    },
  };
}
