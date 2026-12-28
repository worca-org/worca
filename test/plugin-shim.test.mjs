import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { writePluginsLock, pluginCurrentDir } from '../src/core/plugins-lock.mjs';
import { writePluginConfig, writePluginState, readPluginState } from '../src/core/plugin-config.mjs';
import { callSource, pluginChildSpawn } from '../src/core/plugin-shim.mjs';
import { setProxyEnv } from './helpers/proxy-net.mjs';

useTempHome(after);
after(setProxyEnv({}));

const NAME = 'mock-echo';
const SCHEMA = [{ key: 'token', type: 'text', label: 'Token', secret: true }];

const CONNECTOR = [
  'export default function createTaskSource(ctx) {',
  '  return {',
  '    async echoOp(args) {',
  "      return { op: 'echoOp', args, token: ctx.config.token,",
  "               cursor: await ctx.state.get('cursor'), api: ctx.apiVersion };",
  '    },',
  '    async envKeys() { return Object.keys(process.env).sort(); },',
  '    async whatOthersSee() { return JSON.stringify([process.argv, process.execArgv, process.env]); },',
  '    async bumpState() {',
  "      await ctx.state.set('cursor', 'page-2');",
  "      ctx.log('info', 'cursor advanced');",
  '      return { moved: true, readBack: await ctx.state.get(\'cursor\') };',
  '    },',
  "    async boom() { const e = new Error('token expired'); e.kind = 'auth'; throw e; },",
  '    async never() { return new Promise(() => {}); },',
  '    async listTasks(args) { await new Promise((r) => setTimeout(r, args.ms || 0)); return { tasks: [] }; },',
  "    async noisy() { console.log('junk before the frame'); return { fine: true }; },",
  '    async answerThenCrash(args) {',
  "      const fs = await import('node:fs');",
  "      process.on('exit', () => { fs.writeSync(2, args.stderr || ''); process.exitCode = 7; });",
  "      if (args.fail) { const e = new Error('token expired'); e.kind = 'auth'; throw e; }",
  "      ctx.log('info', 'answered');",
  '      return { answered: true };',
  '    },',
  "    async talksThenDies(args) { console.error('checking the project list\\n'.repeat(100)); setTimeout(() => { throw new Error(args.why); }, 0); return new Promise(() => {}); },",
  "    async usage(args) { console.error((args.before || '') + 'error: missing --root\\n' + 'Usage: list --root DIR of the project\\n'.repeat(15) + '  --on-error <mode> stop or go on'); process.exit(2); },",
  '    async lingers() { setTimeout(() => {}, 60000); return { lingered: true }; },',
  '    async answersThenStalls(args) {',
  "      process.on('exit', () => { const end = Date.now() + args.ms; while (Date.now() < end); });",
  '      return { stalled: true };',
  '    },',
  "    async throwsLate() { setTimeout(() => { throw new Error('late boom'); }, 100); return { threw: true }; },",
  "    async rejectsLate() { setTimeout(() => { Promise.reject(new Error('late reject')); }, 100); return { rejected: true }; },",
  "    async throwsEarly() { setTimeout(() => { throw new Error('early boom'); }, 10); return new Promise(() => {}); },",
  "    async answersWithExitCode() { process.exitCode = 1; return { coded: true }; },",
  "    async printsLate() { setTimeout(() => console.log('late junk'), 50); return { early: true }; },",
  '    async writeThenExit(args) {',
  '      await new Promise((r) => process.stdout.write(args.out, r));',
  '      process.exit(args.code);',
  '    },',
  '    async fetchAll(args) {',
  '      const out = [];',
  '      for (const url of args.urls) {',
  '        try { const res = await fetch(url); out.push({ url, status: res.status, body: await res.text() }); }',
  '        catch (err) { out.push({ url, error: String((err.cause && err.cause.code) || err.message) }); }',
  '      }',
  '      return out;',
  '    },',
  '  };',
  '}',
].join('\n');

