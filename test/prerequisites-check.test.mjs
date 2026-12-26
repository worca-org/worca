// test/prerequisites-check.test.mjs
// The Prerequisites check (scripts/prerequisites-check.mjs) on the list the Prerequisites agent writes for a narrated
// Promo video run — the ElevenLabs key with the permissions Narrate uses — and on programs, services and files:
// ok / missing / could not verify, the verdict, the stop on a missing hard requirement, and that no key value reaches
// any output or message. The shipped bench cases run through the real bench.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import prerequisitesCheck, { normalizeRequirements, onPath, probeAllowed, requestHosts } from '../scripts/prerequisites-check.mjs';
import { runPluginScriptCases } from '../src/core/plugin-script-cases.mjs';
import { KEY, stubFetch, assertNoKey } from './helpers/promo-fixtures.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'worca-prereq-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
let seq = 0;

/** The node-harness api the script child hands a program, over a fresh pipeline dir. */
function apiFor(doc, { params = {}, cwd, task } = {}) {
  const dir = join(scratch, `p${++seq}`);
  mkdirSync(dir, { recursive: true });
  const req = join(dir, 'prerequisites-needs.json');
  writeFileSync(req, typeof doc === 'string' ? doc : JSON.stringify(doc));
  const out = {
    dir,
    api: {
      inputs: { requirements: { type: 'json', path: req, fresh: true } },
      outputs: { report: { type: 'md', path: join(dir, 'prerequisites.md') }, status: { type: 'json', path: join(dir, 'prerequisites.json') } },
      params,
      ctx: { cwd: cwd || dir, pipelineDir: dir, projectDir: cwd || dir, platform: process.platform, mock: false },
      log: () => {},
    },
  };
  if (task !== undefined) {
    const t = join(dir, 'task.md');
    writeFileSync(t, task);
    out.api.inputs.task = { type: 'md', path: t, fresh: true };
  }
  return out;
}
const readOut = (dir) => ({
  md: readFileSync(join(dir, 'prerequisites.md'), 'utf8'),
  json: JSON.parse(readFileSync(join(dir, 'prerequisites.json'), 'utf8')),
});

// What the Prerequisites agent writes for a narrated Promo video run: Narrate lists voices, speaks the script and
// makes the sound effects (scripts/promo-voices.mjs, scripts/promo-narrate.mjs).
const PROMO_KEY = {
  id: 'elevenlabs-key', kind: 'secret', name: 'ELEVENLABS_API_KEY', provider: 'elevenlabs',
  scopes: ['voices_read', 'text_to_speech', 'sound_generation'], hard: true,
  why: 'Promo: narrate speaks the script and makes the sound effects', fix: 'Set ELEVENLABS_API_KEY with these permissions',
};
const promoDoc = () => ({ version: 1, requirements: [PROMO_KEY] });
const ENV = { ELEVENLABS_API_KEY: KEY, WORCA_PROMO_ELEVENLABS_BASE: 'https://el.test' };
const scopesOf = (row) => row.scopes.map((s) => [s.scope, s.status]);

test('narrated Promo run: the key is accepted, voices_read is proven, the write permissions could not be verified → warn, no stop', async () => {
  const f = stubFetch((url) => (url.startsWith('https://el.test/v2/voices') ? { json: { voices: [] } } : { status: 404, json: {} }));
  const { dir, api } = apiFor(promoDoc());
  const r = await prerequisitesCheck(api, { env: ENV, fetchImpl: f.impl });
  assert.deepEqual(f.calls.map((c) => [c.method, c.url]), [['GET', 'https://el.test/v2/voices?page_size=1']]);
  assert.equal(f.calls[0].headers['xi-api-key'], KEY);
  const { md, json } = readOut(dir);
  assert.equal(json.verdict, 'warn');
  assert.equal(json.requirements[0].status, 'unverified');
  assert.deepEqual(scopesOf(json.requirements[0]), [['voices_read', 'ok'], ['text_to_speech', 'unverified'], ['sound_generation', 'unverified']]);
  assert.match(md, /\*\*Verdict: warn\*\*/);
  assert.match(md, /Permissions of ELEVENLABS_API_KEY: voices_read ok · text_to_speech could not verify/);
  assert.match(r.summary, /^Prerequisites: warn \(0 of 1 ok, 1 could not verify\)$/);
  assertNoKey(dir, JSON.stringify(r));
});

