// test/cli-flags.test.mjs — `worca flags` (spec §3.3): list / on / off / reset round-trip
// settings.json through the same setter as the API; a WORCA_FLAGS-locked key is refused.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { useTempHome } from './helpers/temp-home.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { FLAGS } from '../src/shared/flags/registry.mjs';

const KEY = FLAGS.find((f) => f.stage === 'experimental' && !f.default).key;   // any experimental flag does
const row = (state, source) => new RegExp(`^${KEY}\\t${state}\\texperimental\\t${source}$`, 'm');
const CLI = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli', 'worca-cc.mjs');
const home = useTempHome(after);
let sandbox;
before(async () => { sandbox = tmpDir('worca-flags-cli-'); });
after(async () => { await rm(sandbox, { recursive: true, force: true }); });

function run(args, extraEnv = {}) {
  return new Promise((res) => {
    // settings.json lives under HOME; the child inherits NODE_TEST_CONTEXT, so it must opt in (P15).
    const env = { ...process.env, WORCA_HOME: home, HOME: sandbox, USERPROFILE: sandbox, WORCA_TEST_ALLOW_HOME_FALLBACK: '1', ...extraEnv };
    if (!('WORCA_FLAGS' in extraEnv)) delete env.WORCA_FLAGS;
    const child = spawn(process.execPath, [CLI, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (b) => (stdout += b)); child.stderr.on('data', (b) => (stderr += b));
    child.on('exit', (code) => res({ code: code ?? 0, stdout, stderr }));
  });
}
const stored = async () => { try { return JSON.parse(await readFile(join(sandbox, '.worca-cc', 'settings.json'), 'utf8')).flags; } catch { return undefined; } };

test('worca flags list / on / off / reset, and a locked key is refused', async () => {
  await checkRows([
    { name: 'list (and bare `worca flags`) prints key, state, stage, source', run: async () => {
      for (const args of [['flags'], ['flags', 'list']]) {
        const r = await run(args);
        assert.equal(r.code, 0, r.stderr);
        assert.match(r.stdout, row('off', 'default'));
      }
    } },
    { name: 'on / off / reset round-trip settings.json', run: async () => {
      assert.equal((await run(['flags', 'on', KEY])).code, 0);
      assert.deepEqual(await stored(), { [KEY]: true });
      assert.match((await run(['flags'])).stdout, row('on', 'settings'));
      assert.equal((await run(['flags', 'off', KEY])).code, 0);
      assert.equal(await stored(), undefined);
      await run(['flags', 'on', KEY]);
      assert.equal((await run(['flags', 'reset'])).code, 0);
      assert.equal(await stored(), undefined);
    } },
    { name: 'over a settings.json with a typing error it exits with the reason and writes nothing', run: async () => {
      const file = join(sandbox, '.worca-cc', 'settings.json');
      const bad = '{ "providers": { "openai": { "apiKey": "sk-keep-me" }, } }';
      await writeFile(file, bad);
      const r = await run(['flags', 'on', KEY]);
      assert.equal(r.code, 2);
      assert.match(r.stderr, /settings\.json is not valid JSON \(line 1, column \d+\)\. Worca does not write over it/);
      assert.ok(!/\n\s+at /.test(r.stderr) && !r.stderr.includes('sk-keep-me'), r.stderr);
      assert.equal(await readFile(file, 'utf8'), bad);
      const list = await run(['flags']);
      assert.deepEqual([list.code, /Until then nothing is saved in it, and Worca goes by its defaults/.test(list.stderr)], [0, true], 'reading goes on, with the line');
      assert.doesNotMatch(list.stdout, /settings\.json/, 'on stderr only');
      await rm(file);
    } },
    { name: 'a flag that is gone says nothing and leaves with the next change; a misspelt key warns, and can be reset', run: async () => {
      const file = join(sandbox, '.worca-cc', 'settings.json');
      await writeFile(file, JSON.stringify({ flags: { flagsDemo: true, typoFlag: true } }));
      const list = await run(['flags']);
      assert.equal(list.code, 0, list.stderr);
      assert.doesNotMatch(list.stderr, /flagsDemo/);
      assert.match(list.stderr, /unknown feature flag "typoFlag" in settings\.json/);
      const reset = await run(['flags', 'reset', 'typoFlag']);
      assert.equal(reset.code, 0, reset.stderr);
      assert.equal(await stored(), undefined);
      assert.equal((await run(['flags', 'reset', 'typoFlag'])).code, 2, 'nothing of that name is stored');
      // The step at start saves first here and drops the key; a value that is neither true nor false is cleared all the same.
      await writeFile(file, JSON.stringify({ flags: { flagsDemo: 'yes', secretVault: false, typoFlag: 1 } }));
      const demo = await run(['flags', 'reset', 'flagsDemo']);
      assert.equal(demo.code, 0, demo.stderr);
      assert.doesNotMatch(demo.stderr, /flagsDemo/);
      await writeFile(file, JSON.stringify({ flags: { typoFlag: 1 } }));
      assert.equal((await run(['flags', 'reset', 'typoFlag'])).code, 0);
      assert.equal(await stored(), undefined);
    } },
    { name: 'an unknown key and bad usage exit 2', run: async () => {
      const r = await run(['flags', 'on', 'ghostFlag']);
      assert.equal(r.code, 2);
      assert.match(r.stderr, /unknown flag "ghostFlag"/);
      assert.equal((await run(['flags', 'on'])).code, 2);
      assert.equal((await run(['flags', 'toggle', KEY])).code, 2);
    } },
    { name: 'a WORCA_FLAGS-locked key is refused, and list says it is locked', run: async () => {
      const r = await run(['flags', 'off', KEY], { WORCA_FLAGS: KEY });
      assert.equal(r.code, 2);
      assert.match(r.stderr, /locked by WORCA_FLAGS/);
      assert.match((await run(['flags'], { WORCA_FLAGS: KEY })).stdout, row('on', 'locked by WORCA_FLAGS'));
    } },
  ]);
});
