import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildRunRecord, personKey, sharedPersonKey, sharedActor, RECORD_FIELDS } from '../src/core/metrics/record.mjs';
import { groupByPerson } from '../src/shared/team-metrics/timeline.mjs';
import { NOW, projectDone } from './fixtures/team-metrics/snapshots.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { checkRows } from './helpers/rows.mjs';

useTempHome(after);

test('personKey: sha256("worca:" + lower email), 16 hex; machines and junk get none', () => {
  const expect = createHash('sha256').update('worca:sini@example.com').digest('hex').slice(0, 16);
  assert.equal(personKey('Sini@Example.com '), expect);
  assert.match(personKey('a@b.c'), /^[0-9a-f]{16}$/);
  assert.equal(personKey('orchestrator@local'), null, "Worca's own run commits");
  assert.equal(personKey('worca@local'), null, 'the metrics fallback identity');
  assert.equal(personKey(''), null);
  assert.equal(personKey(null), null);
  assert.equal(personKey('not-an-email'), null);
});

test('a run record carries actorKey after actor, and never under attribution "none"', () => {
  const key = personKey('sini@example.com');
  const rec = buildRunRecord({ ...projectDone, actorKey: key }, { attribution: 'git-user', now: new Date(NOW) });
  assert.equal(rec.actorKey, key);
  const keys = Object.keys(rec);
  assert.equal(keys[keys.indexOf('actor') + 1], 'actorKey');
  assert.equal(buildRunRecord({ ...projectDone, actorKey: key }, { attribution: 'none', now: new Date(NOW) }).actorKey, undefined);
  assert.equal(buildRunRecord({ ...projectDone, actorKey: 'NOT-A-KEY' }, { now: new Date(NOW) }).actorKey, undefined);
  assert.deepEqual(Object.keys(buildRunRecord(projectDone, { now: new Date(NOW) })), RECORD_FIELDS, 'no key: the record is unchanged');
});

test('groupByPerson: one person across runs and PRs by key/name/login; an off-screen key carrier still resolves via `known`', async () => {
  await checkRows([
    { name: 'groupByPerson: one person across runs and PRs, by key, name or login; the git name wins', run: () => {
      const K = personKey('sini@example.com');
      const items = [
        { key: 'run-new', actor: 'Siniša Đukić', actorKey: K, login: null },
        { key: 'run-old', actor: 'Siniša Đukić', actorKey: null, login: null },
        { key: 'pr-1', actor: 'Siniša Đukić', actorKey: K, login: 'SinishaDjukic' },
        { key: 'pr-2', actor: 'SinishaDjukic', actorKey: null, login: 'SinishaDjukic' },
        { key: 'pr-3', actor: 'Denislav Prinov', actorKey: personKey('d@example.com'), login: 'dprinov' },
        { key: 'pr-4', actor: null, actorKey: null, login: null },
      ];
      const groups = groupByPerson(items);
      assert.deepEqual(groups.map((g) => [g.label, g.items.map((i) => i.key)]), [
        ['Denislav Prinov', ['pr-3']],
        ['Siniša Đukić', ['run-new', 'run-old', 'pr-1', 'pr-2']],
        ['Unattributed', ['pr-4']],
      ]);
      const shownOld = groupByPerson([items[1]], { known: items });
      assert.equal(shownOld.length, 1);
    } },
    { name: 'groupByPerson: off-screen key carriers', run: () => {
      const K = personKey('sini@example.com');
      const items = [
        { key: 'run-new', actor: 'Siniša Đukić', actorKey: K, login: null },
        { key: 'run-old', actor: 'Siniša Đukić', actorKey: null, login: null },
      ];
      const shown = groupByPerson([items[1]], { known: items });
      assert.equal(shown[0].key, groupByPerson([items[0]], { known: items })[0].key, 'the old run joins the keyed run\'s person');
      assert.notEqual(shown[0].key, '');
    } },
  ]);
});

test('groupByPerson: keys with the same git name are one person (two emails); logins never join keys', () => {
  const work = personKey('denislav@work.example');
  const home = personKey('denislav@home.example');
  const other = personKey('someone@else.example');
  const items = [
    { key: 'a', actor: 'Denislav Prinov', actorKey: work, login: 'denislavprinov' },
    { key: 'b', actor: 'denislav  prinov ', actorKey: home, login: 'denislavprinov' },
    { key: 'c', actor: 'Gochev Iliyan', actorKey: other, login: 'IliyanGochev' },
    { key: 'd', actor: 'Iliyan Gochev', actorKey: personKey('iliyan@x.example'), login: 'IliyanGochev' },
    { key: 'e', actor: 'Teodor Ivanov', actorKey: personKey('teo@x.example'), login: 'denislavprinov' },
  ];
  const groups = groupByPerson(items);
  assert.deepEqual(groups.map((g) => [g.label, g.items.map((i) => i.key)]), [
    ['Denislav Prinov', ['a', 'b']],
    ['Gochev Iliyan', ['c']],
    ['Iliyan Gochev', ['d']],
    ['Teodor Ivanov', ['e']],
  ]);
  assert.deepEqual(groupByPerson([...items].reverse()).map((g) => g.items.length).sort(), [1, 1, 1, 2]);
});

test('sharedPersonKey: the personKey hash, extended to values without "@"', () => {
  assert.equal(sharedPersonKey('Ada@X.com '), personKey('ada@x.com'));
  assert.match(sharedPersonKey('Ada Lovelace'), /^[0-9a-f]{16}$/);
  assert.equal(sharedPersonKey('  Ada Lovelace'), sharedPersonKey('ada lovelace'));
  assert.equal(sharedPersonKey(''), null);
  assert.equal(sharedPersonKey(null), null);
  assert.equal(sharedPersonKey('ci@local'), null);
  assert.equal(personKey('ada'), null, 'personKey keeps its contract');
  assert.equal(sharedActor('ada'), `${sharedPersonKey('ada')}@shared`);
  assert.equal(sharedActor(''), null);
});