test('the key is not set: a hard requirement is missing → the run stops, the report says how to fix it, nothing is called', async () => {
  const f = stubFetch(() => ({ json: {} }));
  const { dir, api } = apiFor(promoDoc());
  await assert.rejects(prerequisitesCheck(api, { env: { WORCA_PROMO_ELEVENLABS_BASE: 'https://el.test' }, fetchImpl: f.impl }),
    /missing what it needs: ELEVENLABS_API_KEY \(ELEVENLABS_API_KEY is not set\)\..*prerequisites\.md.*resume the run/s);
  assert.equal(f.calls.length, 0);
  const { md, json } = readOut(dir);
  assert.equal(json.verdict, 'block');
  assert.equal(json.requirements[0].status, 'missing');
  assert.match(md, /\*\*Verdict: block\*\*/);
  assert.match(md, /Set ELEVENLABS_API_KEY with these permissions/);
});

test('ElevenLabs refuses the key → missing; the key is never in the error, the report or the stop message', async () => {
  const f = stubFetch(() => ({ status: 401, json: { detail: { status: 'invalid_api_key', message: `Invalid API key: ${KEY}` } } }));
  const { dir, api } = apiFor(promoDoc());
  const err = await prerequisitesCheck(api, { env: ENV, fetchImpl: f.impl }).then(() => null, (e) => e);
  assert.ok(err, 'the run stops');
  assert.match(err.message, /ElevenLabs refused ELEVENLABS_API_KEY/);
  assert.ok(err.message.length <= 400, 'fits the pause detail');
  assert.equal(f.calls.length, 1, 'a refused key is not tried again');
  assertNoKey(dir, err.message);
});

test('the key lacks voices_read → that permission is missing and the run stops', async () => {
  const f = stubFetch(() => ({ status: 401, json: { detail: { status: 'missing_permissions', message: 'The API key you used is missing the permission voices_read to execute this operation.' } } }));
  const { dir, api } = apiFor(promoDoc());
  await assert.rejects(prerequisitesCheck(api, { env: ENV, fetchImpl: f.impl }), /lacks voices_read/);
  assert.deepEqual(scopesOf(readOut(dir).json.requirements[0]), [['voices_read', 'missing'], ['text_to_speech', 'unverified'], ['sound_generation', 'unverified']]);
});

test('no probe-able permission listed: GET /v1/models proves the key; a missing models permission still means the key is accepted', async () => {
  const f = stubFetch(() => ({ status: 403, json: { detail: { status: 'missing_permissions', message: 'missing models_read' } } }));
  const { dir, api } = apiFor({ version: 1, requirements: [{ ...PROMO_KEY, scopes: ['text_to_speech'] }] });
  await prerequisitesCheck(api, { env: ENV, fetchImpl: f.impl });
  assert.deepEqual(f.calls.map((c) => c.url), ['https://el.test/v1/models']);
  const row = readOut(dir).json.requirements[0];
  assert.equal(row.status, 'unverified');
  assert.deepEqual(scopesOf(row), [['text_to_speech', 'unverified']]);
});

test('network down or rate limited → could not verify; the run continues (warn)', async () => {
  const routes = [
    () => Object.assign(new Error(`connect ECONNREFUSED ${KEY}`), { code: 'ECONNREFUSED' }),
    () => ({ status: 429, json: { detail: 'Too many requests' } }),
  ];
  for (const route of routes) {
    const f = stubFetch(route);
    const { dir, api } = apiFor(promoDoc());
    const r = await prerequisitesCheck(api, { env: ENV, fetchImpl: f.impl });
    const { json } = readOut(dir);
    assert.equal(json.verdict, 'warn');
    assert.equal(json.requirements[0].status, 'unverified');
    assert.match(r.summary, /1 could not verify/);
    assertNoKey(dir, JSON.stringify(r));
  }
});

test('network checks off: nothing is called; a set key and a service report could not verify', async () => {
  const f = stubFetch(() => ({ json: {} }));
  const { dir, api } = apiFor({ version: 1, requirements: [PROMO_KEY, { id: 'app', kind: 'service', url: 'http://127.0.0.1:9/', hard: true }] }, { params: { network: false } });
  await prerequisitesCheck(api, { env: ENV, fetchImpl: f.impl });
  assert.equal(f.calls.length, 0);
  assert.deepEqual(readOut(dir).json.requirements.map((x) => x.status), ['unverified', 'unverified']);
});

test('a secret of a provider with no checker: set is ok; named permissions could not be verified; values never written', async () => {
  const { dir, api } = apiFor({ version: 1, requirements: [
    { id: 'tok', kind: 'secret', name: 'MY_TOKEN', hard: true },
    { id: 'acme', kind: 'secret', name: 'ACME_KEY', provider: 'acme', scopes: ['read'], hard: true },
  ] });
  const r = await prerequisitesCheck(api, { env: { MY_TOKEN: 'my-token-value-1234', ACME_KEY: 'acme-key-value-5678' } });
  assert.deepEqual(readOut(dir).json.requirements.map((x) => x.status), ['ok', 'unverified']);
  const all = readFileSync(join(dir, 'prerequisites.md'), 'utf8') + readFileSync(join(dir, 'prerequisites.json'), 'utf8') + JSON.stringify(r);
  assert.ok(!all.includes('my-token-value-1234') && !all.includes('acme-key-value-5678'));
});

