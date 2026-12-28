#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import webExt from 'web-ext';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const candidates = [process.env.FIREFOX_BIN, '/Applications/Firefox.app/Contents/MacOS/firefox', '/usr/bin/firefox', 'C:\\Program Files\\Mozilla Firefox\\firefox.exe'].filter(Boolean);
let bin = candidates.find((c) => existsSync(c));
if (!bin) { try { bin = execFileSync('which', ['firefox'], { encoding: 'utf8' }).trim() || null; } catch { bin = null; } }
if (!bin) {
  console.log('firefox-smoke: SKIP — no Firefox found (set FIREFOX_BIN)');
  process.exit(process.env.CI ? 1 : 0);
}
const kill = setTimeout(() => { console.error('firefox-smoke: timed out after 120 s'); process.exit(1); }, 120_000);
// Why: web-ext gives Firefox 30 s to open its port, with no option; a cold start in CI can need more.
const { connectWithMaxRetries } = await import(new URL('./lib/firefox/remote.js', import.meta.resolve('web-ext')));
const runner = await webExt.cmd.run({
  sourceDir: join(ROOT, 'extension/dist/firefox'),
  target: ['firefox-desktop'],
  firefox: bin,
  args: ['-headless'],
  noInput: true,
  noReload: true,
}, { shouldExitProgram: false, firefoxClient: ({ port }) => connectWithMaxRetries({ port, maxRetries: 750 }) });
console.log('firefox-smoke: the extension installed as a temporary add-on');
await runner.exit();
clearTimeout(kill);
// Why: web-ext can leave handles open after its exit(): without this line the CI job hangs.
process.exit(0);
