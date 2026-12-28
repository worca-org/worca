import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execEnvPreflight, execEnvDefaultFallback } from '../src/core/exec-env/harness-exec.mjs';

const host = (nodes) => ({
  execEnvKind: 'remote', state: { execEnv: {} }, opts: {}, claude: {}, _execEnvDefault: true, _execEnvElsewhere: () => [],
  _checkNodes: () => nodes, _execBackend: { title: 'Box', preflight: () => ({ errors: [], warnings: [] }) },
});
const writer = [{ key: 'prReviewCore', meta: { writes: 'outputs' } }];

test('a step that writes only its own outputs steps a saved remote default aside to Local', () => {
  const h = host(writer);
  execEnvDefaultFallback(h);
  assert.equal(h.execEnvKind, 'local');
  assert.match(h.opts.execEnvFallback, /writes only its own outputs \("prReviewCore"\); it runs locally/);
});

test('the preflight refuses a sandbox for it, and leaves a plain workflow alone', () => {
  assert.ok(execEnvPreflight(host(writer)).errors.some((e) => /the step "prReviewCore" writes only its own outputs/.test(e)));
  const plain = host([{ key: 'planner' }]);
  execEnvDefaultFallback(plain);
  assert.equal(plain.execEnvKind, 'remote');
  assert.ok(!execEnvPreflight(plain).errors.some((e) => /writes only/.test(e)));
});
