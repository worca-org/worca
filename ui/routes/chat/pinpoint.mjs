import { failedBecauseSignedOut } from '../../../src/core/claude-auth.mjs';
import { mockEnabled } from '../../../src/core/claude-runner.mjs';
import { budgetStatus } from '../../../src/core/cost-budget.mjs';
import { demoChunks, demoPinpointReply } from '../../../src/core/demo-scenario.mjs';
import { mockSlowMs } from '../../../src/core/engines/mock.mjs';
import { pinpointCwd, pinpointModel, runPinpoint, validatePinpointInput } from '../../../src/core/pinpoint.mjs';
import { JobModelRefusal } from '../../../src/core/model-roles.mjs';
import { CLAUDE_SIGNED_OUT_MESSAGE } from '../../../src/core/preflight.mjs';
import { worcaHome } from '../../../src/core/projects.mjs';
import { badRequest, sendError } from '../http.mjs';

export const pinpointDeps = { mock: () => mockEnabled({}), model: pinpointModel, run: undefined };

export function register(app, ctx) {
const PINPOINT_MAX_IN_FLIGHT = 4;
let pinpointInFlight = 0;
const PINPOINT_MOCK = {
  explain: 'This is a mock explanation: with WORCA_MOCK set no model is called. In a real session this popover streams a short answer about the selected text.',
  alternatives: [
    { title: 'Narrow it', detail: 'Do only the part the rest depends on now, and follow up with the rest.', tradeoffs: [{ tone: 'ok', text: 'Smaller change' }, { tone: 'warn', text: 'Follow-up needed' }] },
    { title: 'Drop it', detail: 'Leave it out and see whether anyone misses it.', tradeoffs: [{ tone: 'ok', text: 'Least work' }, { tone: 'bad', text: 'May come back' }] },
    { title: 'Put it behind a flag', detail: 'Keep it, but off by default behind a setting.', tradeoffs: [{ tone: 'ok', text: 'Easy to undo' }, { tone: 'warn', text: 'One more setting' }] },
  ],
};
function mockPinpointParts(text, n = 6) {
  const words = String(text).match(/\S+\s*/g) || [];
  const size = Math.max(1, Math.ceil(words.length / n));
  const out = [];
  for (let i = 0; i < words.length; i += size) out.push(words.slice(i, i + size).join(''));
  return out;
}
app.post('/api/pinpoint', async (req, res) => {
  const input = req.worcaExtension ? { ...(req.body || {}), surface: 'web' } : req.body;
  const v = validatePinpointInput(input);
  if (!v.ok) return badRequest(res, v.error);
  const budget = budgetStatus();
  if (budget.blocked) return res.status(403).json({ error: 'total cost limit reached', budget });
  if (pinpointInFlight >= PINPOINT_MAX_IN_FLIGHT) return res.status(429).json({ error: `at most ${PINPOINT_MAX_IN_FLIGHT} Pinpoint answers may run at once` });
  const mock = pinpointDeps.mock();
  let pick = null;
  if (!mock) {
    try { pick = await pinpointDeps.model(); } catch (err) {
      if (err instanceof JobModelRefusal) return res.status(409).json({ code: err.code, error: err.message, role: err.role });
      return sendError(res, err);
    }
    const refusal = await ctx.brokerStartRefusal(req, [pick.model || '']);
    if (refusal) return res.status(409).json({ error: refusal, code: 'credential-missing' });
  }
  res.status(200);
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  const send = (o) => { if (!res.writableEnded) res.write(`${JSON.stringify(o)}\n`); };
  if (mock) {
    const demo = demoPinpointReply(v.value.quote);
    if (demo && (v.value.action === 'explain' ? demo.explain : demo.alternatives)) {
      if (v.value.action === 'explain') {
        let gone = false;
        res.on('close', () => { gone = true; });
        for (const part of demoChunks(demo.explain)) {
          if (gone) return;
          send({ type: 'delta', text: part });
          if (demo.chunkMs) await new Promise((r) => setTimeout(r, demo.chunkMs));
        }
      } else send({ type: 'alternatives', alternatives: demo.alternatives });
      send({ type: 'done' });
      return res.end();
    }
    if (v.value.action === 'explain') {
      const slow = /\bMOCK_SLOW\b/.test(v.value.quote);
      let gone = false;
      res.on('close', () => { gone = true; });
      const parts = mockPinpointParts(PINPOINT_MOCK.explain);
      if (v.value.surface === 'web') parts.unshift('(mock · web surface) ');
      for (const part of parts) {
        if (gone) return;
        send({ type: 'delta', text: part });
        if (slow) await new Promise((r) => setTimeout(r, mockSlowMs()));
      }
    } else send({ type: 'alternatives', alternatives: PINPOINT_MOCK.alternatives });
    send({ type: 'done' });
    return res.end();
  }
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableFinished) ac.abort(); });
  pinpointInFlight += 1;
  try {
    const out = await runPinpoint(v.value, {
      cwd: pinpointCwd(worcaHome()),
      model: pick.model || undefined,
      effort: pick.effort,
      signal: ac.signal,
      run: pinpointDeps.run,
      onDelta: (text) => send({ type: 'delta', text }),
    });
    if (out.alternatives) send({ type: 'alternatives', alternatives: out.alternatives });
    send({ type: 'done' });
  } catch (err) {
    if (!ac.signal.aborted) {
      const msg = err && err.message ? err.message : String(err);
      send({ type: 'error', error: await failedBecauseSignedOut({ message: msg }) ? CLAUDE_SIGNED_OUT_MESSAGE : msg });
    }
  } finally {
    pinpointInFlight -= 1;
    if (!res.writableEnded) res.end();
  }
});
}
