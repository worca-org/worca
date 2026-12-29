import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { getDb } from '../src/core/db.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import * as claims from '../src/core/runs/run-ownership.mjs';
const { claimPausedForStop, claimForResume, claimForArchive, dropArchiveClaim } = claims;

useTempHome(after);

const rowOf = (id) => ({ ...getDb().prepare('SELECT status, resume_point FROM pipelines WHERE id = ?').get(id) });
function seed(id, status, { archived = false } = {}) {
  seedPipelineRow({ id, status, title: id });
  getDb().prepare('UPDATE pipelines SET resume_point = ? WHERE id = ?').run(JSON.stringify({ version: 2 }), id);
  if (archived) getDb().prepare('UPDATE pipelines SET archived_at = ? WHERE id = ?').run(new Date().toISOString(), id);
}

test('an archive, a stop and two resumes of one parked run: whoever claims the row first has it', () => {
  const archivedAt = (id) => getDb().prepare('SELECT archived_at FROM pipelines WHERE id = ?').get(id).archived_at;
  seed('aaa00020', 'paused', { archived: true });
  assert.equal(claimForResume('aaa00020'), false, 'an archived run has no folder to go on in');
  assert.equal(rowOf('aaa00020').status, 'paused');

  seed('aaa00021', 'paused');
  const claim = claimForArchive('aaa00021');
  assert.equal(archivedAt('aaa00021'), claim);
  assert.deepEqual([claimForResume('aaa00021'), claimPausedForStop('aaa00021'), claimForArchive('aaa00021')], [false, false, null], 'nobody else gets it');
  dropArchiveClaim('aaa00021', 'another claim');
  assert.equal(archivedAt('aaa00021'), claim, 'only the claim itself is given back');
  dropArchiveClaim('aaa00021', claim);
  assert.deepEqual([archivedAt('aaa00021'), claimForResume('aaa00021')], [null, true]);
  assert.deepEqual([claimForArchive('aaa00021'), archivedAt('aaa00021')], [null, null], 'the resumed run is not archived under its feet');

  const ownerOf = (id) => ({ ...getDb().prepare('SELECT status, owner_pid, owner_host FROM pipelines WHERE id = ?').get(id) });
  const CLAIMS = { resume: claimForResume, stop: claimPausedForStop, archive: (id) => !!claimForArchive(id) };
  const ALLOWED = { paused: ['resume', 'stop', 'archive'], interrupted: ['resume', 'archive'], done: ['archive'], stopped: ['archive'], error: ['archive'],
    created: [], starting: [], running: [], pausing: [] };
  for (const [i, [status, allowed]] of Object.entries(ALLOWED).entries()) {
    for (const [j, [name, claimIt]] of Object.entries(CLAIMS).entries()) {
      const id = `aaa003${i}${j}`;
      seed(id, status);
      const was = ownerOf(id);
      assert.equal(claimIt(id), allowed.includes(name), `${name} of a run that is ${status}`);
      if (!allowed.includes(name)) assert.deepEqual(ownerOf(id), was, `${name} left the ${status} run as it was`);
    }
  }

  for (const [i, status] of ['paused', 'interrupted'].entries()) {
    const id = `aaa0004${i}`;
    seed(id, status);
    assert.equal(claimForResume(id, { pid: 11, host: 'first' }), true, status);
    assert.equal(claimForResume(id, { pid: 22, host: 'second' }), false, `a second resume of a run that was ${status}`);
    assert.deepEqual(ownerOf(id), { status: 'running', owner_pid: 11, owner_host: 'first' }, 'the first one keeps it');
  }
  assert.equal(claimForArchive('nope0002'), null, 'no row');
});

