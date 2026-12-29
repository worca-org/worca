import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { isolatedHomeEnv, SETTINGS_FILE_VAR } from './isolated-home.mjs';

export function wantsScratch({ argv = process.argv, env = process.env } = {}) {
  return argv.slice(2).includes('--scratch') || /^(1|true)$/i.test(env.npm_config_scratch || '');
}

export function scratchEnv({ env = process.env, mkdtemp = (p) => fs.mkdtempSync(p) } = {}) {
  const out = {};
  if (!(env.WORCA_HOME && env.WORCA_HOME.trim())) {
    Object.assign(out, isolatedHomeEnv(mkdtemp(path.join(os.tmpdir(), 'worca-scratch-')), { keepHome: true }));
  } else {
    out[SETTINGS_FILE_VAR] = isolatedHomeEnv(env.WORCA_HOME, { keepHome: true })[SETTINGS_FILE_VAR];
  }
  if (env[SETTINGS_FILE_VAR] && env[SETTINGS_FILE_VAR].trim()) delete out[SETTINGS_FILE_VAR];
  if (!env.PORT) out.PORT = '0';
  return out;
}

const isServerMain = process.argv[1] && path.basename(process.argv[1]) === 'server.mjs';
if (isServerMain && wantsScratch()) {
  const set = scratchEnv();
  Object.assign(process.env, set);
  console.log(`[worca-ui] scratch start: WORCA_HOME=${process.env.WORCA_HOME}${set.PORT ? ', free port' : `, PORT=${process.env.PORT}`}${process.env.WORCA_SETTINGS_FILE ? `, settings in ${process.env.WORCA_SETTINGS_FILE}` : ''}`);
}
