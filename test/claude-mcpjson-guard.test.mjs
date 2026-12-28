import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile, readFile, chmod, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { runClaude } from '../src/core/claude-runner.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX_SHIM = { skip: process.platform === 'win32' ? 'fake claude shim is a POSIX shell script' : false };
process.env.WORCA_HOST_GUARD = '0';

const dirs = [];
const tmp = async (p = 'worca-cc-mcpjson-guard-') => { const d = tmpDir(p); dirs.push(d); return d; };
useTempHome(after);
after(async () => { await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))); });

async function fakeBin(dir, outFile) {
  const bin = join(dir, 'fake-claude.sh');
  await writeFile(bin, `#!/bin/sh\nfor a in "$@"; do printf '%s\\0' "$a" >> ${JSON.stringify(outFile)}; done\nexit 0\n`, 'utf8');
  await chmod(bin, 0o755);
  return bin;
}
async function fixture(names, approved = [], disabled = []) {
  const cwd = await tmp();
  await writeFile(join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: Object.fromEntries(names.map((n) => [n, { command: n }])) }));
  const real = await tmp();
  await mkdir(join(real, '.claude'), { recursive: true });
  await writeFile(join(real, '.claude', 'settings.local.json'), JSON.stringify({ enabledMcpjsonServers: approved, disabledMcpjsonServers: disabled }));
  return { cwd, real };
}
async function argvOf(opts) {
  const dir = await tmp();
  const out = join(dir, 'argv.txt');
  const prevMock = process.env.WORCA_MOCK;
  delete process.env.WORCA_MOCK;
  try { await runClaude({ bin: await fakeBin(dir, out), prompt: 'p', ...opts }); } finally { if (prevMock !== undefined) process.env.WORCA_MOCK = prevMock; }
  return (await readFile(out, 'utf8')).split('\0').filter(Boolean);
}
const settingsOf = (argv) => { const i = argv.indexOf('--settings'); return i === -1 ? null : JSON.parse(argv[i + 1]); };

test('runClaude: the unapproved committed servers ride --settings as disabledMcpjsonServers, merged with the caller\'s', POSIX_SHIM, async () => {
  const { cwd, real } = await fixture(['a', 'b', 'c'], ['a']);
  const s = settingsOf(await argvOf({ cwd, mcpjsonProjectDir: real, extraSettings: { disabledMcpjsonServers: ['x'], disableSkillShellExecution: true } }));
  assert.deepEqual(s.disabledMcpjsonServers, ['x', 'b', 'c']);
  assert.equal(s.disableSkillShellExecution, true, 'the caller\'s other settings are kept');
});

