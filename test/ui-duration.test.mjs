// test/ui-duration.test.mjs
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { checkRows } from './helpers/rows.mjs';
import { durByNode } from '../ui/public/runs/step-model.mjs';

const app = useSharedApp({ before, beforeEach, after });
const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });

const KEY = 'proj-a1b2c3d4';
/** The page of a saved run with this state (#history/<key>/<id>). */
async function openSaved(state) {
  const id = app.uid('p');
  const row = { id, projectKey: KEY, title: 'Run', status: 'done', startedAt: '2026-01-01T00:00:00Z', totalActiveMs: state.totalActiveMs, elapsedMs: state.elapsedMs ?? null };
  const detail = { state: { id, title: 'Run', status: 'done', startedAt: row.startedAt, steps: [], ...state } };
  await app.fresh({
    // The detail URL shares the /api/history prefix: match it first.
    fetchHandler: (url) => (url.endsWith(`/api/history/${KEY}/${id}`) ? ok(detail)
      : url.endsWith('/api/history') ? ok({ pipelines: [row], live: [] }) : null),
  });
  app.go(`history/${KEY}/${id}`);
  await app.settle(5);
  return app;
}

// The Progress card's numerals (Time · Cost · Changes, run page restyle run 06): { id: value }.
const factTiles = (window) => Object.fromEntries(
  [...window.document.querySelectorAll('#hist-detail .rov-lead .rov-nums > .rov-num')]
    .map((n) => [n.dataset.num, n.querySelector('dd.rov-num-v').dataset.text]));

test('duration: the saved run\'s glance shows the total active time; durByNode buckets per nodeId', async () => {
  await checkRows([
    { name: 'the saved run shows the total pipeline duration in its glance facts', run: async () => {
      const ctx = await openSaved({ totalActiveMs: 83_000 });
      assert.equal(factTiles(ctx.window).time, '1m 23s');
    } },
    { name: 'durByNode buckets per nodeId; a row with no nodeId has nothing to bucket onto', run: () => {
      const a = durByNode([{ nodeId: 's1_0', phase: 'refiner', activeMs: 1500, runningSince: null }], 0, false);
      assert.equal(a['s1_0'], 1500);
      // The v1 phase->node fallback died with the v1 manifest.
      assert.deepEqual(durByNode([{ phase: 'refine', activeMs: 800, runningSince: null }], 0, false), {});
    } },
  ]);
});

// ── The run time is the saved elapsed clock; the summed step time is not shown on run cards ──
const hdDur = (window) => window.document.querySelector('#hist-detail .hd-meta .hd-dur').textContent;
const timeItem = (window) => window.document.querySelector('#hist-detail .rov-lead .rov-nums > .rov-num[data-num="time"]');
/** The Time numeral's tooltip, or null when it has none. */
const timeTip = (window) => timeItem(window).getAttribute('title');

test('History shows the saved elapsed time in header and Time numeral', async () => {
  const ctx = await openSaved({ totalActiveMs: 200_000, elapsedMs: 83_000 });
  assert.equal(factTiles(ctx.window).time, '1m 23s', 'the numeral reads elapsed, not the 3m 20s sum');
  assert.equal(hdDur(ctx.window), '1m 23s', 'the header reads the same figure');
});

test('History: a parallel run shows only the Time numeral, no agent time', async () => {
  const ctx = await openSaved({ totalActiveMs: 200_000, elapsedMs: 83_000 });
  assert.equal(factTiles(ctx.window).time, '1m 23s', 'the summed time (3m 20s) is larger than the run time');
  assert.deepEqual(Object.keys(factTiles(ctx.window)), ['time', 'cost'], 'no agent time numeral');
  assert.equal(timeItem(ctx.window).querySelector('dd.rov-num-v').classList.contains('rov-time'), false, 'a saved run does not tick');
  assert.equal(ctx.window.document.querySelector('#hist-detail .rov-nums > .rov-num[title]'), null, 'no tooltip');
});

test('a run without an elapsed figure shows its summed time and no agent time tooltip', async () => {
  const ctx = await openSaved({ totalActiveMs: 83_000, elapsedMs: null });
  assert.equal(factTiles(ctx.window).time, '1m 23s');
  assert.equal(hdDur(ctx.window), '1m 23s');
  assert.equal(timeTip(ctx.window), null);
});
