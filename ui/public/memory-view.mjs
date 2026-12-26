// Why: Notes come from sandboxed runs and teammates: as HTML, their text could run script in this page.

import { button, h, svg } from './dom.mjs';
import { setRunButton, icon } from './icons.mjs';
import { gitReasonLine } from '../../src/shared/error-text.mjs';
import { stamp as formatWhen } from '../../src/shared/format.mjs';
import { plural } from '../../src/shared/text.mjs';

export const MEMORY_NAME_HELP = 'letters, digits, ".", "_" and "-" only, no extension, no leading or trailing dot';

export function memoryRoute(scopeKey, name = '') {
  const base = scopeKey === 'global' ? 'settings/memory' : `${scopeKey}/memory`;
  return name ? `${base}/${encodeURIComponent(name)}` : base;
}

const BADGES = { fresh: ['No memory yet', ''], ok: ['Healthy', 'green'], due: ['Defragment due', 'amber'], overdue: ['Defragment overdue', 'red'], failing: ['Writes failing', 'red'] };
export function healthBadge(level) {
  const [text, cls] = BADGES[level] || BADGES.fresh;
  return { text, cls };
}

export { formatWhen };

const SLUG_RE = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-(.+?)(?:-(\d{2}))?$/;

export function memorySource(src) {
  const m = /^(run|defrag|sandbox|ask):(.+)$/.exec(String(src || ''));
  if (m) return m[1] === 'ask' ? { kind: 'chat', ref: m[2] } : { kind: 'run', ref: m[2] };
  return String(src || '') === 'user' ? { kind: 'user', ref: '' } : { kind: 'other', ref: '' };
}

export function parseSnapshotId(id) {
  const m = SLUG_RE.exec(String(id || ''));
  if (!m) return { iso: '', source: { kind: 'other', ref: '' } };
  const [, y, mo, d, hh, mi, ss, slug] = m;
  const iso = new Date(Date.UTC(+y, +mo - 1, +d, +hh, +mi, +ss)).toISOString();
  const s = /^(run|defrag|sandbox|ask)-(.+)$/.exec(slug);
  const source = s ? (s[1] === 'ask' ? { kind: 'chat', ref: s[2] } : { kind: 'run', ref: s[2] })
    : slug === 'user' ? { kind: 'user', ref: '' } : { kind: 'other', ref: '' };
  return { iso, source };
}

const SOURCE_WORDS = { user: 'you', chat: 'a chat', other: 'Worca' };

export function sourceNode(source, { doc = globalThis.document, runInfo = () => null } = {}) {
  const wrap = h(doc, 'span', 'mem-src');
  if (source.kind !== 'run') { wrap.textContent = SOURCE_WORDS[source.kind]; return wrap; }
  wrap.dataset.runRef = source.ref;
  const info = runInfo(source.ref);
  if (!info) { wrap.textContent = 'a run'; return wrap; }
  const a = h(doc, 'a', 'mem-src-link', info.title || 'a run');
  a.href = info.href;
  if (!info.title) a.setAttribute('aria-label', 'Open this run');
  wrap.appendChild(a);
  return wrap;
}

export function patchRunRefs(root, runInfo, { doc = globalThis.document } = {}) {
  for (const el of root.querySelectorAll('[data-run-ref]')) {
    if (el.querySelector('a') || !runInfo(el.dataset.runRef)) continue;
    const next = sourceNode({ kind: 'run', ref: el.dataset.runRef }, { doc, runInfo });
    next.className = el.className;
    el.replaceWith(next);
  }
}

export const NO_HOST_HINT = 'Register a project on the Projects page to host the global defragment run.';

export function defragModelPhrase(dm) {
  if (!dm || typeof dm.model !== 'string' || !dm.model) return '';
  if (dm.stale) return ` without the Settings › Memory model (${dm.model} is no longer in the catalog)`;
  return ` with ${dm.label || dm.model}${dm.effort ? ` · ${dm.effort}` : ''}`;
}

const defragIcon = (doc) => svg(doc, 'svg', { width: 13, height: 13, viewBox: '0 0 24 24', fill: 'currentColor', 'aria-hidden': 'true' },
  [[3, 4, 18], [3, 10, 8], [13, 10, 8], [3, 16, 5], [10, 16, 11]].map(([x, y, width]) => svg(doc, 'rect', { x, y, width, height: 4, rx: 1 })));

