import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { writeFileAtomic } from './fs-atomic.mjs';
import { assertNothingAt } from './json-store.mjs';
import { loadAgentRegistry, normalizeMeta, userAgentsDir } from './agent-registry.mjs';
import { listWorkflows } from './workflows.mjs';
import { validateMetaV2 } from '../shared/graph/agent-meta.mjs';
import { sanitizeIcon } from '../shared/graph/manifest.mjs';
import { checkIconFile, checkPastedMarkup, sanitizeIconImage } from '../shared/graph/agent-icon.mjs';
import { AWAIT_PORT } from '../shared/graph/constants.mjs';

import { normalizeAskBlock, validateFormDef } from '../shared/forms/form-def.mjs';
import { ASK_LIMITS } from '../shared/forms/catalog.mjs';

export { userAgentsDir };

export const AGENT_KEY_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

function err(message, code) { return Object.assign(new Error(message), { code }); }

const V2_CLEARABLE = ['verdict', 'sideEffect', 'mockRole', 'wantsRequest', 'workspaceFanOut',
  'workspaceStrategy', 'workspaceVariantOf', 'placeable', 'scope', 'domain', 'icon', 'iconImage', 'ask',
  'promptHints', 'requiresSkills', 'humanEffort', 'requiresAssets', 'progressStage', 'writesProject', 'writes', 'modelRole'];

function askFormIssues(raw) {
  if (!raw || raw.ask === undefined || raw.ask === null) return [];
  const blockDrops = normalizeAskBlock(raw.ask).dropped.filter((d) => d.id === '*');
  if (blockDrops.length) return blockDrops.map((d) => ({ path: 'ask', code: 'dialect', message: d.reason }));
  const issues = [];
  const forms = raw.ask.forms && typeof raw.ask.forms === 'object' ? raw.ask.forms : {};
  const ids = Object.keys(forms);
  if (ids.length > ASK_LIMITS.formsPerAgent) {
    issues.push({ path: 'ask.forms', code: 'too-many', message: `at most ${ASK_LIMITS.formsPerAgent} forms per agent` });
  }
  for (const id of ids) {
    for (const e of validateFormDef(forms[id], { id }).errors) {
      issues.push({ path: `ask.forms."${id}"${e.path ? ` ${e.path}` : ''}`, code: e.code, message: e.message });
    }
  }
  return issues;
}

function askFormError(issues) {
  return Object.assign(new Error(issues.map((i) => `${i.path}: ${i.message}`).join('; ')),
    { code: 'ASK_FORM', errors: issues });
}

const IMAGE_PREFIX_RE = /^data:image\/(png|svg\+xml);base64,/;

function iconImageRefusal(value) {
  const prefix = IMAGE_PREFIX_RE.exec(value);
  if (!prefix) return checkIconFile({ bytes: Uint8Array.of(0) }).message;
  const payload = value.slice(prefix[0].length);
  let bytes = null;
  if (/^[A-Za-z0-9+/]*={0,2}$/.test(payload) && payload.length % 4 === 0) {
    bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
  }
  const checked = checkIconFile({ bytes });
  return checked.ok ? checkIconFile({ bytes: Uint8Array.of(1) }).message : checked.message;
}

function iconIssues(raw, existing) {
  const out = [];
  const { icon, iconImage } = raw;
  if (typeof icon === 'string' && icon && icon !== existing?.icon && !sanitizeIcon(icon)) {
    const r = checkPastedMarkup(icon);
    out.push(r.ok ? checkPastedMarkup('').message : r.message);
  }
  if (typeof iconImage === 'string' && iconImage && iconImage !== existing?.iconImage && !sanitizeIconImage(iconImage)) {
    out.push(iconImageRefusal(iconImage));
  }
  return out;
}

function requireUserDir() {
  const dir = userAgentsDir();
  if (!dir) throw err('cannot resolve the user agents directory (WORCA_HOME unset?)', 'BAD_REQUEST');
  return dir;
}

export function keyFromName(name) {
  const words = String(name || '').split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w.toLowerCase());
  if (!words.length) return '';
  return words[0] + words.slice(1).map((w) => w[0].toUpperCase() + w.slice(1)).join('');
}

export async function listAgents() {
  return Object.values(loadAgentRegistry());
}

export async function readAgent(key) {
  if (!AGENT_KEY_RE.test(String(key || ''))) return null;
  const registry = loadAgentRegistry();
  const meta = Object.hasOwn(registry, key) ? registry[key] : null;
  if (!meta) return null;
  let markdown = '';
  if (meta.agentPath) {
    try { markdown = await readFile(meta.agentPath, 'utf8'); } catch { markdown = ''; }
  }
  return { meta, markdown };
}

