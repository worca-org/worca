// test/helpers/orchestrator-runners.mjs — what the agent runners a test hands to createOrchestrator have in common.

/** A runner's `outputs`: one entry per output port the node declares (the scheduler routes `res.outputs[port].path`). */
export const outsOf = (ctx) => Object.fromEntries((ctx.ports.outputs || []).map((p) => [p.id, { path: ctx.outputs?.[p.id]?.path ?? null, type: p.type }]));

/** A clarifier that has nothing to ask. */
export const okClarifier = async (ctx) => ({ outputs: outsOf(ctx), verdict: null, summary: '' });

/** A producer that emits a session id, asks for a pause ONCE, then hangs until aborted; resumed, it finishes. `seen`
 *  remembers across the two runs: `paused`, the paused `executionId`, and what each `resumed` execution was given.
 *  `session: false`: the pause comes before the engine named its session, so the resume starts the step anew. */
export function pausingOnce(getOrch, seen, { session = true } = {}) {
  seen.resumed ??= [];
  return async (ctx) => {
    if (session) ctx.onEvent({ type: 'session', sessionId: `sess-${ctx.executionId}` });
    if (seen.paused) {
      seen.resumed.push({ executionId: ctx.executionId, resume: ctx.resumeSessionId || null });
      return { outputs: outsOf(ctx), verdict: null, summary: 'ok' };
    }
    seen.paused = true;
    seen.executionId = ctx.executionId;
    queueMicrotask(() => getOrch().pause());
    return new Promise((_r, rej) => {
      const onAbort = () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); };
      if (ctx.signal.aborted) onAbort();
      else ctx.signal.addEventListener('abort', onAbort, { once: true });
    });
  };
}
