#!/usr/bin/env node
// tools/smoke-env.mjs <script> [args…] — runs a smoke script mocked, in the throwaway home. The package.json `smoke*` scripts
// call it because a `NAME=value node …` prefix does not run under Windows cmd. Both variables override an exported value, as
// the prefix did: a smoke must never spend tokens or write to a real home.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** The child to start for `argv` (the script and its arguments) with the caller's environment `env`. */
export function smokeCommand(argv, env) {
  return {
    file: process.execPath,
    args: ['--disable-warning=ExperimentalWarning', ...argv],
    env: { ...env, WORCA_MOCK: '1', WORCA_HOME: '.worca-cc-smoke' },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const { file, args, env } = smokeCommand(process.argv.slice(2), process.env);
  const child = spawnSync(file, args, { env, stdio: 'inherit' });
  if (child.error) console.error(`smoke-env: ${child.error.message}`);
  process.exitCode = child.status ?? 1;   // a signal or a spawn error leaves no status
}
