// test/helpers/orchestrator-runners.mjs — what the agent runners a test hands to createOrchestrator have in common.

/** A runner's `outputs`: one entry per output port the node declares (the scheduler routes `res.outputs[port].path`). */
export const outsOf = (ctx) => Object.fromEntries((ctx.ports.outputs || []).map((p) => [p.id, { path: ctx.outputs?.[p.id]?.path ?? null, type: p.type }]));

/** A clarifier that has nothing to ask. */
export const okClarifier = async (ctx) => ({ outputs: outsOf(ctx), verdict: null, summary: '' });