export async function createAgent({ meta: rawMeta, markdown } = {}) {
  const raw = rawMeta && typeof rawMeta === 'object' ? { ...rawMeta } : {};
  const key = (typeof raw.key === 'string' && raw.key.trim()) || keyFromName(raw.displayName);
  if (!AGENT_KEY_RE.test(key)) throw err('agent key must be alphanumeric (letters, digits, - or _)', 'BAD_REQUEST');
  if (typeof markdown !== 'string' || !markdown.trim()) throw err('markdown body is required', 'BAD_REQUEST');
  raw.key = key;
  raw.agentFile = `${key}.md`;
  if (!Number.isFinite(Number(raw.order))) raw.order = 99;
  const issues = validateMetaV2(raw).errors;
  if (issues.length) throw err(issues.join('; '), 'BAD_REQUEST');
  const formIssues = askFormIssues(raw);
  if (formIssues.length) throw askFormError(formIssues);
  const iconProblems = iconIssues(raw);
  if (iconProblems.length) throw err(iconProblems.join(' '), 'BAD_REQUEST');
  const meta = normalizeMeta(raw);
  if (!meta) throw err('invalid agent metadata', 'BAD_REQUEST');
  const all = loadAgentRegistry();
  const existing = all[key];
  if (existing && existing.origin === 'builtin') {
    throw err(`"${key}" is a built-in agent; duplicate it under a new name instead`, 'BUILTIN');
  }
  if (existing) throw err(`a user agent "${key}" already exists`, 'DUPLICATE');
  const twin = Object.keys(all).find((k) => k !== key && k.toLowerCase() === key.toLowerCase());
  if (twin) {
    throw err(`an agent "${twin}" already exists; agent keys differ only in case, and one file holds both on macOS and Windows`, 'DUPLICATE');
  }
  const dir = requireUserDir();
  assertNothingAt(join(dir, `${key}.meta.json`), { beside: `${key}.md` });
  await mkdir(dir, { recursive: true });
  await writeFileAtomic(join(dir, `${key}.md`), markdown);
  await writeFileAtomic(join(dir, `${key}.meta.json`), JSON.stringify(meta, null, 2) + '\n');
  return { meta: { ...meta, origin: 'user' }, markdown };
}

const VARIANT_OWN_PORT_FIELDS = ['label', 'description', 'as', 'directive', 'filename', 'store', 'artifactKind'];

function mergeVariantPorts(basePorts, variantPorts) {
  const mine = new Map((Array.isArray(variantPorts) ? variantPorts : []).map((p) => [p.id, p]));
  return (Array.isArray(basePorts) ? basePorts : []).map((bp) => {
    const own = mine.get(bp.id);
    const out = { ...bp };
    if (!own) return out;
    const keep = own.type === bp.type
      ? VARIANT_OWN_PORT_FIELDS : VARIANT_OWN_PORT_FIELDS.filter((f) => f !== 'as');
    for (const f of keep) if (own[f] !== undefined) out[f] = own[f];
    if (out.type === 'void') { delete out.filename; delete out.store; delete out.artifactKind; }
    return out;
  });
}

async function propagateToVariants(key, baseMeta, dir) {
  const updated = [];
  const warnings = [];
  for (const variant of Object.values(loadAgentRegistry())) {
    if (!variant || variant.workspaceVariantOf !== key) continue;
    if (variant.origin !== 'user') {
      warnings.push(`workspace variant "${variant.key}" (${variant.origin}) still declares the old ports; `
        + 'workspace runs using it will be refused until it is updated');
      continue;
    }
    const raw = {
      ...variant,
      inputs: mergeVariantPorts(baseMeta.inputs, variant.inputs),
      outputs: mergeVariantPorts(baseMeta.outputs, variant.outputs),
    };
    if (baseMeta.verdict && !variant.verdict) raw.verdict = { ...baseMeta.verdict };
    if (!baseMeta.verdict) delete raw.verdict;
    if (variant.descriptionDerived) raw.description = '';
    delete raw.origin; delete raw.agentPath; delete raw.descriptionDerived;
    const issues = validateMetaV2(raw).errors;
    const merged = issues.length ? null : normalizeMeta(raw);
    if (!merged) {
      warnings.push(`workspace variant "${variant.key}" could not adopt the new ports `
        + `(${issues.join('; ') || 'invalid agent metadata'}); re-point it by hand`);
      continue;
    }
    try {
      await writeFileAtomic(join(dir, `${variant.key}.meta.json`), JSON.stringify(merged, null, 2) + '\n');
    } catch (e) {
      warnings.push(`workspace variant "${variant.key}" could not adopt the new ports `
        + `(write failed: ${e?.code || 'unknown error'}); re-point it by hand`);
      continue;
    }
    updated.push(variant.key);
  }
  return { updated: updated.sort(), warnings };
}

function stalePortRefs(workflows, key, meta) {
  const outs = new Set((meta.outputs || []).map((p) => p.id));
  const ins = new Set([...(meta.inputs || []).map((p) => p.id), AWAIT_PORT.id]);
  const hits = [];
  for (const wf of workflows) {
    const mine = new Set((wf.nodes || [])
      .filter((n) => n && n.kind === 'agent' && n.key === key).map((n) => n.id));
    if (!mine.size) continue;
    const label = wf.name || wf.id;
    for (const w of wf.wires || []) {
      if (mine.has(w?.from?.node) && !outs.has(w.from.port)) hits.push(`${label} (${w.from.node}.${w.from.port})`);
      if (mine.has(w?.to?.node) && !ins.has(w.to.port)) hits.push(`${label} (${w.to.node}.${w.to.port})`);
    }
  }
  return hits;
}

