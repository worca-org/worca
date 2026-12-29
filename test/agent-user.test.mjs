import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, chmod, readFile, mkdir, stat } from 'node:fs/promises';
import { chmodSync, statSync, readdirSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { killAgentGroup, killAgentGroupSync, shareWithAgent } from '../src/core/agent-user.mjs';
import { runClaude } from '../src/core/claude-runner.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX = { skip: process.platform === 'win32' ? 'sudo and the fake bins are POSIX' : false };
const ID = { user: 'worca-agent', home: '/data/agent-home', gid: 1001 };

const mode = async (p) => (await stat(p)).mode & 0o7777;

test('shareWithAgent gives staged files to the agent user\'s own group; a non-sticky parent gets traverse only, a sticky one keeps its bits', POSIX, async () => {
  const root = tmpDir('worca-share-');
  const tmpBase = join(root, 'tmp');
  const staged = join(tmpBase, 'copilot', 'spawn-1');
  await mkdir(staged, { recursive: true });
  await chmod(join(tmpBase, 'copilot'), 0o770);
  await writeFile(join(staged, 'mcp-config.json'), '{"env":{"WORCA_ASK_RELAY_TOKEN":"t"}}', { mode: 0o600 });
  const chowns = [];
  const fsOps = { chownSync: (p, _u, g) => chowns.push([p, g]), chmodSync, statSync, readdirSync };
  const id = { ...ID, gid: 1001, runGid: 1101 };
  shareWithAgent(staged, id, { stopAt: tmpBase, writable: true, fsOps });
  const gidOf = (p) => chowns.find(([q]) => q === p)?.[1];
  assert.equal(gidOf(join(staged, 'mcp-config.json')), 1101, 'the token file: that agent user\'s own group, never the shared one');
  assert.equal(gidOf(staged), 1101);
  assert.equal(gidOf(join(tmpBase, 'copilot')), 1001, 'the parent: the shared group, for traverse');
  assert.equal(await mode(join(tmpBase, 'copilot')), 0o710, 'never list, never write: no other agent replaces what is inside');
  assert.equal(await mode(join(staged, 'mcp-config.json')), 0o640);
  const sticky = join(root, 'tmp2'); const ask = join(sticky, 'ask'); const g = join(ask, 'gemini', 't1', '.gemini');
  await mkdir(g, { recursive: true }); await chmod(ask, 0o1770);
  shareWithAgent(g, id, { stopAt: sticky, fsOps });
  assert.equal(await mode(ask), 0o1770);
  chowns.length = 0;
  shareWithAgent(staged, { ...ID, gid: 1001 }, { stopAt: tmpBase, fsOps });
  assert.equal(gidOf(join(staged, 'mcp-config.json')), 1001);
});

test('killAgentGroup(Sync): kills the whole group as the agent, never pid 1 or a bad pid', () => {
  const calls = [];
  const impl = (file, args) => { calls.push([file, ...args]); return { on() {}, unref() {} }; };
  killAgentGroup(4242, ID, impl);
  killAgentGroupSync(4243, ID, impl);
  killAgentGroup(1, ID, impl);
  killAgentGroup(NaN, ID, impl);
  killAgentGroup(4244, null, impl);
  assert.deepEqual(calls, [
    ['sudo', '-n', '-u', 'worca-agent', '--', 'kill', '-KILL', '--', '-4242'],
    ['sudo', '-n', '-u', 'worca-agent', '--', 'kill', '-KILL', '--', '-4243'],
  ]);
});

async function fakeSudo(dir, log) {
  const bin = join(dir, 'sudo');
  await writeFile(bin, `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(log)}\nwhile [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"\n`);
  await chmod(bin, 0o755);
}

async function withAgentEnv(dir, fn) {
  const keys = ['PATH', 'WORCA_AGENT_USER', 'WORCA_AGENT_HOME', 'WORCA_AGENT_GID', 'WORCA_MOCK'];
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.PATH = `${dir}${delimiter}${process.env.PATH}`;
  process.env.WORCA_AGENT_USER = 'worca-agent';
  process.env.WORCA_AGENT_HOME = join(dir, 'agent-home');
  delete process.env.WORCA_AGENT_GID;
  delete process.env.WORCA_MOCK;
  try { return await fn(); } finally {
    for (const k of keys) if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k];
  }
}

test('runClaude asAgent: the spawn goes through sudo as the agent, with the agent\'s HOME', POSIX, async () => {
  const dir = tmpDir('worca-agent-user-');
  const log = join(dir, 'sudo.log');
  const out = join(dir, 'env.txt');
  const bin = join(dir, 'fake-claude.sh');
  await writeFile(bin, `#!/bin/sh\nenv > ${JSON.stringify(out)}\nexit 0\n`);
  await chmod(bin, 0o755);
  await fakeSudo(dir, log);
  await withAgentEnv(dir, async () => {
    await runClaude({ cwd: dir, bin, prompt: 'p', asAgent: true });
  });
  const argv = (await readFile(log, 'utf8')).trim();
  assert.ok(argv.startsWith(`-n -E -u worca-agent -- ${bin} `), argv);
  const env = await readFile(out, 'utf8');
  assert.match(env, new RegExp(`^HOME=${join(dir, 'agent-home')}$`, 'm'));
  assert.match(env, /^USER=worca-agent$/m);
});

