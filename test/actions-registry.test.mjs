import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { reapOrphans } from '../src/core/actions/registry.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const dir = tmpDir('act-reg-');

test('reapOrphans kills entries whose owner is dead and clears the file', async () => {
  const killed = [];
  const file = join(dir, 'orph.json');
  writeFileSync(file, JSON.stringify([{ pid: 111, ownerPid: 999999, instanceId: 'act:x:y:z' }, { pid: 222, ownerPid: process.pid, instanceId: 'act:x:y:w' }]));
  const n = await reapOrphans({ pidFile: file, isAlive: (pid) => pid !== 999999, isGroupLeader: async () => true, kill: (pid) => killed.push(pid) });
  assert.equal(n, 1);
  assert.deepEqual(killed, [111]);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).map((e) => e.pid), [222]);
});

