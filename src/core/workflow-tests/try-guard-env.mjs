import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { worcaHome } from '../projects.mjs';
import { withGitConfig } from '../git-guard.mjs';
import { TRY_GUARD_JSON_ENV, TRY_GUARD_LOG_ENV } from './try-guard.mjs';

export const TRY_GUARD_PATH = fileURLToPath(new URL('./try-guard.mjs', import.meta.url));
export const TRY_GUARD_MIN_CLAUDE = '2.1.304';
export function claudeReadsStructuredDeny(version, min = TRY_GUARD_MIN_CLAUDE) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version ?? '').trim());
  if (!m) return false;
  const want = min.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) { const v = Number(m[i + 1]); if (v !== want[i]) return v > want[i]; }
  return true;
}
export const STAND_INS = Object.freeze(['gh', 'glab', 'az']);
const DENIED_COMMANDS = ['git push', 'git push:*', 'git remote add:*', 'git remote set-url:*', 'gh', 'gh:*', 'glab', 'glab:*', 'az', 'az:*',
  'npm publish', 'npm publish:*', 'yarn publish', 'yarn publish:*', 'pnpm publish', 'pnpm publish:*', 'yarn npm publish', 'yarn npm publish:*'];
export const TRY_DENY = Object.freeze([...DENIED_COMMANDS.map((c) => `Bash(${c})`), ...DENIED_COMMANDS.map((c) => `PowerShell(${c})`)]);
// Why: Windows: cmd keeps a doubled backslash, Git Bash does not. A hook that is not found blocks nothing.
const fwd = (s) => String(s).replaceAll('\\', '/');
export const standInDir = (home = worcaHome()) => join(home, 'workflow-tests', 'bin');
export const scratchTryLog = (home = worcaHome()) => join(home, 'workflow-tests', 'unbound-calls.ndjson');

export const noHooksDir = (home = worcaHome()) => join(home, 'workflow-tests', 'no-hooks');
function safeGitPairs(home) {
  const dir = noHooksDir(home);
  try { mkdirSync(dir, { recursive: true }); } catch {}
  return [['core.hooksPath', fwd(dir)], ['core.fsmonitor', 'false'], ['commit.gpgsign', 'false']];
}
export function safeGitArgs(home = worcaHome()) {
  return safeGitPairs(home).flatMap(([k, v]) => ['-c', `${k}=${v}`]);
}
export function withSafeGitArgs(args, home = worcaHome()) {
  let i = 0;
  while (args[i] === '-c' && i + 1 < args.length) i += 2;
  return [...args.slice(0, i), ...safeGitArgs(home), ...args.slice(i)];
}
export function withSafeGitConfig(env, home = worcaHome()) {
  return withGitConfig(env ?? process.env, safeGitPairs(home));
}
export function tryGitEnv({ logFile = null, env = process.env, home = worcaHome(), platform = process.platform } = {}) {
  return withSafeGitConfig(withTryGuardEnv(env, { logFile: logFile || scratchTryLog(home) }, { home, platform }), home);
}
const noAuthDir = (home, name) => join(home, 'workflow-tests', 'no-auth', name);

export function standInFiles(name, { node = process.execPath, script = TRY_GUARD_PATH } = {}) {
  const cmd = [
    '@echo off',
    'setlocal DisableDelayedExpansion',
    'if not defined TEMP set "TEMP=%~dp0."',
    'set "WORCA_STAND_IN_ARGS=%TEMP%\\worca-stand-in-%RANDOM%-%RANDOM%.txt"',
    'set "prompt=$_"',
    '> "%WORCA_STAND_IN_ARGS%" (',
    '  echo on',
    '  for %%a in (1) do (',
    // Why: cmd fills in %* before it parses the line: after `node`, an & in the arguments
    // would start a command. The text behind rem is not parsed.
    'rem #%*#',
    ')',
    ')',
    '@echo off',
    `"${node}" "${script}" --stand-in ${name} --args-file "%WORCA_STAND_IN_ARGS%"`,
    'del "%WORCA_STAND_IN_ARGS%" >nul 2>nul',
    'exit /b 1',
    '',
  ].join('\r\n');
  return { sh: `#!/bin/sh\nexec "${fwd(node)}" "${fwd(script)}" --stand-in ${name} "$@"\n`, cmd };
}

