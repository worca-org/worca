import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { planClone, parseCloneAllow, cloneAllowed, runClone, CloneError } from '../src/core/clone-project.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const ROOT = tmpDir('worca-clone-root-');
const plan = (req, env = {}) => planClone(req, { projectsRoot: ROOT, env });
const code = (fn) => { try { fn(); } catch (e) { return e instanceof CloneError ? e.code : `other:${e.message}`; } return 'ok'; };

test('planClone refuses what it must, with a code per kind', () => {
  const cases = {
    'git@github.com:acme/api.git': 'invalid', 'http://github.com/acme/api': 'invalid', 'ssh://github.com/acme/api': 'invalid',
    'https://user:ghp_x@github.com/acme/api': 'invalid', 'https://ghp_x@github.com/acme/api': 'invalid',
    'https://github.com/acme': 'invalid', 'https://github.com/acme/api/tree/main': 'invalid', 'https://github.com/acme/api?x=1': 'invalid',
    'https://github.com:8443/acme/api': 'invalid', 'https://github.com/../etc': 'invalid', 'not a url': 'invalid', '': 'invalid',
  };
  for (const [url, want] of Object.entries(cases)) assert.equal(code(() => plan({ url })), want, url);
  assert.equal(code(() => plan({ url: 'https://github.com/acme/api', branch: '--upload-pack=x' })), 'invalid');
  assert.equal(code(() => plan({ url: 'https://github.com/acme/api', branch: 'a..b' })), 'invalid');
  for (const name of ['../x', '.hidden', 'a/b', 'x'.repeat(101), '..']) assert.equal(code(() => plan({ url: 'https://github.com/acme/api', name })), 'invalid', name);
  mkdirSync(join(ROOT, 'taken'), { recursive: true });
  assert.equal(code(() => plan({ url: 'https://github.com/acme/taken' })), 'exists', 'never overwritten');
});

test('WORCA_CLONE_ALLOW: patterns of any depth, case-insensitive', () => {
  const allow = parseCloneAllow('dev.azure.com/acme/*, dev.azure.com/beta/shop/*, dev.azure.com/gamma/shop/api, github.com/acme/*');
  const az = (org, project, repo) => cloneAllowed(allow, { host: 'dev.azure.com', owner: `${org}/${project}`, repo });
  assert.equal(az('acme', 'any', 'x'), true);
  assert.equal(az('beta', 'shop', 'x'), true);
  assert.equal(az('beta', 'other', 'x'), false);
  assert.equal(az('gamma', 'shop', 'api'), true);
  assert.equal(az('gamma', 'shop', 'web'), false);
  assert.equal(az('acmecorp', 'shop', 'x'), false, 'an org prefix is not a match');
  assert.equal(cloneAllowed(allow, { host: 'github.com', owner: 'acme', repo: 'api' }), true);
  assert.equal(az('Acme', 'SHOP', 'Api'), true, 'upper-case URL vs lower-case pattern');
  assert.equal(cloneAllowed(parseCloneAllow('dev.azure.com/BETA/Shop/*'), { host: 'dev.azure.com', owner: 'beta/shop', repo: 'x' }), true, 'upper-case pattern');
  assert.equal(code(() => plan({ url: 'https://dev.azure.com/Acme/SHOP/_git/Az-Case' }, { WORCA_CLONE_ALLOW: 'dev.azure.com/acme/shop/*' })), 'ok');
  assert.equal(code(() => plan({ url: 'https://dev.azure.com/acme/Other/_git/az-x' }, { WORCA_CLONE_ALLOW: 'dev.azure.com/acme/shop/*' })), 'not-allowed');
  assert.equal(cloneAllowed(parseCloneAllow('dev.azure.com/acme/My%20Project/*'), { host: 'dev.azure.com', owner: 'acme/My Project', repo: 'r' }), true);
});

function fakeGit({ exit = 0, stderr = '', hang = false } = {}) {
  const calls = [];
  const spawnImpl = (cmd, args, opts) => {
    calls.push({ cmd, args, env: opts.env });
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => setImmediate(() => child.emit('close', null));
    mkdirSync(args[args.length - 1], { recursive: true });
    if (!hang) setImmediate(() => { if (stderr) child.stderr.emit('data', Buffer.from(stderr)); child.emit('close', exit); });
    return child;
  };
  spawnImpl.calls = calls;
  return spawnImpl;
}
const cred = (calls = []) => async (role, opts) => { calls.push({ role, ...opts }); return { env: { PATH: '/bin', GH_TOKEN: 'ghs_minted' }, error: null }; };

test('runClone: partial clone with the read credential for this repo only; the URL carries no token', async () => {
  const seen = [];
  const git = fakeGit();
  const p = plan({ url: 'https://github.com/acme/ok1', branch: 'dev' });
  await runClone(p, { spawnImpl: git, credential: cred(seen) });
  assert.deepEqual(seen, [{ role: 'read', readAsPerson: true, repo: 'acme/ok1' }]);
  assert.deepEqual(git.calls[0].args, ['clone', '--filter=blob:none', '--branch', 'dev', '--', 'https://github.com/acme/ok1.git', p.dir]);
  assert.equal(git.calls[0].env.GH_TOKEN, 'ghs_minted');
  assert.equal(git.calls[0].env.GIT_TERMINAL_PROMPT, '0');
});

test('runClone: failures map to codes and always remove the folder', async () => {
  const cases = [
    ['fatal: Authentication failed for ...', 'auth-failed'],
    ['remote: Repository not found.\nfatal: repository ... not found', 'not-found'],
    ['warning: Could not find remote branch x to clone.\nfatal: Remote branch x not found in upstream origin', 'not-found'],
    ['fatal: unable to access https://x-access-token:ghs_secret@github.com/: Could not resolve host', 'failed'],
    ["Cloning into 'fix'...\nerror: external filter 'lock' failed\nfatal: a.bin: smudge filter lock failed\nwarning: Clone succeeded, but checkout failed.\nYou can inspect what was checked out with 'git status'\nand retry with 'git restore --source=HEAD :/'\n", 'failed'],
    ["Cloning into 'fix'...\ngit@host.test: Permission denied (publickey).\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.\n", 'failed'],
  ];
  for (const [i, [stderr, want]] of cases.entries()) {
    const p = plan({ url: `https://github.com/acme/f${want}${i}` });
    const err = await runClone(p, { spawnImpl: fakeGit({ exit: 128, stderr }), credential: cred() }).catch((e) => e);
    assert.equal(err.code, want, stderr);
    assert.equal(existsSync(p.dir), false, 'the partial clone is removed');
    assert.ok(!err.message.includes('ghs_secret'), 'a token in git output never reaches the message');
  }
  const p = plan({ url: 'https://github.com/acme/slow' });
  const err = await runClone(p, { spawnImpl: fakeGit({ hang: true }), credential: cred(), timeoutMs: 30 }).catch((e) => e);
  assert.equal(err.code, 'timeout');
  assert.equal(existsSync(p.dir), false);
  const mint = await runClone(plan({ url: 'https://github.com/acme/nomint' }), { spawnImpl: fakeGit(), credential: async () => ({ env: {}, error: 'the GitHub App is not installed on acme/nomint' }) }).catch((e) => e);
  assert.equal(mint.code, 'auth-failed');
});

