import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkRows } from './helpers/rows.mjs';
import { checkWebUrl, isBlockedAddress, makeGuardedLookup, createWebFetcher, httpsTransport, WebAccessError } from '../src/core/ask/web-fetch.mjs';
import { askWebAccess } from '../src/core/ask/web-access.mjs';

const ALLOW = ['docs.example.com', '*.mdn.io'];
const res = (status, headers, body = '') => ({ status, headers, body: (async function* () { if (body) yield Buffer.from(body); })(), destroy() {} });

test('checkWebUrl: allowlist, https, creds, port, IP literals and data-carrying URLs are refused', async () => {
  await checkRows([
    { name: 'checkWebUrl: allowlist, https, creds, port, IP literals', run: () => {
      assert.equal(checkWebUrl('https://docs.example.com/a#frag', ALLOW).href, 'https://docs.example.com/a');
      assert.throws(() => checkWebUrl('http://docs.example.com/', ALLOW), WebAccessError);
      assert.throws(() => checkWebUrl('https://u:p@docs.example.com/', ALLOW), WebAccessError);
      assert.throws(() => checkWebUrl('https://docs.example.com:8443/', ALLOW), WebAccessError);
      assert.throws(() => checkWebUrl('https://127.0.0.1/', ALLOW), WebAccessError);
      assert.throws(() => checkWebUrl('https://[::1]/', ALLOW), WebAccessError);
      assert.throws(() => checkWebUrl('https://2130706433/', ALLOW), WebAccessError);
      assert.throws(() => checkWebUrl('https://evil.example/', ALLOW), { name: 'WebAccessError', code: 'not-allowlisted' });
    } },
    { name: 'checkWebUrl: data-carrying URLs are refused', run: () => {
      assert.throws(() => checkWebUrl(`https://docs.example.com/?q=${'a'.repeat(257)}`, ALLOW), WebAccessError);
      assert.throws(() => checkWebUrl(`https://docs.example.com/${'a/'.repeat(300)}`, ALLOW), WebAccessError);
      assert.throws(() => checkWebUrl(`https://docs.example.com/?d=${'QUJD'.repeat(16)}`, ALLOW), WebAccessError);
      assert.throws(() => checkWebUrl(`https://docs.example.com/${'deadbeef01'.repeat(7)}`, ALLOW), WebAccessError);
      checkWebUrl(`https://docs.example.com/${'a-long-lowercase-article-slug-'.repeat(3)}`, ALLOW);
      checkWebUrl('https://docs.example.com/commit/0123456789abcdef0123456789abcdef01234567', ALLOW);
      checkWebUrl('https://x.mdn.io/en-US/docs/Web/API/WebGL_API/Tutorial/Adding_2D_content_to_a_WebGL_context', ALLOW);
      checkWebUrl('https://docs.example.com/wiki/List_of_Presidents_of_the_United_States_by_previous_experience_in_office', ALLOW);
      assert.throws(() => checkWebUrl(`https://docs.example.com/x?d=${Buffer.from('A'.repeat(60)).toString('base64url')}`, ALLOW), WebAccessError);
    } },
  ]);
});

test('a chat reaches the hosts of its person, and never more of them than the team allows', () => {
  const TEAM = ['docs.example.com', '*.mdn.io'];
  const access = (local, doc, chatHosts) => askWebAccess({ projectKey: doc && 'p', chatHosts, readLocal: () => ({ enabled: true, anyHost: false, allowedDomains: [], ...local }), policyFor: () => doc && { doc: { fields: doc } } });
  const team = (value) => ({ 'ask.webAllowedDomains': { kind: 'soft', value } });
  for (const [what, got, want] of [
    ['own list, no team', access({ allowedDomains: ['a.example.com'] }, null, ['b.example.com']), ['a.example.com', 'b.example.com']],
    ['any host, no team', access({ anyHost: true }, null), ['*']],
    ['any host, team list', access({ anyHost: true }, team(TEAM)), TEAM],
    ['own list, team list', access({ allowedDomains: ['docs.example.com', 'evil.example', 'x.mdn.io', '*.example.com', '*.sub.mdn.io'] }, team(TEAM)), ['docs.example.com', 'x.mdn.io', '*.sub.mdn.io']],
    ['a host the chat added', access({}, team(TEAM), ['evil.example', 'docs.example.com']), ['docs.example.com']],
    ['an empty team list', access({ anyHost: true }, team([])), []],
  ]) assert.deepEqual(got.allowedDomains, want, what);
  assert.equal(access({}, { 'ask.webEnabled': { kind: 'soft', value: false } }).enabled, false, 'switched off by the team');
  assert.equal(access({ enabled: false }, { 'ask.webEnabled': { kind: 'soft', value: true } }).enabled, false, 'switched off by the person');
});

