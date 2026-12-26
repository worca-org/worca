import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { copilotWireModel } from './model-env.mjs';
import { ENGINE_NAMES } from '../shared/engine-switch.mjs';

export const ADDON_FAMILIES = Object.freeze([
  'fable-5-2', 'fable-5-1', 'fable-5', 'opus-5-5', 'opus-5', 'opus-4-8', 'sonnet-5-5', 'sonnet-5', 'haiku-5-5',
  'opus-4-6', 'sonnet-4-6', 'haiku-4-5', 'gpt-6', 'gpt-5-codex', 'gemini-3', 'kimi-k3',
]);

const LEGACY_FAMILIES = Object.freeze([
  'fable-5-2', 'fable-5-1', 'fable-5', 'opus-5-5', 'opus-5', 'opus-4-8', 'sonnet-5-5', 'sonnet-5', 'haiku-5-5',
]);

export const ADDON_ENGINES = ENGINE_NAMES;

export const MODEL_ID_FAMILIES = Object.freeze({
  'gpt-6-astra': 'gpt-6', 'gpt-6.1-sol': 'gpt-6', 'gpt-6.1-terra': 'gpt-6', 'gpt-6-sol': 'gpt-6', 'gpt-6-luna': 'gpt-6',
  'gpt-5.3-codex': 'gpt-5-codex',
  'gemini-3-pro-preview': 'gemini-3', 'gemini-3.1-pro-preview': 'gemini-3', 'gemini-3-flash-preview': 'gemini-3',
  'gemini-3.5-flash': 'gemini-3', 'gemini-3.6-flash': 'gemini-3', 'gemini-3.7-flash': 'gemini-3', 'gemini-3.8-flash': 'gemini-3',
  'kimi-k3': 'kimi-k3',
});

export const ADDONS_DIR = fileURLToPath(new URL('../../agents/addons/', import.meta.url));

const MODES = ['interactive', 'unattended'];
const MAX_FILE_BYTES = 2048;
const MAX_TEXT_CHARS = 12800;
const FAMILY_RE = /^claude-(fable|opus|sonnet|haiku)-(\d+)(?:[-.](\d{1,2}))?(?:-\d{8})?$/;
const ADDON_FAMILY_RE = /^claude-(fable|opus|sonnet|haiku)-(\d+)(?:[-.](\d{1,2}))?(?:-fast)?(?:-\d{8})?$/;

const AGENT_KEY_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

const normEngine = (engine) => engine || 'claude';

export function engineTakesAddon({ engine } = {}) {
  return !engine || ADDON_ENGINES.includes(engine);
}

function legacyEngineOk({ engine, model } = {}) {
  if (!engine || engine === 'claude') return true;
  if (engine !== 'copilot') return false;
  return typeof model === 'string' && copilotWireModel(model).toLowerCase().startsWith('claude-');
}

export function resolveModelFamily(model, { engine } = {}) {
  if (typeof model !== 'string') return null;
  if (!legacyEngineOk({ engine, model })) return null;
  let id = engine === 'copilot' ? copilotWireModel(model) : model;
  id = id.trim().toLowerCase().replace(/\[1m\]$/, '');
  const m = FAMILY_RE.exec(id);
  if (!m) return null;
  const family = m[3] != null ? `${m[1]}-${m[2]}-${m[3]}` : `${m[1]}-${m[2]}`;
  return LEGACY_FAMILIES.includes(family) ? family : null;
}

function newestInLine(name, major, minor) {
  let best = null;
  for (const f of ADDON_FAMILIES) {
    const m = /^([a-z]+)-(\d+)(?:-(\d+))?$/.exec(f);
    if (!m || m[1] !== name || m[2] !== major) continue;
    const n = Number(m[3] ?? 0);
    if (n >= minor) return null;
    if (!best || n > best.n) best = { f, n };
  }
  return best ? best.f : null;
}

function addonFamilyOf(model) {
  if (typeof model !== 'string') return { family: null, inherited: false };
  let id = model.trim().toLowerCase().replace(/\[1m\]$/, '');
  id = id.slice(id.lastIndexOf('/') + 1);
  const m = ADDON_FAMILY_RE.exec(id);
  if (m) {
    const family = m[3] != null ? `${m[1]}-${m[2]}-${m[3]}` : `${m[1]}-${m[2]}`;
    if (ADDON_FAMILIES.includes(family)) return { family, inherited: false };
    const newest = newestInLine(m[1], m[2], Number(m[3] ?? 0));
    return { family: newest, inherited: newest !== null };
  }
  return { family: Object.hasOwn(MODEL_ID_FAMILIES, id) ? MODEL_ID_FAMILIES[id] : null, inherited: false };
}

