import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { app } from '../ui/server.mjs';
import { _resetForTests } from '../src/core/db.mjs';
import { createSchedule, createTicket } from '../src/core/scheduler.mjs';
import { SNAPSHOT, loadUpgradeSnapshot } from './helpers/upgrade-snapshot.mjs';
import { tmpDir } from './helpers/tmp.mjs';

let srv, base, home, prevHome, payloads;

before(async () => {
  home = tmpDir('worca-cc-upgrade-');
  prevHome = process.env.WORCA_HOME; process.env.WORCA_HOME = home;
  _resetForTests();
  loadUpgradeSnapshot();
  const projectDir = join(home, 'proj');
  const { ticket } = createSchedule({ title: 'Nightly deps', projectDir, request: { prompt: 'x', mock: true },
    rule: { freq: 'daily', time: '03:00', tz: 'UTC', anchor: new Date().toISOString().slice(0, 10) } });
  assert.ok(ticket && ticket.id, 'createSchedule materialised the first occurrence');
  createTicket({ title: 'After nightly', projectDir, request: { prompt: 'y', mock: true },
    after: { kind: 'ticket', id: ticket.id } });
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  const get = async (p) => (await fetch(base + p)).json();
  payloads = { history: await get('/api/history'), archived: await get('/api/history?archived=1'),
    schedules: await get('/api/schedules'), groups: await get('/api/run-groups') };
});
after(async () => {
  await new Promise((r) => srv.close(r));
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  _resetForTests();
  await rm(home, { recursive: true, force: true });
});

const recorded = (archived) => SNAPSHOT.tables.pipelines.filter((p) => !p.deleted_at && !!p.archived_at === archived).map((p) => p.id);

test('the server lists every recorded run: active in History, archived in the archived feed', () => {
  const ids = (list) => new Set(list.pipelines.map((p) => p.id));
  assert.deepEqual(recorded(false).filter((id) => !ids(payloads.history).has(id)), []);
  assert.deepEqual(recorded(true).filter((id) => !ids(payloads.archived).has(id)), []);
  assert.deepEqual(payloads.groups.groups.filter((g) => g.kind === 'feature').map((g) => g.id), [], 'no feature is a group');
});

