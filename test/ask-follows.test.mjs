// test/ask-follows.test.mjs — what a chat follows (chat flow plan C10, D10, D13): one card per followed run or sequence,
// keyed so a card never moves, live ones first, the three newest ended ones kept. Pure: links, views and rows are plain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FOLLOWS_ENDED_KEPT, FOLLOWS_MAX, followsOf } from '../src/core/ask/follows.mjs';

const T = (n) => new Date(Date.UTC(2026, 11, 5, 10, 0, n)).toISOString();
const link = (runId, at, over = {}) => ({ threadId: 'ath_000000000001', runId, pipelineId: null, cardId: null, status: null,
  phase: null, commentIds: [], origin: 'track', createdAt: T(at), ...over });
const seq = (id, at, over = {}) => ({ id, title: `Sequence ${id}`, state: 'working', done: 0, total: 2,
  members: [{ position: 1, title: 'One', state: 'working', run: 'e0000101', dependsOn: [], attempts: 0 },
    { position: 2, title: 'Two', state: 'waiting', run: null, dependsOn: [], attempts: 0 }],
  pr: { open: 'none', mode: 'one', url: null }, sourceBranch: 'main', projectKey: 'acme-0000', askThreadId: 'ath_000000000001',
  askCardId: null, stop: null, canceledAt: null, endedAt: null, createdAt: T(at), ...over });
/** The probes: `rows` by pipeline id, the live set by live id or pipeline id. */
function follows({ links = [], sequences = [], rows = {}, live = [] } = {}) {
  const liveSet = new Set(live);
  return followsOf({
    links, sequences,
    runOf: (l) => (l.pipelineId && Object.hasOwn(rows, l.pipelineId) ? rows[l.pipelineId] : null),
    isLive: ({ id, pipelineId }) => liveSet.has(id) || (!!pipelineId && liveSet.has(pipelineId)),
  });
}
const keys = (fs) => fs.map((f) => f.key);

test('the limits', () => {
  assert.equal(FOLLOWS_ENDED_KEPT, 3);
  assert.equal(FOLLOWS_MAX, 12);
});

test('a follow of a run, of a card, of a sequence: its shape', () => {
  const fs = follows({
    links: [link('e0000001', 1, { pipelineId: 'e0000001', status: 'running' }),
      link('uuid-card', 2, { cardId: 'card_00000001', pipelineId: 'e0000002', origin: 'card', status: 'running' })],
    sequences: [seq('seq_0123456789ab', 3, { askCardId: 'card_00000009' })],
    rows: { e0000001: { title: 'Fix the seats', status: 'running', project: 'acme' }, e0000002: { title: 'Invites', status: 'running', project: null } },
    live: ['e0000001', 'uuid-card'],
  });
  assert.deepEqual(fs, [
    { key: 'run:e0000001', kind: 'run', run: 'e0000001', liveId: 'e0000001', sequence: null, title: 'Fix the seats', project: 'acme',
      origin: 'track', cardId: null, ended: false, at: T(1) },
    { key: 'card:card_00000001', kind: 'run', run: 'e0000002', liveId: 'uuid-card', sequence: null, title: 'Invites', project: null,
      origin: 'card', cardId: 'card_00000001', ended: false, at: T(2) },
    { key: 'seq:seq_0123456789ab', kind: 'sequence', run: null, liveId: null, sequence: 'seq_0123456789ab',
      title: 'Sequence seq_0123456789ab', project: null, origin: 'sequence', cardId: 'card_00000009', ended: false, at: T(3) },
  ]);
});

