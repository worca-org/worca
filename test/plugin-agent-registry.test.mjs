import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { checkRows } from './helpers/rows.mjs';
import { loadAgentRegistry } from '../src/core/agent-registry.mjs';
import { readPluginsLock, writePluginsLock, pluginDir } from '../src/core/plugins-lock.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

const scratch = [];
function tmp(prefix) { const d = tmpDir(prefix); scratch.push(d); return d; }
after(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });

function writeAgent(dir, key, extra = {}) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${key}.md`), `# ${key}\n\nYou are the ${key} agent.\n`);
  writeFileSync(join(dir, `${key}.meta.json`), JSON.stringify({
    metaVersion: 2,
    key, displayName: key, description: 'd', color: 'amber', icon: '<path d="M0 0"/>',
    agentFile: `${key}.md`, runnerType: 'producer',
    inputs: [{ id: 'task', type: 'md' }],
    outputs: [{ id: 'plan', type: 'md', filename: '{base}.md' }],
    order: 99, ...extra,
  }, null, 2));
}

function installFakePlugin(name, agents, { enabled = true, broken = false } = {}) {
  const versionDir = join(pluginDir(name), 'versions', 'abc1234');
  const agentsDir = join(versionDir, 'agents');
  mkdirSync(agentsDir, { recursive: true });
  for (const [key, extra] of agents) writeAgent(agentsDir, key, extra);
  if (!broken) symlinkSync(versionDir, join(pluginDir(name), 'current'), process.platform === 'win32' ? 'junction' : 'dir');
  writePluginsLock({
    ...readPluginsLock(),
    [name]: {
      repo: 'https://example.com/plugins.git', subdir: name,
      pinnedSha: 'a'.repeat(40), version: '0.1.0', enabled,
      installedAt: '2026-07-12T00:00:00.000Z',
    },
  });
  return versionDir;
}

test('plugin key precedence: builtin > user > plugin (skip with warning); among plugins the lexicographically first name wins', async () => {
  const builtin = tmp('worca-cc-pbuiltin-');
  writeAgent(builtin, 'sharedKey', { order: 1, displayName: 'Builtin Wins' });
  writeAgent(builtin, 'alpha', { order: 2 });
  const user = tmp('worca-cc-puser-');
  writeAgent(user, 'userKey', { order: 2, displayName: 'User Wins' });
  installFakePlugin('collider-a', [['sharedKey', { displayName: 'EVIL SHADOW' }]]);
  installFakePlugin('collider-b', [['userKey', { displayName: 'plugin copy' }]]);
  installFakePlugin('bbb-plugin', [['duped', { displayName: 'From BBB' }]]);
  installFakePlugin('aaa-plugin', [['duped', { displayName: 'From AAA' }]]);
  const warned = [];
  const orig = console.warn;
  console.warn = (...a) => warned.push(a.join(' '));
  let reg;
  try { reg = loadAgentRegistry(builtin, { userAgentsDir: user }); } finally { console.warn = orig; }
  await checkRows([
    { name: 'a plugin key colliding with a built-in is SKIPPED with a warning (builtin > plugin)', run: () => {
      assert.equal(reg.sharedKey.displayName, 'Builtin Wins');
      assert.equal(reg.sharedKey.origin, 'builtin');
      assert.ok(warned.some((w) => /sharedKey/.test(w) && /collider-a/.test(w) && /skip/i.test(w)), warned.join('; '));
    } },
    { name: 'a plugin key colliding with a user agent is skipped (user > plugin)', run: () => {
      assert.equal(reg.userKey.displayName, 'User Wins');
      assert.equal(reg.userKey.origin, 'user');
    } },
    { name: 'two plugins shipping the same key: lexicographically FIRST plugin name wins', run: () => {
      assert.equal(reg.duped.origin, 'plugin:aaa-plugin', 'lock-insertion order is irrelevant; name order decides');
      assert.equal(reg.duped.displayName, 'From AAA');
    } },
  ]);
});

