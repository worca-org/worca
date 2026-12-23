import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rm, readFile, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  DIRECTIONS_FILE, DIRECTION_MAX_CHARS, appendDirection, appendConsumption, appendDelivery, readDirections, pendingDirections,
  directionStates, renderDirectionsBlock,
} from '../src/core/directions.mjs';
import { tmpDir } from './helpers/tmp.mjs';

async function withDir(fn) {
  const dir = tmpDir('worca-dir-');
  try { await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

test('append + read-back: ids are unique, records carry ts/source/text', () => withDir(async (dir) => {
  const a = await appendDirection(dir, { text: 'cut the roadmap section', source: 'ui' });
  const b = await appendDirection(dir, { text: 'accent is too pale', source: 'chat:telegram' });
  assert.notEqual(a.id, b.id);
  assert.match(a.id, /^d[a-z0-9]{6,}$/);
  const parsed = await readDirections(dir);
  assert.deepEqual(parsed.directions.map((d) => d.text), ['cut the roadmap section', 'accent is too pale']);
  assert.equal(parsed.malformed, 0);
  assert.equal(pendingDirections(parsed).length, 2);
}));

test('a direction holds 4000 characters: a longer text is cut there, a text of that length is kept whole', () => withDir(async (dir) => {
  assert.equal(DIRECTION_MAX_CHARS, 4000);
  assert.equal((await appendDirection(dir, { text: 'x'.repeat(4001), source: 'ui' })).text, 'x'.repeat(4000));
  assert.equal((await appendDirection(dir, { text: 'y'.repeat(4000), source: 'ui' })).text, 'y'.repeat(4000));
}));

test('a consumption record removes the direction from pending; unknown ids are ignored', () => withDir(async (dir) => {
  const a = await appendDirection(dir, { text: 'x', source: 'ui' });
  await appendDirection(dir, { text: 'y', source: 'ui' });
  await appendConsumption(dir, { id: a.id, consumedBy: 'x:n_build:2' });
  await appendConsumption(dir, { id: 'd_nope', consumedBy: 'x:n_build:2' });
  const parsed = await readDirections(dir);
  assert.deepEqual(pendingDirections(parsed).map((d) => d.text), ['y']);
  assert.deepEqual(parsed.consumed.get(a.id), ['x:n_build:2']);
}));

test('a torn/malformed line is skipped and counted, never thrown', () => withDir(async (dir) => {
  await appendDirection(dir, { text: 'ok', source: 'ui' });
  await appendFile(join(dir, DIRECTIONS_FILE), '{"id":"d1","ts":', 'utf8');
  const parsed = await readDirections(dir);
  assert.equal(parsed.directions.length, 1);
  assert.equal(parsed.malformed, 1);
}));

test('missing file reads as empty; the prompt block is "" when nothing is pending', () => withDir(async (dir) => {
  const parsed = await readDirections(dir);
  assert.deepEqual(parsed.directions, []);
  assert.equal(renderDirectionsBlock([], 'x:n_a:1'), '');
  const block = renderDirectionsBlock([{ id: 'd1', ts: '2026-09-15T10:22:31Z', source: 'ui', text: 'cut the roadmap' }], 'x:n_build:2');
  assert.match(block, /^## New directions since the last step/m);
  assert.match(block, /- \*\*d1\*\* \(ui, 2026-09-15T10:22:31Z\): cut the roadmap/);
  assert.match(block, /"consumedBy":"x:n_build:2"/);
}));

// ROUND 3, F4. THE SETTLE WINDOW. postDirection gates on the DB ROW, but a
// terminal run sets its in-memory status first and only persists after
// _finalizeDirections has already computed the done summary: for that whole window
// (a readFile, sometimes an appendAudit) the row still reads `running`, the route
// answered 201, and the record landed in directions.ndjson where nothing would
// ever read it — `pending` was already empty, so chat, the CLI and the audit all
// reported nothing. A write nobody reads and nobody is told about is worse than a
// refusal, and every caller already renders RUN_FINISHED.
test('direct() refuses once the run has settled, even before the row is persisted', async () => {
  const { RunHarness } = await import('../src/core/run-harness.mjs');
  const dir = tmpDir('worca-settle-');
  try {
    const harness = Object.create(RunHarness.prototype);
    harness.pipeline = { dir, id: 'pipe-settle01' };

    for (const status of ['done', 'error', 'stopped']) {
      harness.state = { status };
      await assert.rejects(
        () => harness.direct('cut the roadmap slide'),
        (e) => e.code === 'RUN_FINISHED',
        `a direction was accepted for a ${status} run`,
      );
    }
    // Nothing was written for any of them.
    assert.deepEqual((await readDirections(dir)).directions, [], 'a refused direction still hit the inbox');

    // `paused` is NOT closed — replaying the inbox on resume is the whole point —
    // so it must get past the guard. (It then fails deeper, on the un-wired
    // harness; what matters is that it is not RUN_FINISHED.)
    harness.state = { status: 'paused' };
    await harness.direct('still readable').catch((e) => {
      assert.notEqual(e.code, 'RUN_FINISHED', 'a paused run must still take a direction');
    });
    assert.equal((await readDirections(dir)).directions.length, 1, 'the paused run did not record it');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// Delivery records and the per-direction states the Ask chat reads.
test('appendDelivery round-trips; a delivery is not malformed and consumption times are kept', () => withDir(async (dir) => {
  const a = await appendDirection(dir, { text: 'x', source: 'ui' });
  const rec = await appendDelivery(dir, { id: a.id, deliveredTo: 'x:n_build:2' });
  assert.equal(rec.deliveredTo, 'x:n_build:2');
  await appendConsumption(dir, { id: a.id, consumedBy: 'x:n_build:2' });
  const parsed = await readDirections(dir);
  assert.equal(parsed.malformed, 0);
  assert.deepEqual(parsed.directions.map((d) => d.id), [a.id]);
  assert.deepEqual(parsed.consumed.get(a.id), ['x:n_build:2']);
  assert.equal(parsed.deliveries.get(a.id).length, 1);
  assert.equal(parsed.deliveries.get(a.id)[0].to, 'x:n_build:2');
  assert.match(parsed.deliveries.get(a.id)[0].at, /^\d{4}-/);
  assert.equal(parsed.consumptions.get(a.id)[0].by, 'x:n_build:2');
  assert.match(parsed.consumptions.get(a.id)[0].at, /^\d{4}-/);
}));

test('a delivered but unconsumed direction is still pending', () => withDir(async (dir) => {
  const a = await appendDirection(dir, { text: 'x', source: 'ui' });
  await appendDelivery(dir, { id: a.id, deliveredTo: 'x:n_build:2' });
  assert.deepEqual(pendingDirections(await readDirections(dir)).map((d) => d.id), [a.id]);
}));

test('directionStates: sent, delivered, consumed, several deliveries, old consumption, impossible times', () => {
  const t = (s) => `2026-09-15T10:${s}:00.000Z`;
  const now = Date.parse(t('30'));
  const parsed = {
    directions: [
      { id: 'd1', ts: t('00'), source: 'ui', text: 'one' },
      { id: 'd2', ts: t('01'), source: 'ui', text: 'two' },
      { id: 'd3', ts: t('02'), source: 'cli', text: 'three' },
      { id: 'd4', ts: t('03'), source: 'ui', text: 'four' },
      { id: 'd5', ts: t('04'), source: 'ui', text: 'five' },
      { id: 'd6', ts: t('05'), source: 'ui', text: 'six' },
    ],
    consumed: new Map(),
    deliveries: new Map([
      ['d2', [{ to: 'x:n_a:1', at: t('10') }]],
      ['d3', [{ to: 'x:n_a:1', at: t('10') }, { to: 'x:n_b:1', at: t('11') }]],
      ['d5', [{ to: 'x:n_a:1', at: t('10') }]],
    ]),
    consumptions: new Map([
      ['d3', [{ by: 'x:n_a:1', at: t('12') }]],
      ['d4', [{ by: 'x:n_a:1', at: t('13') }]],
      ['d5', [{ by: 'x:n_a:1', at: t('00') }]],
      ['d6', [{ by: 'x:n_a:1', at: '2026-09-15T12:00:00.000Z' }]],
    ]),
  };
  const st = directionStates(parsed, { now });
  assert.deepEqual(st.map((s) => s.state), ['sent', 'delivered', 'consumed', 'consumed', 'consumed', 'consumed']);
  assert.deepEqual([st[0].sentAt, st[0].deliveredAt, st[0].consumedAt], [t('00'), null, null]);
  assert.deepEqual([st[1].deliveredAt, st[1].deliveredTo, st[1].deliveries], [t('10'), 'x:n_a:1', 1]);
  assert.deepEqual([st[2].deliveries, st[2].consumedAt, st[2].consumedBy], [2, t('12'), 'x:n_a:1']);
  assert.equal(st[3].deliveredAt, null, 'an older run has no delivery record');
  assert.equal(st[3].consumedAt, t('13'));
  assert.equal(st[4].consumedAt, null, 'consumed before it was sent');
  assert.equal(st[5].consumedAt, null, 'consumed in the future');
  // the agent's own string never passes through: Date.parse takes free text in parentheses
  const sneaky = directionStates({ directions: [{ id: 'dx', ts: t('00'), source: 'ui', text: 'x' }], consumed: new Map(),
    consumptions: new Map([['dx', [{ by: 'x:n_a:1', at: 'Sep 15 2026 10:20:00 GMT (note ghp_secret)' }]]]) }, { now });
  assert.equal(sneaky[0].consumedAt, '2026-09-15T10:20:00.000Z');
  assert.equal(st[5].state, 'consumed');
  assert.equal(st[0].source, 'ui');
  assert.equal(st[2].text, 'three');
});

test('directionStates: sentAt and deliveredAt are ISO times; free text, objects and a huge ts are null', () => {
  const t = '2026-09-15T10:00:00.000Z';
  const parsed = {
    directions: [
      { id: 'd1', ts: `Sep 15 2026 10:00:00 GMT (note ghp_secret)`, source: 'ui', text: 'a' },
      { id: 'd2', ts: 'x'.repeat(70_000), source: 'ui', text: 'b' },
      { id: 'd3', ts: t, source: 'ui', text: 'c' },
    ],
    consumed: new Map(),
    deliveries: new Map([['d3', [{ to: 'x:n:1', at: `Sep 15 2026 10:05:00 GMT (note ghp_secret)` }]], ['d2', [{ to: 'x:n:1', at: 'y'.repeat(70_000) }]]]),
  };
  const st = directionStates(parsed, { now: Date.parse(t) });
  assert.equal(st[0].sentAt, t);
  assert.equal(st[1].sentAt, null);
  assert.equal(st[1].deliveredAt, null);
  assert.equal(st[2].deliveredAt, '2026-09-15T10:05:00.000Z');
  assert.ok(!JSON.stringify(st).includes('ghp_secret'));
});

test('readDirections: an object ts or source in the ledger reads as null / unknown', () => withDir(async (dir) => {
  await appendFile(join(dir, DIRECTIONS_FILE), JSON.stringify({ id: 'd1', ts: { a: 1 }, source: { b: 'ghp_x' }, text: 'hi' }) + '\n');
  const { directions } = await readDirections(dir);
  assert.deepEqual([directions[0].ts, directions[0].source], [null, 'unknown']);
}));

test('a ledger line without its trailing newline is not glued to the next record', () => withDir(async (dir) => {
  const a = await appendDirection(dir, { text: 'one' });
  const b = await appendDirection(dir, { text: 'two' });
  await appendFile(join(dir, DIRECTIONS_FILE), JSON.stringify({ id: a.id, ts: a.ts, consumedBy: 'x:n_a:1' }));   // the agent's line, no newline
  await appendDelivery(dir, { id: b.id, deliveredTo: 'x:n_b:1' });
  const parsed = await readDirections(dir);
  assert.equal(parsed.malformed, 0);
  assert.deepEqual(pendingDirections(parsed).map((d) => d.id), [b.id]);
  assert.equal(parsed.deliveries.get(b.id)?.length, 1);
}));