export function renderHealthCard(report, { doc = globalThis.document, host = null } = {}) {
  const health = report?.health || {};
  const isGlobal = String(report?.scope || 'global') === 'global';
  const card = h(doc, 'div', 'card mem-health');
  card.dataset.minLevel = 'expert';
  if (health.level === 'overdue' || health.level === 'failing') card.dataset.levelKeep = '1';
  const head = h(doc, 'div', 'mem-health-head');
  const { text, cls } = healthBadge(health.level);
  head.appendChild(h(doc, 'span', `badge${cls ? ` ${cls}` : ''}`, text));
  head.appendChild(h(doc, 'span', 'mem-counters',
    `${plural(health.files || 0, 'file')} · ${health.bytes || 0} bytes · ${health.alwaysOnBytes || 0} bytes always loaded · ${plural(health.writesSinceDefrag || 0, 'write')} since the last defragment` +
    (health.lastDefragAt ? ` · last defragmented ${formatWhen(health.lastDefragAt)}` : '') +
    (health.failedWrites ? ` · ${plural(health.failedWrites, 'failed write')}` : '') +
    (report?.defragRunId ? ' · defragmenting now' : '')));
  const runId = report?.defragRunId ? String(report.defragRunId) : '';
  const btn = h(doc, 'button', 'btn btn-sm mem-defrag');
  btn.type = 'button';
  if (runId) {
    btn.append(defragIcon(doc), doc.createTextNode('Open run'));
    btn.dataset.runId = runId;
  } else {
    setRunButton(btn, 'Defragment');
    if (isGlobal && !host) { btn.disabled = true; btn.title = NO_HOST_HINT; }
  }
  const more = h(doc, 'button', 'btn btn-sm btn-icon mem-defrag-more');
  more.type = 'button';
  more.setAttribute('aria-haspopup', 'menu');
  more.setAttribute('aria-expanded', 'false');
  more.setAttribute('aria-label', 'Defragment options');
  more.title = 'Defragment options';
  more.appendChild(icon(doc, 'chevron-down', 14));
  if (isGlobal && !host) { more.disabled = true; more.title = NO_HOST_HINT; }
  const split = h(doc, 'div', 'btn-split mini mem-defrag-split');
  split.append(btn, more);
  head.appendChild(split);
  card.appendChild(head);
  if (Array.isArray(health.reasons) && health.reasons.length) {
    const ul = h(doc, 'ul', 'mem-reasons');
    for (const r of health.reasons) ul.appendChild(h(doc, 'li', '', String(r)));
    card.appendChild(ul);
  }
  if (isGlobal && !runId) {
    card.appendChild(h(doc, 'small', 'hint mem-host-hint',
      host ? `Runs on ${host.name || host.key}${defragModelPhrase(report?.defragModel)}. Pick another project on the New run page.` : NO_HOST_HINT));
  }
  card.appendChild(h(doc, 'small', 'hint', 'A defragment run merges duplicate topics, splits overgrown files, drops stale rules and tightens hooks. It is an ordinary pipeline run; the previous files stay in History.'));
  return card;
}

export function renderProposals(list, { doc = globalThis.document, runInfo = () => null, locked = false } = {}) {
  const items = Array.isArray(list) ? list : [];
  if (!items.length) return null;
  const wrap = h(doc, 'div', 'card mem-proposals');
  const head = h(doc, 'div', 'mem-list-head');
  head.appendChild(h(doc, 'span', 'mem-list-title', `Waiting for approval (${items.length})`));
  wrap.appendChild(head);
  wrap.appendChild(h(doc, 'small', 'hint', 'Notes from runs in a sandbox and from earlier runs wait here; a run on this machine writes its notes itself. Approve writes a note (and shares it, when team memory is on); Reject drops it.'));
  for (const p of items) {
    const row = h(doc, 'div', 'mem-prop');
    row.dataset.id = p.id;
    const top = h(doc, 'div', 'mem-prop-head');
    const verb = p.kind === 'delete' ? 'Remove' : p.baseHash ? 'Update' : 'Add';
    top.appendChild(h(doc, 'span', `badge${p.kind === 'delete' ? ' red' : ''}`, verb));
    top.appendChild(h(doc, 'span', 'mono', ` ${p.name}.md`));
    const meta = h(doc, 'span', 'mem-row-meta');
    meta.append(' · ', sourceNode({ kind: 'run', ref: p.runId }, { doc, runInfo }));
    if (p.agentKey) meta.append(` (${p.agentKey})`);
    const when = formatWhen(p.at);
    if (when) meta.append(` · ${when}`);
    if (p.stale) meta.append(' · the note changed since the run started');
    top.appendChild(meta);
    row.appendChild(top);
    if (p.text) row.appendChild(h(doc, 'pre', 'mem-prop-text', p.text));
    if (p.current) {
      const det = h(doc, 'details', 'mem-prop-current');
      det.appendChild(h(doc, 'summary', '', 'The note now'));
      det.appendChild(h(doc, 'pre', 'mem-prop-text', p.current));
      row.appendChild(det);
    }
    const actions = h(doc, 'div', 'mem-actions');
    const ok = h(doc, 'button', 'btn btn-primary btn-sm mem-prop-approve', 'Approve');
    ok.type = 'button'; ok.dataset.id = p.id; ok.disabled = locked;
    const no = h(doc, 'button', 'btn btn-sm mem-prop-reject', 'Reject');
    no.type = 'button'; no.dataset.id = p.id;
    actions.append(no, ok);
    row.appendChild(actions);
    wrap.appendChild(row);
  }
  return wrap;
}

