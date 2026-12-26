import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { worcaHome } from './projects.mjs';
import { enabledPlugins, pluginCurrentDir } from './plugins-lock.mjs';
import { pluginManifest } from './plugin-manifest-read.mjs';
import { declaredApi, negotiatedApi, NOT_META_V2, ASK_NEEDS_API_4 } from './plugin-manifest.mjs';
import { WORCA_ASK_FORMS_API } from './plugin-api.mjs';
import { normalizeAgentMeta, DEFAULT_ORDER } from '../shared/graph/agent-meta.mjs';
import { isIconImageUrl, sanitizeIconImage } from '../shared/graph/agent-icon.mjs';
import { MOCK_WRITER_ROLES } from './claude-runner.mjs';
import { readFrontmatterSync } from './frontmatter.mjs';

export const DEFAULT_AGENTS_DIR = fileURLToPath(new URL('../../agents/', import.meta.url));

const COLORS = new Set(['green', 'peach', 'red', 'blue', 'violet', 'amber']);
const RUNNER_TYPES = new Set(['producer', 'verifier', 'clarifier']);

const DOMAIN_RE = /^[a-z][a-z0-9-]{0,31}$/;

function normalizeDomain(raw) {
  return typeof raw === 'string' && DOMAIN_RE.test(raw) ? raw : 'general';
}

const LEGACY_LABELS = {
  planner: 'Plan',
  refiner: 'Refine',
  implementer: 'Implement',
  reviewer: 'Review',
};

export function collectDomains(registry) {
  const seen = [];
  for (const meta of Object.values(registry || {})) {
    const d = meta && meta.domain;
    if (!d || d === 'shared' || d === 'general' || seen.includes(d)) continue;
    seen.push(d);
  }
  seen.push('general');
  return seen;
}

const ICON_IMAGE_MEMO_MAX = 64;
const iconImageMemo = new Map();
let iconImageDecodes = 0;

export function _iconImageDecodeCount() { return iconImageDecodes; }

export function vetIconImage(raw) {
  if (!isIconImageUrl(raw)) return '';
  if (iconImageMemo.has(raw)) return iconImageMemo.get(raw);
  iconImageDecodes++;
  const vetted = sanitizeIconImage(raw);
  if (iconImageMemo.size >= ICON_IMAGE_MEMO_MAX) iconImageMemo.delete(iconImageMemo.keys().next().value);
  iconImageMemo.set(raw, vetted);
  return vetted;
}

// Why: The key becomes part of file names: a slash or a dot in it could lead out of the folder.
const AGENT_KEY_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

