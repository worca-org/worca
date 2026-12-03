// src/core/requirements/ticket-fields.mjs
// The tracker's own fields for an export, read by the connector (exportFields): reading never blocks an export, so it never
// throws; "Jira needs these" is the required fields Worca does not fill itself; an extra value the client sends is checked
// against what was just read, and a mismatch means the client's field set is stale. No field id or allowed value lives here
// except the ones Worca always supplies.
import { callSource as shimCallSource } from '../plugin-shim.mjs';

/** The shim, or a test's stand-in (d.callSource). */
const callOf = (d) => (d && typeof d.callSource === 'function' ? d.callSource : shimCallSource);

/** Field ids Worca always sends itself (priority only when one is chosen). Must match the UI model's list. */
export const SUPPLIED = new Set(['project', 'issuetype', 'summary', 'description', 'labels']);

const FAILED = () => ({ targets: [], required: [], fields: [], names: {}, readFailed: true, gone: false });

/** What the shim waits for the connector's field read (its own default is 30 s; GitHub reads four lists). */
const EXPORT_FIELDS_TIMEOUT_MS = 60_000;

const isField = (f) => !!f && typeof f === 'object' && typeof f.id === 'string' && f.id !== '';

const plainNames = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

/**
 * @param {object} d test stand-ins: callSource
 * @param {{ plugin: string, sourceId: string, profile?: string|null }} conn
 * @param {{ key: string } | { project: string, issueType: string }} target an existing issue, or a new one's project and type
 * @returns {Promise<{ targets: object[], required: object[], fields: object[], settable: object[], names: object, projectUrl?: string, key?: string, readFailed: boolean, gone: boolean }>}
 *   `fields` is every other field the screen has (a kind and its allowed values); `gone` is the tracker saying the issue is not there
 *   (a read that failed any other way is `readFailed` alone, and says nothing about the issue)
 */
export async function readExportFields(d, conn, target) {
  try {
    const args = target && target.key ? { key: target.key } : { project: target && target.project, issueType: target && target.issueType };
    const r = await callOf(d)({ plugin: conn.plugin, sourceId: conn.sourceId, profile: conn.profile || undefined, op: 'exportFields', args,
      timeoutMs: d && d.fieldsTimeoutMs != null ? d.fieldsTimeoutMs : EXPORT_FIELDS_TIMEOUT_MS });
    if (!r) return FAILED();
    if (r.gone === true) return { ...FAILED(), gone: true };
    const out = { targets: Array.isArray(r.targets) ? r.targets : [], required: Array.isArray(r.required) ? r.required : [],
      fields: Array.isArray(r.fields) ? r.fields : [], settable: Array.isArray(r.settable) ? r.settable.filter(isField) : [],
      names: plainNames(r.names), readFailed: false, gone: false };
    if (r.projectUrl) out.projectUrl = r.projectUrl;
    if (r.key) out.key = r.key;
    return out;
  } catch { return FAILED(); }
}

/** The required fields Jira needs from the person: not supplied by Worca, not filled by the mapping, not already filled. */
export function neededFields(required, mapping, filledIds) {
  const mapped = new Set(Object.values(mapping || {}));
  const filled = new Set(filledIds || []);
  return (required || []).filter((f) => !SUPPLIED.has(f.id) && !mapped.has(f.id) && !filled.has(f.id));
}

/** The fields of a read by id over `fields`, `settable`, `targets` and `required`; a later list wins over an earlier one. */
export function fieldIndex(read) {
  const r = read || {};
  const byId = new Map();
  for (const f of [...(r.fields || []), ...(r.settable || []), ...(r.targets || []), ...(r.required || [])]) byId.set(f.id, f);
  return byId;
}

const allowedValue = (a) => (a && typeof a === 'object' ? a.value : a);

/** @returns {{ ok: true } | { ok: false, stale: true, ids: string[] }} the ids whose key or value does not fit the fields just read;
 *  `others` are the screen's remaining fields, which a target or a required field of the same id overrides */
export function validateExtra(extra, required, targets, others = []) {
  const byId = new Map();
  for (const f of [...(others || []), ...(targets || []), ...(required || [])]) byId.set(f.id, f);
  const ids = [];
  for (const [id, value] of Object.entries(extra || {})) {
    const f = byId.get(id);
    if (!f) { ids.push(id); continue; }
    const fits = (v) => [].concat(f.current ?? []).includes(v) || (f.allowed || []).some((a) => allowedValue(a) === v);
    if (f.kind === 'list' && !f.allowedCut && !(Array.isArray(value) ? value.every(fits) : fits(value))) ids.push(id);
    else if (f.kind === 'number' && !(typeof value === 'number' && Number.isFinite(value))) ids.push(id);
  }
  return ids.length ? { ok: false, stale: true, ids } : { ok: true };
}
