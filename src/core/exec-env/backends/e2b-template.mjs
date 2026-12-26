import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { renderSpecLayers, MISE_VERSION, MISE_SHA256, MISE_ROOT } from '../spec-dockerfile.mjs';

export const E2B_DOCKERFILE = fileURLToPath(new URL('../../../../docker/e2b/e2b.Dockerfile', import.meta.url));
export const CLAUDE_CODE_VERSION_FILE = fileURLToPath(new URL('../../../../docker/CLAUDE_CODE_VERSION', import.meta.url));
export const ENGINE_CLIS_FILE = fileURLToPath(new URL('../../../../docker/e2b/engine-clis.json', import.meta.url));
export { MISE_VERSION, MISE_SHA256, MISE_ROOT };
const SYSTEM_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';

export function pinnedClaudeCodeVersion() { return readFileSync(CLAUDE_CODE_VERSION_FILE, 'utf8').trim(); }

const SEMVER = /^\d+\.\d+\.\d+$/;
const ENGINE_CLI_PINS = Object.freeze({
  codex: ['__CODEX_VERSION__', SEMVER, 'codex'],
  copilot: ['__COPILOT_VERSION__', SEMVER, 'copilot'],
  cursor: ['__CURSOR_AGENT_VERSION__', /^\d{4}\.\d{1,2}\.\d{1,2}-[0-9a-f]{7,40}$/, 'cursor-agent'],
});

function checkEngineClis(clis) {
  for (const [key, [, re]] of Object.entries(ENGINE_CLI_PINS)) {
    if (!re.test(String(clis?.[key] ?? ''))) throw new Error(`e2b:build: ${key}: "${clis?.[key] ?? ''}" is not a pinned version (docker/e2b/engine-clis.json)`);
  }
  return Object.freeze(Object.fromEntries(Object.keys(ENGINE_CLI_PINS).map((k) => [k, String(clis[k])])));
}
export function pinnedEngineClis(text = readFileSync(ENGINE_CLIS_FILE, 'utf8')) { return checkEngineClis(JSON.parse(text)); }

export function renderTemplateDockerfile(version, text = readFileSync(E2B_DOCKERFILE, 'utf8'), clis = pinnedEngineClis()) {
  if (!SEMVER.test(String(version))) throw new Error(`e2b:build: "${version}" is not a pinned version`);
  const pins = checkEngineClis(clis);
  let out = text.replaceAll('__CLAUDE_CODE_VERSION__', version);
  for (const [key, [placeholder]] of Object.entries(ENGINE_CLI_PINS)) out = out.replaceAll(placeholder, pins[key]);
  return out;
}

export function e2bBaseVersion({ version = pinnedClaudeCodeVersion(), text = readFileSync(E2B_DOCKERFILE, 'utf8'), clis = pinnedEngineClis() } = {}) {
  const instructions = text.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim() && !/^\s*#/.test(l)).join('\n');
  const base = createHash('sha256').update(instructions).digest('hex').slice(0, 12);
  const pins = checkEngineClis(clis);
  const engines = Object.entries(ENGINE_CLI_PINS).map(([key, [, , name]]) => `+${name}@${pins[key]}`).join('');
  return `claude-code@${version}${engines}+worca-agent@${base}+mise@${MISE_VERSION}`;
}

export function cliVersionsLine({ version = pinnedClaudeCodeVersion(), clis = pinnedEngineClis() } = {}) {
  const pins = checkEngineClis(clis);
  return [`claude-code ${version}`, ...Object.entries(ENGINE_CLI_PINS).map(([key, [, , name]]) => `${name} ${pins[key]}`)].join(', ');
}

export function renderProjectDockerfile(spec, { version = pinnedClaudeCodeVersion(), text, clis } = {}) {
  const [marker, ...layers] = renderSpecLayers(spec, { pathTail: SYSTEM_PATH });
  return [renderTemplateDockerfile(version, text, clis).trimEnd(), '', marker, 'USER root', ...layers, 'USER user', 'WORKDIR /home/user', ''].join('\n');
}