export function renderFileList(files, { doc = globalThis.document, selected = '', runInfo = () => null } = {}) {
  const wrap = h(doc, 'div', 'card mem-list');
  const head = h(doc, 'div', 'mem-list-head');
  head.appendChild(h(doc, 'span', 'mem-list-title', 'Files'));
  const add = h(doc, 'button', 'btn btn-sm mem-new', 'New file');
  add.type = 'button';
  head.appendChild(add);
  wrap.appendChild(head);
  const list = Array.isArray(files) ? files : [];
  if (!list.length) { wrap.appendChild(h(doc, 'div', 'hist-empty', 'No memory files yet. Agents and Chat add them, or click New file.')); return wrap; }
  for (const f of list) {
    const row = h(doc, 'div', `mem-row${f.name === selected ? ' on' : ''}`);
    row.dataset.name = f.name;
    const main = h(doc, 'div', 'mem-row-main row-btn');
    main.setAttribute('role', 'button'); main.tabIndex = 0;
    main.setAttribute('aria-label', `Open ${f.name}.md`);
    main.appendChild(h(doc, 'div', 'mem-row-name mono', `${f.name}.md`));
    main.appendChild(h(doc, 'div', 'mem-row-hook', f.description || '(no description)'));
    row.appendChild(main);
    const meta = h(doc, 'div', 'mem-row-meta');
    const when = formatWhen(f.updated);
    if (when) meta.append(when);
    if (f.source) {
      meta.title = f.source;
      meta.append(when ? ' · ' : '', sourceNode(memorySource(f.source), { doc, runInfo }));
    }
    if (f.hasFrontmatter === false) meta.append(' · no frontmatter');
    if (f.held) {
      const b = h(doc, 'span', 'badge amber mem-held', 'Held for review');
      b.title = HELD_HINT;
      meta.append(' ', b);
    }
    row.appendChild(meta);
    wrap.appendChild(row);
  }
  return wrap;
}

const HELD_HINT = 'A run in a sandbox wrote this file. No agent loads it until you approve it: read it, then Approve (it becomes yours) or Delete it.';

export function renderEditor(file, { doc = globalThis.document, isNew = false, msg = '', msgErr = false, locked = false } = {}) {
  const wrap = h(doc, 'div', 'mem-editor');
  const nameField = h(doc, 'div', 'field field-compact');
  nameField.appendChild(h(doc, 'label', '', 'Name'));
  const name = h(doc, 'input', 'input mono mem-name');
  name.type = 'text'; name.spellcheck = false; name.value = file?.name || '';
  name.readOnly = !isNew;
  name.placeholder = 'topic-name';
  nameField.appendChild(name);
  if (isNew) nameField.appendChild(h(doc, 'small', 'hint mem-name-help', MEMORY_NAME_HELP));
  wrap.appendChild(nameField);
  const textField = h(doc, 'div', 'field');
  textField.appendChild(h(doc, 'label', '', 'Markdown (frontmatter + body)'));
  const ta = h(doc, 'textarea', 'textarea mono mem-text');
  ta.rows = 16; ta.spellcheck = false;
  ta.value = file?.text || (isNew ? '---\nname: \ndescription: \n---\n' : '');
  textField.appendChild(ta);
  textField.appendChild(h(doc, 'small', 'hint', 'Keep name, description (one line on when the file matters, shown here and to Chat) and optional paths (the file loads only when a matching file is read) in the frontmatter; worca stamps source and updated.'));
  wrap.appendChild(textField);
  if (file?.held && !isNew) wrap.appendChild(h(doc, 'div', 'hint mem-held-hint', HELD_HINT));
  const text = msg || (locked ? 'A defragment run is live on this scope. Save and Delete resume when it finishes.' : '');
  const status = h(doc, 'div', `hint mem-msg${msgErr ? ' err' : ''}`, text);
  status.setAttribute('role', 'status');
  wrap.appendChild(status);
  const actions = h(doc, 'div', 'actions mem-actions');
  if (!isNew) {
    const d = h(doc, 'button', 'btn btn-danger btn-sm mem-delete', 'Delete');
    d.type = 'button'; d.disabled = !!locked;
    actions.appendChild(d);
  }
  const cancel = h(doc, 'button', 'btn btn-sm mem-cancel', 'Cancel'); cancel.type = 'button';
  const save = h(doc, 'button', 'btn btn-primary btn-sm mem-save', file?.held && !isNew ? 'Approve' : 'Save'); save.type = 'button'; save.disabled = !!locked;
  actions.append(cancel, save);
  wrap.appendChild(actions);
  return wrap;
}

