import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCodexNormalizer, estimateCodexCostUsd } from '../src/core/engines/codex.mjs';

const FIX = new URL('./fixtures/codex/', import.meta.url);
const frames = (name) => readFileSync(new URL(name, FIX), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

function replay(name, opts = {}) {
  const n = createCodexNormalizer(opts);
  const events = frames(name).flatMap((f) => n.push(f));
  return { events, final: n.finish() };
}

test('a resumed thread charges only the delta over the stored cumulative usage', () => {
  const prior = { input: 35101, cached: 28544, cacheWrite: 0, output: 139, reasoning: 0 };
  const { events, final } = replay('exec-resume.jsonl', { model: 'gpt-5.5', priorUsage: prior });
  const result = events.find((e) => e.type === 'result');
  assert.deepEqual(result.usage, { input_tokens: (56809 - 35101) - (45952 - 28544), cache_read_input_tokens: 45952 - 28544, cache_creation_input_tokens: 0, output_tokens: 5 });
  assert.equal(result.costUsd, estimateCodexCostUsd('gpt-5.5', { input: 56809 - 35101, cached: 45952 - 28544, output: 5 }));
  assert.deepEqual(final.cumulativeUsage, { input: 56809, cached: 45952, cacheWrite: 0, output: 144, reasoning: 0 });
});

test('estimateCodexCostUsd: cached input at a tenth (or the row\'s own rate), reasoning not double-billed, unknown model null', () => {
  const c = estimateCodexCostUsd('gpt-5.5', { input: 1_000_000, cached: 0, output: 0 });
  assert.equal(c, 5);
  assert.equal(estimateCodexCostUsd('gpt-5.5', { input: 1_000_000, cached: 1_000_000, output: 0 }), 0.5);
  assert.equal(estimateCodexCostUsd('gpt-5.5', { input: 0, cached: 0, output: 1_000_000, reasoning: 1_000_000 }), 30);
  assert.equal(estimateCodexCostUsd('gpt-6.1-sol', { input: 1_000_000, cached: 1_000_000, output: 0 }), 0.1);
  assert.equal(estimateCodexCostUsd('mystery', { input: 1, cached: 0, output: 1 }), null);
  assert.equal(estimateCodexCostUsd(undefined, { input: 1, cached: 0, output: 1 }), null);
});