export function normalizeMeta(raw, { warn = console.warn, onDropForm = null } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const key = typeof raw.key === 'string' ? raw.key.trim() : '';
  if (!key) return null;
  if (!AGENT_KEY_RE.test(key)) {
    warn(`[agent-registry] sidecar key "${key}" is not a valid agent key; skipped`);
    return null;
  }
  const order = raw.order === undefined ? DEFAULT_ORDER : Number(raw.order);
  if (!Number.isFinite(order)) {
    warn(`[agent-registry] sidecar "${key}" has a non-numeric order ${JSON.stringify(raw.order)}; skipped`);
    return null;
  }
  const color = COLORS.has(raw.color) ? raw.color : 'amber';
  const runnerType = RUNNER_TYPES.has(raw.runnerType) ? raw.runnerType : 'producer';
  const scope = raw.scope === 'workspace-only' ? 'workspace-only' : 'project';
  const asksQuestions = !!raw.asksQuestions;
  const iconImage = vetIconImage(raw.iconImage);
  if (!iconImage && raw.iconImage != null && raw.iconImage !== '') {
    warn(`[agent-registry] sidecar "${key}" has an iconImage that is not a valid PNG/SVG image; dropped`);
  }
  const base = {
    key,
    displayName: typeof raw.displayName === 'string' && raw.displayName.trim()
      ? raw.displayName.trim()
      : key,
    description: typeof raw.description === 'string' ? raw.description : '',
    color,
    icon: typeof raw.icon === 'string' ? raw.icon : '',
    ...(iconImage ? { iconImage } : {}),
    agentFile: typeof raw.agentFile === 'string' && raw.agentFile.trim() ? raw.agentFile.trim() : null,
    runnerType,
    scope,
    domain: normalizeDomain(raw.domain),
    fanOut: !!raw.fanOut,
    asksQuestions,
    questionsLocked: asksQuestions && !!raw.questionsLocked,
    questionsDefault: asksQuestions && !!raw.questionsDefault,
    order,

    promptHints: typeof raw.promptHints === 'string' ? raw.promptHints : '',
    requiresSkills: Array.isArray(raw.requiresSkills)
      ? raw.requiresSkills.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim())
      : [],
    requiresAssets: Array.isArray(raw.requiresAssets)
      ? raw.requiresAssets.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim())
      : [],
  };

  if (raw.metaVersion !== 2) return base;
  const { meta, errors } = normalizeAgentMeta(raw, {
    mockWriterRoles: MOCK_WRITER_ROLES,
    warn: (msg) => warn(msg),
    onDropForm,
  });
  if (errors.length) {
    warn(`[agent-registry] sidecar "${key}" declares metaVersion 2 but is invalid; skipped: ${errors.join('; ')}`);
    return null;
  }
  const merged = {
    ...base,
    metaVersion: 2,
    inputs: meta.inputs,
    outputs: meta.outputs,
    portSummary: meta.portSummary,
  };
  for (const field of ['verdict', 'sideEffect', 'mockRole', 'wantsRequest', 'workspaceFanOut',
    'workspaceStrategy', 'workspaceVariantOf', 'placeable', 'ask', 'humanEffort', 'requiresAssets', 'progressStage', 'needsRepo',
    'writesProject']) {
    if (field in meta) merged[field] = meta[field];
  }
  return merged;
}

export function userAgentsDir() {
  try { return join(worcaHome(), 'agents'); } catch { return null; }
}

export function pluginLayers(subdir) {
  try {
    return enabledPlugins()
      .map((name) => {
        const layer = { plugin: name, dir: join(pluginCurrentDir(name), subdir), builtFor: null, api: null };
        const { raw } = pluginManifest(name);
        if (raw === undefined) return layer;
        const range = raw?.engines?.['worca-cc-api'] ?? '';
        layer.builtFor = declaredApi(range) || null;
        layer.api = negotiatedApi(range);
        return layer;
      })
      .filter(({ dir }) => existsSync(dir));
  } catch {
    return [];
  }
}

export function pluginAgentLayers() { return pluginLayers('agents'); }

export function scanMetaLayer(dir, origin, { normalize, tag, requireMetaV2 = false, builtFor = null, onDrop = null }) {
  const drop = (file, reason) => { if (onDrop) onDrop({ origin, file, reason }); };
  let files;
  try {
    files = readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const f of files) {
    if (!f.endsWith('.meta.json')) continue;
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    } catch {
      drop(f, 'unreadable JSON');
      continue;
    }
    if (requireMetaV2 && Number(parsed?.metaVersion) !== 2) {
      const builtForText = builtFor == null ? 'an older plugin API' : `plugin API ${builtFor}`;
      console.warn(`[${tag}] ${origin}/${f}: built for ${builtForText}; ${NOT_META_V2}; ignored`);
      drop(f, `built for ${builtForText}; ${NOT_META_V2}`);
      continue;
    }
    let why = '';
    const prefix = `[${tag}] `;
    const meta = normalize(parsed, {
      warn: (m) => { why = String(m).startsWith(prefix) ? String(m).slice(prefix.length) : String(m); console.warn(m); },
      onDropForm: ({ message }) => drop(f, message),
    });
    if (!meta) { drop(f, why || 'invalid sidecar'); continue; }
    meta.origin = origin;
    out.push({ meta, file: f });
  }
  return out;
}