export function collectEditor(rootEl) {
  return { name: String(rootEl.querySelector('.mem-name')?.value || '').trim(), text: String(rootEl.querySelector('.mem-text')?.value ?? '') };
}

export function renderMemoryHistory(snapshots, { doc = globalThis.document, locked = false, runInfo = () => null } = {}) {
  const wrap = h(doc, 'div', 'card mem-history');
  wrap.dataset.minLevel = 'expert';
  wrap.appendChild(h(doc, 'div', 'mem-list-title', 'History'));
  const list = Array.isArray(snapshots) ? [...snapshots].reverse() : [];
  if (!list.length) { wrap.appendChild(h(doc, 'div', 'hist-empty', 'No snapshots yet. Every write takes one.')); return wrap; }
  for (const s of list) {
    const row = h(doc, 'div', 'mem-snap');
    row.dataset.id = s.id;
    row.title = s.id;
    const { iso, source } = parseSnapshotId(s.id);
    row.appendChild(h(doc, 'span', 'mem-snap-when', formatWhen(iso)));
    if (iso) {
      row.appendChild(h(doc, 'span', 'mem-snap-sep', ' · '));
      const src = sourceNode(source, { doc, runInfo });
      src.className = 'mem-snap-src';
      row.appendChild(src);
    }
    row.appendChild(h(doc, 'span', 'mem-snap-count', plural((s.files || []).length, 'file')));
    const btn = h(doc, 'button', 'btn btn-sm mem-restore', 'Restore');
    btn.type = 'button'; btn.dataset.id = s.id; btn.disabled = !!locked;
    row.appendChild(btn);
    wrap.appendChild(row);
  }
  return wrap;
}

export const MEMORY_TEAM_SUB = '~team';

const TEAM_STATES = {
  local: ['Local only', 'grey'], held: ['Held', 'violet'], blocked: ['Blocked', 'red'], pending: ['Pending push', 'amber'],
  deleting: ['Removing from the team', 'amber'], shared: ['Shared', 'green'], team: ['Team only', 'blue'],
};
export function teamStateBadge(state) {
  const [text, cls] = TEAM_STATES[state] || TEAM_STATES.local;
  return { text, cls };
}
export const seedableCount = (status) => (status?.counts?.local || 0) + (status?.counts?.held || 0);

export function renderMemoryViews(view, { doc = globalThis.document } = {}) {
  const seg = h(doc, 'div', 'seg seg-sm mem-views');
  seg.setAttribute('role', 'tablist');
  for (const [key, label] of [['notes', 'Notes'], ['team', 'Team']]) {
    const b = h(doc, 'button', `mem-view${view === key ? ' on' : ''}`, label);
    b.type = 'button'; b.dataset.view = key;
    b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(view === key));
    seg.appendChild(b);
  }
  return seg;
}

