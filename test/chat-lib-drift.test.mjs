// test/chat-lib-drift.test.mjs — code that plugins copy by hand must not drift from its other copies.
// Plugins are self-contained (there is no shared package, and a plugin imports nothing from worca's core), so the
// same code is vendored: every plugins/*/lib file that exists in more than one plugin (the chat plugins, the tracker
// plugins) must hash identically, and the chat control limits the chat plugins' lib checks must equal the core's.
// Edit one copy and re-copy it to the others; never patch one plugin's copy in place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PLUGINS_DIR = join(ROOT, 'plugins');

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
  assert.deepEqual(
    drifted.map(([f, byHash]) => `${f}: ${[...byHash.values()].map((p) => p.join('+')).join(' vs ')}`),
    [],
    'lib/ drift detected — copy the edited file to every plugin that carries it',
  );
});

// The core checks the controls a chat plugin sends, and the plugin's lib checks the controls it builds: with different
// limits a plugin would build a message the core then refuses (or the core would let through what a plugin never shows).
function controlsSpan(file) {
  const text = readFileSync(join(ROOT, file), 'utf8');
  const start = text.indexOf('export const CONTROL_LIMITS');
  const fn = start < 0 ? -1 : text.indexOf('export function isValidControls(', start);
  const end = fn < 0 ? -1 : text.indexOf('\n}\n', fn);
  assert.ok(end >= 0, `${file}: no CONTROL_LIMITS followed by isValidControls`);
  return text.slice(start, end + 3);
}

test('the chat control limits and their check are the same in the core and in the chat plugins\' lib', () => {
  assert.equal(
    controlsSpan('plugins/telegram-chat/lib/message.mjs'),
    controlsSpan('src/core/chat/channel-protocol.mjs'),
    'control limits drifted: make CONTROL_LIMITS … isValidControls in src/core/chat/channel-protocol.mjs and '
      + 'plugins/telegram-chat/lib/message.mjs the same, then re-copy lib/ to every chat plugin',
  );
});
