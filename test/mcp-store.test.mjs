import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { freshHomes, file, put, disk } from './helpers/mcp-store-fixtures.mjs';
import { checkRows } from './helpers/rows.mjs';
import { readMcpStore, withMcpLock, createSet } from '../src/core/mcp/store.mjs';

freshHomes(after);
const rowHome = () => { process.env.WORCA_HOME = mkdtempSync(join(dirname(process.env.WORCA_HOME), 'h-')); };

test('a damaged file (sets/servers/secrets that does not parse, a top-level key of the wrong type) aborts every locked write and is kept; reads still work; a leading BOM is no damage', async () => {
  await checkRows([
    { name: 'a leading BOM is no damage; a secrets.json that does not parse aborts every locked write and is kept', run: async () => {
      rowHome();
      const secrets = { schema: 1, sets: { billing: { 'manual:a': { k: { value: 'tokA', updatedAt: 't' } }, 'manual:b': { k: { value: 'tokB', updatedAt: 't' } } } } };
      put('sets', { sets: { billing: { name: 'Billing', slug: 'billing', members: [
        { server: 'manual:a', enabled: true, values: {} }, { server: 'manual:b', enabled: true, values: {} }] } } });
      put('secrets', secrets);
      for (const n of ['sets', 'secrets']) writeFileSync(file(n), String.fromCharCode(0xfeff) + readFileSync(file(n), 'utf8'));
      assert.equal((await readMcpStore()).secrets.billing['manual:b'].k.value, 'tokB');
      await withMcpLock((tx) => tx.write('secrets'));
      assert.deepEqual(disk('secrets'), secrets);
      assert.equal((await createSet('Shop')).id, 'shop');
      const typo = JSON.stringify(secrets).replace('"tokB"', '"tokB",');
      writeFileSync(file('secrets'), typo);
      await assert.rejects(createSet('Old'), { status: 409 });
      assert.equal(readFileSync(file('secrets'), 'utf8'), typo, 'secrets.json is left as it was');
    } },
    { name: 'a sets.json or servers.json that does not parse aborts every locked write; reads still work, nothing is swept', run: async () => {
      rowHome();
      put('secrets', { sets: { billing: { 'manual:pg': { password: { value: 'keep', updatedAt: 't' } } } } });
      const damaged = [['sets', '{ "schema": 1, "sets": {}, }'], ['servers', '[]']];
      for (const [name, text] of damaged) {
        put('sets', { sets: { billing: { name: 'Billing', slug: 'billing', members: [{ server: 'manual:pg', enabled: true, values: {} }] } }, retired: ['old'] });
        writeFileSync(file(name), text);
        assert.equal(typeof (await readMcpStore()).sets, 'object');
        await assert.rejects(createSet('Old'), { status: 409 });
        assert.equal(disk('secrets').sets.billing['manual:pg'].password.value, 'keep', name);
        assert.equal(readFileSync(file(name), 'utf8'), text, `${name}.json is left as it was`);
      }
    } },
    { name: 'a top-level key of the wrong type aborts every locked write; nothing under it is dropped', run: async () => {
      rowHome();
      const secrets = { schema: 1, sets: { billing: { 'manual:a': { k: { value: 'tokA', updatedAt: 't' } } } } };
      for (const patch of [{ retired: 'old' }, { teams: [] }, { sets: null }, { projects: [] }]) {
        put('sets', { sets: { billing: { name: 'Billing', slug: 'billing', members: [{ server: 'manual:a', enabled: true, values: {} }] } }, retired: ['old'], ...patch });
        put('secrets', secrets);
        await assert.rejects(createSet('Old'), { status: 409 }, JSON.stringify(patch));
        assert.deepEqual(disk('secrets'), secrets, JSON.stringify(patch));
      }
      put('sets', {});
      for (const bad of [{ manual: [] }, { policy: 5 }, { bases: 'x' }]) {
        put('servers', bad);
        await assert.rejects(createSet('Old'), { status: 409 }, JSON.stringify(bad));
      }
      put('servers', {});
      put('secrets', { sets: 'x' });
      await assert.rejects(createSet('Old'), { status: 409 });
    } },
  ]);
});