export const TEAM_LOADS = Object.freeze([['local', 'Local'], ['team', 'Team'], ['both', 'Both']]);
export const teamLoadOf = (status) => (!status?.enabled ? 'local' : status.load === 'team' ? 'team' : 'both');
export const teamLoadValue = (load) => (load === 'team' ? 'only' : load === 'both' ? true : null);
function teamLoadHint(load, status) {
  if (load === 'team') return `Runs and chats load the team's notes only: your shared notes and teammates' (every note scoped to files, and the newest ${status?.caps?.teamMaxFiles ?? 50} that always load), not the notes that stay on this machine. Notes written or changed here are shared on the ${status.branch} branch after a secret check.`;
  if (load === 'both') return `Runs and chats load your notes and teammates'. Notes written or changed here are shared on the ${status.branch} branch of this repository after a secret check. Your note wins over the team's of the same name, and changing it replaces the team's version.`;
  return `${status?.available?.branchOnOrigin === true ? `${TEAM_AVAILABLE_TEXT}: its worca-memory branch is on origin. ` : ''}Runs and chats load this machine's notes only. Team or Both shares this project's notes with teammates on a worca-memory branch of its repository, after a secret check; the notes that exist now stay on this machine until you pick which to share.`;
}
export function renderTeamCard(status, { doc = globalThis.document, busy = false } = {}) {
  const on = !!status?.enabled;
  const load = teamLoadOf(status);
  const card = h(doc, 'section', 'card mem-team-card');
  const head = h(doc, 'div', 'mem-team-head');
  head.appendChild(h(doc, 'b', '', 'Team memory'));
  const seg = h(doc, 'div', 'seg seg-sm mem-team-loads');
  seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Which memory runs and chats load');
  const blocked = !on && status?.canStart === false;
  for (const [key, label] of TEAM_LOADS) {
    const b = h(doc, 'button', `mem-team-load${load === key ? ' on' : ''}`, label);
    b.type = 'button'; b.dataset.load = key;
    b.setAttribute('aria-pressed', String(load === key));
    b.disabled = !!busy || (blocked && key !== 'local');
    seg.appendChild(b);
  }
  head.appendChild(seg);
  card.appendChild(head);
  card.appendChild(h(doc, 'small', blocked ? 'hint mem-team-cannot' : 'hint', blocked ? teamStartRefusal(status.startError) : teamLoadHint(load, status)));
  if (!on) return card;
  const r = status.remote || {};
  const where = r.exists === false ? 'not on origin yet; the first note shared starts it' : r.headSha ? `at ${String(r.headSha).slice(0, 7)}` : 'not fetched yet';
  const sync = h(doc, 'div', 'mem-team-sync-row');
  sync.appendChild(h(doc, 'span', 'mem-team-sync-text', [`Branch ${status.branch} ${where}`, r.fetchedAt ? `fetched ${formatWhen(r.fetchedAt)}` : '', r.lastSyncAt ? `last push ${formatWhen(r.lastSyncAt)}` : ''].filter(Boolean).join(' · ')));
  const syncBtn = h(doc, 'button', 'btn btn-sm btn-quiet mem-team-sync', 'Sync now');
  syncBtn.type = 'button'; syncBtn.disabled = !!busy;
  sync.appendChild(syncBtn);
  card.appendChild(sync);
  if (r.lastError) {
    const err = h(doc, 'div', 'mem-team-error');
    err.setAttribute('role', 'alert');
    err.appendChild(h(doc, 'div', '', `Last push failed${r.lastErrorAt ? ` (${formatWhen(r.lastErrorAt)})` : ''}: ${gitReasonLine(r.lastError)}`));
    if (r.hint) err.appendChild(h(doc, 'div', 'mem-team-hint', `To fix: ${r.hint}`));
    card.appendChild(err);
  }
  if (r.lastFetchError) card.appendChild(h(doc, 'div', 'mem-team-warn', `Could not fetch the team's notes: ${gitReasonLine(r.lastFetchError)}; the last fetched ones stay in use.`));
  const order = ['shared', 'pending', 'deleting', 'local', 'held', 'blocked', 'team'];
  const counts = order.filter((s) => status.counts?.[s]).map((s) => `${status.counts[s]} ${teamStateBadge(s).text.toLowerCase()}`);
  card.appendChild(h(doc, 'div', 'mem-team-counts', counts.join(' · ') || 'No notes yet.'));
  const seeding = h(doc, 'div', 'mem-team-seeding');
  const n = seedableCount(status);
  if (status.seed?.offer === 'pending' && n > 0) {
    const offer = h(doc, 'div', 'mem-team-offer');
    offer.appendChild(h(doc, 'span', '', `${plural(n, 'note')} on this machine ${n === 1 ? 'is' : 'are'} not shared. Pick the ones the team should have; each passes the secret check first.`));
    const go = h(doc, 'button', 'btn btn-primary btn-sm mem-team-seed', 'Review notes…'); go.type = 'button'; go.disabled = !!busy;
    const later = h(doc, 'button', 'btn btn-sm btn-quiet mem-team-dismiss', 'Not now'); later.type = 'button'; later.disabled = !!busy;
    offer.append(go, later);
    seeding.appendChild(offer);
  } else {
    const share = h(doc, 'button', 'btn btn-sm btn-quiet mem-team-seed', 'Share existing notes…');
    share.type = 'button'; share.disabled = n === 0 || !!busy;
    if (n === 0) share.title = 'Every note here is shared, on its way, or blocked.';
    seeding.appendChild(share);
  }
  const last = status.seed?.last;
  if (last) {
    const undo = h(doc, 'button', 'btn btn-sm btn-quiet mem-team-undo', 'Undo last seeding'); undo.type = 'button'; undo.disabled = !!busy;
    seeding.append(undo, h(doc, 'small', 'hint', `Seeded ${formatWhen(last.at)}: ${plural(last.shared, 'note')} shared, ${last.tookTeam} replaced by the team's version, ${last.held} held. Undo puts your notes back and pushes nothing.`));
  }
  card.appendChild(seeding);
  return card;
}