function scanLayer(dir, origin, { requireMetaV2 = false, builtFor = null, onDrop = null, askApi = null } = {}) {
  const drop = (file, reason) => { if (onDrop) onDrop({ origin, file, reason }); };
  const metas = [];
  for (const { meta, file: f } of scanMetaLayer(dir, origin, { normalize: normalizeMeta, tag: 'agent-registry', requireMetaV2, builtFor, onDrop })) {
    if (meta.agentFile
      && (isAbsolute(meta.agentFile) || !resolve(dir, meta.agentFile).startsWith(resolve(dir) + sep))) {
      console.warn(`[agent-registry] ${origin}/${f}: agentFile "${meta.agentFile}" resolves outside the agents dir; ignored`);
      drop(f, `agentFile "${meta.agentFile}" resolves outside the agents dir`);
      continue;
    }

    if (requireMetaV2 && meta.ask && !(Number(askApi) >= WORCA_ASK_FORMS_API)) {
      console.warn(`[agent-registry] ${origin}/${f}: ${ASK_NEEDS_API_4}`);
      drop(f, ASK_NEEDS_API_4);
      delete meta.ask;
    }
    meta.agentPath = meta.agentFile ? join(dir, meta.agentFile) : null;
    meta.frontmatter = meta.agentPath ? readFrontmatterSync(meta.agentPath) : null;
    if (!meta.description && meta.frontmatter?.description) {
      meta.description = meta.frontmatter.description;
      meta.descriptionDerived = true;
    }
    metas.push(meta);
  }
  return metas;
}

export function loadAgentRegistry(agentsDir = DEFAULT_AGENTS_DIR, opts = {}) {
  const onDrop = typeof opts.onDrop === 'function' ? opts.onDrop : null;
  const builtins = scanLayer(agentsDir, 'builtin', { onDrop });
  const builtinKeys = new Set(builtins.map((m) => m.key));
  const userDir = opts.userAgentsDir === undefined ? userAgentsDir() : opts.userAgentsDir;
  const users = [];
  if (userDir) {
    for (const m of scanLayer(userDir, 'user', { onDrop })) {
      if (builtinKeys.has(m.key)) {
        console.warn(
          `[agent-registry] user agent "${m.key}" shadows a built-in and was skipped (built-ins are immutable)`,
        );
        if (onDrop) onDrop({ origin: 'user', file: `${m.key}.meta.json`, reason: 'shadows a built-in agent' });
        continue;
      }
      users.push(m);
    }
  }
  const plugins = [];
  if (opts.includePlugins !== false) {
    const taken = new Set([...builtinKeys, ...users.map((m) => m.key)]);
    for (const { plugin, dir, builtFor, api } of pluginAgentLayers()) {
      for (const m of scanLayer(dir, `plugin:${plugin}`, { requireMetaV2: true, builtFor, askApi: api, onDrop })) {
        if (taken.has(m.key)) {
          console.warn(
            `[agent-registry] plugin agent "${m.key}" (plugin "${plugin}") collides with an existing agent and was skipped`,
          );
          if (onDrop) onDrop({ origin: `plugin:${plugin}`, file: `${m.key}.meta.json`, reason: 'collides with an existing agent' });
          continue;
        }
        taken.add(m.key);
        plugins.push(m);
      }
    }
  }
  const metas = [...builtins, ...users, ...plugins].sort((a, b) => a.order - b.order);
  const registry = {};
  for (const m of metas) registry[m.key] = m;
  return registry;
}

export function registryToSteps(registry) {
  return Object.values(registry || {})
    .filter((m) => m.scope !== 'workspace-only')
    .sort((a, b) => a.order - b.order)
    .map((m) => ({
      key: m.key,
      label: LEGACY_LABELS[m.key] || m.displayName,
      fanOut: !!m.fanOut,
      asksQuestions: !!m.asksQuestions,
      questionsLocked: !!m.questionsLocked,
      questionsDefault: !!m.questionsDefault,
    }));
}