export async function updateAgent(key, { meta: rawMeta, markdown } = {}) {
  if (!AGENT_KEY_RE.test(String(key || ''))) throw err(`agent not found: ${key}`, 'NOT_FOUND');
  const existing = loadAgentRegistry()[key];
  if (existing && existing.origin === 'builtin') {
    throw err(`"${key}" is a built-in agent; duplicate it instead of editing`, 'BUILTIN');
  }
  const origin = String(existing?.origin || '');
  if (origin.startsWith('plugin:')) {
    throw Object.assign(
      new Error(`agent "${key}" is managed by plugin "${origin.slice('plugin:'.length)}"; disable or uninstall the plugin instead`),
      { code: 'PLUGIN' },
    );
  }
  if (!existing) throw err(`agent not found: ${key}`, 'NOT_FOUND');
  const base = { ...existing };
  if (base.descriptionDerived) base.description = '';
  if (Number(rawMeta?.metaVersion) === 2) for (const k of V2_CLEARABLE) delete base[k];
  const raw = { ...base, ...(rawMeta && typeof rawMeta === 'object' ? rawMeta : {}) };
  raw.key = key;
  raw.agentFile = `${key}.md`;
  if (!Number.isFinite(Number(raw.order))) raw.order = existing.order;
  const updIssues = validateMetaV2(raw).errors;
  if (updIssues.length) throw err(updIssues.join('; '), 'BAD_REQUEST');
  const updFormIssues = askFormIssues(raw);
  if (updFormIssues.length) throw askFormError(updFormIssues);
  const updIconProblems = iconIssues(raw, existing);
  if (updIconProblems.length) throw err(updIconProblems.join(' '), 'BAD_REQUEST');
  const meta = normalizeMeta(raw);
  if (!meta) throw err('invalid agent metadata', 'BAD_REQUEST');
  const dir = requireUserDir();
  if (typeof markdown === 'string') {
    if (!markdown.trim()) throw err('markdown body cannot be empty', 'BAD_REQUEST');
    await writeFileAtomic(join(dir, `${key}.md`), markdown);
  }
  await writeFileAtomic(join(dir, `${key}.meta.json`), JSON.stringify(meta, null, 2) + '\n');
  const body = typeof markdown === 'string'
    ? markdown
    : await readFile(join(dir, `${key}.md`), 'utf8').catch(() => '');
  const stale = stalePortRefs(await listWorkflows({ includeArchived: true }), key, meta);
  const warnings = stale.length ? [`saved pipelines reference a removed port: ${stale.join(', ')}`] : [];
  const variants = await propagateToVariants(key, meta, dir);
  warnings.push(...variants.warnings);
  return { meta: { ...meta, origin: 'user' }, markdown: body, warnings, updatedVariants: variants.updated };
}

export async function deleteAgent(key) {
  if (!AGENT_KEY_RE.test(String(key || ''))) throw err(`agent not found: ${key}`, 'NOT_FOUND');
  const existing = loadAgentRegistry()[key];
  if (existing && existing.origin === 'builtin') {
    throw err(`"${key}" is a built-in agent and cannot be deleted; duplicate it under a new name instead`, 'BUILTIN');
  }
  const origin = String(existing?.origin || '');
  if (origin.startsWith('plugin:')) {
    throw Object.assign(
      new Error(`agent "${key}" is managed by plugin "${origin.slice('plugin:'.length)}"; disable or uninstall the plugin instead`),
      { code: 'PLUGIN' },
    );
  }
  if (!existing) throw err(`agent not found: ${key}`, 'NOT_FOUND');
  const refs = (await listWorkflows({ includeArchived: true }))
    .filter((wf) => (wf.steps || []).some((col) => (col || []).some((n) => n && n.key === key))
      || (wf.nodes || []).some((n) => n && n.kind === 'agent' && n.key === key))
    .map((wf) => wf.name || wf.id);
  if (refs.length) {
    throw err(`agent "${key}" is used by saved workflow(s): ${refs.join(', ')}; `
      + 'delete or edit those first (archived rows count)', 'REFERENCED');
  }
  const variants = Object.values(loadAgentRegistry())
    .filter((m) => m && m.workspaceVariantOf === key)
    .map((m) => m.key);
  if (variants.length) {
    throw err(`agent "${key}" is the workspace variant target of: ${variants.join(', ')}; `
      + 'delete or re-point those first', 'REFERENCED');
  }
  const dir = requireUserDir();
  await rm(join(dir, `${key}.meta.json`), { force: true });
  await rm(join(dir, `${key}.md`), { force: true });
  return { ok: true };
}
