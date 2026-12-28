import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTurnReducer, normalizeUsage } from '../src/core/ask/events.mjs';
import { checkRows } from './helpers/rows.mjs';

const DIR = fileURLToPath(new URL('./fixtures/ask/', import.meta.url));

function load(name) {
  const frames = readFileSync(join(DIR, `${name}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const meta = JSON.parse(readFileSync(join(DIR, `${name}.meta.json`), 'utf8'));
  return { frames, meta };
}
function replay(name, opts = {}) {
  const { frames, meta } = load(name);
  const out = [];
  const proposals = [];
  const r = createTurnReducer({ onFrame: (f) => out.push(f), onProposal: (p) => proposals.push(p), setTimeout: (fn) => { fn(); return 1; }, clearTimeout: () => {}, ...opts });
  const init = frames.find((f) => f.type === 'system' && f.subtype === 'init');
  if (init) r.push({ type: 'session', sessionId: init.session_id });
  for (const raw of frames) r.push({ type: raw.type, raw });
  return { frames, meta, out, proposals, summary: r.finish(), init, result: [...frames].reverse().find((f) => f.type === 'result') };
}
const mainText = (frames) => {
  const byMsg = new Map();
  for (const f of frames) {
    if (f.type !== 'assistant' || (f.parent_tool_use_id ?? null) !== null) continue;
    const id = f.message?.id ?? '?';
    const texts = (f.message?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text);
    byMsg.set(id, (byMsg.get(id) ?? '') + texts.join(''));
  }
  return [...byMsg.values()].filter(Boolean).join('\n\n');
};

test('replay: plain-text, tool-list-runs and propose-run captures (text/usage/cost, tool block running→done, proposal hook input)', async () => {
  await checkRows([
    { name: 'plain-text: text equals the assistant blocks, usage/cost equal the result frame, no blocks', run: () => {
      const r = replay('plain-text');
      assert.equal(r.summary.text, mainText(r.frames));
      assert.ok(r.summary.text.length > 0);
      assert.deepEqual(r.summary.blocks, []);
      const { ctx, ctxWindow, ...buckets } = r.summary.usage;
      assert.deepEqual(buckets, normalizeUsage(r.result.usage));
      assert.ok(Number.isFinite(ctx) && ctx > 0, 'context fill carries the last main call figure');
      assert.equal(ctxWindow, 200000, 'the real capture reports the main model\'s contextWindow');
      assert.equal(r.summary.costUsd, r.result.total_cost_usd);
      assert.equal(r.summary.status, 'done');
      assert.equal(r.summary.sawAssistant, true);
      const deltas = r.out.filter((f) => f.type === 'ask-delta').map((f) => f.text).join('');
      assert.ok(deltas.length > 0, 'text deltas streamed (--include-partial-messages)');
      assert.ok(r.out.some((f) => f.type === 'ask-usage' && f.costUsd === r.result.total_cost_usd));
    } },
    { name: 'tool-list-runs: one tool block, running then done, input from the fixture', run: () => {
      const r = replay('tool-list-runs');
      const tools = r.summary.blocks.filter((b) => b.kind === 'tool');
      assert.equal(tools.length, 1);
      assert.equal(tools[0].name, 'mcp__worca__list_runs');
      assert.equal(tools[0].status, 'done');
      assert.ok(tools[0].durationMs >= 0);
      const use = r.frames.flatMap((f) => (f.type === 'assistant' && (f.parent_tool_use_id ?? null) === null ? f.message.content : [])).find((c) => c.type === 'tool_use');
      assert.deepEqual(tools[0].input, use.input);
      const blockFrames = r.out.filter((f) => f.type === 'ask-block' && f.block.id === tools[0].id).map((f) => f.block.status);
      assert.deepEqual(blockFrames, ['running', 'done']);
    } },
    { name: 'propose-run: the tool block and the proposal hook with the full input', run: () => {
      const r = replay('propose-run');
      const p = r.summary.blocks.find((b) => b.kind === 'tool' && b.name === 'mcp__worca__propose_run');
      assert.ok(p);
      assert.equal(p.status, 'done');
      assert.equal(r.proposals.length, 1);
      assert.equal(r.proposals[0].childOk, true);
      assert.equal(r.proposals[0].input.workflowId, 'wf_default');
      assert.equal(r.proposals[0].input.guardrailsId, 'normal');
      assert.match(r.proposals[0].input.projectKey, /^[a-z0-9][a-z0-9-]*-[0-9a-f]{8}$/);
    } },
  ]);
});
