// src/core/import-scope.mjs — the projects a connection brings tickets in from (Requirements import coverage).
// A task source that declares importScope: "projects" in its manifest imports only from the projects its admin chose in the
// connection's settings; none chosen means nothing is covered, never "all". Worca's own record (plugin-config.mjs
// readImportScope), independent of every flag and of the Ticket updates record. The host enforces it (import.mjs, attachment-fetch.mjs).
import { readImportScope, DEFAULT_PROFILE } from './plugin-config.mjs';
import { isProjectKey } from './ticket-updates.mjs';

export const SCOPE_LIMIT = 200;
const TEXT_MAX = 200;

/** A save the covered list refuses; the route answers 400 with its message (TicketUpdatesError's shape). */
export class ImportScopeError extends Error {
  constructor(message) { super(message); this.name = 'ImportScopeError'; this.code = 'BAD_REQUEST'; }
}

const isBag = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v, what) => {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new ImportScopeError(`${what} must be text.`);
  const t = v.trim();
  if (t.length > TEXT_MAX) throw new ImportScopeError(`${what} can be at most ${TEXT_MAX} characters.`);
  return t;
};

/** The body of a PUT → `{ projects: [{ value, label }] }`, de-duplicated case-insensitively (the first kept), or throws. */
export function validateImportScope(body) {
  if (!isBag(body) || !Array.isArray(body.projects)) throw new ImportScopeError('projects must be a list.');
  if (body.projects.length > SCOPE_LIMIT) throw new ImportScopeError(`Choose at most ${SCOPE_LIMIT} repositories.`);
  const projects = [];
  const seen = new Set();
  for (const p of body.projects) {
    const value = text(isBag(p) ? p.value : '', 'A project key');
    const label = text(isBag(p) ? p.label : '', 'A project name');
    if (!value) throw new ImportScopeError('Each project needs its key.');
    if (!isProjectKey(value)) throw new ImportScopeError(`${value} is not a project key.`);
    const id = value.toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    projects.push({ value, label: label || value });
  }
  return { projects };
}

/** The saved covered projects of a connection, as their keys; [] when nothing is saved or the file cannot be read.
 *  Reads no flag: the covered list is the admin's choice in the connection's settings. */
export function chosenProjects(plugin, sourceId, profile) {
  try {
    const rec = readImportScope(plugin, profile || DEFAULT_PROFILE, sourceId);
    return rec && Array.isArray(rec.projects) ? rec.projects.map((p) => (isBag(p) ? String(p.value ?? '') : '')).filter(Boolean) : [];
  } catch { return []; }
}
