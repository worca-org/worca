import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSandbox } from './live/lib/sandbox.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { withEnv } from './helpers/with-env.mjs';

const TAP = fileURLToPath(new URL('./live/lib/tap.mjs', import.meta.url));
const POSIX = { skip: process.platform === 'win32' ? 'the live suite wraps the engine in a POSIX shell script' : false };

test('a crash of the live tap ends the real engine too', { ...POSIX, timeout: 10_000 }, async (t) => {
  const dir = tmpDir('worca-cc-live-lib-');
  const engine = join(dir, 'engine');
  const { promise: line, resolve: connected } = Promise.withResolvers();
  const { promise: engineGone, resolve: gone } = Promise.withResolvers();
  const server = net.createServer((sock) => { sock.on('error', () => {}).on('close', gone).resume(); connected(sock); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  writeFileSync(engine, `#!${process.execPath}
process.stdout.on('error', () => {});
require('node:net').connect(${server.address().port}, '127.0.0.1').on('error', () => {}).on('close', () => process.exit());
setInterval(() => console.log('working'), 10);
`, { mode: 0o755 });
  const tap = spawn(process.execPath, [TAP], { env: { ...process.env, LIVE_TAP_DIR: join(dir, 'tap'), LIVE_TAP_REAL: engine }, stdio: ['pipe', 'pipe', 'ignore'] });
  let engineSocket;
  const tapGone = new Promise((r) => tap.on('close', r));
  t.after(async () => { engineSocket?.destroy(); tap.kill('SIGKILL'); await tapGone; await new Promise((r) => server.close(r)); });
  engineSocket = await line;
  tap.stdout.destroy();
  await engineGone;
});

function sandbox() {
  const dir = tmpDir('worca-cc-live-lib-');
  const profile = { engine: 'claude', binEnv: 'WORCA_CLAUDE_BIN', realBin: () => join(dir, 'no-engine'), realHome: () => dir };
  return createSandbox({ repo: dir, profile, outDir: dir, label: 'lib' });
}

test('a live sandbox inherits neither the settings file nor the API key of the shell that starts it', POSIX, async () => {
  const sb = await withEnv({ WORCA_SETTINGS_FILE: join(tmpDir('worca-cc-live-lib-'), 'settings.json'), ANTHROPIC_API_KEY: 'x' }, sandbox);
  assert.deepEqual([sb.env.WORCA_SETTINGS_FILE, sb.env.ANTHROPIC_API_KEY, sb.env.HOME], [undefined, undefined, sb.home]);
});

test('a live sandbox keeps the key vault off, so that a saved token never reaches the key store of the computer', POSIX, () => {
  const sb = sandbox();
  assert.deepEqual(sb.readSettings(), { secretVault: { enabled: false } });
  sb.writeSettings({ askMaxTurns: 3 });
  assert.deepEqual(sb.readSettings(), { secretVault: { enabled: false }, askMaxTurns: 3 });
});