export function resolveAddonFamily(model, _opts = {}) {
  return addonFamilyOf(model).family;
}

export function addonMode({ runnerType, questionsEnabled } = {}) {
  return runnerType === 'clarifier' || questionsEnabled === true ? 'interactive' : 'unattended';
}

function harnessDirOk(dir, warnings) {
  let st;
  try { st = lstatSync(join(dir, 'harness')); } catch (err) {
    if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') warnings.push('model add-on folder "harness" skipped: unreadable');
    return false;
  }
  if (!st.isDirectory()) { warnings.push('model add-on folder "harness" skipped: not a directory'); return false; }
  return true;
}

function readAddonFile(dir, name, warnings) {
  const path = join(dir, name);
  let st;
  try { st = lstatSync(path); } catch (err) {
    if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') warnings.push(`model add-on "${name}" skipped: unreadable`);
    return '';
  }
  if (!st.isFile()) { warnings.push(`model add-on "${name}" skipped: not a regular file`); return ''; }
  if (st.size > MAX_FILE_BYTES) { warnings.push(`model add-on "${name}" skipped: over ${MAX_FILE_BYTES} bytes`); return ''; }
  try { return readFileSync(path, 'utf8').trim(); } catch {
    warnings.push(`model add-on "${name}" skipped: unreadable`);
    return '';
  }
}

export function resolveAddon({ model, engine, agentKey, mode, dir = ADDONS_DIR } = {}) {
  const warnings = [];
  if (!engineTakesAddon({ engine })) return { addon: null, warnings };
  const eng = normEngine(engine);
  const m = mode === 'interactive' ? 'interactive' : 'unattended';
  const key = typeof agentKey === 'string' && AGENT_KEY_RE.test(agentKey) && agentKey !== 'unattended' ? agentKey : null;
  const files = [];
  const parts = [];
  const readLayer = (prefix, base) => {
    const names = [`${base}.md`];
    if (m === 'unattended') names.push(`${base}.unattended.md`);
    if (key) names.push(`${base}.${key}.md`);
    let found = false;
    for (const name of names.map((n) => `${prefix}${n}`)) {
      let text = '';
      try { text = readAddonFile(dir, name, warnings); } catch { warnings.push(`model add-on "${name}" skipped: unreadable`); }
      if (text) { files.push(name); parts.push(text); found = true; }
    }
    return found;
  };
  let harness = null;
  try { if (harnessDirOk(dir, warnings) && readLayer('harness/', eng)) harness = eng; } catch { warnings.push('model add-on folder "harness" skipped: unreadable'); }
  const { family: resolved, inherited } = addonFamilyOf(model);
  const family = resolved && readLayer('', resolved) ? resolved : null;
  if (!parts.length) return { addon: null, warnings };
  const text = parts.join('\n\n');
  return { addon: { v: 2, engine: eng, harness, family, mode: m, files, text, sha256: sha256(text),
    ...(family && inherited ? { inherited: true } : {}) }, warnings };
}

export function appendAddon(systemPrompt, addon) {
  const text = addon && typeof addon.text === 'string' ? addon.text : '';
  if (!text) return systemPrompt;
  return systemPrompt ? `${systemPrompt}\n\n${text}` : text;
}

export function isPinnedAddon(x) {
  if (!x || typeof x !== 'object') return false;
  if (x.v !== 1 && x.v !== 2) return false;
  if (typeof x.text !== 'string' || !x.text || x.text.length > MAX_TEXT_CHARS) return false;
  if (typeof x.sha256 !== 'string' || x.sha256 !== sha256(x.text)) return false;
  if (!MODES.includes(x.mode)) return false;
  if (!Array.isArray(x.files) || !x.files.every((f) => typeof f === 'string')) return false;
  if (x.v === 1) return ADDON_FAMILIES.includes(x.family);
  if (!ADDON_ENGINES.includes(x.engine)) return false;
  if (x.harness !== null && x.harness !== x.engine) return false;
  if (x.family !== null && !ADDON_FAMILIES.includes(x.family)) return false;
  return x.harness !== null || x.family !== null;
}

export function pinFitsSpawn(pin, { engine, model } = {}) {
  if (!isPinnedAddon(pin)) return false;
  if (pin.family !== null && addonFamilyOf(model).family !== pin.family) return false;
  return pin.v === 1 ? legacyEngineOk({ engine, model }) : pin.engine === normEngine(engine);
}