async function installFixture() {
  const cur = pluginCurrentDir(NAME);
  mkdirSync(join(cur, 'connector'), { recursive: true });
  const timed = (id, timeoutMs) => ({
    id, module: './connector/index.mjs', timeoutMs, configSchema: SCHEMA,
    inputs: [{ key: 'task', type: 'task-browser', label: 'Task' }],
  });
  writeFileSync(join(cur, 'worca-cc-plugin.json'), JSON.stringify({
    name: NAME,
    engines: { 'worca-cc-api': '>=1 <2' },
    taskSources: [{
      id: 'main',
      displayName: 'Mock Echo',
      module: './connector/index.mjs',
      configSchema: SCHEMA,
      inputs: [{ key: 'task', type: 'task-browser', label: 'Task' }],
    }, {
      id: 'prof',
      displayName: 'Mock Echo (profiled)',
      module: './connector/index.mjs',
      multiProfile: true,
      configSchema: SCHEMA,
      inputs: [{ key: 'task', type: 'task-browser', label: 'Task' }],
    },
    timed('patient', 5000), timed('overlong', 999999)],
  }));
  writeFileSync(join(cur, 'connector', 'index.mjs'), CONNECTOR);
  writePluginsLock({
    [NAME]: {
      repo: 'local-fixture', subdir: null, pinnedSha: 'f'.repeat(40),
      version: null, enabled: true, installedAt: '2026-07-12T00:00:00.000Z',
    },
  });
  await writePluginConfig(NAME, SCHEMA, { token: 'sekret' });
  writePluginState(NAME, { cursor: 'page-1' });
}
await installFixture();

test('child env is scrubbed to PATH, HOME and the network variables — no WORCA_*/npm_* leakage', async () => {
  const keys = await callSource({ plugin: NAME, sourceId: 'main', op: 'envKeys' });
  assert.ok(Array.isArray(keys) && keys.includes('PATH'), 'PATH is passed through');
  assert.ok(!keys.includes('WORCA_HOME'), 'WORCA_HOME must NOT leak (it IS set in this test process)');
  assert.ok(!keys.some((k) => k.startsWith('WORCA_') || k.startsWith('npm_')),
    `unexpected env leak: ${keys.join(',')}`);
});

test('neither the keys nor the state of a plugin stand in the arguments or the environment of its process', async () => {
  const seen = await callSource({ plugin: NAME, sourceId: 'main', op: 'whatOthersSee' });
  assert.match(seen, /plugin-shim-child\.mjs/);
  assert.doesNotMatch(seen, /sekret|page-\d/);
});


test('what a plugin keeps in its state is saved, and it reads it back', async () => {
  const result = await callSource({ plugin: NAME, sourceId: 'main', op: 'bumpState' });
  assert.deepEqual(result, { moved: true, readBack: 'page-2' }, 'ctx.state.get reads back its own set within the op');
  assert.deepEqual(readPluginState(NAME), { cursor: 'page-2' }, 'delta shallow-merged into data/state.json');
});

test('pluginChildSpawn: node as worca, or under sudo as the container plugin user with its own HOME', () => {
  const plain = pluginChildSpawn(['child.mjs'], { env: { PATH: '/bin', HOME: '/home/worca', WORCA_HOME: '/w' }, platform: 'linux' });
  assert.equal(plain.file, process.execPath);
  assert.deepEqual(plain.args, ['child.mjs']);
  assert.deepEqual(plain.options.env, { PATH: '/bin', HOME: '/home/worca' }, 'scrubbed: no WORCA_*');
  assert.equal(plain.options.detached, undefined);
  assert.equal(plain.user, null);

  const env = { PATH: '/bin', HOME: '/data/home', WORCA_HOME: '/data/worca', WORCA_PLUGIN_USER: 'worca-plugin',
    WORCA_PLUGIN_HOME: '/data/plugin-home', WORCA_AGENT_GID: '1001' };
  const iso = pluginChildSpawn(['child.mjs', '--check'], { env, platform: 'linux' });
  assert.equal(iso.file, 'sudo');
  assert.deepEqual(iso.args, ['-n', '-E', '-u', 'worca-plugin', '--', process.execPath, 'child.mjs', '--check']);
  assert.deepEqual(iso.options.env, { PATH: '/bin', HOME: '/data/plugin-home', USER: 'worca-plugin', LOGNAME: 'worca-plugin' },
    "the plugin user's HOME, never worca's, and still no WORCA_*");
  assert.equal(iso.options.detached, true, 'its own process group, so a kill reaches the child behind sudo');
  assert.equal(iso.user.user, 'worca-plugin');

  assert.equal(pluginChildSpawn(['c'], { env: { ...env, WORCA_PLUGIN_HOME: 'relative' }, platform: 'linux' }).file, process.execPath,
    'a malformed identity is no identity');
  assert.equal(pluginChildSpawn(['c'], { env, platform: 'win32' }).file, process.execPath, 'no sudo on Windows');
});

