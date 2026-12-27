import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, chmodSync, rmSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { runClaude } from '../src/core/claude-runner.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX = { skip: process.platform === 'win32' ? 'the fake claude shim is POSIX' : false };

test('runClaude forwards it to a real spawn, and the hook decides there (fake claude)', POSIX, async () => {
  const dir = realpathSync.native(tmpDir('dwgr-'));
  const bin = join(dir, 'fake-claude.mjs');
  writeFileSync(bin, `#!${process.execPath}
import { spawnSync } from 'node:child_process';
const argv = process.argv.slice(2);
const s = JSON.parse(argv[argv.indexOf('--settings') + 1]);
const { command } = s.hooks.PreToolUse.find((h) => h.matcher.startsWith('Write')).hooks[0];
const run = (file_path) => spawnSync('sh', ['-c', command], { input: JSON.stringify({ tool_name: 'Write', tool_input: { file_path } }) }).status;
console.log(JSON.stringify({ type: 'result', result: [run(${JSON.stringify(join(dir, 'ok.html'))}), run('/etc/nope.html')].join(','), total_cost_usd: 0 }));
`);
  chmodSync(bin, 0o755);
  const prev = { mock: process.env.WORCA_MOCK, orch: process.env.ORCH_MOCK, broker: process.env.WORCA_BROKER_URL };
  delete process.env.WORCA_MOCK; delete process.env.ORCH_MOCK; delete process.env.WORCA_BROKER_URL;
  let res;
  try { res = await runClaude({ cwd: dir, prompt: 'hi', bin, writeGuard: { allowedDirs: [dir] } }); }
  finally { for (const [k, v] of [['WORCA_MOCK', prev.mock], ['ORCH_MOCK', prev.orch], ['WORCA_BROKER_URL', prev.broker]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } rmSync(dir, { recursive: true, force: true }); }
  assert.equal(res.text, '0,2');
});
