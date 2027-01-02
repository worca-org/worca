#!/usr/bin/env node
// Usage: node desktop-tauri/build.mjs [--reuse-stage] [--app-only]
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRefusal, fetchNodeRuntime, hostDesktopPlatform, nodeRuntimeAsset, parseArgs, smokeServer, stageServer, step } from '../tools/build.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const BUILD = join(ROOT, 'desktop', 'build');
const flags = new Set(process.argv.slice(2));
for (const f of flags) if (!['--reuse-stage', '--app-only'].includes(f)) { console.error(`unknown argument: ${f}`); process.exit(2); }

const refusal = buildRefusal(parseArgs(['--target', 'desktop']));
if (refusal) { console.error(refusal); process.exit(2); }

const win = process.platform === 'win32';
const serverDir = join(BUILD, 'server');
const nodePath = join(BUILD, 'node', win ? 'node.exe' : 'node');
if (!flags.has('--reuse-stage') || !existsSync(join(serverDir, 'ui', 'server.mjs')) || !existsSync(nodePath)) {
  await step('stage server', () => stageServer({ root: ROOT, stageDir: join(BUILD, 'stage') }));
  await step('node runtime', () => fetchNodeRuntime({
    asset: nodeRuntimeAsset(JSON.parse(readFileSync(join(ROOT, 'desktop', 'node-runtime.json'), 'utf8')), hostDesktopPlatform(process.platform), process.arch),
    cacheDir: join(BUILD, 'cache'),
    outDir: join(BUILD, 'node'),
  }));
}
await step('smoke (staged)', () => smokeServer({ nodePath, serverDir }));
await step('tauri build', () => {
  const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
  const args = ['build', '--config', JSON.stringify({ version })];
  if (flags.has('--app-only')) args.push('--bundles', 'app');
  const r = spawnSync(process.execPath, [join(HERE, 'node_modules', '@tauri-apps', 'cli', 'tauri.js'), ...args], { cwd: HERE, stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`tauri exited with ${r.status ?? r.signal ?? r.error?.message}`);
});
