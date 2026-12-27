import { parseMemoryFile, rolesOf, canonicalRoles, renderMemoryFile, hashText, TEAM_MARKER_KEY } from './memory-store.mjs';
import { scanSecrets } from './secret-scan.mjs';

const byName = (map, name) => (map && Object.hasOwn(map, name) ? map[name] : null);

export const TEAM_FORMAT = 2;
export const TEAM_FORMAT_KEY = 'teamFormat';
const contentFields = (meta, body) => [String(meta?.name || ''), String(meta?.description || ''), (meta?.paths || []).join(', '), String(body ?? '').trimEnd()];
function legacyContentHash(meta, body) { return hashText(JSON.stringify(contentFields(meta, body))); }
// Why: A note without roles hashes as before roles counted, so every marker, record and intent of one keeps its value.
export function contentHash(meta, body) {
  const roles = canonicalRoles(meta);
  return roles.length ? hashText(JSON.stringify([...contentFields(meta, body), roles.join(', ')])) : legacyContentHash(meta, body);
}
export function contentIds(meta, body) {
  return { hash: contentHash(meta, body), legacy: canonicalRoles(meta).length ? legacyContentHash(meta, body) : null };
}
export const idMatches = (stored, ids) => !!stored && (stored === ids.hash || (ids.legacy !== null && stored === ids.legacy));
export function isRolesAware(x) {
  const f = x?.format ?? (typeof x?.text === 'string' ? parseMemoryFile(x.text).meta.extra[TEAM_FORMAT_KEY] : x?.extra?.[TEAM_FORMAT_KEY]);
  return Number(f) >= TEAM_FORMAT;
}
// Why: A legacy copy (an older Worca's push) says nothing about roles: equal but for them is the same note.
export const sameAsTeam = (team, ids) => !!team && (team.hash === ids.hash || (ids.legacy !== null && team.hash === ids.legacy && !isRolesAware(team)));
// Why: The frontmatter reader unquotes matching quotes and reads a lone `>`/`|` as a block: quote such a value once more.
const SCALAR_SAFE = (v) => (/^[>|][+-]?$/.test(v) || (v.length >= 2 && /^["']/.test(v) && v.at(-1) === v[0]) ? (v[0] === '"' ? `'${v}'` : `"${v}"`) : v);
export function teamNoteText(meta, body, { author = null } = {}) {
  const roles = canonicalRoles(meta);
  const extra = { [TEAM_FORMAT_KEY]: String(TEAM_FORMAT), ...(roles.length ? { roles: SCALAR_SAFE(roles.join(', ')) } : {}), ...(author ? { author } : {}) };
  return renderMemoryFile({ name: meta.name, description: meta.description, paths: meta.paths, source: '', updated: meta.updated, extra }, body);
}
// Why: A legacy team copy never removes local roles; a roles-aware one wins only when the local roles went through the team.
// Why: A local `teamFormat` means an older Worca followed a roles-aware copy; its marker ignored roles, so take the team's.
export function followedExtra(teamMeta, localMeta, { exact, marker }) {
  const extra = { ...teamMeta.extra, [TEAM_MARKER_KEY]: marker };
  delete extra[TEAM_FORMAT_KEY];
  const roles = isRolesAware(teamMeta) && (exact || isRolesAware(localMeta)) ? teamMeta.extra.roles : localMeta?.extra?.roles;
  if (roles) extra.roles = roles; else delete extra.roles;
  return extra;
}
export function withTeamMarker(text, marker, name, { ownPush = false } = {}) {
  const s = String(text ?? '');
  const { meta, body } = parseMemoryFile(s);
  const own = meta.extra[TEAM_MARKER_KEY] ?? null;
  const keep = marker && own && own !== marker && !ownPush && idMatches(own, contentIds({ ...meta, name }, body)) ? own : (marker ?? null);
  if (own === keep) return s;
  const extra = { ...meta.extra };
  if (keep) extra[TEAM_MARKER_KEY] = keep; else delete extra[TEAM_MARKER_KEY];
  return renderMemoryFile({ ...meta, name, extra }, body);
}
export function noteFindings(meta, body, text = '') {
  const b = String(body ?? '');
  const head = typeof text === 'string' && text.endsWith(b) ? text.slice(0, text.length - b.length) : '';
  const shift = (head.match(/\n/g) || []).length;
  const field = (name, value) => scanSecrets(String(value ?? '')).map((f) => ({ ...f, field: name, line: null }));
  const fields = [
    ...field('name', meta?.name), ...field('description', meta?.description), ...field('paths', (meta?.paths || []).join(', ')),
    ...field('updated', meta?.updated),
    // Why: As stored: the canonical form lower-cases, which hides an upper-case token from the scan of the rendered line.
    ...field('roles', meta?.extra?.roles),
  ];
  let rendered = [];
  try {
    const lines = teamNoteText(meta, '').split('\n');
    const end = lines.indexOf('---', 1);
    rendered = scanSecrets(lines.slice(1, end).join('\n')).map((f) => ({ ...f, field: /^(\w+):/.exec(lines[f.line] || '')?.[1] || 'name', line: null }));
  } catch {}
  const slot = (f) => `${f.field}\0${f.kind === 'secret' ? 'secret' : f.rule}`;
  const seen = new Set(fields.map(slot));
  return [
    ...fields, ...rendered.filter((f) => !seen.has(slot(f))),
    ...scanSecrets(b).map((f) => ({ ...f, field: 'body', line: f.line ? f.line + shift : null })),
  ];
}
export function noteEntry(name, text, bytes = Buffer.byteLength(text, 'utf8')) {
  const { meta, body } = parseMemoryFile(text);
  return { text, hash: contentHash({ ...meta, name }, body), description: meta.description, paths: meta.paths, roles: canonicalRoles(meta),
    format: isRolesAware(meta) ? TEAM_FORMAT : 1, updated: meta.updated || null, author: meta.extra.author || null, bytes };
}
export const gatedIds = (ids, legacyIds, name) => (ids.legacy === null || !legacyIds || (Object.hasOwn(legacyIds.notes, name) && legacyIds.notes[name] === ids.hash) ? ids : { ...ids, legacy: null });
const rankTeam = (notes) => Object.keys(notes).sort((a, b) =>
  String(notes[b].updated || '').localeCompare(String(notes[a].updated || '')) || (a < b ? -1 : a > b ? 1 : 0));
export function teamMountRel(d) { return d.rel === 'project' ? 'team' : `team/${d.scope.projectKey}`; }
const noteRoles = (n) => (Array.isArray(n?.roles) ? n.roles : typeof n?.text === 'string' ? rolesOf(parseMemoryFile(n.text).meta) : []);
const isScopedNote = (n) => Array.isArray(n?.paths) && n.paths.length > 0 && !noteRoles(n).length
  && n.paths.every((g) => { const first = String(g).replace(/^\.?\/+/, '').split('/')[0]; return !!first && !/[*?[\]{}!]/.test(first); });
export const TEAM_SCOPED_PER_ALWAYS_ON = 4;
function capTeamLoads(picks, isScoped, maxFiles) {
  if (!(maxFiles > 0)) return picks;
  let alwaysOn = 0, scoped = 0;
  return picks.filter((p) => (isScoped(p) ? scoped++ < maxFiles * TEAM_SCOPED_PER_ALWAYS_ON : alwaysOn++ < maxFiles));
}
export function teamMountNames(notes, localNames, { maxFiles = 0, maxBytes = 0 } = {}) {
  const shadowed = new Set([...(localNames || [])].map((n) => String(n).toLowerCase()));
  const picks = rankTeam(notes || {}).filter((n) => !shadowed.has(n.toLowerCase()) && !(maxBytes > 0 && notes[n].bytes > maxBytes));
  return capTeamLoads(picks, (n) => isScopedNote(notes[n]), maxFiles);
}
export function teamOnlyLoad({ rows = [], snapshot = null, queued = [], maxFiles = 0, maxBytes = 0 }) {
  const team = snapshot && !snapshot.missing ? snapshot.notes || {} : {};
  const local = rows.filter((r) => r.local && (r.state === 'shared' || r.state === 'pending'));
  const shadowed = new Set([...local.map((r) => r.name), ...queued].map((n) => String(n).toLowerCase()));
  const picks = capTeamLoads([
    ...local.map((r) => ({ name: r.name, updated: r.updated, local: true, scoped: !!r.scoped })),
    ...Object.keys(team).filter((n) => !shadowed.has(n.toLowerCase()) && !(maxBytes > 0 && team[n].bytes > maxBytes))
      .map((n) => ({ name: n, updated: team[n].updated, local: false, scoped: isScopedNote(team[n]) })),
  ].sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || '')) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)), (p) => p.scoped, maxFiles);
  return { local: new Set(picks.filter((p) => p.local).map((p) => p.name)), team: new Set(picks.filter((p) => !p.local).map((p) => p.name)) };
}
export function loadFilteredDirs(dirs, plans) {
  return (dirs || []).map((d) => {
    const names = d.scope?.kind === 'project' ? plans?.get(d.scope.projectKey)?.localNames : null;
    return names ? { ...d, only: names } : d;
  });
}
export function holdApplies(snapshot, name) {
  if (!snapshot) return true;
  if (snapshot.missing) return false;
  const lower = String(name).toLowerCase();
  return Object.keys(snapshot.notes || {}).some((n) => n.toLowerCase() === lower);
}
export function teamNoteFor(snapshot, name) {
  const notes = snapshot && !snapshot.missing ? snapshot.notes || {} : {};
  const tName = Object.hasOwn(notes, name) ? name : Object.keys(notes).find((n) => n.toLowerCase() === name.toLowerCase());
  return tName ? { ...notes[tName], name: tName } : null;
}
export function teamNoteStates({ local = [], statuses = {}, queued = new Set(), snapshot = null, maxFiles = 0, maxBytes = 0, load = 'both', legacyIds = null }) {
  const idsOf = (l) => gatedIds({ hash: l.hash, legacy: l.legacy ?? null }, legacyIds, l.name);
  const team = snapshot && !snapshot.missing ? snapshot.notes || {} : {};
  const localBy = new Map(local.map((l) => [l.name, l]));
  const queuedNames = queued instanceof Map ? [...queued.keys()] : [...queued];
  const mounted = new Set(teamMountNames(team, [...local.map((l) => l.name), ...queuedNames], { maxFiles, maxBytes }));
  const teamLower = new Set(Object.keys(team).map((n) => n.toLowerCase()));
  const names = [...new Set([...localBy.keys(), ...Object.keys(team), ...Object.keys(statuses), ...queuedNames])].sort();
  const rows = [];
  for (const name of names) {
    const l = localBy.get(name) || null;
    const t = byName(team, name);
    const s = byName(statuses, name);
    const row = { name, local: !!l, team: !!t, mounted: mounted.has(name), scoped: isScopedNote(l || t), updated: l?.updated || t?.updated || null, author: t?.author || null };
    if (queued.has(name)) rows.push({ ...row, state: l && s?.state !== 'deleting' && !(queued instanceof Map && queued.get(name) === 'delete') ? 'pending' : 'deleting', error: s?.error || null });
    else if (l && s?.state === 'blocked' && idMatches(s.hash, idsOf(l))) rows.push({ ...row, state: 'blocked', reason: s.reason || '', findings: s.findings || [] });
    else if (l && s?.state === 'held' && holdApplies(snapshot, name)) rows.push({ ...row, state: 'held' });
    else if (l && idMatches(l.marker, idsOf(l))) rows.push({ ...row, state: 'shared', behind: t ? t.hash !== l.marker : !!snapshot && !snapshot.missing });
    else if (l) rows.push({ ...row, state: 'local', shadows: teamLower.has(name.toLowerCase()) });
    else if (t) rows.push({ ...row, state: 'team' });
  }
  if (load === 'team') {
    const sets = teamOnlyLoad({ rows, snapshot, queued: queuedNames, maxFiles, maxBytes });
    for (const r of rows) r.mounted = r.local ? sets.local.has(r.name) : sets.team.has(r.name);
  }
  return rows;
}
