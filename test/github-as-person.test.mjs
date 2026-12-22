// test/github-as-person.test.mjs
// "Push as me" on worca's side (src/core/github-credentials.mjs): with WORCA_GH_AS_PERSON
// a write call (push, pull request) gets the acting person's own GitHub token from the
// credential broker, for that call only. prefer falls back to worca's own credential;
// required refuses. A fake broker answers /internal/github-token.
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { githubEnv, asPersonMode, resetPersonTokenCache } from '../src/core/github-credentials.mjs';
import { resetBrokerClient } from '../src/core/broker-client.mjs';
import { checkBrokerAtBoot } from '../src/core/broker-boot.mjs';
import { withBillTo } from '../src/core/billing.mjs';
import { metricsGitEnv } from '../src/core/team-branch.mjs';
import { planClone, runClone } from '../src/core/clone-project.mjs';
import { fetchRemote, _testing as gitSync } from '../src/core/git-sync.mjs';
import * as gitInfo from '../src/core/git-info.mjs';
import { pluginGitEnv } from '../src/core/plugin-repo.mjs';
import { stageImport } from '../src/core/skills-registry/import.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { withEnv } from './helpers/with-env.mjs';

useTempHome(after);

const SECRET = 'g'.repeat(40);
let server; let url;
let slots = [{ id: 'anthropic', auth: 'x-api-key', upstream: 'https://api.anthropic.com' }];
const asked = [];
const SAVED = {};
const KEYS = ['WORCA_BROKER_URL', 'WORCA_BROKER_SECRET', 'WORCA_GH_AS_PERSON', 'GH_TOKEN'];
/** Every other credential a developer's own shell may hold, unset: GH_TOKEN is worca's only one in these rows. */
const ONLY_GH_TOKEN = Object.fromEntries(['GITHUB_TOKEN', 'WORCA_GH_READ_TOKEN', 'WORCA_GH_WRITE_TOKEN', 'WORCA_GH_APP_ID', 'WORCA_GH_APP_KEY_FILE', 'WORCA_GH_APP_KEY_B64',
  'WORCA_ADO_TOKEN', 'WORCA_ADO_READ_TOKEN', 'WORCA_ADO_WRITE_TOKEN', 'AZURE_DEVOPS_EXT_PAT'].map((k) => [k, undefined]));

