import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { checkRows } from './helpers/rows.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { getDb } from '../src/core/db.mjs';
import { reconcileStaleRunning } from '../src/core/runs/run-ownership.mjs';

useTempHome(after);

const NOW = Date.parse('2026-06-09T12:00:00Z');
const ago = (seconds) => new Date(NOW - seconds * 1000).toISOString();
const [DEAD, LIVE, FOREIGN] = [9999, 12345, 777];
const HERE = 'this-computer';

function askTheSystem(t) {
  const asked = [];
  t.mock.method(process, 'kill', (pid) => {
    asked.push(pid);
    if (pid === DEAD) throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
    if (pid === FOREIGN) throw Object.assign(new Error('not permitted'), { code: 'EPERM' });
    return true;
  });
  return asked;
}

test('who may take over a run: a table of process, computer and last sign of life', async (t) => {
  const asked = askTheSystem(t);
  const own = (ownerPid, beat, over = {}) => ({ ownerPid, ownerHost: HERE, heartbeatAt: beat == null ? null : ago(beat), ...over });
  const nobody = (age) => ({ startedAt: ago(9000), updatedAt: ago(age) });
  const elsewhere = { ownerHost: 'other-computer' };
  await checkRows([
    ['a dead process on this computer, fresh sign of life', own(DEAD, 10), 'taken'],
    ['a dead process that was just pausing', own(DEAD, 10, { status: 'pausing' }), 'taken'],
    ['a live process, fresh sign', own(LIVE, 10), 'kept'],
    ['a live process, two missed signs', own(LIVE, 60), 'kept'],
    ['a live process number, stale sign', own(LIVE, 300), 'taken'],
    ['a process of another system user', own(FOREIGN, 10), 'kept'],
    ['another computer, fresh sign, a number that is dead here', own(DEAD, 10, elsewhere), 'kept'],
    ['another computer, stale sign', own(LIVE, 300, elsewhere), 'taken'],
    ['no owner, last touched 29 minutes ago', nobody(29 * 60), 'kept'],
    ['no owner, last touched 31 minutes ago', nobody(31 * 60), 'taken'],
    ['live in this process, whatever the row says', own(DEAD, 9000), 'kept', ['r8r']],
    ['a paused run', own(DEAD, 9000, { status: 'paused' }), 'kept'],
    ['a finished run', own(DEAD, 9000, { status: 'done' }), 'kept'],
  ].map(([name, row, expected, liveIds = []]) => ({ name, run: () => {
    const id = 'r8r';
    getDb().prepare('DELETE FROM pipelines').run();
    seedPipelineRow({ id, status: 'running', startedAt: ago(9000), ...row });
    getDb().prepare('UPDATE pipelines SET resume_point = ? WHERE id = ?').run('{"at":"n_impl"}', id);
    const read = () => ({ ...getDb().prepare('SELECT status, owner_pid, owner_host, resume_point FROM pipelines WHERE id = ?').get(id) });
    const before = read();
    asked.length = 0;
    const { ids } = reconcileStaleRunning({ host: HERE, now: NOW, liveIds });
    if (row.ownerHost === elsewhere.ownerHost) assert.deepEqual(asked, [], 'a process number of another computer means nothing here');
    assert.deepEqual(ids, expected === 'taken' ? [id] : []);
    assert.deepEqual(read(), expected === 'taken'
      ? { status: 'interrupted', owner_pid: null, owner_host: null, resume_point: before.resume_point } : before);
  } })));
});