test("a sequence is listed once, and none of its members' links is, the old link of a retried member included", () => {
  const fs = follows({
    links: [
      link('uuid-old', 1, { pipelineId: 'e0000101', origin: 'sequence', status: 'error' }),     // the retried member's old run
      link('uuid-new', 2, { pipelineId: 'e0000102', origin: 'sequence', status: 'running' }),   // its new run
      link('uuid-two', 3, { pipelineId: 'e0000103', origin: 'sequence', status: 'running' }),
      link('uuid-card', 4, { cardId: 'card_00000001', origin: 'card', status: 'running' }),
    ],
    sequences: [seq('seq_0123456789ab', 0)],
    rows: { e0000101: { title: 'One', status: 'error' }, e0000102: { title: 'One', status: 'running' } },
    live: ['uuid-new', 'uuid-two', 'uuid-card'],
  });
  assert.deepEqual(keys(fs), ['seq:seq_0123456789ab', 'card:card_00000001']);
});

test('live ones first, oldest first', () => {
  const fs = follows({
    links: [link('a', 1, { pipelineId: 'a0000001' }), link('b', 2, { pipelineId: 'b0000001' }), link('c', 3, { pipelineId: 'c0000001' })],
    sequences: [seq('seq_000000000001', 0), seq('seq_000000000002', 4, { state: 'done' })],
    rows: { a0000001: { title: 'A', status: 'running' }, b0000001: { title: 'B', status: 'done' }, c0000001: { title: 'C', status: 'running' } },
    live: ['a', 'c'],
  });
  assert.deepEqual(keys(fs), ['seq:seq_000000000001', 'run:a0000001', 'run:c0000001', 'seq:seq_000000000002', 'run:b0000001']);
  assert.deepEqual(fs.map((f) => f.ended), [false, false, false, true, true]);
});

test('of six ended, the three newest stay, newest first', () => {
  const ids = [1, 2, 3, 4, 5, 6].map((i) => `e000000${i}`);
  const fs = follows({
    links: ids.map((id, i) => link(id, i + 1, { pipelineId: id })),
    rows: Object.fromEntries(ids.map((id) => [id, { title: id, status: 'done' }])),
    live: [],
  });
  assert.deepEqual(keys(fs), ['run:e0000006', 'run:e0000005', 'run:e0000004']);
});

test('never more than 12', () => {
  const ids = Array.from({ length: 15 }, (_, i) => `f00000${String(i).padStart(2, '0')}`);
  const fs = follows({
    links: ids.map((id, i) => link(id, i + 1, { pipelineId: id })),
    rows: Object.fromEntries(ids.map((id) => [id, { title: id, status: 'running' }])),
    live: ids,
  });
  assert.equal(fs.length, 12);
  assert.deepEqual(keys(fs), ids.slice(0, 12).map((id) => `run:${id}`), 'the oldest live ones');
  // Live ones fill the column: no ended one is kept past the cap.
  const more = follows({
    links: [...ids.map((id, i) => link(id, i + 1, { pipelineId: id })), link('g0000001', 30, { pipelineId: 'g0000001' })],
    rows: { ...Object.fromEntries(ids.map((id) => [id, { title: id, status: 'running' }])), g0000001: { title: 'g', status: 'done' } },
    live: ids,
  });
  assert.equal(more.length, 12);
  assert.ok(!keys(more).includes('run:g0000001'));
});

test('a sequence with no run yet is listed', () => {
  const v = seq('seq_00000000000a', 1, { state: 'waiting', members: [
    { position: 1, title: 'One', state: 'waiting', run: null, dependsOn: [], attempts: 0 },
    { position: 2, title: 'Two', state: 'waiting', run: null, dependsOn: [], attempts: 0 }] });
  const fs = follows({ sequences: [v] });
  assert.deepEqual(keys(fs), ['seq:seq_00000000000a']);
  assert.equal(fs[0].ended, false);
});

