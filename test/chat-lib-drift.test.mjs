// test/chat-lib-drift.test.mjs — code that plugins copy by hand must not drift from its other copies.
// Plugins are self-contained (there is no shared package, and a plugin imports nothing from worca's core), so the
// same code is vendored: every plugins/*/lib file that exists in more than one plugin (the chat plugins, the tracker
// plugins) must hash identically. Edit the canon's copy, then run tools/sync-plugin-lib.mjs; never patch another
// plugin's copy in place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cpSync, readdirSync, readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { tmpDir } from './helpers/tmp.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PLUGINS_DIR = join(ROOT, 'plugins');
const TOOL = 'tools/sync-plugin-lib.mjs';
/** Where a shared file is edited: the first of these plugins that carries it, else the first plugin that does. */
const CANONS = ['telegram-chat', 'jira-source'];
const canonOf = (plugins) => CANONS.find((p) => plugins.includes(p)) ?? plugins[0];

test('vendored lib/ copies are byte-identical across plugins', () => {
  const withLib = readdirSync(PLUGINS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(PLUGINS_DIR, d.name, 'lib')))
    .map((d) => d.name);
  assert.ok(withLib.includes('telegram-chat'), 'the canon chat plugin must exist');

  const hashes = new Map(); // file -> Map(hash -> [plugins])
  for (const plugin of withLib) {
    for (const f of readdirSync(join(PLUGINS_DIR, plugin, 'lib')).filter((x) => x.endsWith('.mjs'))) {
      const digest = createHash('sha256').update(readFileSync(join(PLUGINS_DIR, plugin, 'lib', f))).digest('hex');
      if (!hashes.has(f)) hashes.set(f, new Map());
      const byHash = hashes.get(f);
      if (!byHash.has(digest)) byHash.set(digest, []);
      byHash.get(digest).push(plugin);
    }
  }
  const drifted = [...hashes.entries()].filter(([, byHash]) => byHash.size > 1);
  const fixes = drifted.map(([f, byHash]) => {
    const canon = `plugins/${canonOf([...byHash.values()].flat())}`;
    return `${f}: ${[...byHash.values()].map((p) => p.join('+')).join(' vs ')}. Make the edit in ${canon}/lib/${f}, then run: node ${TOOL} --from ${canon}`;
  });
  assert.equal(fixes.length, 0, `lib/ drift detected\n${fixes.join('\n')}`);
});

test('the copy tool writes over the same-named files of other plugins, creates none, and refuses a bad --from', () => {
  const root = tmpDir('worca-cc-pluginlib-');
  const put = (file, text) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
  const read = (file) => readFileSync(join(root, file), 'utf8');
  for (const f of [TOOL, 'src/cli/args.mjs']) { mkdirSync(dirname(join(root, f)), { recursive: true }); cpSync(join(ROOT, f), join(root, f)); }
  put('plugins/telegram-chat/lib/a.mjs', 'new a');
  put('plugins/telegram-chat/lib/b.mjs', 'new b');
  put('plugins/one-chat/lib/a.mjs', 'old a');
  put('plugins/one-chat/lib/own.mjs', 'its own');
  put('plugins/two-chat/lib/b.mjs', 'old b');
  put('plugins/no-lib/worker.mjs', 'w');
  put('plugins/jira-source/lib/html.mjs', 'new html');
  put('plugins/two-source/lib/html.mjs', 'old html');
  put('elsewhere/lib/a.mjs', 'not a plugin');
  const tool = (...args) => spawnSync(process.execPath, [join(root, TOOL), ...args], { cwd: root, encoding: 'utf8' });

  const plain = tool();
  assert.equal(plain.status, 0, plain.stderr);
  assert.deepEqual([read('plugins/one-chat/lib/a.mjs'), read('plugins/two-chat/lib/b.mjs')], ['new a', 'new b'], 'telegram-chat is the default canon');
  assert.equal(read('plugins/two-source/lib/html.mjs'), 'old html', 'a file the canon does not carry is left alone');
  assert.deepEqual(readdirSync(join(root, 'plugins/one-chat/lib')), ['a.mjs', 'own.mjs'], 'no file is created');
  assert.deepEqual(readdirSync(join(root, 'plugins/two-chat/lib')), ['b.mjs']);
  assert.equal(existsSync(join(root, 'plugins/no-lib/lib')), false);

  assert.equal(tool('--from', 'plugins/jira-source').status, 0);
  assert.equal(read('plugins/two-source/lib/html.mjs'), 'new html');

  for (const args of [['--from', 'plugins/no-lib'], ['--from', 'plugins/nope'], ['--from', 'elsewhere'], ['--from'], ['--form=plugins/jira-source'], ['plugins/jira-source']]) {
    const r = tool(...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /usage: node tools\/sync-plugin-lib\.mjs/);
  }
});
