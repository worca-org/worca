import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { renderTemplateDockerfile, renderProjectDockerfile, pinnedClaudeCodeVersion, pinnedEngineClis, MISE_VERSION } from './e2b-template.mjs';

export const SANDBOX_DOCKERFILE = fileURLToPath(new URL('../../../../docker/local-sandbox/sandbox.Dockerfile', import.meta.url));
export const DEFAULT_IMAGE_REPO = 'worca-local-sandbox';
export const IMAGE_RE = /^(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?\/)?[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*(?:\/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*)*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?(?:@sha256:[a-f0-9]{64})?$/;
export const isImageRef = (v) => typeof v === 'string' && v.length <= 255 && IMAGE_RE.test(v);

const readText = () => readFileSync(SANDBOX_DOCKERFILE, 'utf8');

export function renderSandboxDockerfile({ version = pinnedClaudeCodeVersion(), text = readText(), clis = pinnedEngineClis() } = {}) {
  return renderTemplateDockerfile(version, text, clis);
}

export function renderSandboxProjectDockerfile(spec, { version = pinnedClaudeCodeVersion(), text = readText(), clis = pinnedEngineClis() } = {}) {
  return renderProjectDockerfile(spec, { version, text, clis });
}

export function dockerBaseVersion({ version = pinnedClaudeCodeVersion(), text = readText(), clis = pinnedEngineClis() } = {}) {
  const instructions = text.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim() && !/^\s*#/.test(l)).join('\n');
  const base = createHash('sha256').update(instructions).digest('hex').slice(0, 12);
  return `claude-code@${version}+codex@${clis.codex}+copilot@${clis.copilot}+cursor-agent@${clis.cursor}+local-sandbox@${base}+mise@${MISE_VERSION}`;
}

export function defaultImageName(baseVersion = dockerBaseVersion()) {
  return `${DEFAULT_IMAGE_REPO}:${createHash('sha256').update(baseVersion).digest('hex').slice(0, 12)}`;
}

export function projectImageName(projectKey) { return `${DEFAULT_IMAGE_REPO}-${projectKey}`; }
