import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { FLAGS } from '../src/shared/flags/registry.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';

let srv, base;
after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
});
const home = useTempHome(after, 'worca-cc-setapi-');

before(async () => {
  delete process.env.WORCA_HOME;
  delete process.env.WORCA_PROJECTS_ROOT;
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  const { app } = await import('../ui/server.mjs');
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

const postJson = (body) => fetch(`${base}/api/settings`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

const getApi = async () => (await fetch(`${base}/api/settings`)).json();

test('a settings.json with a typing error: GET says why the page shows defaults, no route writes over it, and corrected it is all back', async () => {
  const file = join(home, '.worca-cc', 'settings.json');
  assert.equal((await postJson({ theme: 'dark' })).status, 200);
  assert.equal('settingsProblem' in await getApi(), false);
  const good = readFileSync(file, 'utf8');
  const bad = good.replace(/\}\s*$/, ',}\n');
  writeFileSync(file, bad);
  const got = await getApi();
  assert.ok(got.settingsProblem);
  assert.notEqual(got.theme, 'dark');
  const save = await postJson({ enforceTags: true });
  assert.equal(save.status, 400);
  const seen = await fetch(`${base}/api/onboarding`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hidden: true }) });
  assert.equal(seen.status, 400);
  const flag = await fetch(`${base}/api/flags`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [FLAGS[0].key]: true }) });
  assert.deepEqual([flag.status, (await flag.json()).code], [409, 'JSON_UNREADABLE']);
  const project = await fetch(`${base}/api/projects`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'p1', path: tmpDir('worca-setapi-project-') }) });
  assert.equal(project.status, 200);
  assert.equal(readFileSync(file, 'utf8'), bad);
  writeFileSync(file, good);
  assert.equal((await getApi()).theme, 'dark');
  assert.equal((await postJson({ enforceTags: true })).status, 200);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).theme, 'dark');
});
