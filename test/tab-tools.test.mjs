import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

let home, mirror, tools, captured, lib, _resetForTests;
let revoked = 0;
const CHAT = 'ask_0000aaaa'; const OTHER = 'ask_0000bbbb'; const BARE = 'ask_0000cccc';
const THREADS = { [CHAT]: { owner: '', projectKey: 'app-1' }, [OTHER]: { owner: '', projectKey: 'app-2' }, [BARE]: { owner: '', projectKey: null } };
const PNG = Buffer.from('\x89PNG fake');
const shotOut = { note: null, painted: true, png: PNG, width: 1280, height: 800, title: 'T', text: 'page text', console: ['TypeError: x'] };
const web = { enabled: true, allowedDomains: ['docs.example.com'] };
const RESOLVE = async (h) => {
  if (h === 'rebind.example.com') return [{ address: '93.184.216.34' }, { address: '127.0.0.1' }];
  if (h === 'nxdomain.example.com') throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
  return [{ address: '93.184.216.34' }];
};

before(async () => {
  home = tmpDir('worca-tabtools-');
  Object.assign(process.env, { WORCA_HOME: home, HOME: home, USERPROFILE: home });
  ({ _resetForTests } = await import('../src/core/db.mjs'));
  _resetForTests();
  const { createToolTabsMirror } = await import('../src/core/tool-tabs-mirror.mjs');
  lib = await import('../src/core/tab-tools.mjs');
  mirror = createToolTabsMirror();
  tools = lib.createTabTools({
    mirror,
    thread: (id) => THREADS[id] || null,
    workspaceMembers: async () => [],
    web: () => web,
    previewRefusal: async (port) => (port === 4400 ? null : `Port ${port} is outside the ports Worca previews`),
    previewBase: async (port) => ({ origin: 'http://127.0.0.1:4317', prefix: `/preview/${port}/tok/`, done: () => { revoked += 1; } }),
    capture: async (o) => { captured = o; return shotOut; },
    saveImage: (_t, { name, png }) => ({ id: 'att_00000001', name, bytes: png.length }),
    notify: () => {},
    resolve: RESOLVE,
    now: () => Date.UTC(2026, 10, 4, 10, 0, 0),
  });
  mirror.replace('', `chat:${CHAT}`, [{ id: 'tab_mine', kind: 'browser', url: 'http://localhost:4400/app' }, { id: 'tab_term', kind: 'terminal' },
    { id: 'tab_blank', kind: 'browser' }, { id: 'tab_ext', kind: 'browser', url: 'https://evil.example/x' }]);
  mirror.replace('', 'project:app-1', [{ id: 'tab_proj', kind: 'browser', url: 'http://localhost:4400/p' }]);
  mirror.replace('', `chat:${OTHER}`, [{ id: 'tab_theirs', kind: 'browser', url: 'http://localhost:4400/t' }]);
  mirror.replace('', 'project:app-2', [{ id: 'tab_otherproj', kind: 'browser', url: 'http://localhost:4400/o' }]);
});
after(() => { _resetForTests(); rmSync(home, { recursive: true, force: true }); });

const refuses = async (p, code) => { await assert.rejects(p, (e) => e instanceof lib.TabToolError && e.code === code); };

test('scope: a chat reaches its own tabs and its project\'s, and nothing else', async () => {
  await checkRows([
    { name: 'its own browser tab: captured through the proxy prefix; the capture\'s preview token is revoked when it ends', run: async () => {
      const r0 = revoked;
      const r = await tools.screenshot(CHAT, { tabId: 'tab_mine' });
      assert.equal(captured.url, 'http://127.0.0.1:4317/preview/4400/tok/app');
      assert.deepEqual(r.items.map((i) => [i.attId, i.kind, i.width]), [['att_00000001', 'image', 1280]]);
      assert.equal(revoked, r0 + 1);
    } },
    { name: 'its project\'s tab', run: async () => { assert.equal((await tools.read(CHAT, { tabId: 'tab_proj' })).text, 'page text'); } },
    { name: 'another chat\'s tab is out of scope', run: () => refuses(tools.screenshot(CHAT, { tabId: 'tab_theirs' }), 'OUT_OF_SCOPE') },
    { name: 'another project\'s tab is out of scope', run: () => refuses(tools.read(CHAT, { tabId: 'tab_otherproj' }), 'OUT_OF_SCOPE') },
    { name: 'a chat with no project reaches no project tab', run: () => refuses(tools.read(BARE, { tabId: 'tab_proj' }), 'OUT_OF_SCOPE') },
    { name: 'a gone chat', run: () => refuses(tools.read('ask_0000dddd', { tabId: 'tab_mine' }), 'NOT_FOUND') },
    { name: 'a terminal tab is not a Browser tab', run: () => refuses(tools.read(CHAT, { tabId: 'tab_term' }), 'NOT_BROWSER') },
    { name: 'a Browser tab with no address', run: () => refuses(tools.screenshot(CHAT, { tabId: 'tab_blank' }), 'NO_URL') },
    { name: 'a malformed id', run: () => refuses(tools.read(CHAT, { tabId: '../x' }), 'BAD_INPUT') },
    { name: 'the context line lists exactly the reachable tabs, project first', run: () => {
      assert.deepEqual(tools.headerTabs(CHAT).map((t) => [t.id, t.scope]),
        [['tab_proj', 'project'], ['tab_mine', 'chat'], ['tab_term', 'chat'], ['tab_blank', 'chat'], ['tab_ext', 'chat']]);
    } },
  ]);
});

test('the request rules: a local preview stays under its prefix; any other host must be public; another site\'s navigations re-check the allowlist', async () => {
  const local = lib.localAllow('http://127.0.0.1:4317', '/preview/4400/tok/', RESOLVE);
  await checkRows([
    ['http://127.0.0.1:4317/preview/4400/tok/a.js', false, true, 'the preview itself'],
    ['ws://127.0.0.1:4317/preview/4400/tok/hmr', false, true, 'the preview\'s own HMR socket'],
    ['http://127.0.0.1:4317/api/settings', false, false, 'Worca\'s API'],
    ['http://127.0.0.1:4317/preview/4401/tok/', true, false, 'another preview'],
    ['http://127.0.0.1:5432/', false, false, 'another loopback server'],
    ['http://192.168.1.4/x', false, false, 'a private address'],
    ['http://wiki/', false, false, 'a dotless intranet name'],
    ['http://printer.local/', false, false, 'a .local name'],
    ['http://rebind.example.com/x.js', false, false, 'a public name with a loopback answer'],
    ['http://nxdomain.example.com/x.js', false, false, 'a name that does not resolve'],
    ['https://fonts.example.org/a.woff2', false, true, 'a public asset'],
    ['https://fonts.example.org/', true, false, 'the top frame never leaves the prefix'],
  ].map(([url, top, want, name]) => ({ name, run: async () => { assert.equal(await local(url, top), want); } })));
  const ext = lib.externalAllow(['docs.example.com'], RESOLVE);
  assert.equal(await ext('https://docs.example.com/b', true), true);
  assert.equal(await ext('https://evil.example/', true), false, 'a redirect off the allowlist');
  assert.equal(await ext('https://cdn.example.net/x.css', false), true);
  assert.equal(await ext('http://localhost:4317/api/x', false), false);
  assert.equal(await lib.externalAllow(['rebind.example.com'], RESOLVE)('https://rebind.example.com/', true), false, 'an allowlisted name with a private answer');
});
