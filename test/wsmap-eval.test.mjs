import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, formatReport } from '../src/core/workspace-map/eval.mjs';

const edge = (kind, norm) => ({ from: 'web', to: 'api', kind, norm, confidence: 'exact' });
const label = (kind, key, truth) => ({ from: 'web', to: 'api', kind, key, truth });

test('evaluate: a label may name its key as the map stores it', () => {
  const map = { edges: [edge('http', 'http:GET /users/{}'), edge('topic', 'topic:orders')] };
  const r = evaluate(map, { edges: [label('http', 'http:GET /users/{}', true), label('topic', 'topic:orders', true)] });
  assert.deepEqual([r.keys.tp, r.keys.fn, r.labelErrors], [2, 0, []]);
});

test('evaluate: a pair whose only labels are false keys stays unlabelled while another edge of it has no label', () => {
  const map = { edges: [edge('http', 'http:GET /users/{}'), edge('http', 'http:GET /orders')] };
  const one = { edges: [label('http', 'GET /orders', false)] };
  const { pairs } = evaluate(map, one);
  assert.deepEqual([pairs.fp, pairs.unlabelled, pairs.precision], [0, 1, null]);
  assert.equal(evaluate({ edges: [map.edges[1]] }, one).pairs.fp, 1, 'every edge of the pair is false: so is the pair');
});

test('formatReport: control characters in names and keys never reach the terminal', () => {
  const labels = { edges: [{ ...label('other', 'bucket\u001b]0;x\u0007', true), from: 'web\u009b2J\nmissed (0)' }] };
  const report = formatReport(evaluate({ edges: [] }, labels), { workspace: 'Shop\u001b[31m' });
  assert.doesNotMatch(report, /[\0-\x09\x0b-\x1f\x7f-\x9f]/);
  assert.ok(report.includes('\n  [key] web?2J?missed (0) -> api  other  other:bucket?]0;x?\n'), report);
});
