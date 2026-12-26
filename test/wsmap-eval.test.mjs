import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluate, formatReport } from '../src/core/workspace-map/eval.mjs';
import { main, USAGE } from '../tools/workspace-map-eval.mjs';
import { tmpDir } from './helpers/tmp.mjs';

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

test('workspace-map-eval --init refuses a labels file that is there and keeps the answers a person filled in', async () => {
  const dir = tmpDir('worca-wsmap-eval-');
  const [map, labels] = [join(dir, 'map.json'), join(dir, 'labels.json')];
  writeFileSync(map, JSON.stringify({ members: [], edges: [edge('http', 'http:GET /orders')] }));
  const said = [];
  const io = { out: { write() {} }, err: { write: (t) => said.push(t) } };
  assert.equal(await main(['--map', map, '--init', labels], io), 0);
  const filledIn = readFileSync(labels, 'utf8').replace('"truth": null', '"truth": true');
  assert.match(filledIn, /"truth": true/);
  writeFileSync(labels, filledIn);
  assert.equal(await main(['--map', map, '--init', labels], io), 2);
  assert.equal(readFileSync(labels, 'utf8'), filledIn);
  assert.deepEqual(said, [`--init: ${labels} exists; choose another path\n`]);
});

test('workspace-map-eval started through a linked folder runs and prints its usage', () => {
  const link = join(tmpDir('worca-wsmap-eval-'), 'worca');
  symlinkSync(fileURLToPath(new URL('..', import.meta.url)), link, process.platform === 'win32' ? 'junction' : 'dir');
  const r = spawnSync(process.execPath, [join(link, 'tools', 'workspace-map-eval.mjs')], { encoding: 'utf8' });
  assert.deepEqual([r.status, r.stderr.includes(USAGE)], [2, true], r.stderr);
});
