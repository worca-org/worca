// What the web server loads must travel with it: npm and the Docker image hold only the paths of package.json `files`,
// and CI runs its slow tier only for the paths of the `engine` filter. A server module outside either list is found here,
// not when an installed Worca does not start. Nor may one of them import the server back: it starts with the server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import YAML from 'yaml';
import { importClosure } from '../tools/import-graph.mjs';

const root = new URL('../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root), 'utf8');
/** Is `path` one of `entries`: the file itself, a folder ending in /, or a folder ending in /**? */
const covered = (path, entries) => entries.some((e) => e === path || (e.endsWith('/**') && path.startsWith(e.slice(0, -2))) || (e.endsWith('/') && path.startsWith(e)));

test('every module the web server loads is in the published package', () => {
  const { files } = JSON.parse(read('package.json'));
  const { modules } = importClosure('ui/server.mjs');
  assert.ok(modules.some((m) => m.startsWith('ui/server/')) && modules.some((m) => m.startsWith('ui/routes/')), 'the walk reaches the server\'s own modules and the routes');
  assert.deepEqual(['ui/server.mjs', ...modules].filter((m) => !covered(m, files)), []);
});

test('nothing the web server loads imports the web server: a route or a part of it reads the context it is given', () => {
  assert.equal(importClosure('ui/server.mjs').modules.includes('ui/server.mjs'), false);
});

test('a change to the web server or to one of its own modules runs the slow test tier', () => {
  const steps = Object.values(YAML.parse(read('.github/workflows/ci.yml')).jobs).flatMap((j) => j.steps || []);
  const engine = steps.map((s) => s.with?.filters).filter(Boolean).map((f) => YAML.parse(f)).find((f) => f.engine).engine;
  const own = readdirSync(new URL('ui/server/', root), { recursive: true }).map((f) => `ui/server/${String(f).split('\\').join('/')}`).filter((f) => f.endsWith('.mjs'));
  assert.ok(own.length > 0);
  assert.deepEqual(['ui/server.mjs', ...own].filter((f) => !covered(f, engine)), []);
});
