import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTurnReducer, sessionCostDelta, sessionCostSeen } from '../src/core/ask/events.mjs';
import { checkRows } from './helpers/rows.mjs';

const SID = 'sess-0001';
const USAGE_START = { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 };
const ev = (raw) => ({ type: raw.type, raw });
const session = () => ({ type: 'session', sessionId: SID });
const init = (extra = {}) => ev({ type: 'system', subtype: 'init', session_id: SID, tools: ['Task', 'mcp__worca__list_runs'], mcp_servers: [{ name: 'worca', status: 'connected' }], ...extra });
const atext = (id, text, usage = USAGE_START, ptu = null) => ev({ type: 'assistant', message: { id, model: 'claude-haiku-4-5', role: 'assistant', content: [{ type: 'text', text }], usage }, parent_tool_use_id: ptu, session_id: SID });
const RESULT_USAGE = { input_tokens: 12, cache_creation_input_tokens: 6542, cache_read_input_tokens: 9542, output_tokens: 301 };
const result = (over = {}) => ev({ type: 'result', subtype: 'success', is_error: false, duration_ms: 2001, duration_api_ms: 1800, num_turns: 2, session_id: SID, total_cost_usd: 0.0234, usage: RESULT_USAGE, modelUsage: {}, permission_denials: [], terminal_reason: 'completed', ...over });

function harness(opts = {}) {
  const frames = [];
  const timers = [];
  let t = 1000;
  const r = createTurnReducer({
    onFrame: (f) => frames.push(f),
    now: () => t,
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: (id) => { timers[id - 1] = null; },
    ...opts,
  });
  const fire = () => { const fns = timers.splice(0).filter(Boolean); for (const fn of fns) fn(); };
  const tick = (ms) => { t += ms; };
  const types = () => frames.map((f) => f.type);
  return { r, frames, fire, tick, types, push: (...evs) => { for (const e of evs) r.push(e); } };
}

test('cumulative session cost: a resumed turn books the difference against the thread\'s last total for that session', async () => {
  await checkRows([
    { name: 'a resumed session books its total minus the baseline, everywhere the turn reports it; sessionCost is the new total', run: () => {
      const h = harness({ costBaseline: { sessionId: SID, usd: 0.05 } });
      h.push(session(), init(), atext('msg_1', 'hi'), result({ total_cost_usd: 0.08 }));
      assert.equal(h.frames.filter((f) => f.type === 'ask-usage').at(-1).costUsd, 0.03, 'the live frame shows the turn, not the session');
      assert.equal(h.r.snapshot().costUsd, 0.03);
      const s = h.r.finish();
      assert.equal(s.costUsd, 0.03);
      assert.deepEqual(s.sessionCost, { sessionId: SID, usd: 0.08 }, 'what the next turn subtracts');
    } },
    { name: 'no baseline, or one for another session (a fresh or replaced session): the whole figure is this turn\'s', run: () => {
      for (const costBaseline of [undefined, null, { sessionId: 'sess-other', usd: 0.05 }, { sessionId: SID, usd: 'x' }]) {
        const h = harness({ costBaseline });
        h.push(init(), result());
        const s = h.r.finish();
        assert.equal(s.costUsd, 0.0234, JSON.stringify(costBaseline));
        assert.deepEqual(s.sessionCost, { sessionId: SID, usd: 0.0234 });
      }
      const exact = harness();
      exact.push(init(), result({ total_cost_usd: 0.07543725 }));
      assert.equal(exact.r.finish().costUsd, 0.07543725, 'nothing subtracted: the CLI figure exactly, never rounded');
    } },
    { name: 'several results in one turn (a re-woken process): each adds only its own share, never the running total again', run: () => {
      const h = harness({ costBaseline: { sessionId: SID, usd: 0.01 } });
      h.push(init(), result({ total_cost_usd: 0.03 }), result({ total_cost_usd: 0.05, origin: { kind: 'task-notification' } }));
      const s = h.r.finish();
      assert.equal(s.costUsd, 0.04);
      assert.deepEqual(s.sessionCost, { sessionId: SID, usd: 0.05 });
    } },
    { name: 'a total below the baseline (a killed process that saved less) books nothing and becomes the baseline', run: () => {
      const h = harness({ costBaseline: { sessionId: SID, usd: 0.5 } });
      h.push(init(), result({ total_cost_usd: 0.2 }), result({ total_cost_usd: 0.25 }));
      const s = h.r.finish();
      assert.equal(s.costUsd, 0.05);
      assert.deepEqual(s.sessionCost, { sessionId: SID, usd: 0.25 });
    } },
    { name: 'an error result below the baseline (a resume that failed before the CLI restored the cost) leaves it', run: () => {
      const h = harness({ costBaseline: { sessionId: SID, usd: 0.5 } });
      h.push(init(), result({ subtype: 'error_during_execution', is_error: true, total_cost_usd: 0 }));
      const s = h.r.finish();
      assert.equal(s.costUsd, 0);
      assert.deepEqual(s.sessionCost, { sessionId: SID, usd: 0.5 }, 'the next turn still subtracts 0.5, never books the session again');
      const later = harness({ costBaseline: s.sessionCost });
      later.push(init(), result({ total_cost_usd: 0.55 }));
      assert.equal(later.r.finish().costUsd, 0.05);
      const watch = sessionCostSeen({ sessionId: SID, usd: 0.5 });
      assert.equal(sessionCostDelta(watch, { cumulativeCost: true, sessionId: SID, costUsd: 0, isError: true }), 0);
      assert.equal(watch.get(SID), 0.5, 'the watchdog keeps it too');
    } },
    { name: 'several results add up to one subtraction: a fresh session\'s last total is booked exactly, never rounded', run: () => {
      const h = harness();
      h.push(init(), result({ total_cost_usd: 0.0123456789 }), result({ total_cost_usd: 0.08018644999999999 }));
      assert.equal(h.r.finish().costUsd, 0.08018644999999999);
    } },
    { name: 'resolveCost re-prices the turn\'s share, not the session total', run: () => {
      const seen = [];
      const h = harness({ costBaseline: { sessionId: SID, usd: 0.05 }, resolveCost: (cli) => { seen.push(cli); return cli * 2; } });
      h.push(init(), result({ total_cost_usd: 0.08 }));
      assert.equal(h.r.finish().costUsd, 0.06);
      assert.deepEqual(seen, [0.03]);
    } },
    { name: 'a cost that is the result\'s own (no cumulative flag, or no session id) stays last-wins; no result → sessionCost null', run: () => {
      const own = harness({ costBaseline: { sessionId: SID, usd: 0.05 } });
      own.push({ type: 'result', text: 'x', isError: false, costUsd: 0.75, sessionId: SID });
      assert.equal(own.r.finish().costUsd, 0.75);
      assert.equal(own.r.snapshot().sessionCost, null);
      const noSid = harness({ costBaseline: { sessionId: SID, usd: 0.05 } });
      noSid.push(init(), result({ session_id: undefined, total_cost_usd: 0.08 }));
      assert.equal(noSid.r.finish().costUsd, 0.08);
      const none = harness({ costBaseline: { sessionId: SID, usd: 0.05 } });
      none.push(init());
      const s = none.r.finish();
      assert.equal(s.costUsd, null);
      assert.equal(s.sessionCost, null);
      } },
    ]);
});