export const TEAM_AVAILABLE_TEXT = 'Your team shares memory for this repository';
export function renderTeamAvailableLine({ doc = globalThis.document, busy = false } = {}) {
  const line = h(doc, 'div', 'mem-team-offer mem-team-available');
  line.appendChild(h(doc, 'span', '', TEAM_AVAILABLE_TEXT));
  const on = h(doc, 'button', 'btn btn-primary btn-sm mem-team-turn-on', 'Turn on'); on.type = 'button'; on.disabled = !!busy;
  const later = h(doc, 'button', 'btn btn-sm btn-quiet mem-team-not-now', 'Not now'); later.type = 'button'; later.disabled = !!busy;
  line.append(on, later);
  return line;
}

function teamStartRefusal(err) {
  switch (err?.code) {
    case 'NO_GIT': return 'Team memory needs git on this machine: install git, then switch it on.';
    case 'FOLDER_PROJECT': return 'Team memory needs a git project: this is a Folder project.';
    case 'NO_ORIGIN': return 'Team memory needs an origin remote: the team\'s notes live on a branch there. Add one, then switch it on.';
    default: return gitReasonLine(err?.message) || 'Team memory cannot be switched on for this project.';
  }
}
function teamButton(doc, cls, label, name, busy) {
  const b = button(doc, label, { size: 'sm', variant: 'quiet', cls, data: { name } });
  b.disabled = !!busy;
  return b;
}
function teamRowDetail(n, load) {
  const text = teamStateDetail(n, load);
  if (load !== 'team' || !n.local || n.mounted !== false || (n.state === 'local' && n.shadows)) return text;
  return `${text} Not loaded into runs: ${n.state === 'shared' || n.state === 'pending' ? 'over the team note cap' : 'Team loads team notes only'}.`;
}
function teamStateDetail(n, load) {
  const by = [n.author ? `by ${n.author}` : '', n.updated ? formatWhen(n.updated) : ''].filter(Boolean).join(', ');
  switch (n.state) {
    case 'local':
      if (n.shadows && load === 'team') return 'The team has a different note of this name; the team\'s is the one loaded here (Team loads team notes only) until you compare them.';
      return n.shadows ? 'The team has a different note of this name; yours is the one loaded here until you compare them.' : 'On this machine only.';
    case 'held': return 'Differs from the team\'s version and held: none of its changes are shared until you keep yours or take the team\'s.';
    case 'blocked': return `Not shared: ${n.reason || 'the secret check flagged it'}. Edit the note so the check passes; it is shared then.`;
    case 'pending': return n.error ? `Waiting to be pushed; the last push failed (${gitReasonLine(n.error)}).` : 'Waiting to be pushed.';
    case 'deleting': return `Being removed from the team${n.error ? `; the last push failed (${gitReasonLine(n.error)})` : ''}.${n.local ? ' Your local copy stays here.' : ''}`;
    case 'shared':
      if (n.behind && !n.team) return 'No longer on the team: the next sync removes this copy if a teammate deleted the note, or keeps it as a local note.';
      return n.behind ? 'The team has a newer version: it replaces this copy at the next sync.' : `On the team${by ? ` (${by})` : ''}; your copy follows the team's changes.`;
    case 'team': return `A teammate's note${by ? ` (${by})` : ''}${n.mounted ? '' : ', not loaded into runs: over the team note cap or this machine\'s size cap, or a note here spells the name in another case'}.`;
    default: return '';
  }
}
export function renderTeamNotes(status, { doc = globalThis.document, busy = false } = {}) {
  const wrap = h(doc, 'div', 'mem-team-list');
  wrap.appendChild(h(doc, 'div', 'mem-list-title', 'Notes'));
  const notes = Array.isArray(status?.notes) ? status.notes : [];
  if (!notes.length) { wrap.appendChild(h(doc, 'div', 'hist-empty', 'No notes yet; on this machine or on the team.')); return wrap; }
  for (const n of notes) {
    const row = h(doc, 'div', 'mem-team-row');
    row.dataset.name = n.name; row.dataset.state = n.state;
    const main = h(doc, 'div', 'mem-team-main');
    const title = h(doc, 'div', 'mem-team-title');
    const { text, cls } = teamStateBadge(n.state);
    title.append(h(doc, 'span', 'mono', `${n.name}.md`), h(doc, 'span', `badge ${cls}`, text));
    main.appendChild(title);
    const detail = teamRowDetail(n, teamLoadOf(status));
    if (detail) main.appendChild(h(doc, 'div', 'mem-team-detail', detail));
    if (n.state === 'blocked' && Array.isArray(n.findings) && n.findings.length) {
      const ul = h(doc, 'ul', 'mem-team-findings');
      for (const f of n.findings) ul.appendChild(h(doc, 'li', '', `${f.label || f.rule}${f.line ? `, line ${f.line}` : f.field && f.field !== 'body' ? `, in the ${f.field}` : ''}`));
      main.appendChild(ul);
    }
    row.appendChild(main);
    const actions = h(doc, 'div', 'mem-team-actions');
    if (n.state === 'held' || (n.state === 'local' && n.shadows)) actions.appendChild(teamButton(doc, 'mem-team-compare', 'Compare…', n.name, busy));
    if (n.team && (n.state === 'shared' || n.state === 'team')) actions.appendChild(teamButton(doc, 'mem-team-remove', 'Remove from team', n.name, busy));
    row.appendChild(actions);
    wrap.appendChild(row);
  }
  return wrap;
}

