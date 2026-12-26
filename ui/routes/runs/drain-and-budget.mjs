import { budgetStatus } from '../../../src/core/cost-budget.mjs';
import { isInContainer } from '../../../src/core/remote-access.mjs';
import { budgetWindowSavings } from '../../../src/core/stats.mjs';
import { listUsageLimitPauses } from '../../../src/core/runs/run-ownership.mjs';
import { usageLimitsAnswer, onUsageLimitsChanged, createUsagePoller } from '../../../src/core/usage-limits.mjs';
import { createGeminiQuotaPoller } from '../../../src/core/gemini-quota.mjs';
import { codexLimitsPoll } from '../../../src/core/engines/codex.mjs';
import process from 'node:process';

export function register(app, ctx) {
app.post('/api/drain', async (req, res) => {
  const hbToken = String(process.env.WORCA_HEARTBEAT_TOKEN || '').trim();
  if (!isInContainer(req) && !(hbToken && ctx.bearerMatches(req.headers.authorization, hbToken))) {
    return res.status(403).json({ error: 'forbidden: drain only from inside the container or with the heartbeat token' });
  }
  const result = await ctx.drainServer({ reason: 'request' });
  res.json({ ok: true, draining: true, ...result });
});

app.get('/api/budget', (_req, res) => {
  const budget = budgetStatus();
  let savings = { windowHumanHours: null, windowSavedUsd: null };
  try { savings = budgetWindowSavings(budget); } catch {}
  res.json({ ...budget, ...savings });
});

onUsageLimitsChanged(() => ctx.emitChanged('usage-limits-changed'));
// Why: Without both guards a test or a mock server with an open page runs the person's real `agy` CLI.
if (!ctx.serverMockMode() && !process.env.NODE_TEST_CONTEXT) {
  const log = (line) => console.log(`[worca-ui] ${line}`);
  const pollers = [createGeminiQuotaPoller({ log }), createUsagePoller({ engine: 'codex', label: 'Codex limits', run: codexLimitsPoll(), log })];
  let draining = false;
  app.on('page-sockets-changed', () => {
    const on = !draining && [...ctx.sockets].some((ws) => !ws.worcaExtension);
    for (const p of pollers) p.setPagePresent(on);
  });
  app.on('draining', () => { draining = true; for (const p of pollers) p.stop(); });
}

app.get('/api/usage-limits', (_req, res) => {
  let pauses = [];
  try { pauses = listUsageLimitPauses(); } catch {}
  res.json(usageLimitsAnswer({ now: Date.now(), pauses }));
});
}