test("a card's follow keeps its key when its run gets a pipeline id, and when it is resumed under a new live id", () => {
  const first = follows({ links: [link('uuid-1', 1, { cardId: 'card_00000001', origin: 'card', status: 'starting' })], live: ['uuid-1'] });
  assert.equal(first[0].key, 'card:card_00000001');
  assert.equal(first[0].run, null);
  assert.equal(first[0].liveId, 'uuid-1');
  const named = follows({ links: [link('uuid-1', 1, { cardId: 'card_00000001', origin: 'card', pipelineId: 'e0000001' })],
    rows: { e0000001: { title: 'Seats', status: 'running' } }, live: ['uuid-1'] });
  assert.equal(named[0].key, 'card:card_00000001');
  assert.equal(named[0].run, 'e0000001');
  const resumed = follows({ links: [link('uuid-2', 1, { cardId: 'card_00000001', origin: 'card', pipelineId: 'e0000001' })],
    rows: { e0000001: { title: 'Seats', status: 'running' } }, live: ['uuid-2'] });
  assert.equal(resumed[0].key, 'card:card_00000001');
  assert.equal(resumed[0].liveId, 'uuid-2');
  // A tracked run is keyed by its pipeline id, which a resume keeps.
  const tracked = follows({ links: [link('uuid-9', 1, { pipelineId: 'e0000009' })], rows: { e0000009: { title: 'T', status: 'running' } },
    live: ['uuid-9'] });
  assert.equal(tracked[0].key, 'run:e0000009');
});

test('a failed run is ended, a paused one is not; a stopped sequence is not, a done or canceled one is', () => {
  const fs = follows({
    links: ['error', 'paused', 'stopped', 'done', 'interrupted'].map((s, i) => link(`r${i}`, i + 1, { pipelineId: `e000000${i}` })),
    rows: { e0000000: { title: 'a', status: 'error' }, e0000001: { title: 'b', status: 'paused' }, e0000002: { title: 'c', status: 'stopped' },
      e0000003: { title: 'd', status: 'done' }, e0000004: { title: 'e', status: 'interrupted' } },
  });
  const ended = Object.fromEntries(fs.map((f) => [f.title, f.ended]));
  assert.deepEqual(ended, { a: true, b: false, c: true, d: true, e: false });
  const finishing = follows({ links: [link('r0', 1, { pipelineId: 'e0000000' })], rows: { e0000000: { title: 'a', status: 'done' } },
    live: ['e0000000'] });
  assert.equal(finishing[0].ended, false, 'a done run still committing its work is live');
  const seqs = follows({ sequences: [seq('seq_000000000001', 1, { state: 'stopped' }), seq('seq_000000000002', 2, { state: 'done' }),
    seq('seq_000000000003', 3, { state: 'canceled' }), seq('seq_000000000004', 4, { state: 'needs-you' })] });
  assert.deepEqual(Object.fromEntries(seqs.map((f) => [f.sequence, f.ended])),
    { seq_000000000001: false, seq_000000000002: true, seq_000000000003: true, seq_000000000004: false });
});

test('a link with no row yet goes by its own status', () => {
  const fs = follows({
    links: [link('uuid-a', 1, { status: 'error' }), link('uuid-b', 2, { status: 'running' }), link('uuid-c', 3, { status: 'stopped' })],
    live: ['uuid-a', 'uuid-b', 'uuid-c'],
  });
  assert.deepEqual(Object.fromEntries(fs.map((f) => [f.liveId, f.ended])), { 'uuid-a': true, 'uuid-b': false, 'uuid-c': true });
  assert.equal(fs.find((f) => f.liveId === 'uuid-b').key, 'run:uuid-b', 'no pipeline id yet: keyed by its live id');
});

test('a link whose run is gone is ended', () => {
  const fs = follows({ links: [link('uuid-a', 1, { status: 'running' }), link('uuid-b', 2, { status: null })], live: [] });
  assert.deepEqual(fs.map((f) => f.ended), [true, true]);
  assert.equal(fs[0].title, 'Run', 'no row: a plain title');
});

test('the live probe is asked with the live id and the pipeline id', () => {
  const asked = [];
  followsOf({ links: [link('uuid-a', 1, { pipelineId: 'e0000001' })], sequences: [], runOf: () => null,
    isLive: (q) => { asked.push(q); return true; } });
  assert.deepEqual(asked, [{ id: 'uuid-a', pipelineId: 'e0000001' }]);
});