// Why: Another try may start a stand-in right now: a plain write would hand it half a script.
function writeIfChanged(file, text, mode = null) {
  let same = false;
  try { same = readFileSync(file, 'utf8') === text; } catch {}
  if (!same) {
    const tmp = `${file}.${process.pid}-${Math.random().toString(36).slice(2, 8)}.tmp`;
    try {
      writeFileSync(tmp, text);
      if (mode != null) { try { chmodSync(tmp, mode); } catch {} }
      renameSync(tmp, file);
    } catch {}
    finally { try { rmSync(tmp, { force: true }); } catch {} }
  }
  if (mode != null) { try { chmodSync(file, mode); } catch {} }
}

export function ensureStandIns(home = worcaHome()) {
  const dir = standInDir(home);
  try {
    mkdirSync(dir, { recursive: true });
    for (const name of STAND_INS) {
      const f = standInFiles(name);
      writeIfChanged(join(dir, name), f.sh, 0o755);
      writeIfChanged(join(dir, `${name}.cmd`), f.cmd);
      mkdirSync(noAuthDir(home, name), { recursive: true });
    }
  } catch {}
  return dir;
}

const pathKeyOf = (env) => Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';

export function withTryGuardEnv(env, tryGuard, { home = worcaHome(), platform = process.platform } = {}) {
  if (!tryGuard) return env;
  const out = { ...(env ?? process.env) };
  const strip = { keepRegistryAuth: tryGuard.keepRegistryAuth === true };
  for (const k of Object.keys(out)) if (isTryStrippedKey(k, strip)) delete out[k];
  const key = pathKeyOf(out);
  const dir = ensureStandIns(home);
  const sep = platform === 'win32' ? ';' : ':';
  const cur = out[key] || '';
  out[key] = cur.split(sep).includes(dir) ? cur : cur ? `${dir}${sep}${cur}` : dir;
  for (const k of Object.keys(out)) if (k !== key && k.toUpperCase() === 'PATH') delete out[k];
  out[TRY_GUARD_LOG_ENV] = tryGuard.logFile;
  for (const k of Object.keys(out)) if (isAskpassKey(k)) delete out[k];
  out.GIT_ASKPASS = '';
  out.SSH_ASKPASS = '';
  out.GIT_TERMINAL_PROMPT = '0';
  out.GCM_INTERACTIVE = 'never';
  out.GIT_SSH_COMMAND = 'exit 1 #';
  out.GH_CONFIG_DIR = noAuthDir(home, 'gh');
  out.GLAB_CONFIG_DIR = noAuthDir(home, 'glab');
  out.AZURE_CONFIG_DIR = noAuthDir(home, 'az');
  const n = Number.parseInt(out.GIT_CONFIG_COUNT || '0', 10) || 0;
  out[`GIT_CONFIG_KEY_${n}`] = 'credential.helper';
  out[`GIT_CONFIG_VALUE_${n}`] = '';
  out.GIT_CONFIG_COUNT = String(n + 1);
  const cp = Object.keys(out).find((k) => k.toUpperCase() === 'GIT_CONFIG_PARAMETERS');
  if (cp && out[cp]) out[cp] = `${out[cp]} 'credential.helper='`;
  for (const k of Object.keys(out)) if (k.toUpperCase() === TRY_GUARD_JSON_ENV) delete out[k];
  if (tryGuard.structuredDeny === true) out[TRY_GUARD_JSON_ENV] = '1';
  if (platform === 'win32') {
    const wk = Object.keys(out).find((k) => k.toUpperCase() === 'WSLENV') || 'WSLENV';
    const add = ['GIT_TERMINAL_PROMPT', 'GCM_INTERACTIVE', 'GIT_SSH_COMMAND', 'GIT_ASKPASS', 'SSH_ASKPASS', 'GH_CONFIG_DIR/p', 'GLAB_CONFIG_DIR/p', 'AZURE_CONFIG_DIR/p', 'GIT_CONFIG_COUNT',
      ...Array.from({ length: n + 1 }, (_, i) => [`GIT_CONFIG_KEY_${i}`, `GIT_CONFIG_VALUE_${i}`]).flat()];
    const ours = new Set(add.map((e) => e.split('/')[0].toUpperCase()));
    const prev = String(out[wk] || '').split(':').filter((e) => e && !ours.has(e.split('/')[0].toUpperCase()) && !isTryStrippedKey(e.split('/')[0], strip));
    out[wk] = [...prev, ...add].join(':');
  }
  return out;
}