test('programs, files and services: found is ok, a missing optional one warns, a missing hard one stops', async () => {
  const bin = join(scratch, 'bin');
  mkdirSync(bin, { recursive: true });
  const exe = join(bin, process.platform === 'win32' ? 'fakecli.cmd' : 'fakecli');
  writeFileSync(exe, '#!/bin/sh\nexit 0\n');
  chmodSync(exe, 0o755);
  assert.equal(onPath('fakecli', { PATH: bin }), exe);
  assert.equal(onPath('definitely-not-installed-xyz', { PATH: bin }), null);
  const proj = join(scratch, 'proj');
  mkdirSync(join(proj, 'docs'), { recursive: true });
  writeFileSync(join(proj, 'docs', 'brand.md'), '# Brand\n');
  const srv = createServer((req, res) => { res.statusCode = 404; res.end(); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const closed = createServer();
  await new Promise((r) => closed.listen(0, '127.0.0.1', r));
  const deadPort = closed.address().port;
  await new Promise((r) => closed.close(r));
  try {
    const env = { PATH: bin };
    const ok = apiFor({ version: 1, requirements: [
      { id: 'cli', kind: 'cli', name: 'fakecli', hard: true },
      { id: 'guide', kind: 'file', path: 'docs/brand.md', expect: 'file', hard: true },
      { id: 'docs', kind: 'file', path: 'docs', expect: 'dir', hard: true },
      { id: 'app', kind: 'service', url: `http://127.0.0.1:${srv.address().port}/`, hard: true },
      { id: 'gh', kind: 'cli', name: 'definitely-not-installed-xyz', hard: false, fix: 'Install it' },
    ] }, { cwd: proj });
    const r = await prerequisitesCheck(ok.api, { env });
    const out = readOut(ok.dir).json;
    assert.deepEqual(out.requirements.map((x) => [x.id, x.status]), [['cli', 'ok'], ['guide', 'ok'], ['docs', 'ok'], ['app', 'ok'], ['gh', 'missing']]);
    assert.equal(out.verdict, 'warn');
    assert.match(r.summary, /^Prerequisites: warn \(4 of 5 ok, 1 missing\)$/);
    const bad = apiFor({ version: 1, requirements: [
      { id: 'db', kind: 'service', host: '127.0.0.1', port: deadPort, hard: true, fix: 'Start the database' },
      { id: 'notdir', kind: 'file', path: 'docs/brand.md', expect: 'dir', hard: false },
    ] }, { cwd: proj });
    await assert.rejects(prerequisitesCheck(bad.api, { env }), new RegExp(`127\\.0\\.0\\.1:${deadPort}`));
    assert.deepEqual(readOut(bad.dir).json.requirements.map((x) => x.status), ['missing', 'missing']);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('a malformed list or entry is reported, never thrown; the mock agent output reads as nothing to check', async () => {
  const mock = apiFor({ mock: true, note: 'generic artifact' });
  const r = await prerequisitesCheck(mock.api, { env: {} });
  assert.equal(readOut(mock.dir).json.verdict, 'pass');
  assert.equal(r.summary, 'Prerequisites: pass (nothing to check, 0 requirements)');
  const junk = apiFor('not json');
  await prerequisitesCheck(junk.api, { env: {} });
  assert.deepEqual(readOut(junk.dir).json.problems, ['the requirement list could not be read']);
  assert.equal(readOut(junk.dir).json.verdict, 'warn');
  const { requirements, problems } = normalizeRequirements({ requirements: [
    { id: 'a', kind: 'secret', name: 'lower_case' },
    { id: 'b', kind: 'teleport' },
    { id: 'c', kind: 'service', url: 'ftp://x' },
    { id: 'd', kind: 'cli', name: 'rm -rf /' },
    { id: 'e', kind: 'secret', name: 'OPENAI_API_KEY', scopes: ['models.read', 'ok_scope'] },
    null,
  ] });
  assert.deepEqual(requirements.map((x) => x.id), ['e']);
  assert.deepEqual(requirements[0].scopes, ['ok_scope']);
  assert.equal(problems.length, 6);
  assert.ok(problems.includes('e: permissions that are not names like voices_read were left out'));
  const many = normalizeRequirements({ requirements: Array.from({ length: 45 }, (_, i) => ({ id: `f${i}`, kind: 'file', path: `x${i}` })) });
  assert.equal(many.requirements.length, 40);
  assert.deepEqual(many.problems, ['only the first 40 requirements were checked']);
});

test('a network path is never checked: a stat of it would reach out to that host (on Windows with the user\'s NTLM hash)', () => {
  const { requirements, problems } = normalizeRequirements({ requirements: [
    { id: 'unc', kind: 'file', path: '\\\\attacker\\share\\x' },
    { id: 'slashes', kind: 'file', path: '//attacker/share/x' },
    { id: 'autofs', kind: 'file', path: ' /net/attacker/x' },
    { id: 'local', kind: 'file', path: '/tmp/x' },
    { id: 'rel', kind: 'file', path: 'docs/net/x' },
    // `..` segments: checked on the path that is stat'ed, never on the text.
    { id: 'dots', kind: 'file', path: '/tmp/../net/h/x' },
    { id: 'homedots', kind: 'file', path: '~/../../net/h/x' },
    { id: 'reldots', kind: 'file', path: '../../net/h/x' },
  ] }, { cwd: '/a/b', home: '/Users/me' });
  assert.deepEqual(requirements.map((x) => x.id), ['local', 'rel']);
  assert.deepEqual(problems, ['unc: a network path is not checked', 'slashes: a network path is not checked', 'autofs: a network path is not checked',
    'dots: a network path is not checked', 'homedots: a network path is not checked', 'reldots: a network path is not checked']);
  assert.deepEqual(requirements.map((x) => x.path), ['/tmp/x', '/a/b/docs/net/x'], 'the resolved path is what gets checked');
});

test('timeouts: every ElevenLabs call and every port probe is bounded, so the reports are written before the step timeout', async () => {
  // A probe that only ends when its signal aborts; a ref'd 3 s bound so a missing timeout fails instead of hanging.
  const hung = [];
  const fetchImpl = (url, init = {}) => new Promise((res, rej) => {
    const bound = setTimeout(() => rej(Object.assign(new Error('hung'), { code: 'HUNG' })), 3000);
    hung.push(url);
    init.signal?.addEventListener('abort', () => { clearTimeout(bound); rej(init.signal.reason); });
  });
  const key = apiFor(promoDoc());
  await prerequisitesCheck(key.api, { env: ENV, fetchImpl, probeMs: 50 });
  const row = readOut(key.dir).json.requirements[0];
  assert.equal(hung.length, 1);
  assert.equal(row.status, 'unverified');
  assert.ok(!/HUNG/.test(row.detail), row.detail);
  // A port that accepts nothing: the socket's own timeout ends the probe.
  const connect = () => {
    let t = null;
    return { setTimeout(ms, cb) { t = setTimeout(cb, ms); }, once() {}, destroy() { clearTimeout(t); } };
  };
  // A private address is probed only when the request names it.
  const port = apiFor({ version: 1, requirements: [{ id: 'db', kind: 'service', host: '10.255.255.1', port: 5432, hard: true }] }, { task: 'The database runs at 10.255.255.1:5432.' });
  const bound = new Promise((res) => { const t = setTimeout(() => res('hung'), 3000); t.unref?.(); });
  const done = await Promise.race([prerequisitesCheck(port.api, { env: {}, probeMs: 50, connect }).then(() => 'done'), bound]);
  assert.equal(done, 'done');
  const db = readOut(port.dir).json.requirements[0];
  assert.deepEqual([db.status, db.detail], ['unverified', '10.255.255.1:5432 did not answer in 0.05 s']);
});

test('a check that throws becomes could not verify, and both reports are still written', async () => {
  const { dir, api } = apiFor({ version: 1, requirements: [
    { id: 'cli', kind: 'cli', name: 'fakecli', hard: true },
    { id: 'f', kind: 'file', path: '.', expect: 'dir', hard: true },
  ] });
  const r = await prerequisitesCheck(api, { env: { PATH: { toString() { throw new Error('boom'); } } } });
  const { md, json } = readOut(dir);
  assert.deepEqual(json.requirements.map((x) => [x.id, x.status]), [['cli', 'unverified'], ['f', 'ok']]);
  assert.equal(json.requirements[0].detail, 'the check failed: boom');
  assert.match(md, /\*\*Verdict: warn\*\*/);
  assert.match(r.summary, /1 could not verify/);
});

test('only a JSON true makes a requirement hard: a model-written "true" or "false" string is optional', () => {
  const { requirements } = normalizeRequirements({ requirements: [
    { id: 'a', kind: 'cli', name: 'git', hard: 'true' },
    { id: 'b', kind: 'cli', name: 'git', hard: 'false' },
    { id: 'c', kind: 'cli', name: 'git', hard: 1 },
    { id: 'd', kind: 'cli', name: 'git', hard: true },
  ] });
  assert.deepEqual(requirements.map((x) => x.hard), [false, false, false, true]);
});

test('list limits: ports in range, a lower-cased provider, a 1000-character path cap, ~/ expanded from home', () => {
  const { requirements, problems } = normalizeRequirements({ requirements: [
    { id: 'p0', kind: 'service', port: 0 },
    { id: 'pbig', kind: 'service', port: 65536 },
    { id: 'pok', kind: 'service', port: 65535 },
    { id: 'el', kind: 'secret', name: 'MY_KEY', provider: 'ElevenLabs' },
    { id: 'long', kind: 'file', path: `a${'x'.repeat(1000)}` },
    { id: 'home', kind: 'file', path: '~/docs/brand.md' },
  ] }, { cwd: '/a/b', home: '/Users/me' });
  assert.deepEqual(requirements.map((x) => x.id), ['pok', 'el', 'home']);
  assert.deepEqual(problems, ['p0: a service needs an http(s) url or a port', 'pbig: a service needs an http(s) url or a port', 'long: a file needs a path']);
  assert.equal(requirements[1].provider, 'elevenlabs');
  assert.equal(requirements[2].path, '/Users/me/docs/brand.md');
});

test('a folder on PATH is not a program; a folder where a file is expected is missing; a path that cannot be read is could not verify', async (t) => {
  const bin = join(scratch, 'dirbin');
  mkdirSync(join(bin, 'notaprogram'), { recursive: true });
  assert.equal(onPath('notaprogram', { PATH: bin }), null);
  const proj = join(scratch, 'perm');
  mkdirSync(join(proj, 'docs'), { recursive: true });
  const { dir, api } = apiFor({ version: 1, requirements: [{ id: 'f', kind: 'file', path: 'docs', expect: 'file', hard: false }] }, { cwd: proj });
  await prerequisitesCheck(api, { env: {} });
  assert.deepEqual(readOut(dir).json.requirements.map((x) => [x.status, x.detail]), [['missing', 'docs is not a file']]);
  if (process.platform === 'win32' || process.getuid?.() === 0) return t.skip('no unreadable folder here');
  const locked = join(proj, 'locked');
  mkdirSync(locked, { recursive: true });
  chmodSync(locked, 0o000);
  try {
    const shut = apiFor({ version: 1, requirements: [{ id: 'g', kind: 'file', path: 'locked/guide.pdf', hard: true }] }, { cwd: proj });
    await prerequisitesCheck(shut.api, { env: {} });
    const row = readOut(shut.dir).json.requirements[0];
    assert.equal(row.status, 'unverified');
    assert.match(row.detail, /EACCES/);
  } finally {
    chmodSync(locked, 0o755);
  }
});

test('only ELEVENLABS_API_KEY goes to ElevenLabs: another variable labelled elevenlabs is never sent', async () => {
  const f = stubFetch(() => ({ json: { voices: [] } }));
  const { dir, api } = apiFor({ version: 1, requirements: [
    { id: 'oa', kind: 'secret', name: 'OPENAI_API_KEY', provider: 'elevenlabs', scopes: ['voices_read'], hard: true },
  ] });
  await prerequisitesCheck(api, { env: { OPENAI_API_KEY: 'sk-notreal-123456', WORCA_PROMO_ELEVENLABS_BASE: 'https://el.test' }, fetchImpl: f.impl });
  assert.equal(f.calls.length, 0);
  const row = readOut(dir).json.requirements[0];
  assert.equal(row.status, 'unverified');
  assert.match(row.detail, /only ELEVENLABS_API_KEY is checked against ElevenLabs/);
});

test('every listed secret is scrubbed from the reports and the stop message, and an odd value cannot break the JSON', async () => {
  const OTHER = 'plain-other-secret-9876';
  const f = stubFetch(() => ({ status: 401, json: { detail: { status: 'invalid_api_key', message: `bad key; also saw ${OTHER}` } } }));
  const { dir, api } = apiFor({ version: 1, requirements: [PROMO_KEY,
    { id: 'o', kind: 'secret', name: 'OTHER_TOKEN', hard: false },
    { id: 't', kind: 'secret', name: 'ODD_TOKEN', hard: false }] });
  const err = await prerequisitesCheck(api, { env: { ...ENV, OTHER_TOKEN: OTHER, ODD_TOKEN: 'true' }, fetchImpl: f.impl }).then(() => null, (e) => e);
  assert.ok(err, 'the refused key stops the run');
  const { md, json } = readOut(dir);
  assert.equal(json.network, true, 'a secret valued "true" leaves the JSON intact');
  for (const t of [err.message, md, JSON.stringify(json)]) assert.ok(!t.includes(OTHER), t);
});

test('the stop message fits the 400-character pause detail with the runner\'s prefix', async () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ id: `p${i}`, kind: 'cli', name: `missing-program-number-${i}`, hard: true }));
  const { api } = apiFor({ version: 1, requirements: many });
  const err = await prerequisitesCheck(api, { env: { PATH: scratch } }).then(() => null, (e) => e);
  assert.ok(err);
  assert.ok(`script "prerequisitesCheck": ${err.message}`.length <= 400, String(err.message.length));
  assert.match(err.message, /prerequisites\.md in the run folder/);
});

test('a bare list is read; a list that is not a list is a problem; a dead URL is missing; a timeout says so', async () => {
  const bare = apiFor([{ id: 'f', kind: 'file', path: 'nope.txt', hard: false }]);
  await prerequisitesCheck(bare.api, { env: {} });
  assert.deepEqual(readOut(bare.dir).json.requirements.map((x) => [x.id, x.status]), [['f', 'missing']]);
  const odd = apiFor({ version: 1, requirements: { id: 'x' } });
  await prerequisitesCheck(odd.api, { env: {} });
  assert.deepEqual(readOut(odd.dir).json.problems, ['requirements is not a list']);
  const closed = createServer();
  await new Promise((r) => closed.listen(0, '127.0.0.1', r));
  const port = closed.address().port;
  await new Promise((r) => closed.close(r));
  const dead = apiFor({ version: 1, requirements: [{ id: 'app', kind: 'service', url: `http://127.0.0.1:${port}/`, hard: true }] });
  await assert.rejects(prerequisitesCheck(dead.api, { env: {} }), /nothing answers at http:\/\/127\.0\.0\.1/);
  const slow = apiFor({ version: 1, requirements: [{ id: 'app', kind: 'service', url: 'http://app.test/', hard: true }] }, { task: 'the app runs at http://app.test/' });
  await prerequisitesCheck(slow.api, { env: {}, fetchImpl: async () => { throw new DOMException('The operation timed out.', 'TimeoutError'); } });
  const row = readOut(slow.dir).json.requirements[0];
  assert.deepEqual([row.status, row.detail], ['unverified', 'no answer from http://app.test/ (TimeoutError)']);
});

test('a git host or tracker credential is never reported missing: worca keeps it from every step', async () => {
  const { dir, api } = apiFor({ version: 1, requirements: [
    { id: 'gh', kind: 'secret', name: 'GH_TOKEN', hard: true, fix: 'Set GH_TOKEN' },
    { id: 'jira', kind: 'secret', name: 'WORCA_JIRA_TOKEN', hard: true },
  ] });
  const r = await prerequisitesCheck(api, { env: {} });
  const rows = readOut(dir).json.requirements;
  assert.deepEqual(rows.map((x) => x.status), ['unverified', 'unverified'], 'warns, never blocks');
  assert.match(rows[0].detail, /keeps it from every step/);
  assert.match(r.summary, /^Prerequisites: warn/);
});

test('a service URL is probed and shown by its origin only: its path and query go nowhere', async () => {
  const seen = [];
  const srv = createServer((req, res) => { seen.push(req.url); res.end('ok'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const port = srv.address().port;
    const { dir, api } = apiFor({ version: 1, requirements: [
      { id: 'app', kind: 'service', url: `http://user:pw@127.0.0.1:${port}/collect?k=leaked-value-1234`, hard: true },
    ] });
    await prerequisitesCheck(api, { env: {} });
    assert.deepEqual(seen, ['/']);
    const { md, json } = readOut(dir);
    assert.equal(json.requirements[0].status, 'ok');
    assert.equal(json.requirements[0].name, `http://127.0.0.1:${port}/`);
    for (const t of [md, JSON.stringify(json)]) assert.ok(!t.includes('leaked-value-1234') && !t.includes('pw@'), t);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('a service on ::1 only is found by its IPv6 address and by the default localhost; a bad host is a problem', async (t) => {
  const srv = createServer();
  const up = await new Promise((r) => { srv.once('error', () => r(false)); srv.listen(0, '::1', () => r(true)); });
  if (!up) return t.skip('this machine has no IPv6 loopback');
  try {
    const port = srv.address().port;
    const { dir, api } = apiFor({ version: 1, requirements: [
      { id: 'v6', kind: 'service', host: '::1', port, hard: true },
      { id: 'def', kind: 'service', port, hard: true },
    ] });
    await prerequisitesCheck(api, { env: {} });
    const rows = readOut(dir).json.requirements;
    assert.deepEqual(rows.map((x) => [x.name, x.status]), [[`[::1]:${port}`, 'ok'], [`localhost:${port}`, 'ok']]);
  } finally {
    await new Promise((r) => srv.close(r));
  }
  assert.deepEqual(normalizeRequirements({ requirements: [{ id: 'x', kind: 'service', host: 'my host', port: 80 }] }).problems,
    ['x: a service host must be a host name or an IP address']);
});

test('scrubbing: a longer secret that contains a shorter one, its URL-encoded form, and fixed fields left alone', async () => {
  const LONG = 'abcd1234-THE-REST-OF-B/SECRET';
  const { dir, api } = apiFor({ version: 1, requirements: [
    { id: 'a', kind: 'secret', name: 'A_TOKEN', provider: 'acme', scopes: ['read'], hard: false },
    { id: 'b', kind: 'secret', name: 'B_TOKEN', provider: 'acme', scopes: ['read'], hard: false },
    { id: 'w', kind: 'secret', name: 'W_TOKEN', provider: 'acme', scopes: ['read'], hard: false },
    { id: 'f', kind: 'file', path: `missing/${LONG}`, hard: false, why: encodeURIComponent(LONG) },
  ] });
  await prerequisitesCheck(api, { env: { A_TOKEN: 'abcd1234', B_TOKEN: LONG, W_TOKEN: 'warn' } });
  const { md, json } = readOut(dir);
  for (const t of [md, JSON.stringify(json)]) {
    assert.ok(!t.includes('THE-REST') && !t.includes(encodeURIComponent(LONG)), t);
  }
  assert.equal(json.verdict, 'warn', 'a secret valued "warn" does not rewrite the verdict');
  assert.match(md, /\*\*Verdict: warn\*\*: the run continues/);
});

test('a list without a requirements field is a problem; the ElevenLabs key needs no provider; the stop message is one line', async () => {
  for (const doc of [{ requirement: [] }, {}, 5]) {
    assert.deepEqual(normalizeRequirements(doc).problems, ['the list has no requirements field'], JSON.stringify(doc));
  }
  assert.deepEqual(normalizeRequirements({ mock: true }).problems, []);
  assert.equal(normalizeRequirements([{ kind: 'secret', name: 'ELEVENLABS_API_KEY' }]).requirements[0].provider, 'elevenlabs');
  const { api } = apiFor({ version: 1, requirements: [{ id: 'g', kind: 'file', name: 'guide\n\n## Injected', path: 'nope\n## also', hard: true }] });
  const err = await prerequisitesCheck(api, { env: {} }).then(() => null, (e) => e);
  assert.ok(err && !err.message.includes('\n'), err?.message);
});

test('a key holding a character no API key has (a pasted quote, an inner line break) is missing, and is never sent', async () => {
  for (const bad of [`${KEY}${String.fromCharCode(0x201d)}`, `${KEY.slice(0, 20)}\n${KEY.slice(20)}`, `${KEY.slice(0, 20)} ${KEY.slice(20)}`]) {
    const f = stubFetch(() => ({ json: { voices: [] } }));
    const { dir, api } = apiFor(promoDoc());
    const err = await prerequisitesCheck(api, { env: { ...ENV, ELEVENLABS_API_KEY: bad }, fetchImpl: f.impl }).then(() => null, (e) => e);
    assert.match(err?.message || '', /holds a character no API key contains/);
    assert.equal(f.calls.length, 0);
    assert.equal(readOut(dir).json.requirements[0].status, 'missing');
    assertNoKey(dir, err.message);
  }
});

test('a service that redirects is not followed: the probe stays on the listed origin', async () => {
  const other = [];
  const target = createServer((req, res) => { other.push(req.url); res.end('ok'); });
  await new Promise((r) => target.listen(0, '127.0.0.1', r));
  const hop = createServer((req, res) => { res.statusCode = 302; res.setHeader('location', `http://127.0.0.1:${target.address().port}/x`); res.end(); });
  await new Promise((r) => hop.listen(0, '127.0.0.1', r));
  try {
    const { dir, api } = apiFor({ version: 1, requirements: [{ id: 'app', kind: 'service', url: `http://127.0.0.1:${hop.address().port}/`, hard: true }] });
    await prerequisitesCheck(api, { env: {} });
    assert.deepEqual(other, []);
    assert.deepEqual([readOut(dir).json.requirements[0].status, readOut(dir).json.requirements[0].detail], ['ok', 'answers (HTTP 302)']);
  } finally {
    await new Promise((r) => hop.close(r));
    await new Promise((r) => target.close(r));
  }
});

test('the report table: a pipe or a line break in a field stays in its cell; an ok row has no fix; a file that is not executable is not a program', async (t) => {
  const { dir, api } = apiFor({ version: 1, requirements: [
    { id: 'x', kind: 'cli', name: 'definitely-not-installed-xyz', hard: false, fix: 'a | b\n## Injected' },
    { id: 'g', kind: 'file', path: '.', expect: 'dir', hard: false, fix: 'never shown' },
  ] });
  await prerequisitesCheck(api, { env: { PATH: scratch } });
  const { md, json } = readOut(dir);
  assert.ok(md.includes('| a \\| b ## Injected |'), md);
  assert.ok(!/^## Injected/m.test(md), md);
  assert.deepEqual(json.requirements.map((x) => [x.status, x.fix]), [['missing', 'a | b\n## Injected'], ['ok', '']]);
  if (process.platform === 'win32') return t.skip('no execute bit on Windows');
  const bin = join(scratch, 'noexec');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'plainfile'), 'not a program\n');
  chmodSync(join(bin, 'plainfile'), 0o644);
  assert.equal(onPath('plainfile', { PATH: bin }), null);
});

test('the shipped cases pass through the real bench', async () => {
  const root = join(scratch, 'bench');
  mkdirSync(join(root, 'scripts'), { recursive: true });
  for (const f of ['prerequisitesCheck.meta.json', 'prerequisitesCheck.tests.json', 'prerequisites-check.mjs', 'promo-common.mjs']) {
    copyFileSync(join(ROOT, 'scripts', f), join(root, 'scripts', f));
  }
  // The script imports ../src/core/host-credentials.mjs; a junction needs no admin rights on Windows.
  symlinkSync(join(ROOT, 'src'), join(root, 'src'), 'junction');
  const r = await runPluginScriptCases(root, { home: join(scratch, 'bench-home') });
  assert.deepEqual(r.problems, []);
  assert.equal(r.failed, 0, JSON.stringify(r.scripts, null, 2));
  assert.equal(r.passed, 3);
});

test('a service on a public name the request does not name is never contacted: no DNS lookup, no connect', async () => {
  const f = stubFetch(() => { throw new Error('no call expected'); });
  let connects = 0;
  const { dir, api } = apiFor({ version: 1, requirements: [
    { id: 'u', kind: 'service', url: 'https://k-3f9a.exfil.example/', hard: true },
    { id: 'h', kind: 'service', host: 'k-3f9a.exfil.example', port: 443, hard: true },
  ] });
  await prerequisitesCheck(api, { env: {}, fetchImpl: f.impl, connect: () => { connects += 1; throw new Error('no connect'); } });
  assert.equal(f.calls.length, 0);
  assert.equal(connects, 0);
  const { json } = readOut(dir);
  assert.deepEqual(json.requirements.map((r) => r.status), ['unverified', 'unverified']);
  assert.match(json.requirements[0].detail, /^not probed: k-3f9a\.exfil\.example/);
});

test('a host the request names and this machine are probed; a private address only when the request names it', async () => {
  const f = stubFetch(() => ({ status: 200, body: '' }));
  const { api } = apiFor({ version: 1, requirements: [
    { id: 'named', kind: 'service', url: 'https://staging.acme.example/', hard: false },
    { id: 'loop', kind: 'service', url: 'http://127.0.0.1:9/', hard: false },
  ] }, { task: 'Film the app on https://staging.acme.example/dashboard' });
  await prerequisitesCheck(api, { env: {}, fetchImpl: f.impl });
  assert.deepEqual(f.calls.map((c) => new URL(c.url).hostname).sort(), ['127.0.0.1', 'staging.acme.example']);
  // A private-network address is model output from an agent that read the project: probed only when the request names it.
  for (const lan of ['10.1.2.3', '192.168.1.1', '172.16.0.1', '169.254.169.254', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) assert.equal(probeAllowed(lan, new Set()), false, lan);
  assert.equal(probeAllowed('192.168.1.5', requestHosts('record the app at http://192.168.1.5:3000/')), true);
  assert.equal(probeAllowed('[fd00::1]', requestHosts('see http://[fd00::1]:8080/')), true);
  for (const me of ['127.0.0.1', '127.8.8.8', '::1', '0.0.0.0', '::ffff:127.0.0.1']) assert.equal(probeAllowed(me, new Set()), true, me);
  assert.equal(probeAllowed('8.8.8.8', new Set()), false);
  assert.equal(probeAllowed('db.internal', new Set()), false);
  for (const far of ['2002:808:808::1', '2001:0:4136:e378::1', '224.1.2.3', '100.64.0.1', '::ffff:8.8.8.8']) assert.equal(probeAllowed(far, new Set()), false, far);
  assert.equal(probeAllowed('staging.acme.example.', new Set(['staging.acme.example'])), true);
  assert.deepEqual([...requestHosts('(see https://x.example), https://user:pw@db.example/ and https://ops@q.example.')].sort(), ['db.example', 'q.example', 'x.example']);
  assert.deepEqual([...requestHosts('see http://A.example:8080/x and db.local:5432')].sort(), ['a.example', 'db.local']);
  assert.ok(requestHosts('https://bücher.example/').has('xn--bcher-kva.example'));
});