export function renderClashCompare(note, { doc = globalThis.document } = {}) {
  const box = h(doc, 'div', 'mem-cmp');
  const col = (cls, title, text, other) => {
    const c = h(doc, 'div', `mem-cmp-col ${cls}`);
    c.appendChild(h(doc, 'div', 'mem-cmp-title', title));
    const pre = h(doc, 'pre', 'mem-cmp-text mono');
    const theirs = new Set(String(other || '').split('\n'));
    for (const line of String(text || '').replace(/\n$/, '').split('\n')) pre.appendChild(h(doc, 'span', `mem-cmp-line${theirs.has(line) ? '' : ' mem-cmp-diff'}`, `${line}\n`));
    c.appendChild(pre);
    return c;
  };
  const t = note?.team || {};
  const by = [t.author ? `by ${t.author}` : '', t.updated ? formatWhen(t.updated) : ''].filter(Boolean).join(', ');
  box.append(col('mem-cmp-mine', `Mine: ${note.name}.md`, note.text, t.text), col('mem-cmp-team', `Team: ${t.name || note.name}.md${by ? ` (${by})` : ''}`, t.text, note.text));
  return box;
}

const CLASH_CHOICES = [['share', 'Keep mine'], ['take-team', 'Take team'], ['skip', 'Skip: hold it']];
export function renderSeedReview(preview, { doc = globalThis.document } = {}) {
  const wrap = h(doc, 'div', 'mem-seed');
  const notes = Array.isArray(preview?.notes) ? preview.notes : [];
  wrap.appendChild(h(doc, 'small', `hint mem-seed-fetch${preview?.fetchError ? ' warn' : ''}`, preview?.fetchError
    ? `Could not reach the team branch (${gitReasonLine(preview.fetchError)}); compared with the copy fetched ${formatWhen(preview.fetchedAt) || 'earlier'}.`
    : `Compared with the team branch as fetched ${formatWhen(preview?.fetchedAt) || 'just now'}.`));
  const decidable = notes.filter((n) => n.state !== 'blocked');
  const ready = decidable.filter((n) => !n.blocked && !n.team);
  const clashes = decidable.filter((n) => n.team && !n.team.same);
  const blocked = notes.filter((n) => n.state === 'blocked' || (n.blocked && !n.team));
  const same = decidable.filter((n) => n.team && n.team.same);
  if (!ready.length && !clashes.length) wrap.appendChild(h(doc, 'div', 'hist-empty', 'Nothing to share: every note here is shared, on its way, or blocked.'));
  if (ready.length) {
    const sec = h(doc, 'section', 'mem-seed-sec mem-seed-ready');
    const head = h(doc, 'label', 'mem-seed-head');
    const all = h(doc, 'input', 'mem-seed-all'); all.type = 'checkbox';
    all.addEventListener('change', () => { for (const c of sec.querySelectorAll('.mem-seed-check')) c.checked = all.checked; });
    head.append(all, h(doc, 'b', '', `Share with the team (${ready.length})`));
    sec.appendChild(head);
    for (const n of ready) {
      const row = h(doc, 'label', 'mem-seed-pick');
      const cb = h(doc, 'input', 'mem-seed-check'); cb.type = 'checkbox'; cb.dataset.name = n.name; cb.dataset.hash = n.hash;
      row.append(cb, h(doc, 'span', 'mono', `${n.name}.md`), h(doc, 'span', 'mem-seed-desc', n.description || '(no description)'));
      sec.appendChild(row);
    }
    wrap.appendChild(sec);
  }
  if (clashes.length) {
    const sec = h(doc, 'section', 'mem-seed-sec mem-seed-clashes');
    sec.append(h(doc, 'b', '', `Same name on the team (${clashes.length})`),
      h(doc, 'small', 'hint', 'Keep mine replaces the team\'s version; Take team replaces yours here. A skipped note is held: none of its changes are shared until you pick one.'));
    clashes.forEach((n, i) => {
      const box = h(doc, 'div', 'mem-seed-clash');
      box.dataset.name = n.name; box.dataset.hash = n.hash; box.dataset.teamHash = n.team.hash;
      box.append(h(doc, 'div', 'mem-seed-clash-title mono', `${n.name}.md${n.state === 'held' ? ' (held)' : ''}`), renderClashCompare(n, { doc }));
      const choices = h(doc, 'div', 'mem-seed-choices');
      for (const [value, label] of CLASH_CHOICES) {
        const l = h(doc, 'label', 'mem-seed-choice');
        const r = h(doc, 'input', ''); r.type = 'radio'; r.name = `mem-seed-${i}`; r.value = value; r.checked = value === 'skip';
        if (value === 'share' && n.blocked) { r.disabled = true; l.title = `The secret check blocks your version: ${n.blocked.reason}`; }
        if (value === 'take-team' && n.team.tooBig) { r.disabled = true; l.title = 'The team\'s version is over this machine\'s per-file cap.'; }
        l.append(r, doc.createTextNode(` ${label}`));
        choices.appendChild(l);
      }
      if (n.blocked) choices.appendChild(h(doc, 'small', 'hint', `Your version is blocked: ${n.blocked.reason}`));
      box.appendChild(choices);
      sec.appendChild(box);
    });
    wrap.appendChild(sec);
  }
  if (blocked.length) {
    const sec = h(doc, 'section', 'mem-seed-sec mem-seed-blocked');
    sec.appendChild(h(doc, 'b', '', `Blocked by the secret check: they stay on this machine (${blocked.length})`));
    for (const n of blocked) {
      const row = h(doc, 'div', 'mem-seed-pick');
      row.append(h(doc, 'span', 'mono', `${n.name}.md`), h(doc, 'span', 'mem-seed-desc', n.blocked?.reason || 'the secret check flagged it'));
      sec.appendChild(row);
    }
    wrap.appendChild(sec);
  }
  if (same.length) wrap.appendChild(h(doc, 'small', 'hint mem-seed-same', `Already on the team as they are: ${same.map((n) => `${n.name}.md`).join(', ')}; tracked at the next sync.`));
  wrap.appendChild(h(doc, 'small', 'hint', 'Worca snapshots this project\'s memory first. Undo seeding puts your notes back and pushes nothing; what it shared stays on the team.'));
  return wrap;
}