export const TRY_FORGE_TOKEN_KEYS = Object.freeze(['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GH_PAT', 'GITHUB_PAT',
  'GITLAB_TOKEN', 'GLAB_TOKEN', 'GL_TOKEN', 'CI_JOB_TOKEN', 'GITEA_TOKEN', 'BITBUCKET_TOKEN', 'BITBUCKET_APP_PASSWORD', 'AZURE_DEVOPS_EXT_PAT', 'SYSTEM_ACCESSTOKEN',
  'ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'ACTIONS_ID_TOKEN_REQUEST_URL', 'ACTIONS_RUNTIME_TOKEN']);
export const TRY_PUBLISH_TOKEN_KEYS = Object.freeze(['CARGO_REGISTRY_TOKEN', 'TWINE_PASSWORD', 'TWINE_USERNAME', 'UV_PUBLISH_TOKEN', 'UV_PUBLISH_PASSWORD',
  'GEM_HOST_API_KEY', 'HELM_REGISTRY_PASSWORD', 'DOCKER_AUTH_CONFIG', 'PYPI_API_TOKEN', 'CR_PAT', 'QUAY_TOKEN', 'JFROG_ACCESS_TOKEN', 'HEX_API_KEY',
  'SONATYPE_PASSWORD', 'VERCEL_TOKEN', 'NETLIFY_AUTH_TOKEN']);
const PUBLISH_TOKEN_RE = /^POETRY_PYPI_TOKEN_/i;
export const TRY_REGISTRY_TOKEN_KEYS = Object.freeze(['NPM_TOKEN', 'NODE_AUTH_TOKEN', 'YARN_NPM_AUTH_TOKEN', 'YARN_NPM_AUTH_IDENT', 'NUGET_AUTH_TOKEN']);
const INSTALL_AUTH_RES = [/^npm_config_(.*[_:])?(auth|password|username)/i, /^CARGO_REGISTRIES_.+_TOKEN$/i, /^POETRY_HTTP_BASIC_.+_PASSWORD$/i];
const ALWAYS = new Set([...TRY_FORGE_TOKEN_KEYS, ...TRY_PUBLISH_TOKEN_KEYS]);
const INSTALL = new Set(TRY_REGISTRY_TOKEN_KEYS);
const isInstallAuthKey = (k) => INSTALL.has(String(k).toUpperCase()) || INSTALL_AUTH_RES.some((re) => re.test(String(k)));
export const isTryStrippedKey = (k, { keepRegistryAuth = false } = {}) => ALWAYS.has(String(k).toUpperCase()) || PUBLISH_TOKEN_RE.test(String(k))
  || (!keepRegistryAuth && isInstallAuthKey(k));
export const isAskpassKey = (k) => {
  const u = String(k).toUpperCase();
  return u === 'GIT_ASKPASS' || u === 'SSH_ASKPASS' || u === 'VSCODE_GIT_IPC_HANDLE' || u.startsWith('VSCODE_GIT_ASKPASS_');
};

export function tryGuardHookEntry() {
  const q = (s) => JSON.stringify(fwd(s));
  return { matcher: 'Bash|PowerShell', hooks: [{ type: 'command', command: `${q(process.execPath)} ${q(TRY_GUARD_PATH)}` }] };
}

export const SETTINGS_CANARY_PATH = fileURLToPath(new URL('./settings-canary.mjs', import.meta.url));
export const SETTINGS_CANARY_PREFIX = '.worca-settings-canary-';
export const SETTINGS_IGNORED_FILE = 'settings-ignored.ndjson';
export const isSettingsIgnoredFile = (name) => name === SETTINGS_IGNORED_FILE || /^settings-ignored-[0-9a-f]+\.ndjson$/.test(String(name));
export const SETTINGS_IGNORED_TEXT = 'Claude Code did not load Worca\'s settings for this try (an invalid settings file or a managed hooks policy): its guards may not have applied.';
export function settingsCanaryHookEntry(marker) {
  const q = (s) => JSON.stringify(fwd(s));
  return { hooks: [{ type: 'command', command: `${q(process.execPath)} ${q(SETTINGS_CANARY_PATH)} ${q(marker)}` }] };
}

export function withTryDeny(rules) {
  const r = rules && typeof rules === 'object' && !Array.isArray(rules) ? rules : {};
  return { ...r, deny: [...new Set([...(Array.isArray(r.deny) ? r.deny : []), ...TRY_DENY])] };
}
