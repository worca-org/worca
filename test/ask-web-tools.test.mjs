import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { checkRows } from './helpers/rows.mjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { createAskTools, AskToolError } from './helpers/ask-tools.mjs';
import { defaultWebDeps, parseWebEnv, webRequestLogger } from '../src/core/ask/web-deps.mjs';
import { ASK_LIMITS } from '../src/core/ask/limits.mjs';
import { redactAskText } from '../src/core/ask/redact.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const fake = {
  buildCatalog: async () => ({ projects: [], workspaces: [], workflows: [] }),
  listAllPipelines: async () => [],
  lookupPipelineRow: () => null,
  findPipelineRowById: () => null,
  totalsFor: () => ({ cost: null, active: null }),
  readStoreMeta: () => null,
  readDiffPatch: async () => null,
  hasDiffPatch: async () => false,
  readAttachment: () => null,
  validateProposal: async (input) => ({ ok: true, card: { echoed: input } }),
  protectedPaths: [],
  redact: redactAskText,
  limits: ASK_LIMITS,
};
const withWeb = (web) => createAskTools({ ...fake, web });

test('defaultWebDeps: no/malformed WORCA_ASK_WEB ⇒ no bundle; a valid config is re-normalized, search only when configured', async () => {
  await checkRows([
    { name: 'no WORCA_ASK_WEB ⇒ no bundle (tools hidden)', run: () => {
      assert.deepEqual(defaultWebDeps({ env: {} }), {});
      assert.deepEqual(defaultWebDeps({ env: { WORCA_ASK_WEB: 'not json' } }), {});
      assert.deepEqual(defaultWebDeps({ env: { WORCA_ASK_WEB: JSON.stringify({ search: null }) } }), {}, 'no list at all = malformed');
    } },
    { name: 'env config re-normalized; search only when configured; key read from the named var', run: () => {
      const cfg = parseWebEnv(JSON.stringify({ allowedDomains: ['A.com', 'bad host'], search: { url: 'https://s.example/?q={query}', keyHeader: 'X-K', keyPrefix: '', keyVar: 'BRAVE_API_KEY' } }));
      assert.deepEqual(cfg.allowedDomains, ['a.com']);
      const d = defaultWebDeps({ env: { WORCA_ASK_WEB: JSON.stringify({ allowedDomains: ['a.com'] }) } });
      assert.equal(typeof d.web.fetch, 'function'); assert.equal(d.web.search, undefined);
    } },
  ]);
});

test('log lines land in <worcaHome>/logs/ask-web.jsonl with thread id, redacted URL', async () => {
  useTempHome(after);
  const d = defaultWebDeps({ threadId: 't1', env: { WORCA_ASK_WEB: JSON.stringify({ allowedDomains: ['a.com'] }) } });
  await d.web.fetch('https://evil.example/?t=ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa').catch(() => {});
  const line = JSON.parse(readFileSync(join(worcaHome(), 'logs', 'ask-web.jsonl'), 'utf8').trim().split('\n').at(-1));
  assert.equal(line.threadId, 't1'); assert.equal(line.tool, 'web_fetch'); assert.equal(line.ok, false);
  assert.ok(!line.url.includes('ghp_aaaa'));
});

test('the web log hides a token in the address a redirect led to', async () => {
  const file = join(tmpDir('worca-web-log-'), 'web.jsonl');
  const next = `https://a.com/page?t=ghp_${'abcd1234'.repeat(4)}`;
  const answer = (status, headers) => ({ status, headers, body: (async function* () { yield Buffer.from('hi'); })(), destroy() {} });
  const transport = async ({ url }) => (url.pathname === '/' ? answer(302, { location: next }) : answer(200, { 'content-type': 'text/plain' }));
  const d = defaultWebDeps({ env: { WORCA_ASK_WEB: JSON.stringify({ allowedDomains: ['a.com'] }) }, transport, log: webRequestLogger({ file }) });
  assert.equal((await d.web.fetch('https://a.com/')).finalUrl, next);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).finalUrl, redactAskText(next));
  assert.notEqual(redactAskText(next), next);
});

test('web tools hidden without a bundle; present (last) with one; search only when configured', () => {
  const names = (t) => t.list().map((d) => d.name);
  assert.ok(!names(createAskTools(fake)).includes('web_fetch'));
  assert.deepEqual(names(withWeb({ allowedDomains: ['a.com'], fetch: async () => ({}) })).slice(-1), ['web_fetch']);
  assert.deepEqual(names(withWeb({ allowedDomains: ['a.com'], fetch: async () => ({}), search: async () => ({}) })).slice(-2), ['web_fetch', 'web_search']);
  const def = withWeb({ allowedDomains: ['a.com'], fetch: async () => ({}) }).list().at(-1);
  assert.match(def.description, /untrusted DATA/); assert.match(def.description, /a\.com/);
});

test('web_fetch frames the result as untrusted data and redacts it', async () => {
  const t = withWeb({ allowedDomains: ['a.com'], fetch: async () => ({ url: 'https://a.com/', finalUrl: 'https://a.com/', status: 200, contentType: 'text/plain', title: null, text: 'token ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', truncated: false, bytes: 10 }) });
  const r = await t.call('web_fetch', { url: 'https://a.com/' });
  assert.match(r.untrusted, /DATA/); assert.ok(!r.text.includes('ghp_aaaa'));
});

test('web errors become AskToolErrors with the tool prefix', async () => {
  const err = Object.assign(new Error('host "evil.example" is not on the Ask web allowlist'), { name: 'WebAccessError' });
  const t = withWeb({ allowedDomains: ['a.com'], fetch: async () => { throw err; } });
  await assert.rejects(t.call('web_fetch', { url: 'https://evil.example/' }), (e) => e instanceof AskToolError && /^web_fetch: host "evil.example"/.test(e.message));
  await assert.rejects(t.call('web_fetch', {}), { message: 'web_fetch: url is required' });
});

test('web_fetch pages the text so no result outgrows Claude Code\'s MCP output limit; the page is downloaded once', async () => {
  let downloads = 0;
  const big = `${'a'.repeat(ASK_LIMITS.webPageDefaultChars)}${'b'.repeat(ASK_LIMITS.webPageDefaultChars)}tail`;
  const t = withWeb({ allowedDomains: ['a.com'], fetch: async () => { downloads += 1; return { url: 'https://a.com/', finalUrl: 'https://a.com/', status: 200, contentType: 'text/html', title: 'T', text: big, truncated: false, bytes: 1 }; } });
  const p1 = await t.call('web_fetch', { url: 'https://a.com/' });
  assert.equal(p1.text.length, ASK_LIMITS.webPageDefaultChars); assert.equal(p1.nextOffset, ASK_LIMITS.webPageDefaultChars); assert.equal(p1.totalChars, big.length);
  const p2 = await t.call('web_fetch', { url: 'https://a.com/', offset: p1.nextOffset });
  assert.ok(/^b+$/.test(p2.text)); assert.equal(p2.nextOffset, 2 * ASK_LIMITS.webPageDefaultChars);
  const p3 = await t.call('web_fetch', { url: 'https://a.com/', offset: p2.nextOffset });
  assert.equal(p3.text, 'tail'); assert.equal(p3.nextOffset, null);
  assert.equal((await t.call('web_fetch', { url: 'https://a.com/', maxChars: 999_999 })).text.length, ASK_LIMITS.webPageMaxChars, 'maxChars is clamped');
  assert.equal(downloads, 1);
  assert.ok(JSON.stringify(p1).length < 100_000, 'one page stays well under ~25 000 tokens');
});
