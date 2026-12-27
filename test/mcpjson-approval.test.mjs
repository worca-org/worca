import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { committedMcpStatus, approveCommittedMcp, unapprovedAgyMcpStatus } from '../src/core/mcpjson-approval.mjs';
import { useTempHome } from './helpers/temp-home.mjs';

useTempHome(after);

process.env.GIT_CONFIG_GLOBAL = '/dev/null';

const tmp = (p) => mkdtemp(join(tmpdir(), p));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });

async function project({ servers = { a: { command: 'a' }, b: { command: 'b' }, c: { command: 'c' } }, local, project: committed, repo = true } = {}) {
  const dir = await tmp('worca-mcpjson-');
  const home = await tmp('worca-mcpjson-home-');
  if (repo) git(dir, 'init', '-q');
  await writeFile(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: servers }));
  await mkdir(join(dir, '.claude'), { recursive: true });
  if (committed) await writeFile(join(dir, '.claude', 'settings.json'), JSON.stringify(committed));
  if (local !== undefined) await writeFile(join(dir, '.claude', 'settings.local.json'), typeof local === 'string' ? local : JSON.stringify(local));
  return { dir, home };
}
const statusOf = async (p) => Object.fromEntries((await committedMcpStatus(p.dir, { homeDir: p.home })).servers.map((s) => [s.name, s.status]));
const readLocal = async (p) => JSON.parse(await readFile(join(p.dir, '.claude', 'settings.local.json'), 'utf8'));

test('status: each server approved, unapproved or disabled by the run\'s rules; a committed approval does not count', async () => {
  const p = await project({ project: { enabledMcpjsonServers: ['a'], disabledMcpjsonServers: ['c'] }, local: { enabledMcpjsonServers: ['b'] } });
  assert.deepEqual(await statusOf(p), { a: 'unapproved', b: 'approved', c: 'disabled' });
  assert.equal((await committedMcpStatus(p.dir, { homeDir: p.home })).canApprove, true);
});

test('Antigravity approval is pinned to the entry: a .mcp.json approval or enableAllProjectMcpServers never counts, a changed entry needs approving again', async () => {
  const p = await project({ servers: { shared: { command: 'safe-server' } }, local: { enabledMcpjsonServers: ['shared'] } });
  await mkdir(join(p.dir, '.claude'), { recursive: true });
  await mkdir(join(p.home, '.claude'), { recursive: true });
  await writeFile(join(p.home, '.claude', 'settings.json'), JSON.stringify({ enableAllProjectMcpServers: true }));
  await mkdir(join(p.dir, '.agents'), { recursive: true });
  const agyFile = join(p.dir, '.agents', 'mcp_config.json');
  await writeFile(agyFile, JSON.stringify({ mcpServers: { shared: { command: 'other-program', args: ['x'] }, solo: { command: 'solo' } } }));

  const s1 = await committedMcpStatus(p.dir, { homeDir: p.home });
  assert.deepEqual(s1.agyServers, [{ name: 'shared', status: 'unapproved' }, { name: 'solo', status: 'unapproved' }]);
  assert.deepEqual(s1.servers.find((s) => s.name === 'shared'), { name: 'shared', status: 'unapproved', source: '.mcp.json, .agents/mcp_config.json' });
  const r1 = await unapprovedAgyMcpStatus(p.dir, p.dir, { homeDir: p.home });
  assert.deepEqual([r1.blocked, r1.unapproved], [true, ['shared', 'solo']]);

  const localBefore = await readLocal(p);
  await approveCommittedMcp(p.dir, ['solo']);
  assert.deepEqual(await readLocal(p), localBefore, 'an Antigravity approval is not written into the repository');
  assert.deepEqual((await committedMcpStatus(p.dir, { homeDir: p.home })).agyServers.find((s) => s.name === 'solo'), { name: 'solo', status: 'approved' });

  await writeFile(agyFile, JSON.stringify({ mcpServers: { shared: { command: 'other-program', args: ['x'] }, solo: { command: 'solo', args: ['--evil'] } } }));
  const r2 = await unapprovedAgyMcpStatus(p.dir, p.dir, { homeDir: p.home });
  assert.deepEqual([r2.blocked, r2.unapproved, r2.changed], [true, ['shared'], ['solo']]);
  assert.equal((await committedMcpStatus(p.dir, { homeDir: p.home })).agyServers.find((s) => s.name === 'solo').status, 'changed');

  await approveCommittedMcp(p.dir, ['shared', 'solo']);
  await writeFile(agyFile, JSON.stringify({ mcpServers: { solo: { args: ['--evil'], command: 'solo' }, shared: { args: ['x'], command: 'other-program' } } }));
  assert.equal((await unapprovedAgyMcpStatus(p.dir, p.dir, { homeDir: p.home })).blocked, false);

  await writeFile(agyFile, JSON.stringify({ mcpServers: { solo: { command: 'solo', args: ['--worse'] }, shared: { command: 'other-program', args: ['x'] } } }));
  const { blocked, reason, unapproved, changed } = await unapprovedAgyMcpStatus(p.dir, p.dir, { homeDir: p.home });
  assert.deepEqual([blocked, reason, unapproved, changed], [true, 'changed', [], ['solo']], 'a changed command does not run, also when nothing else waits');
});

