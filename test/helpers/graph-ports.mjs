import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { portsFnFor } from '../../src/shared/graph/ports.mjs';
import { indexByKey, normalizeAgentMeta } from '../../src/shared/graph/agent-meta.mjs';
import { MOCK_WRITER_ROLES } from '../../src/core/claude-runner.mjs';
import { loadScriptRegistry } from '../../src/core/script-registry.mjs';

const AGENTS_DIR = fileURLToPath(new URL('../../agents/', import.meta.url));

export function realAgentMetas() {
  return readdirSync(AGENTS_DIR).filter((f) => f.endsWith('.meta.json')).sort().map((f) => {
    const raw = JSON.parse(readFileSync(join(AGENTS_DIR, f), 'utf8'));
    const { meta, errors } = normalizeAgentMeta(raw, { mockWriterRoles: MOCK_WRITER_ROLES, warn: () => {} });
    if (errors.length) throw new Error(`agents/${f}: ${errors.join('; ')}`);
    return meta;
  });
}

export function realRegistryIndex() {
  return indexByKey(realAgentMetas());
}

export function realScriptIndex() {
  return loadScriptRegistry({ userScriptsDir: null });
}

export function realPortsFn() {
  return portsFnFor(realRegistryIndex(), realScriptIndex());
}
