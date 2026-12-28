import { flagEnabled } from './flags.mjs';
import { readTicketUpdates, DEFAULT_PROFILE } from './plugin-config.mjs';

export const TU_CATEGORIES = Object.freeze(['todo', 'in_progress', 'done', 'cancelled']);
export const TU_MOMENTS = Object.freeze(['finished']);
export const TU_LIMITS = Object.freeze({ projects: 200, rules: 200, text: 200 });

export const isProjectKey = (v) => typeof v === 'string' && !/[\\?#%\u0000-\u001f\u007f]/.test(v)
  && v.split('/').length <= 2 && v.split('/').every((part) => part.length > 0 && part.length <= 100 && !/^\.+$/.test(part));

export class TicketUpdatesError extends Error {
  constructor(message) { super(message); this.name = 'TicketUpdatesError'; this.code = 'BAD_REQUEST'; }
}

const isBag = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
function recordOf(plugin, sourceId, profile) {
  try {
    const rec = readTicketUpdates(plugin, profile || DEFAULT_PROFILE, sourceId);
    return rec && Array.isArray(rec.rules) ? rec : null;
  } catch { return null; }
}

export function toMove(target) {
  const t = isBag(target) ? target : { kind: 'none' };
  if (t.kind === 'category') return { category: 'done' };
  if (t.kind === 'status') return { status: String(t.value), ...(t.label ? { name: String(t.label) } : {}) };
  if (t.kind === 'typed') return { status: String(t.value) };
  return { none: true };
}

export function moveFor({ plugin, sourceId, profile, project, status } = {}) {
  if (!flagEnabled('ticketUpdates')) return undefined;
  const rec = recordOf(plugin, sourceId, profile);
  if (!rec) return undefined;
  if (status !== 'completed') return { none: true };
  const finished = rec.rules.filter((r) => isBag(r) && r.moment === 'finished');
  const rule = (project && finished.find((r) => r.project === project)) || finished.find((r) => r.project === '');
  return toMove(rule && rule.target);
}

function text(v, what) {
  const s = typeof v === 'string' ? v.trim() : (typeof v === 'number' ? String(v) : '');
  if (s.length > TU_LIMITS.text) throw new TicketUpdatesError(`${what} is longer than ${TU_LIMITS.text} characters.`);
  return s;
}

function targetOf(t, allProjects) {
  if (!isBag(t)) throw new TicketUpdatesError('Each rule needs a move.');
  if (t.kind === 'none') return { kind: 'none' };
  if (t.kind === 'category') {
    if (t.value !== 'done') throw new TicketUpdatesError('A category move can only be Any Done status.');
    return { kind: 'category', value: 'done' };
  }
  if (t.kind === 'typed') {
    if (!allProjects) throw new TicketUpdatesError('Only All projects can keep the old setting.');
    const value = text(t.value, 'A status');
    if (!value) throw new TicketUpdatesError('A status needs a name.');
    return { kind: 'typed', value };
  }
  if (t.kind === 'status') {
    if (allProjects) throw new TicketUpdatesError("All projects can only be Don't move or Any Done status.");
    const value = text(t.value, 'A status id');
    const label = text(t.label, 'A status name');
    if (!value || !label) throw new TicketUpdatesError('A status needs its id and name.');
    if (!TU_CATEGORIES.includes(t.category)) throw new TicketUpdatesError('A status needs its category.');
    return { kind: 'status', value, label, category: t.category };
  }
  throw new TicketUpdatesError('Each rule needs a move.');
}

export function validateTicketUpdates(body) {
  const b = isBag(body) ? body : {};
  if (!Array.isArray(b.projects)) throw new TicketUpdatesError('projects must be a list.');
  if (!Array.isArray(b.rules)) throw new TicketUpdatesError('rules must be a list.');
  if (b.projects.length > TU_LIMITS.projects) throw new TicketUpdatesError(`Pick at most ${TU_LIMITS.projects} projects.`);
  if (b.rules.length > TU_LIMITS.rules + 1) throw new TicketUpdatesError(`Keep at most ${TU_LIMITS.rules} project rules.`);
  const projects = [];
  const seen = new Set();
  for (const p of b.projects) {
    const value = text(isBag(p) ? p.value : '', 'A project key');
    const label = text(isBag(p) ? p.label : '', 'A project name');
    if (!value) throw new TicketUpdatesError('Each project needs its key.');
    if (!isProjectKey(value)) throw new TicketUpdatesError(`${value} is not a project key.`);
    if (seen.has(value)) continue;
    seen.add(value);
    projects.push({ value, label: label || value });
  }
  const all = [];
  const own = [];
  const keys = new Set();
  for (const r of b.rules) {
    if (!isBag(r)) throw new TicketUpdatesError('Each rule needs a project and a move.');
    if (!TU_MOMENTS.includes(r.moment)) throw new TicketUpdatesError('A rule can only apply when a run finishes.');
    if (r.project !== undefined && typeof r.project !== 'string' && typeof r.project !== 'number') throw new TicketUpdatesError('A rule\'s project must be a project key.');
    const project = text(r.project, 'A project key');
    if (project && !isProjectKey(project)) throw new TicketUpdatesError(`${project} is not a project key.`);
    const key = `${project}\u0000${r.moment}`;
    if (keys.has(key)) throw new TicketUpdatesError(`${project || 'All projects'} has more than one rule.`);
    keys.add(key);
    if (!project) { all.push({ project: '', moment: r.moment, target: targetOf(r.target, true) }); continue; }
    const label = text(r.label, 'A project name');
    own.push({ project, label: label || project, moment: r.moment, target: targetOf(r.target, false) });
  }
  if (all.length !== 1) throw new TicketUpdatesError('All projects needs exactly one rule.');
  if (own.length > TU_LIMITS.rules) throw new TicketUpdatesError(`Keep at most ${TU_LIMITS.rules} project rules.`);
  return { projects, rules: [...all, ...own] };
}

export function projectFilter(plugin, sourceId, profile) {
  if (!flagEnabled('ticketUpdates')) return null;
  const rec = recordOf(plugin, sourceId, profile);
  const values = rec && Array.isArray(rec.projects) ? rec.projects.map((p) => (isBag(p) ? String(p.value ?? '') : '')).filter(Boolean) : [];
  return values.length ? new Set(values) : null;
}

export function filterProjects(options, filter, keep = []) {
  if (!filter || !Array.isArray(options)) return options;
  const kept = new Set((keep || []).filter(Boolean).map(String));
  return options.filter((o) => isBag(o) && (filter.has(String(o.value)) || kept.has(String(o.value))));
}

export function describeMove(move, { project = '' } = {}) {
  if (!isBag(move)) return null;
  if (move.none === true) return { kind: 'none', label: String(project || '') };
  if (move.category === 'done') return { kind: 'category', label: 'a Done status' };
  if (typeof move.status === 'string' && move.status) {
    return { kind: 'status', label: move.name ? String(move.name) : `${move.status} (as typed)` };
  }
  return null;
}