test('SSRF: isBlockedAddress covers loopback/private/link-local/ULA/mapped (NAT64 decoded); guardedLookup refuses a host resolving there (mixed answers too); the real transport uses it', async () => {
  await checkRows([
    { name: 'isBlockedAddress covers loopback, private, link-local/metadata, ULA, mapped; NAT64 decodes', run: () => {
      for (const a of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.100.100.200', '0.0.0.0', '::1', '::', 'fe80::1', 'fd00:ec2::254', '::ffff:127.0.0.1', '64:ff9b::7f00:1', 'ff02::1']) assert.equal(isBlockedAddress(a), true, a);
      for (const a of ['::127.0.0.1', '64:ff9b:0:0:0:0:7f00:1', 'fe80::1%en0']) assert.equal(isBlockedAddress(a), true, a);
      for (const a of ['::ffff:0:a00:1', '64:ff9b::1:0:0:1', '::ffff:8.8.8.8%en0', 'docs.example.com', '', undefined]) assert.equal(isBlockedAddress(a), true, String(a));
      for (const a of ['93.184.216.34', '8.8.8.8', '::ffff:93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946', '64:ff9b::5db8:d822']) assert.equal(isBlockedAddress(a), false, a);
    } },
    { name: 'guardedLookup refuses a hostname resolving to 127.0.0.1 (and mixed answers)', run: async () => {
      const lookup = makeGuardedLookup((h, o, cb) => cb(null, [{ address: '127.0.0.1', family: 4 }]));
      const err = await new Promise((r) => lookup('docs.example.com', { all: true }, (e) => r(e)));
      assert.equal(err.code, 'EWORCA_BLOCKED');
      const mixed = makeGuardedLookup((h, o, cb) => cb(null, [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.1', family: 4 }]));
      assert.equal((await new Promise((r) => mixed('x', {}, (e) => r(e)))).code, 'EWORCA_BLOCKED');
      const ok = makeGuardedLookup((h, o, cb) => cb(null, [{ address: '93.184.216.34', family: 4 }]));
      assert.deepEqual(await new Promise((r) => ok('x', {}, (e, a, f) => r([e, a, f]))), [null, '93.184.216.34', 4]);
    } },
    { name: 'real https transport uses the guarded lookup (no connection to 127.0.0.1)', run: async () => {
      const lookup = makeGuardedLookup((h, o, cb) => cb(null, [{ address: '127.0.0.1', family: 4 }]));
      await assert.rejects(httpsTransport({ url: new URL('https://docs.example.com/'), lookup, headers: {}, signal: AbortSignal.timeout(5000) }), { code: 'EWORCA_BLOCKED' });
    } },
  ]);
});

test('redirects are re-checked: non-allowlisted host, http, >3 hops', async () => {
  for (const to of ['https://evil.example/', 'http://docs.example.com/', 'https://docs.example.com:8443/', 'https://127.0.0.1/']) {
    const asked = [];
    const transport = async ({ url }) => { asked.push(url.href); return res(302, { location: to }); };
    await assert.rejects(createWebFetcher({ allowedDomains: ALLOW, transport }).fetch('https://docs.example.com/'), WebAccessError);
    assert.deepEqual(asked, ['https://docs.example.com/'], `${to} is never asked`);
  }
  let n = 0;
  await assert.rejects(createWebFetcher({ allowedDomains: ALLOW, transport: async () => res(301, { location: `/r${n += 1}` }) }).fetch('https://docs.example.com/'), WebAccessError);
  let calls = 0;
  const r = await createWebFetcher({ allowedDomains: ALLOW, transport: async ({ url }) => (calls += 1, url.pathname === '/' ? res(302, { location: 'https://x.mdn.io/p' }) : res(200, { 'content-type': 'text/plain' }, 'hi')) }).fetch('https://docs.example.com/');
  assert.equal(r.finalUrl, 'https://x.mdn.io/p'); assert.equal(r.text, 'hi'); assert.equal(calls, 2);
});