export function collectSeedDecisions(root) {
  const out = [];
  for (const cb of root.querySelectorAll('.mem-seed-check')) if (cb.checked) out.push({ name: cb.dataset.name, action: 'share', hash: cb.dataset.hash, teamHash: null });
  for (const box of root.querySelectorAll('.mem-seed-clash')) {
    const picked = box.querySelector('input[type="radio"]:checked');
    out.push({ name: box.dataset.name, action: picked ? picked.value : 'skip', hash: box.dataset.hash, teamHash: box.dataset.teamHash || null });
  }
  return out;
}
export function seedSummary(r) {
  const parts = [];
  const state = new Map((r?.status?.notes || []).map((n) => [n.name, n.state]));
  const shares = r?.shared || [];
  const on = shares.filter((n) => state.get(n) === 'shared').length;
  const refused = shares.filter((n) => state.get(n) === 'blocked').length;
  const blocked = (r?.blocked?.length || 0) + refused;
  if (on) parts.push(`${plural(on, 'note')} shared`);
  if (shares.length - on - refused) parts.push(`${plural(shares.length - on - refused, 'note')} waiting to be pushed`);
  if (r?.tookTeam?.length) parts.push(`${r.tookTeam.length} replaced by the team's version`);
  if (r?.held?.length) parts.push(`${r.held.length} held`);
  if (blocked) parts.push(`${blocked} blocked by the secret check`);
  return parts.join(' · ') || 'Nothing changed';
}