before(async () => {
  server = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; });
    req.on('end', () => {
      const json = (s, o) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.headers.authorization !== `Bearer ${SECRET}`) return json(401, {});
      if (req.url === '/internal/info') return json(200, { mode: 'multi', slots, publicUrl: 'https://keys.example.com' });
      if (req.url === '/internal/tokens/revoke') return json(200, { revoked: 0 });
      if (req.url === '/internal/github-token') {
        const { person } = JSON.parse(b);
        asked.push(person);
        if (person === 'ada@acme.dev') return json(200, { token: 'ghu_adas_own_token', expiresAt: null });
        if (person === 'old@acme.dev') return json(409, { error: 'GitHub would not renew the sign-in (bad_refresh_token): sign in again', code: 'expired' });
        return json(404, { error: `${person} has not connected GitHub`, code: 'not_connected' });
      }
      json(404, {});
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}`;
});
after(() => server?.close());
beforeEach(() => {
  for (const k of KEYS) SAVED[k] = process.env[k];
  process.env.WORCA_BROKER_URL = url;
  process.env.WORCA_BROKER_SECRET = SECRET;
  resetBrokerClient();
  resetPersonTokenCache();
  asked.length = 0;
});
afterEach(() => {
  for (const k of KEYS) { if (SAVED[k] === undefined) delete process.env[k]; else process.env[k] = SAVED[k]; }
  resetBrokerClient();
});

const base = (extra = {}) => ({ WORCA_BROKER_URL: url, GH_TOKEN: 'ghs_worcas_own', ...extra });

test('asPersonMode: needs the broker and a known value', () => {
  assert.equal(asPersonMode({ WORCA_GH_AS_PERSON: 'prefer' }), null);
  assert.equal(asPersonMode({ WORCA_BROKER_URL: url, WORCA_GH_AS_PERSON: 'Required' }), 'required');
  assert.equal(asPersonMode({ WORCA_BROKER_URL: url, WORCA_GH_AS_PERSON: 'yes' }), null);
  assert.equal(asPersonMode({ WORCA_BROKER_URL: url }), null);
});

test('off: a write uses worca\'s own token and never asks the broker', async () => {
  const r = await githubEnv('write', { base: base(), person: 'ada@acme.dev' });
  assert.equal(r.env.GH_TOKEN, 'ghs_worcas_own');
  assert.equal(asked.length, 0);
});

test('prefer: the acting person\'s token for writes and reads, worca\'s own for people without GitHub', async () => {
  const env = base({ WORCA_GH_AS_PERSON: 'prefer' });
  const w = await withBillTo('ada@acme.dev', () => githubEnv('write', { base: env }));
  assert.equal(w.error, null);
  assert.equal(w.env.GH_TOKEN, 'ghu_adas_own_token');
  assert.equal(w.env.WORCA_GIT_TOKEN, 'ghu_adas_own_token');
  assert.equal(w.as, 'ada@acme.dev');
  const r = await githubEnv('read', { base: env, person: 'ada@acme.dev', readAsPerson: true });
  assert.equal(r.env.GH_TOKEN, 'ghu_adas_own_token');
  const nobody = await githubEnv('write', { base: env, person: 'bob@acme.dev' });
  assert.equal(nobody.env.GH_TOKEN, 'ghs_worcas_own');
  const local = await githubEnv('write', { base: env, person: 'local' });
  assert.equal(local.env.GH_TOKEN, 'ghs_worcas_own');
  assert.deepEqual(asked, ['ada@acme.dev', 'ada@acme.dev', 'bob@acme.dev']);
});

test('required: no token means no credential and a reason, never worca\'s own', async () => {
  const env = base({ WORCA_GH_AS_PERSON: 'required' });
  const ok = await githubEnv('write', { base: env, person: 'ada@acme.dev' });
  assert.equal(ok.env.GH_TOKEN, 'ghu_adas_own_token');
  const missing = await githubEnv('write', { base: env, person: 'bob@acme.dev' });
  assert.equal(missing.env.GH_TOKEN, undefined);
  assert.match(missing.error, /pushing as bob@acme.dev: bob@acme.dev has not connected GitHub/);
  const expired = await githubEnv('write', { base: env, person: 'old@acme.dev' });
  assert.equal(expired.env.GH_TOKEN, undefined);
  assert.match(expired.error, /sign in again/);
  const system = await githubEnv('write', { base: env, person: null });
  assert.equal(system.env.GH_TOKEN, undefined);
  assert.match(system.error, /nobody signed in/);
});

test('asPerson:false (worca\'s own metrics branch) always uses worca\'s credential', async () => {
  const r = await githubEnv('write', { base: base({ WORCA_GH_AS_PERSON: 'required' }), person: 'ada@acme.dev', asPerson: false });
  assert.equal(r.env.GH_TOKEN, 'ghs_worcas_own');
  assert.equal(asked.length, 0);
});

test('team metrics push on worca\'s own credential, whatever origin is, even for a person with GitHub', async (t) => {
  process.env.GH_TOKEN = 'ghs_worcas_own';
  process.env.WORCA_GH_AS_PERSON = 'required';
  const repo = tmpDir('worca-asperson-metrics-');
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  spawnSync('git', ['init', '-q', repo]);
  spawnSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/acme/app.git']);
  const rows = [
    ['nothing to look up', ONLY_GH_TOKEN, 'https://github.com/acme/app.git'],
    ['a GitHub origin beside an Azure token', { ...ONLY_GH_TOKEN, WORCA_ADO_TOKEN: 'pat' }, 'https://github.com/acme/app.git'],
    ['an origin that is a folder', { ...ONLY_GH_TOKEN, WORCA_ADO_TOKEN: 'pat' }, '/some/where.git'],
  ];
  for (const [label, env, origin] of rows) {
    spawnSync('git', ['-C', repo, 'remote', 'set-url', 'origin', origin]);
    const r = await withEnv(env, () => withBillTo('ada@acme.dev', () => metricsGitEnv(repo)));
    assert.deepEqual([r.error, r.env.GH_TOKEN], [null, 'ghs_worcas_own'], label);
  }
  assert.deepEqual(asked, []);
});

test('boot: WORCA_GH_AS_PERSON warns only when the broker has no GitHub slot (a client ID is not needed); a bad value warns', async () => {
  const home = tmpDir('worca-asperson-');
  const savedHome = process.env.HOME;
  process.env.HOME = home;
  try {
  // A broker without the github slot (single mode without a client ID, or an older broker): pushes as people can't work.
  slots = [{ id: 'anthropic', auth: 'x-api-key', upstream: 'https://api.anthropic.com' }];
  // Multi mode: agents under their own user, or worca refuses to start (broker-secret-seal.test.mjs).
  const env = { WORCA_BROKER_URL: url, WORCA_BROKER_SECRET: SECRET, WORCA_GH_AS_PERSON: 'required', HOME: home, WORCA_AGENT_USER: 'worca-agent', WORCA_AGENT_HOME: join(home, 'agent') };
  const r = await checkBrokerAtBoot({ env, waitMs: 0, log: () => {} });
  assert.deepEqual(r.fatal, []);
  assert.match(r.warnings.join(' '), /WORCA_GH_AS_PERSON=required, but the broker has no GitHub slot.*every push will fail/);
  // A multi-mode broker has it, with or without a client ID: no warning.
  slots = [...slots, { id: 'github', auth: 'github-user', upstream: 'https://api.github.com' }];
  resetBrokerClient();
  const r2 = await checkBrokerAtBoot({ env, waitMs: 0, log: () => {} });
  assert.deepEqual(r2.warnings, []);
  resetBrokerClient();
  const r3 = await checkBrokerAtBoot({ env: { ...env, WORCA_GH_AS_PERSON: 'always' }, waitMs: 0, log: () => {} });
  assert.match(r3.warnings.join(' '), /WORCA_GH_AS_PERSON must be prefer or required/);
  } finally { process.env.HOME = savedHome; rmSync(home, { recursive: true, force: true }); }
});

test('reads as the person: their clone and fetch reach what their account reaches; never refused', async () => {
  for (const mode of ['prefer', 'required']) {
    resetPersonTokenCache();
    asked.length = 0;
    // No credential of the deployment at all: the person's own GitHub is the only way in.
    const env = { WORCA_BROKER_URL: url, WORCA_GH_AS_PERSON: mode };
    const ada = await withBillTo('ada@acme.dev', () => githubEnv('read', { base: env, repo: 'acme/app', readAsPerson: true }));
    assert.equal(ada.error, null);
    assert.equal(ada.env.GH_TOKEN, 'ghu_adas_own_token');
    assert.equal(ada.env.WORCA_GIT_TOKEN, 'ghu_adas_own_token');
    assert.equal(ada.as, 'ada@acme.dev');
    // Not connected, expired, or nobody behind the call: worca's own credential (none here), no error, even under required.
    for (const person of ['bob@acme.dev', 'old@acme.dev', null, 'local']) {
      const r = await githubEnv('read', { base: { ...env, GH_TOKEN: 'ghs_worcas_own' }, person, readAsPerson: true });
      assert.equal(r.error, null, `${mode} ${person}`);
      assert.equal(r.env.GH_TOKEN, 'ghs_worcas_own', `${mode} ${person}`);
    }
  }
});

test('reads: opt-in only; asPerson:false (git-free API, metrics), no opt-in (plugins, skills) and "push as me" off keep worca\'s credential and never ask the broker', async () => {
  const off = await githubEnv('read', { base: base(), person: 'ada@acme.dev', readAsPerson: true });
  assert.equal(off.env.GH_TOKEN, 'ghs_worcas_own');
  const own = await githubEnv('read', { base: base({ WORCA_GH_AS_PERSON: 'prefer' }), person: 'ada@acme.dev', asPerson: false, readAsPerson: true });
  assert.equal(own.env.GH_TOKEN, 'ghs_worcas_own');
  // Opt-in per call site: a read that doesn't ask for it (plugins, skills) stays on worca's credential.
  const shared = await githubEnv('read', { base: base({ WORCA_GH_AS_PERSON: 'prefer' }), person: 'ada@acme.dev' });
  assert.equal(shared.env.GH_TOKEN, 'ghs_worcas_own');
  assert.deepEqual(asked, []);
});

test('reads: a person\'s token is kept for a minute, "not connected" for 30 s; writes always ask', async () => {
  const env = base({ WORCA_GH_AS_PERSON: 'prefer' });
  const t0 = 1_000_000;
  await githubEnv('read', { base: env, person: 'ada@acme.dev', now: t0, readAsPerson: true });
  await githubEnv('read', { base: env, person: 'ADA@acme.dev', now: t0 + 59_000, readAsPerson: true });
  await githubEnv('read', { base: env, person: 'bob@acme.dev', now: t0, readAsPerson: true });
  const bob = await githubEnv('read', { base: env, person: 'bob@acme.dev', now: t0 + 29_000, readAsPerson: true });
  assert.equal(bob.env.GH_TOKEN, 'ghs_worcas_own');
  assert.deepEqual(asked, ['ada@acme.dev', 'bob@acme.dev']);
  await githubEnv('read', { base: env, person: 'ada@acme.dev', now: t0 + 61_000, readAsPerson: true });
  await githubEnv('read', { base: env, person: 'bob@acme.dev', now: t0 + 31_000, readAsPerson: true });
  await githubEnv('write', { base: env, person: 'ada@acme.dev', now: t0 + 61_500 });
  assert.deepEqual(asked, ['ada@acme.dev', 'bob@acme.dev', 'ada@acme.dev', 'bob@acme.dev', 'ada@acme.dev']);
});

// ---- Which calls read as the person ----
const ok = (stdout = '') => ({ ok: true, stdout, stderr: '', code: 0, timedOut: false });
/** Runs `fn` as ada, who has GitHub, on a deployment that prefers the person's own token and also has one of its own. */
const asAda = (fn) => {
  process.env.GH_TOKEN = 'ghs_worcas_own';
  process.env.WORCA_GH_AS_PERSON = 'prefer';
  return withEnv(ONLY_GH_TOKEN, () => withBillTo('ada@acme.dev', fn));
};

test('a clone, a fetch and the lookup of their own pull request read as the person', async (t) => {
  const root = tmpDir('worca-asperson-clone-');
  t.after(() => { gitSync.reset(); gitInfo._testing.reset(); rmSync(root, { recursive: true, force: true }); });
  let clone;
  await asAda(() => runClone(planClone({ url: 'https://github.com/acme/app' }, { projectsRoot: root, env: {} }), { spawnImpl: (_cmd, _args, opts) => {
    clone = opts.env;
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    setImmediate(() => child.emit('close', 0));
    return child;
  } }));
  assert.equal(clone.GH_TOKEN, 'ghu_adas_own_token');

  let fetched;
  gitSync.setRunner(async (args, opts) => {
    if (args[0] === 'remote') return ok('https://github.com/acme/app.git\n');
    if (args[0] === 'fetch') fetched = opts.env;
    return ok();
  });
  await asAda(() => fetchRemote(root));
  assert.equal(fetched.GH_TOKEN, 'ghu_adas_own_token');

  const gh = {};
  gitInfo._testing.setRunner(async (_cmd, args, opts) => {
    gh[args[1]] = opts?.env;
    return args[1] === 'create' ? { ok: false, stdout: '', stderr: 'a pull request already exists', code: 1 } : ok('https://github.com/acme/app/pull/9\n');
  });
  const pr = await asAda(() => gitInfo.createPr({ projectDir: root, base: 'main', head: 'feat/x', title: 'T', repo: 'acme/app' }));
  assert.equal(pr.existed, true);
  assert.equal(gh.view.GH_TOKEN, 'ghu_adas_own_token');
});

test('status, checks, the watcher and automations read on worca\'s own credential: their answers are shared', async (t) => {
  t.after(() => gitInfo._testing.reset());
  const url = 'https://github.com/acme/app/pull/9';
  const projectDir = '/repo';
  const reads = {
    mergeable: () => gitInfo.prMergeable({ projectDir, prUrl: url }),
    checks: () => gitInfo.prChecks({ projectDir, prUrl: url }),
    'lookup and verdict': () => gitInfo.findPrForBranch({ projectDir, head: 'feat/x', prUrl: url, withVerdict: true }),
    chips: () => gitInfo.ghItemSummaries({ repo: 'acme/app', numbers: [9] }),
    body: () => gitInfo.readPrBody({ projectDir, prUrl: url }),
    state: () => gitInfo.prLifecycleState({ projectDir, prUrl: url }),
    base: () => gitInfo.prBaseOf({ projectDir, prUrl: url }),
    watcher: () => gitInfo.prWatchSnapshot({ projectDir, prUrl: url }),
    'job log': () => gitInfo.prWatchJobLog({ projectDir, prUrl: url, databaseId: 7 }),
    automations: () => gitInfo.ghApi({ repo: 'acme/app', path: 'repos/acme/app' }),
  };
  for (const [name, read] of Object.entries(reads)) {
    const tokens = [];
    gitInfo._testing.setRunner(async (cmd, args, opts) => {
      if (cmd === 'gh' && opts?.env) tokens.push(opts.env.GH_TOKEN);
      return ok(args[1] === 'list' ? JSON.stringify([{ number: 9, url, state: 'OPEN' }]) : '{}');
    });
    await asAda(read);
    assert.ok(tokens.length > 0, `${name} reached gh`);
    assert.deepEqual([...new Set(tokens)], ['ghs_worcas_own'], name);
  }
  assert.deepEqual(asked, []);
});

test('shared installs, plugins and skills, read on worca\'s own credential', { skip: process.platform === 'win32' && 'a POSIX shell script stands in for git' }, async (t) => {
  assert.equal((await asAda(() => pluginGitEnv())).GH_TOKEN, 'ghs_worcas_own');
  const bin = tmpDir('worca-asperson-bin-');
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const log = join(bin, 'log');
  writeFileSync(join(bin, 'git'), `#!/bin/sh\necho "$GH_TOKEN$WORCA_ADO_TOKEN$WORCA_JIRA_TOKEN" >> '${log}'\nexit 128\n`, { mode: 0o755 });
  await assert.rejects(withEnv({ PATH: `${bin}${delimiter}${process.env.PATH}`, WORCA_ADO_TOKEN: 'ado-pat', WORCA_JIRA_TOKEN: 'jira-tok' },
    () => asAda(() => stageImport({ kind: 'git', url: 'https://github.com/acme/skills' }))));
  assert.equal(existsSync(log), true);
  assert.deepEqual([...new Set(readFileSync(log, 'utf8').trim().split('\n'))], ['ghs_worcas_own'], 'and no secret of another host');
  assert.deepEqual(asked, []);
});
