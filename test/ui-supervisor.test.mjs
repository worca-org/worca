import { test } from 'node:test';
import assert from 'node:assert/strict';
import { superviseUi } from '../src/core/ui-supervisor.mjs';
import { UPDATE_EXIT_CODE } from '../src/core/ui-update.mjs';

function rig({ exits, install = async () => ({ ok: true, output: '' }), record = { state: 'requested', from: '1.14.0', to: '1.15.0', port: 4317 } }) {
  const starts = []; const writes = []; let rec = record;
  return {
    starts, writes, get rec() { return rec; },
    opts: {
      startServer: async () => { starts.push(rec?.state ?? null); return exits.shift() ?? 0; },
      install: async (v, o) => { writes.push({ install: v }); return install(v, o); },
      readRecord: () => rec,
      writeRecord: (r) => { rec = r; writes.push(r.state); },
      log: () => {},
      now: () => '2026-10-23T12:00:00.000Z',
    },
  };
}

test('update: install, then start the server again (new code), then return its exit', async () => {
  const r = rig({ exits: [UPDATE_EXIT_CODE, 0] });
  assert.equal(await superviseUi(r.opts), 0);
  assert.deepEqual(r.writes, ['installing', { install: '1.15.0' }, 'installed']);
  assert.equal(r.starts.length, 2);
  assert.equal(r.rec.autoRestart, true);
});

test('install failure: records reason + output, starts the previous version again', async () => {
  const r = rig({ exits: [UPDATE_EXIT_CODE, 0], install: async () => ({ ok: false, reason: 'npm could not write to /x (EACCES)', output: 'npm error code EACCES' }) });
  assert.equal(await superviseUi(r.opts), 0);
  assert.equal(r.rec.state, 'failed');
  assert.equal(r.rec.reason, 'npm could not write to /x (EACCES)');
  assert.equal(r.rec.output, 'npm error code EACCES');
  assert.equal(r.starts.length, 2, 'the old server starts again');
});

test('exit 75 with no valid request restarts as-is, without npm; a junk version is never installed', async () => {
  for (const record of [null, { state: 'installing', to: '1.15.0' }, { state: 'requested', to: '1.15.0; rm -rf /' }]) {
    const r = rig({ exits: [UPDATE_EXIT_CODE, 0], record });
    assert.equal(await superviseUi(r.opts), 0);
    assert.equal(r.writes.some((w) => w.install), false);
    assert.equal(r.starts.length, 2);
  }
});

