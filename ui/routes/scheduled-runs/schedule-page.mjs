import { actorOf, resolveIdentity } from '../../../src/core/identity.mjs';
import { cancelWaitingMembers, startChainAnyway } from '../../../src/core/schedule-chains.mjs';
import { listScheduleStarts } from '../../../src/core/schedule-history.mjs';
import { parseScheduledFor } from '../../../src/shared/schedule/recurrence.mjs';
import { badRequest, sendError } from '../http.mjs';

function instantParam(v) {
  if (v === undefined) return null;
  if (typeof v !== 'string') return undefined;
  const p = parseScheduledFor(v);
  return p.ok ? p.ms : undefined;
}

const CHAIN_ID_RE = /^[pt]:[A-Za-z0-9_-]{1,80}$/;
const CHAIN_BUSY = 'This row of runs is busy. Try again in a moment.';
const chainsBusy = new Set();
export const chainVerbs = { cancelWaitingMembers, startChainAnyway };

function chainIdOf(body, fields = ['chainId']) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const extra = Object.keys(b).find((k) => !fields.includes(k));
  if (extra !== undefined) return { error: `unknown field "${extra}"` };
  if (!(typeof b.chainId === 'string' && CHAIN_ID_RE.test(b.chainId))) return { error: 'invalid chainId' };
  if (b.expect !== undefined && !(Number.isInteger(b.expect) && b.expect >= 1 && b.expect <= 10000)) return { error: 'invalid expect' };
  return { chainId: b.chainId, expect: b.expect === undefined ? null : b.expect };
}

async function chainAction(ctx, req, res, action, act, fields) {
  const v = chainIdOf(req.body, fields);
  if (v.error) return badRequest(res, v.error);
  if (chainsBusy.has(v.chainId)) return res.status(409).json({ error: CHAIN_BUSY });
  chainsBusy.add(v.chainId);
  try {
    const r = await act(v.chainId, v);
    if (r.status === 200) {
      ctx.emitChanged('schedules-changed', action);
      ctx.emitChanged('notifications-changed');
    }
    res.status(r.status).json(r.body);
  } catch (err) {
    sendError(res, err);
  } finally { chainsBusy.delete(v.chainId); }
}

export function register(app, ctx) {
app.get('/api/schedules/history', (req, res) => {
  const q = req.query || {};
  let limit;
  if (q.limit !== undefined) {
    if (typeof q.limit !== 'string' || !/^\d+$/.test(q.limit) || Number(q.limit) < 1) return badRequest(res, 'invalid limit');
    limit = Number(q.limit);
  }
  let offset;
  if (q.offset !== undefined) {
    if (typeof q.offset !== 'string' || !/^\d+$/.test(q.offset) || !Number.isSafeInteger(Number(q.offset))) return badRequest(res, 'invalid offset');
    offset = Number(q.offset);
  }
  const fromMs = instantParam(q.from);
  if (fromMs === undefined) return badRequest(res, 'invalid from');
  const toMs = instantParam(q.to);
  if (toMs === undefined) return badRequest(res, 'invalid to');
  res.json({ starts: listScheduleStarts({ ...(limit === undefined ? {} : { limit }), ...(offset === undefined ? {} : { offset }), fromMs, toMs }) });
});

app.post('/api/schedules/chains/cancel-waiting', (req, res) => chainAction(ctx, req, res, 'cancel-waiting', async (chainId, { expect }) => {
  const r = await chainVerbs.cancelWaitingMembers(chainId, { by: actorOf(req), isLive: ctx.liveProbe, expect });
  if (r.error) return { status: r.status, body: { error: r.error } };
  for (const t of r.tickets || []) ctx.releaseAskCard(t);
  return { status: 200, body: { canceled: r.canceled } };
}, ['chainId', 'expect']));

app.post('/api/schedules/chains/start-anyway', (req, res) => chainAction(ctx, req, res, 'start-anyway', (chainId) => {
  const by = actorOf(req);
  const bySource = resolveIdentity(req).source;
  return chainVerbs.startChainAnyway(chainId, { by, bySource, isLive: ctx.liveProbe, runNow: (id) => ctx.scheduleVerb('run-now', id, {}, { by, bySource }) });
}));

}
