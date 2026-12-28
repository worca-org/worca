import { copyButton, copyFromButton } from './copy-button.mjs';
import { button, h, svg } from './dom.mjs';
import { icon } from './icons.mjs';
import { isChangedMember } from '../../src/shared/actions-members.mjs';
import { plural } from '../../src/shared/text.mjs';

export const TERMINAL = new Set(['exited', 'failed', 'stopped']);
const ACTIVE = new Set(['starting', 'running', 'ready']);
const LOG_TAIL = 400;

const PAGE_LINKS = [['Settings › Runs › Actions', '#settings/runs/actions']];
export function appendWithPageLinks(doc, el, text, extra = []) {
  const links = [...extra, ...PAGE_LINKS];
  let rest = String(text ?? '');
  while (rest) {
    const hit = links.map(([label, href]) => ({ label, href, i: rest.indexOf(label) })).filter((x) => x.i >= 0).sort((a, b) => a.i - b.i)[0];
    if (!hit) { el.append(rest); break; }
    if (hit.i) el.append(rest.slice(0, hit.i));
    const a = h(doc, 'a', 'act-page-link', hit.label);
    a.href = hit.href;
    el.append(a);
    rest = rest.slice(hit.i + hit.label.length);
  }
  return el;
}
export const projectActionsHref = (key) => `#projects/${encodeURIComponent(key)}/actions`;
const builtinTip = (key, label, where = 'the checkout') => (key === 'editor' ? `Open ${where} in ${label}`
  : key === 'terminal' ? `Open ${label} in ${where}` : key === 'fileManager' ? `Show ${where} in ${label}` : label);
const actionTip = (a) => (a.kind === 'service' ? `Start ${a.label}. It keeps running; its log and Open link show below.` : `Run ${a.label} to the end. Its exit code and log show below.`);
const portOf = (s) => Object.values(s.ports || {})[0];
export const withPort = (text, s) => (portOf(s) != null ? `${text} :${portOf(s)}` : text);

export function formatUptime(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60); if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}
export function estimateText(ms, hasSetup) {
  if (ms) return `about ${ms < 60000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60000)} min`}`;
  return hasSetup ? 'usually under a minute' : 'a few seconds';
}

export function isSafeHref(u) {
  if (typeof u !== 'string') return false;
  try { const p = new URL(u.trim()); return p.protocol === 'http:' || p.protocol === 'https:'; } catch { return false; }
}
export function openLink(doc, url, text) {
  if (!isSafeHref(url)) return null;
  const a = h(doc, 'a', 'act-open', text || url);
  a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
  return a;
}

export function memberViewState(m, instances) {
  if (!m.branch) return 'no-branch';
  if (!m.checkout) return 'not-checked-out';
  const mine = instances.filter((s) => s.member === m.projectKey);
  const setup = m.checkout.setup?.status;
  if (setup === 'running' || m.setupQueued || mine.some((s) => s.actionId === '__setup' && ACTIVE.has(s.status))) return 'setting-up';
  if (setup === 'failed' || setup === 'interrupted') return 'setup-failed';
  if (mine.some((s) => s.kind === 'service' && ACTIVE.has(s.status))) return 'running';
  if (mine.some((s) => s.kind === 'task' && s.actionId !== '__setup')) return 'task-result';
  return 'ready';
}

export function renderRunPill(instances, { doc, onClick } = {}) {
  const s = instances.find((x) => x.kind === 'service' && ACTIVE.has(x.status));
  if (!s) return null;
  const b = h(doc, 'button', 'pill-run green act-pill', null); b.type = 'button';
  b.append(h(doc, 'span', 'pdot'), doc.createTextNode(withPort(s.label, s)));
  if (onClick) b.addEventListener('click', () => onClick(s));
  return b;
}

const STATE_TEXT = {
  'no-branch': 'No branch', 'not-checked-out': 'Not checked out', 'checking-out': 'Checking out', 'setting-up': 'Setting up',
  'setup-failed': 'Setup failed', ready: 'Checked out', running: 'Running', 'task-result': 'Checked out',
};
const POLICY_TEXT = { 'on-success': 'on success', 'until-pr': 'until PR' };
const instancesOf = (model, pk) => (model.instances || []).filter((s) => s.member === pk);
const activeService = (list, actionId) => list.find((s) => s.kind === 'service' && ACTIVE.has(s.status) && (actionId == null || s.actionId === actionId));
const latest = (list) => list.reduce((a, s) => (!a || (s.startedAt || 0) >= (a.startedAt || 0) ? s : a), null);
const labelOf = (m, s) => s.label || m?.actions?.find((a) => a.id === s.actionId)?.label || s.actionId;

function renderLog(doc, instanceId, lines) {
  const pre = h(doc, 'pre', 'act-log');
  pre.dataset.instanceId = instanceId;
  for (const l of lines || []) pre.append(logLine(doc, l));
  return pre;
}
function logLine(doc, l) { return h(doc, 'span', l.stream === 'out' ? null : l.stream, `${l.text}\n`); }

function spinner(doc) { const s = h(doc, 'span', 'act-spin'); s.setAttribute('aria-hidden', 'true'); return s; }
function busyButton(b, label) {
  b.disabled = true;
  b.setAttribute('aria-busy', 'true');
  b.replaceChildren(spinner(b.ownerDocument), b.ownerDocument.createTextNode(label));
  return b;
}
function statusRow(doc, ...parts) {
  const p = h(doc, 'p', 'act-status');
  p.setAttribute('role', 'status');
  p.append(spinner(doc), ...parts);
  return p;
}
function setupSince(m, mine) {
  const inst = latest(mine.filter((s) => s.actionId === '__setup' && ACTIVE.has(s.status)));
  if (inst?.startedAt) return inst.startedAt;
  const at = m.checkout?.setup?.status === 'running' ? Date.parse(m.checkout.setup.at) : NaN;
  return Number.isFinite(at) ? at : null;
}
function setupStatus(doc, m, mine, estimateMs, now) {
  const parts = [m.setup ? 'Running setup: ' : 'Running setup'];
  if (m.setup) parts.push(h(doc, 'code', 'act-cmd', m.setup));
  const since = setupSince(m, mine);
  if (since != null) {
    const el = h(doc, 'span', 'act-elapsed', formatUptime(now - since));
    el.dataset.since = String(since);
    parts.push(' · ', el);
  }
  if (estimateMs) parts.push(` · usually ~${formatUptime(estimateMs)}`);
  return statusRow(doc, ...parts);
}

export function middleClip(text, max = 56) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  const head = Math.ceil((max - 1) * 0.55);
  return `${s.slice(0, head)}…${s.slice(s.length - (max - 1 - head))}`;
}

export const DEFAULT_PICK_LIMIT = 5;
export const defaultPicks = (rows) => new Set(
  rows.filter((m) => !m.heldBy && m.workMode !== 'folder').slice(0, DEFAULT_PICK_LIMIT).map((m) => m.projectKey));

const count = (n) => (n == null ? '—' : String(n));
const COLLAPSE_ROWS_AT = 10;

function rowChip(m, state) {
  if (m.workMode === 'folder') return ['On a copy', 'badge act-state'];
  if (state === 'checking-out') return ['Checking out', 'badge act-busy', true];
  if (state === 'not-checked-out') return m.heldBy ? ['In your folder', 'badge act-kept'] : ['Not checked out', 'badge act-state'];
  if (state === 'setting-up') return ['Setting up', 'badge act-busy', true];
  if (state === 'setup-failed') return ['Setup failed', 'badge amber'];
  return [STATE_TEXT[state], state === 'running' ? 'badge act-running' : 'badge act-kept'];
}

const stopGlyph = (doc) => svg(doc, 'svg', { width: 11, height: 11, viewBox: '0 0 24 24', fill: 'currentColor', 'aria-hidden': 'true' },
  svg(doc, 'rect', { x: 5, y: 5, width: 14, height: 14, rx: 2.5 }));
function stopButton(doc, label, onClick) {
  const b = button(doc, null, { size: 'sm', variant: 'danger', cls: 'act-stop-btn', icon: stopGlyph(doc),
    title: `Stop ${label} and free its port`, label: `Stop ${label}`, onClick });
  b.append(h(doc, 'span', null, label));
  return b;
}
function copyAct(doc, handlers, name, what, text, opts = {}) {
  const b = copyButton(doc, { name, ...opts });
  b.addEventListener('click', async () => { if (!(await copyFromButton(b, text))) handlers.onCopyFailed?.(what, text); });
  return b;
}
function metaRows(doc, m, handlers) {
  const dl = h(doc, 'dl', 'act-meta');
  const row = (label, ...value) => { const dd = h(doc, 'dd'); dd.append(...value); dl.append(h(doc, 'dt', null, label), dd); };
  if (!m.branch) { row('Branch', h(doc, 'span', 'act-later', 'None: this run made no branch')); return dl; }
  const br = h(doc, 'code', 'act-branch', middleClip(m.branch)); br.title = m.branch;
  row('Branch', br, copyAct(doc, handlers, 'Copy branch name', 'branch name', m.branch, { cls: 'act-copy' }));
  const dir = m.checkout ? (m.checkout.worktreeDir || m.worktreeDir) : (m.heldBy || null);
  if (dir) {
    const p = h(doc, 'code', 'act-path', middleClip(dir, 64)); p.title = dir;
    const extra = m.checkout?.external ? [h(doc, 'span', 'badge act-linked', 'Your folder')]
      : !m.checkout && m.heldBy ? [h(doc, 'span', 'act-later', 'already has this branch')] : [];
    row('Folder', p, copyAct(doc, handlers, 'Copy folder path', 'folder path', dir, { cls: 'act-copy' }), ...extra);
  } else row('Folder', h(doc, 'span', 'act-later', 'Created when you check out'));
  return dl;
}

function memberCard(model, m, { doc, handlers, logs, queued, busy, now }) {
  const sec = h(doc, 'section', 'card act-card');
  sec.dataset.member = m.projectKey;
  const mine = instancesOf(model, m.projectKey);
  const isBusy = (what) => !!busy?.has(`${what}:${m.projectKey}`);
  let state = memberViewState(m, mine);
  if (state === 'not-checked-out' && isBusy('checkout')) state = 'checking-out';
  sec.dataset.state = state;
  const head = h(doc, 'div', 'act-head');
  head.append(h(doc, 'h3', 'act-name', m.projectName || m.projectKey), h(doc, 'span', 'badge act-state', STATE_TEXT[state]));
  sec.append(head, metaRows(doc, m, handlers));

  if (state === 'no-branch') return sec;
  if (model.finished === false) {
    sec.append(h(doc, 'p', 'hint', 'Check out is available once the run has finished.'));
    return sec;
  }
  if (!model.enabled) sec.append(h(doc, 'p', 'hint', 'Actions are turned off on this hosted deployment. Check out and Copy command still work.'));
  const copyBtn = () => (m.copyCommand ? copyAct(doc, handlers, 'Copy command', 'command', m.copyCommand,
    { action: true, title: 'Copy the git commands that put this branch in your own clone' }) : null);
  const discardBtn = () => {
    const b = m.checkout?.external
      ? button(doc, 'Unlink', { size: 'sm', cls: 'act-discard',
        title: 'Stop using your folder for this run. Running services stop; the folder and its changes stay as they are.', onClick: () => handlers.onUnlink?.(m.projectKey) })
      : button(doc, 'Discard', { size: 'sm', cls: 'act-discard',
        title: 'Delete the checkout folder. Running services stop, and uncommitted changes are saved as a patch first.', onClick: () => handlers.onDiscard?.([m.projectKey]) });
    return isBusy('discard') ? busyButton(b, m.checkout?.external ? 'Unlinking…' : 'Discarding…') : b;
  };
  const diffBtn = () => button(doc, 'Download patch', { size: 'sm', cls: 'act-diff',
    title: 'Download a patch of the folder\'s uncommitted changes. Read-only: nothing in the folder is staged or changed.', onClick: (e) => handlers.onDiff?.(m.projectKey, e.currentTarget) });
  const appsNote = (lead = '') => {
    const picks = model.enabled ? (m.builtins || []).filter((b) => b.key === 'editor' || b.key === 'terminal') : [];
    const apps = picks.map((b) => b.label);
    const set = !apps.length ? ''
      : lead ? `Change the ${picks.map((b) => b.key).join(' and ')} in Settings › Runs › Actions.`
        : `Opens in ${apps.join(' and ')}. Change ${apps.length > 1 ? 'them' : 'it'} in Settings › Runs › Actions.`;
    if (!lead && !set) return null;
    return appendWithPageLinks(doc, h(doc, 'p', 'hint act-apps'), [lead, set].filter(Boolean).join(' '));
  };

  if (state === 'not-checked-out' || state === 'checking-out') {
    const checkingOut = state === 'checking-out';
    const row = h(doc, 'div', 'act-row');
    const changedHere = isChangedMember(m);
    if (!changedHere) sec.append(h(doc, 'p', 'hint', 'No changes in this project.'));
    else if (m.heldBy) row.append(button(doc, 'Use that folder', { size: 'sm', variant: 'primary',
      title: 'Use the folder that already has this branch for this run. Worca never changes or deletes it.', onClick: () => handlers.onUseExisting?.(m.projectKey) }));
    else {
      const b = button(doc, 'Check out', { size: 'sm', variant: 'primary',
        title: `Put this run's branch in a folder of its own${m.setup ? ', then run the setup command' : ''}`, onClick: () => handlers.onCheckout?.([m.projectKey]) });
      row.append(checkingOut ? busyButton(b, 'Checking out…') : b);
    }
    const c = copyBtn(); if (c) row.append(c);
    const opens = model.enabled && changedHere ? (m.builtins || []).filter((b) => b.key !== 'copyCommand') : [];
    if (opens.length) {
      row.append(h(doc, 'span', 'act-sep'));
      for (const b of opens) {
        const o = button(doc, b.label, { size: 'sm', onClick: () => handlers.onOpenBeforeCheckout?.(m.projectKey, b.key, b.label) });
        if (checkingOut) { o.disabled = true; o.title = 'Available after Check out'; }
        else o.title = m.heldBy ? `${builtinTip(b.key, b.label, 'the folder that has this branch')} (asks first)` : `Check out first (asks), then: ${builtinTip(b.key, b.label).replace(/^./, (c) => c.toLowerCase())}`;
        row.append(o);
      }
    }
    if (row.childNodes.length) sec.append(row);
    if (checkingOut) sec.append(statusRow(doc, `Checking out ${middleClip(m.branch)}…`));
    if (!changedHere) return sec;
    const names = opens.map((b) => b.label).join(', ').replace(/, ([^,]*)$/, ' and $1');
    const waits = !opens.length ? '' : m.heldBy ? `${names} open that folder.` : `${names} open the checkout, so they check out first.`;
    const lead = m.heldBy
      ? 'This branch is already checked out in that folder, so Worca can use it instead of making a copy. Worca never deletes or changes your folder.'
      : `Check out takes ${estimateText(model.estimate?.lastSetupMs, !!m.setup)}.`;
    const note = appsNote(`${lead}${waits ? ` ${waits}` : ''}`);
    if (note) sec.append(note);
    return sec;
  }

  const setup = m.checkout.setup || {};
  const row = h(doc, 'div', 'act-row');
  if (state === 'setting-up') {
    const est = model.members?.[0]?.projectKey === m.projectKey ? model.estimate?.lastSetupMs : null;
    sec.append(setupStatus(doc, m, mine, est, now));
  } else if (state === 'setup-failed') {
    const why = setup.status === 'interrupted' ? 'Setup was interrupted.' : `Setup failed${setup.exitCode != null ? ` (exit ${setup.exitCode})` : ''}.`;
    sec.append(h(doc, 'p', 'hint act-exit fail', why));
    if (model.enabled) row.append(button(doc, 'Run setup again', { size: 'sm', variant: 'primary',
      title: m.setup ? `Run the setup command again: ${m.setup}` : 'Run the setup command again', onClick: () => handlers.onSetupAgain?.(m.projectKey) }));
  } else if (model.enabled) {
    for (const a of m.actions || []) {
      const live = a.kind === 'service' ? activeService(mine, a.id) : null;
      if (live) { row.append(stopButton(doc, a.label, () => handlers.onStop?.(m.projectKey, a.id))); continue; }
      if (queued?.has(`${m.projectKey}:${a.id}`)) { const b = button(doc, 'Starts after setup', { size: 'sm',
        title: `${a.label} starts when the setup command finishes` }); b.disabled = true; row.append(b); continue; }
      const b = button(doc, a.label, { size: 'sm', variant: a.kind === 'service' ? 'primary' : null,
        title: actionTip(a), onClick: () => handlers.onStart?.(m.projectKey, a.id) });
      row.append(busy?.has(`start:${m.projectKey}:${a.id}`) ? busyButton(b, 'Starting…') : b);
    }
    if (setup.status === 'skipped' && m.setup) row.append(button(doc, 'Run setup', { size: 'sm',
      title: `Run the project's setup command here: ${m.setup}`, onClick: () => handlers.onSetupAgain?.(m.projectKey) }));
  }
  if (model.enabled && state !== 'setting-up' && state !== 'setup-failed' && (m.builtins || []).length) {
    if (row.childNodes.length) row.append(h(doc, 'span', 'act-sep'));
    for (const b of m.builtins) {
      if (b.key === 'copyCommand') { const c = copyBtn(); if (c) row.append(c); continue; }
      row.append(button(doc, b.label, { size: 'sm',
        title: builtinTip(b.key, b.label, m.checkout?.external ? 'your folder' : 'the checkout'), onClick: () => handlers.onBuiltin?.(m.projectKey, b.key) }));
    }
  } else { const c = copyBtn(); if (c) row.append(c); }
  if (handlers.onDiff) row.append(diffBtn());
  row.append(discardBtn());
  sec.append(row);
  const notes = h(doc, 'div', 'act-notes');
  if (model.enabled && state !== 'setting-up' && state !== 'setup-failed') {
    const tab = "the project's Actions tab";
    const none = !(m.actions || []).length;
    notes.append(appendWithPageLinks(doc, h(doc, 'p', `hint ${none ? 'act-none' : 'act-edit'}`),
      none ? `This project has no actions yet. Add a Run or Test command on ${tab}.` : `Add or change actions on ${tab}.`,
      [[tab, projectActionsHref(m.projectKey)]]));
  }
  if (state !== 'setting-up' && state !== 'setup-failed') { const apps = appsNote(); if (apps) notes.append(apps); }
  if (state === 'ready' && setup.status === 'pending') notes.append(h(doc, 'p', 'hint', 'Setup runs before the first action.'));
  if (notes.childNodes.length) sec.append(notes);

  for (const s of mine.filter((x) => x.kind === 'service' && ACTIVE.has(x.status))) {
    const line = h(doc, 'div', 'act-row act-service');
    line.append(h(doc, 'span', 'act-label', withPort(labelOf(m, s), s)));
    const link = openLink(doc, s.url, portOf(s) != null ? `Open :${portOf(s)}` : 'Open');
    if (link) line.append(link);
    if (s.status !== 'ready' && !s.readyError) {
      const w = h(doc, 'span', 'act-starting'); w.append(spinner(doc), doc.createTextNode('Starting…')); line.append(w);
    } else if (s.startedAt) line.append(h(doc, 'span', 'act-uptime', `up ${formatUptime(now - s.startedAt)}`));
    if (s.readyError) line.append(h(doc, 'span', 'hint act-ready-error', s.readyError));
    sec.append(line);
  }
  const task = latest(mine.filter((s) => s.kind === 'task' && s.actionId !== '__setup' && TERMINAL.has(s.status)));
  if (state === 'task-result' && task) {
    const ok = task.exitCode === 0;
    sec.append(h(doc, 'p', `act-exit ${ok ? 'ok' : 'fail'}`, `${labelOf(m, task)} ${task.status} (exit ${task.exitCode ?? '?'})`));
  }
  const setupState = state === 'setting-up' || state === 'setup-failed';
  const shown = (setupState && latest(mine.filter((s) => s.actionId === '__setup'))) || latest(mine);
  if (shown && logs) sec.append(renderLog(doc, shown.instanceId, logs.get(shown.instanceId)));
  return sec;
}

function renderCheckoutTable(model, rows, { doc, handlers, pickable, picked, onPick, busy = null }) {
  if (!rows.length) return null;
  const live = model.finished !== false;
  const multi = pickable.length > 1;
  const canPick = new Set(pickable.map((m) => m.projectKey));
  const wrap = h(doc, 'div', 'table-wrap');
  const t = h(doc, 'table', 'table act-table');
  const thead = h(doc, 'thead');
  const hr = h(doc, 'tr');
  if (multi) {
    const th = h(doc, 'th', 'act-c-cb');
    const all = h(doc, 'input', 'act-cb');
    all.type = 'checkbox';
    all.setAttribute('aria-label', 'Select all changed projects');
    const n = pickable.filter((m) => picked.has(m.projectKey)).length;
    all.checked = n > 0 && n === pickable.length;
    all.indeterminate = n > 0 && n < pickable.length;
    all.disabled = !live || !pickable.length;
    all.addEventListener('change', () => {
      const next = new Set(picked);
      for (const m of pickable) { if (all.checked) next.add(m.projectKey); else next.delete(m.projectKey); }
      onPick(next);
    });
    th.append(all);
    hr.append(th);
  }
  hr.append(h(doc, 'th', null, 'Project'), h(doc, 'th', null, 'Branch'),
    h(doc, 'th', 'num', 'Files'), h(doc, 'th', 'num', 'Lines'), h(doc, 'th', 'act-c-end', 'State'));
  thead.append(hr);
  const tb = h(doc, 'tbody');
  for (const m of rows) {
    const tr = h(doc, 'tr');
    tr.dataset.member = m.projectKey;
    if (picked.has(m.projectKey)) tr.className = 'act-picked';
    if (multi) {
      const td = h(doc, 'td', 'act-c-cb');
      if (canPick.has(m.projectKey)) {
        const cb = h(doc, 'input', 'act-cb');
        cb.type = 'checkbox';
        cb.checked = picked.has(m.projectKey);
        cb.disabled = !live;
        cb.setAttribute('aria-label', `Check out ${m.projectName || m.projectKey}`);
        cb.addEventListener('change', () => {
          const next = new Set(picked);
          if (cb.checked) next.add(m.projectKey); else next.delete(m.projectKey);
          onPick(next);
        });
        td.append(cb);
      }
      tr.append(td);
    }
    const name = h(doc, 'td', 'table-main', m.projectName || m.projectKey);
    name.dataset.label = 'Project';
    const brTd = h(doc, 'td');
    brTd.dataset.label = 'Branch';
    if (m.branch) {
      const br = h(doc, 'code', 'act-branch', middleClip(m.branch, 44));
      br.title = m.branch;
      brTd.append(br, copyAct(doc, handlers, `Copy branch name of ${m.projectName || m.projectKey}`, 'branch name', m.branch, { cls: 'act-copy' }));
    } else brTd.append(h(doc, 'span', 'act-later', 'no branch'));
    const files = h(doc, 'td', 'num', count(m.files));
    files.dataset.label = 'Files';
    const lines = h(doc, 'td', 'num');
    lines.dataset.label = 'Lines';
    if (m.added == null && m.removed == null) lines.append('—');
    else lines.append(h(doc, 'span', 'diff-add', `+${m.added | 0}`), ' ', h(doc, 'span', 'diff-del', `−${m.removed | 0}`));
    const stTd = h(doc, 'td', 'act-c-end');
    stTd.dataset.label = 'State';
    const [text, cls, spin] = rowChip(m, busy?.has(`checkout:${m.projectKey}`) ? 'checking-out' : 'not-checked-out');
    const chip = h(doc, 'span', cls);
    if (spin) { const s = h(doc, 'span', 'act-spin'); s.setAttribute('aria-hidden', 'true'); chip.append(s); }
    chip.append(text);
    stTd.append(chip);
    if (live && m.heldBy && m.workMode !== 'folder') {
      stTd.append(button(doc, 'Use that folder', { size: 'sm', variant: 'quiet',
        title: 'Use the folder that already has this branch for this run. Worca never changes or deletes it.', onClick: () => handlers.onUseExisting?.(m.projectKey) }));
    }
    tr.append(name, brTd, files, lines, stTd);
    tb.append(tr);
  }
  t.append(thead, tb);
  wrap.append(t);
  return wrap;
}

function checkedOutRow(model, m, state, { doc, handlers, logs, queued, busy = null, now = Date.now(), collapsible = false, expanded = false, onToggle = null }) {
  const mine = instancesOf(model, m.projectKey);
  const needsEye = state === 'running' || state === 'setup-failed';
  const open = !collapsible || needsEye || expanded;
  const r = h(doc, 'div', 'act-wt-row');
  r.dataset.member = m.projectKey;
  r.dataset.state = state;
  const top = h(doc, 'div', 'act-wt-top');
  top.append(h(doc, 'span', 'act-wt-name', m.projectName || m.projectKey));
  if (m.added != null || m.removed != null) {
    const lines = h(doc, 'span', 'act-wt-lines');
    lines.append(h(doc, 'span', 'diff-add', `+${m.added | 0}`), ' ', h(doc, 'span', 'diff-del', `−${m.removed | 0}`));
    top.append(lines);
  }
  const dir = m.checkout?.worktreeDir || m.worktreeDir;
  if (dir) {
    const meta = h(doc, 'div', 'act-wt-meta');
    const p = h(doc, 'code', 'act-path', middleClip(dir, 64));
    p.title = dir;
    meta.append(p, copyAct(doc, handlers, `Copy folder path of ${m.projectName || m.projectKey}`, 'folder path', dir, { cls: 'act-copy' }));
    if (m.checkout?.external) meta.append(h(doc, 'span', 'badge act-linked', 'Your folder'));
    top.append(meta);
  }
  const [text, cls, spin] = rowChip(m, state);
  const chip = h(doc, 'span', `${cls} act-wt-chip`);
  if (spin) { const s = h(doc, 'span', 'act-spin'); s.setAttribute('aria-hidden', 'true'); chip.append(s); }
  const svc = mine.find((s) => s.kind === 'service' && ACTIVE.has(s.status));
  chip.append(state === 'running' && svc ? withPort('Running', svc) : text);
  top.append(chip);
  if (collapsible && !needsEye) {
    const t = button(doc, open ? 'Hide' : 'Show', { size: 'sm', variant: 'quiet', cls: 'act-wt-toggle',
      title: open ? `Hide the folder and actions of ${m.projectName || m.projectKey}` : `Show the folder and actions of ${m.projectName || m.projectKey}`, onClick: () => onToggle?.(m.projectKey) });
    t.setAttribute('aria-expanded', open ? 'true' : 'false');
    top.append(t);
  }
  r.append(top);
  if (!open) return r;

  const acts = h(doc, 'div', 'act-wt-acts');
  if (state === 'setting-up') {
    const est = model.members?.[0]?.projectKey === m.projectKey ? model.estimate?.lastSetupMs : null;
    r.append(setupStatus(doc, m, mine, est, now));
  } else if (state === 'setup-failed') {
    const s = m.checkout.setup || {};
    r.append(h(doc, 'p', 'hint act-exit fail', s.status === 'interrupted' ? 'Setup was interrupted.'
      : `Setup failed${s.exitCode != null ? ` (exit ${s.exitCode})` : ''}.`));
    if (model.enabled) acts.append(button(doc, 'Run setup again', { size: 'sm', variant: 'primary',
      title: m.setup ? `Run the setup command again: ${m.setup}` : 'Run the setup command again', onClick: () => handlers.onSetupAgain?.(m.projectKey) }));
  } else if (model.enabled) {
    for (const a of m.actions || []) {
      const liveSvc = a.kind === 'service' ? activeService(mine, a.id) : null;
      if (liveSvc) { acts.append(stopButton(doc, a.label, () => handlers.onStop?.(m.projectKey, a.id))); continue; }
      if (queued?.has(`${m.projectKey}:${a.id}`)) {
        const b = button(doc, 'Starts after setup', { size: 'sm', title: `${a.label} starts when the setup command finishes` });
        b.disabled = true; acts.append(b); continue;
      }
      const b = button(doc, a.label, { size: 'sm', variant: a.kind === 'service' ? 'primary' : null,
        title: actionTip(a), onClick: () => handlers.onStart?.(m.projectKey, a.id) });
      acts.append(busy?.has(`start:${m.projectKey}:${a.id}`) ? busyButton(b, 'Starting…') : b);
    }
    if ((m.checkout.setup || {}).status === 'skipped' && m.setup) {
      acts.append(button(doc, 'Run setup', { size: 'sm',
        title: `Run the project's setup command here: ${m.setup}`, onClick: () => handlers.onSetupAgain?.(m.projectKey) }));
    }
  }
  if (model.enabled && state !== 'setting-up' && state !== 'setup-failed') {
    const opens = (m.builtins || []).filter((b) => b.key !== 'copyCommand');
    if (opens.length) {
      if (acts.childNodes.length) acts.append(h(doc, 'span', 'act-sep'));
      for (const b of opens) acts.append(button(doc, b.label, { size: 'sm',
        title: builtinTip(b.key, b.label, m.checkout?.external ? 'your folder' : 'the checkout'), onClick: () => handlers.onBuiltin?.(m.projectKey, b.key) }));
    }
  }
  if (handlers.onDiff) acts.append(button(doc, 'Download patch', { size: 'sm', variant: 'quiet', cls: 'act-diff',
    title: 'Download a patch of the folder\'s uncommitted changes. Read-only: nothing in the folder is staged or changed.', onClick: (e) => handlers.onDiff?.(m.projectKey, e.currentTarget) }));
  const discard = m.checkout?.external
    ? button(doc, 'Unlink', { size: 'sm', variant: 'quiet', cls: 'act-discard',
      title: 'Stop using your folder for this run. Running services stop; the folder and its changes stay as they are.', onClick: () => handlers.onUnlink?.(m.projectKey) })
    : button(doc, 'Discard', { size: 'sm', variant: 'quiet', cls: 'act-discard',
      title: 'Delete the checkout folder. Running services stop, and uncommitted changes are saved as a patch first.', onClick: () => handlers.onDiscard?.([m.projectKey]) });
  acts.append(busy?.has(`discard:${m.projectKey}`) ? busyButton(discard, m.checkout?.external ? 'Unlinking…' : 'Discarding…') : discard);
  r.append(acts);

  for (const s of mine.filter((x) => x.kind === 'service' && ACTIVE.has(x.status))) {
    const line = h(doc, 'div', 'act-wt-svc');
    const link = openLink(doc, s.url, portOf(s) != null ? `Open :${portOf(s)}` : 'Open');
    if (link) line.append(link);
    if (s.status !== 'ready' && !s.readyError) {
      const w = h(doc, 'span', 'act-starting'); w.append(spinner(doc), doc.createTextNode('Starting…')); line.append(w);
    } else if (s.startedAt) line.append(h(doc, 'span', 'act-uptime', `up ${formatUptime(now - s.startedAt)}`));
    if (s.readyError) line.append(h(doc, 'span', 'hint act-ready-error', s.readyError));
    if (line.childNodes.length) r.append(line);
  }
  const setupState = state === 'setting-up' || state === 'setup-failed';
  const shown = (setupState && latest(mine.filter((s) => s.actionId === '__setup'))) || latest(mine);
  if (shown && logs) r.append(renderLog(doc, shown.instanceId, logs.get(shown.instanceId)));
  return r;
}

function renderUnchangedFold(doc, members) {
  const rest = members.filter((m) => !isChangedMember(m) && !m.checkout);
  if (!rest.length) return null;
  const named = rest.filter((m) => m.state !== 'no-branch');
  const noBranch = rest.length - named.length;
  const d = h(doc, 'details', 'act-fold');
  const s = h(doc, 'summary', null, `${plural(rest.length, 'project')} had no changes`);
  const body = h(doc, 'div', 'act-fold-body');
  const names = h(doc, 'div', 'act-fold-names');
  for (const m of named) names.append(h(doc, 'span', null, m.projectName || m.projectKey));
  if (noBranch) names.append(h(doc, 'span', null, `+${noBranch} with no branch`));
  body.append(names, h(doc, 'p', 'hint', 'Nothing to check out. Their branches have no commits and are left as they are.'));
  d.append(s, body);
  return d;
}

function renderCheckoutFoot(model, rows, { doc, handlers, pickable, picked, busy = null }) {
  const foot = h(doc, 'div', 'act-co-foot');
  if (model.finished === false) {
    foot.append(h(doc, 'p', 'hint', 'Check out is available once the run has finished.'));
    return foot;
  }
  if (pickable.length) {
    const chosen = pickable.filter((m) => picked.has(m.projectKey)).map((m) => m.projectKey);
    const only = pickable.length === 1 ? pickable[0] : null;
    const label = only ? `Check out ${only.projectName || only.projectKey}`
      : chosen.length === 0 ? 'Check out' : `Check out ${plural(chosen.length, 'project')}`;
    const go = button(doc, label, { size: 'sm', variant: 'primary',
      title: 'Put the chosen branches in folders of their own, then run each project\'s setup command', onClick: () => handlers.onCheckout?.(chosen.length ? chosen : only ? [only.projectKey] : []) });
    go.disabled = !only && chosen.length === 0;
    foot.append(pickable.some((m) => busy?.has(`checkout:${m.projectKey}`)) ? busyButton(go, 'Checking out…') : go);
  }
  if (rows.length) {
    const copyable = rows.filter((m) => m.copyCommand);
    if (copyable.length) {
      foot.append(copyAct(doc, handlers, 'Copy git commands', 'git commands', copyable.map((m) => m.copyCommand).join('\n\n'),
        { action: true, title: 'Copy the git commands that put these branches in your own clones' }));
    }
  }
  const picks = model.enabled ? (rows[0]?.builtins || model.members?.[0]?.builtins || []).filter((b) => b.key === 'editor' || b.key === 'terminal') : [];
  const apps = picks.map((b) => b.label);
  const parts = [];
  if (rows.length) parts.push(`Check out takes ${estimateText(model.estimate?.lastSetupMs, rows.some((m) => m.setup))} each.`);
  if (apps.length) parts.push(`Opens in ${apps.join(' and ')}. Change ${apps.length > 1 ? 'them' : 'it'} in Settings › Runs › Actions.`);
  if (parts.length) foot.append(appendWithPageLinks(doc, h(doc, 'p', 'hint act-apps'), parts.join(' ')));
  return foot;
}

export function renderActionsCard(model, { doc, handlers = {}, logs = null, queued = null, notice = null, picked = null, onPick = null,
  expanded = null, onExpand = null, busy = null, now = Date.now() } = {}) {
  const root = h(doc, 'div', 'act-view');
  if (notice) {
    const err = notice.kind === 'error' || notice.kind === 'err';
    const p = h(doc, 'p', `act-notice ${err ? 'err' : notice.kind === 'ok' ? 'ok' : ''}`.trim());
    p.setAttribute('role', err ? 'alert' : 'status');
    root.append(appendWithPageLinks(doc, p, notice.text));
  }
  const members = model.members || [];
  if (!model.workspace) {
    for (const m of members) root.append(memberCard(model, m, { doc, handlers, logs, queued, busy, now }));
    return root;
  }

  const changed = members.filter(isChangedMember);
  const pending = changed.filter((m) => !m.checkout);
  const out = members.filter((m) => m.checkout);
  const pickable = pending.filter((m) => m.workMode !== 'folder' && !m.heldBy);
  const picks = picked || defaultPicks(pending);
  const opened = expanded || new Set();
  const card = h(doc, 'section', 'card act-co');
  const head = h(doc, 'div', 'act-co-head');
  head.append(h(doc, 'h3', 'act-co-title', 'Check out the changes'));
  if (changed.length || out.length) {
    const t = model.totals || {};
    const bits = [`${changed.length} of ${plural(t.members ?? members.length, 'project')} changed`];
    if (t.files != null) bits.push(plural(t.files, 'file'));
    if (t.added != null || t.removed != null) bits.push(`+${t.added | 0} −${t.removed | 0}`);
    if (out.length) bits.push(`${out.length} checked out`);
    head.append(h(doc, 'p', 'act-co-sub', bits.join(' · ')));
  }
  card.append(head);

  if (!changed.length && !out.length) {
    const e = h(doc, 'div', 'act-co-empty');
    e.append(h(doc, 'p', null, 'No project changed in this run.'),
      h(doc, 'p', 'hint', `None of the ${plural(members.length, 'project')} has commits on its branch, so there is nothing to check out.`));
    card.append(e);
  } else {
    const table = renderCheckoutTable(model, pending, { doc, handlers, pickable, picked: picks, onPick: onPick || (() => {}), busy });
    if (table) card.append(table);
    if (out.length) {
      const wt = h(doc, 'div', 'act-wt');
      const collapsible = pending.length + out.length >= COLLAPSE_ROWS_AT;
      for (const m of out) {
        wt.append(checkedOutRow(model, m, memberViewState(m, model.instances || []), { doc, handlers, logs, queued, busy, now,
          collapsible, expanded: opened.has(m.projectKey), onToggle: onExpand }));
      }
      card.append(wt);
    }
    card.append(renderCheckoutFoot(model, pending, { doc, handlers, pickable, picked: picks, busy }));
  }

  const unchangedKeys = new Set(members.filter((m) => !isChangedMember(m)).map((m) => m.projectKey));
  for (const st of model.stacks || []) {
    const cur = (model.stackStates || []).find((x) => x.stackId === st.id);
    const busy = cur && ['starting', 'running'].includes(cur.status);
    const line = h(doc, 'div', 'act-row act-stack');
    line.append(h(doc, 'span', 'act-label', st.label || st.id));
    if (cur) line.append(h(doc, 'span', 'badge act-state', cur.status));
    if (busy) line.append(button(doc, 'Stop stack', { size: 'sm', variant: 'danger',
      title: 'Stop what this stack started, newest first', onClick: () => handlers.onStack?.(st.id, 'stop') }));
    else if (model.enabled && model.finished !== false) line.append(button(doc, 'Start stack', { size: 'sm', variant: 'primary',
      title: 'Start this stack\'s steps in order, each member checked out and set up first', onClick: () => handlers.onStack?.(st.id, 'start') }));
    const uses = new Set((st.steps || []).map((x) => x.member).filter((k) => unchangedKeys.has(k)));
    if (uses.size) line.append(h(doc, 'span', 'hint act-stack-uses', `also uses ${plural(uses.size, 'unchanged project')}`));
    if (cur?.error) line.append(h(doc, 'span', 'hint act-exit fail', cur.error));
    card.append(line);
  }

  const fold = renderUnchangedFold(doc, members);
  if (fold) card.append(fold);
  root.append(card);
  return root;
}

export function renderOverviewStrip(model, { doc, handlers = {} } = {}) {
  if (!model) return null;
  const members = (model.members || []).filter((m) => m.branch);
  if (!members.length) return null;
  const row = h(doc, 'div', 'act-row act-strip-row');
  const live = (model.instances || []).find((s) => s.kind === 'service' && ACTIVE.has(s.status));
  if (live) {
    row.append(h(doc, 'span', 'badge act-running', withPort('Running', live)));
    const link = openLink(doc, live.url, portOf(live) != null ? `Open :${portOf(live)}` : 'Open');
    if (link) row.append(link);
    row.append(button(doc, 'Stop', { size: 'sm', variant: 'danger',
      title: `Stop ${live.label || 'the service'} and free its port`, onClick: () => handlers.onStop?.(live.member, live.actionId) }));
  } else if (members.some((m) => m.checkout)) {
    row.append(h(doc, 'span', 'badge act-kept', 'Checked out'));
  } else {
    const changed = members.filter(isChangedMember);
    row.append(h(doc, 'span', 'act-label', 'Try the result in a local checkout.'));
    if (model.finished !== false && changed.length) {
      row.append(model.workspace
        ? button(doc, `Check out ${plural(changed.length, 'changed project')}`, { size: 'sm', variant: 'primary',
          title: 'Open the run\'s Actions tab and choose what to check out', onClick: () => handlers.onOpenTab?.() })
        : button(doc, 'Check out', { size: 'sm', variant: 'primary',
          title: 'Put this run\'s branch in a folder of its own, to try it', onClick: () => handlers.onCheckout?.() }));
    }
  }
  row.append(button(doc, 'Open tab ›', { size: 'sm', title: 'Open the run\'s Actions tab', onClick: () => handlers.onOpenTab?.() }));
  return row;
}

export function shipItTryState(model) {
  if (!model || model.finished === false) return null;
  const m = (model.members || []).find((x) => x.branch);
  if (!m) return null;
  return m.checkout ? 'strip' : 'checkout';
}

export function renderShipItStrip(model, { doc, handlers = {} } = {}) {
  if (shipItTryState(model) !== 'strip') return null;
  const m = model.members.find((x) => x.branch);
  const row = h(doc, 'div', 'act-row act-shipit');
  row.append(h(doc, 'span', 'act-label', 'Try it first'));
  const mine = instancesOf(model, m.projectKey);
  const live = activeService(mine);
  if (live) {
    const link = openLink(doc, live.url, portOf(live) != null ? `Open :${portOf(live)}` : 'Open');
    if (link) row.append(link);
  }
  if (model.enabled) {
    for (const a of m.actions || []) {
      if (a.kind === 'service' && activeService(mine, a.id)) continue;
      row.append(button(doc, a.label, { size: 'sm', title: actionTip(a), onClick: () => handlers.onStart?.(m.projectKey, a.id) }));
    }
    const editor = (m.builtins || []).find((b) => b.key === 'editor');
    if (editor) row.append(button(doc, editor.label, { size: 'sm',
      title: builtinTip('editor', editor.label), onClick: () => handlers.onBuiltin?.(m.projectKey, 'editor') }));
  }
  if (live) row.append(button(doc, 'Stop', { size: 'sm', variant: 'danger',
    title: `Stop ${live.label || 'the service'} and free its port`, onClick: () => handlers.onStop?.(live.member, live.actionId) }));
  return row;
}

export function renderRunningActionRows(services, { doc, titleOf = (s) => s.runId, onStop, onOpen, onBrowse, menu = false, now = Date.now() } = {}) {
  const list = (services || []).filter((s) => ACTIVE.has(s.status));
  if (!list.length) return null;
  const box = h(doc, 'div', 'act-rows');
  for (const s of list) {
    const row = h(doc, 'div', 'act-srow');
    row.dataset.instanceId = s.instanceId;
    const text = `${titleOf(s)} · ${withPort(s.label, s)}`;
    row.title = s.startedAt ? `${text} · up ${formatUptime(now - s.startedAt)}` : text;
    const openable = !!onOpen && s.histKey !== null;
    const name = h(doc, openable ? 'button' : 'span', 'act-srow-name', text);
    if (openable) { name.type = 'button'; name.addEventListener('click', () => onOpen(s)); }
    const tip = `Stop ${s.label || 'this service'} and free its port`;
    const stop = h(doc, 'button', 'act-stop');
    stop.type = 'button';
    stop.title = tip;
    stop.setAttribute('aria-label', tip);
    stop.append(stopGlyph(doc));
    stop.addEventListener('click', () => onStop?.(s));
    let browse = null;
    if (onBrowse && isSafeHref(s.url)) {
      const label = `Open ${s.label || 'this service'} in a Browser tab`;
      browse = h(doc, 'button', 'act-srow-open');
      browse.type = 'button';
      browse.title = label;
      browse.setAttribute('aria-label', label);
      browse.append(icon(doc, 'globe', 13));
      browse.addEventListener('click', () => onBrowse(s));
    }
    if (menu) {
      row.setAttribute('role', 'none');
      if (openable) name.setAttribute('role', 'menuitem');
      browse?.setAttribute('role', 'menuitem');
      stop.setAttribute('role', 'menuitem');
    }
    row.append(...[h(doc, 'span', 'pdot'), name, browse, stop].filter(Boolean));
    box.append(row);
  }
  return box;
}

export function historyActionBadges(p, running) {
  const out = [];
  const live = (running || []).find((s) => s.runId === p.id && s.kind === 'service' && ACTIVE.has(s.status));
  if (live) out.push({ text: withPort('Running', live), cls: 'badge act-running' });
  const members = p.checkout?.members || [];
  if (members.length) {
    out.push({ text: members.length === 1 ? 'Checked out' : `${members.length} checked out`, cls: 'badge act-kept' });
    const policy = members.map((x) => x.policy).find((x) => POLICY_TEXT[x]);
    if (policy) out.push({ text: `Kept · ${POLICY_TEXT[policy]}`, cls: 'badge act-kept' });
  }
  return out;
}

export async function releaseCheckout({ api, url, members, external = false, dir = '', confirm, refused }) {
  if (external) {
    if (!(await confirm({ title: 'Stop using this folder?', message: ['Running services stop first. ', { strong: dir || 'the folder' }, ' stays exactly as it is.'], confirmLabel: 'Unlink' }))) return null;
    return api('DELETE', url, { members });
  }
  if (!(await confirm({ title: 'Discard the checkout?', message: 'Running services stop first. Uncommitted changes are saved as a patch.', danger: true, confirmLabel: 'Discard' }))) return null;
  let r = await api('DELETE', url, { members });
  if (!r.ok && r.data?.code === 'SNAPSHOT_FAILED') {
    if (!(await confirm({ title: 'Saving the uncommitted changes failed', message: r.data.error || 'Discard anyway? Uncommitted changes in the checkout will be lost.', danger: true, confirmLabel: 'Discard anyway' }))) { await refused?.(); return null; }
    r = await api('DELETE', url, { members, force: true });
  }
  return r;
}

export function createActionsController({ runId, scopeQuery, api, ws, host, doc, confirm, navigate, onModel, downloadPatch }) {
  const st = { model: null, dead: false, lastSeq: new Map(), logs: new Map(), queued: new Set(), subscribed: new Set(), notice: null,
    picked: null, expanded: new Set(), busy: new Map(), ticker: null };
  const base = `/api/runs/${encodeURIComponent(runId)}`;
  const q = scopeQuery ? `?${scopeQuery}` : '';
  const prefix = `act:${runId}:`;
  const instanceIdOf = (member, actionId) => `${prefix}${member}:${actionId}`;

  function subscribe(instanceId) {
    if (st.subscribed.has(instanceId)) return;
    st.subscribed.add(instanceId);
    ws?.send({ type: 'subscribe', instanceId });
  }
  function render() {
    if (st.dead || !st.model) return;
    const pending = (st.model.members || []).filter((m) => isChangedMember(m) && !m.checkout);
    if (st.picked === null) st.picked = defaultPicks(pending);
    for (const k of [...st.picked]) if (!pending.some((m) => m.projectKey === k)) st.picked.delete(k);
    const busy = new Set([...st.busy].filter(([, shown]) => shown).map(([k]) => k));
    host.replaceChildren(renderActionsCard(st.model, { doc, handlers, logs: st.logs, queued: st.queued, notice: st.notice,
      picked: st.picked, onPick: (next) => { st.picked = next; render(); },
      expanded: st.expanded,
      onExpand: (k) => { if (st.expanded.has(k)) st.expanded.delete(k); else st.expanded.add(k); render(); }, busy }));
    const ticking = !!host.querySelector('.act-elapsed');
    if (ticking && !st.ticker) st.ticker = setInterval(tickElapsed, 1000);
    else if (!ticking && st.ticker) { clearInterval(st.ticker); st.ticker = null; }
  }
  function tickElapsed() {
    for (const el of host.querySelectorAll('.act-elapsed')) el.textContent = formatUptime(Date.now() - Number(el.dataset.since));
  }
  async function busyWhile(keys, fn, { showNow = true } = {}) {
    if (!keys.length || keys.some((k) => st.busy.has(k))) return undefined;
    for (const k of keys) st.busy.set(k, showNow);
    if (showNow) render();
    const show = () => { for (const k of keys) if (st.busy.has(k)) st.busy.set(k, true); render(); };
    try { return await fn(show); } finally { for (const k of keys) st.busy.delete(k); render(); }
  }
  const memberKeys = (what, members) => (members || (st.model?.members || []).filter((m) => m.branch && !m.checkout).map((m) => m.projectKey))
    .map((pk) => `${what}:${pk}`);
  function fail(r) { st.notice = { text: r.data?.error || `Request failed (${r.status})`, kind: 'error' }; render(); }
  function upsert(snap) {
    if (!st.model || !snap?.instanceId) return;
    const list = st.model.instances || (st.model.instances = []);
    const i = list.findIndex((s) => s.instanceId === snap.instanceId);
    if (i >= 0) list[i] = snap; else list.push(snap);
  }

  async function refresh() {
    if (st.dead) return;
    const r = await api('GET', `${base}/actions${q}`);
    if (st.dead) return;
    if (!r.ok) { if (!st.model) host.replaceChildren(h(doc, 'p', 'hint act-hint', r.data?.error || 'Could not load actions.')); return; }
    st.model = r.data;
    for (const s of st.model.instances || []) subscribe(s.instanceId);
    for (const key of [...st.queued]) {
      const m = (st.model.members || []).find((x) => key.startsWith(`${x.projectKey}:`));
      const waiting = m && (m.setupQueued || m.checkout?.setup?.status === 'running');
      if (!waiting && !(st.model.instances || []).some((s) => ACTIVE.has(s.status) && `${s.member}:${s.actionId}` === key)) st.queued.delete(key);
    }
    onModel?.(st.model);
    render();
  }
  const after = async (r) => {
    if (!r.ok && (r.data?.code === 'BRANCH_CHECKED_OUT' || r.data?.code === 'NOT_AFFECTED')) { st.notice = null; await refresh(); return undefined; }
    if (!r.ok) return fail(r);
    st.notice = null; await refresh(); return r;
  };
  const released = (external, r) => ({ kind: 'ok', text: external ? 'Folder unlinked. The folder stays as it was.'
    : `Checkout discarded. ${(r.data?.patches || []).length ? `Uncommitted changes were saved as a patch: ${r.data.patches.join(', ')}` : 'Nothing uncommitted needed saving.'}` });

  const handlers = {
    onCheckout: async (members) => busyWhile(memberKeys('checkout', members),
      async () => after(await api('POST', `${base}/checkout${q}`, members ? { members } : {}))),
    onUseExisting: async (member, { then = null } = {}) => {
      const m = (st.model?.members || []).find((x) => x.projectKey === member);
      const ok = await confirm({ title: then ? `Open ${then.label} in your folder?` : 'Use the folder that has this branch?',
        message: ['Worca will use ', { strong: m?.heldBy || 'that folder' }, ' for this run: ',
          then ? `${then.label} opens there, and so do` : 'Terminal, Finder and', ' the project\'s actions. It is your folder, so Worca never deletes or changes it, and setup does not run there by itself. Unlink stops using it.'],
        confirmLabel: then ? `Use it and open ${then.label}` : 'Use this folder' });
      if (!ok) return;
      const r = await after(await api('POST', `${base}/checkout${q}`, { members: [member], useExisting: true }));
      if (r?.ok && then) await handlers.onBuiltin(member, then.key);
    },
    onUnlink: async (member) => busyWhile([`discard:${member}`], async (show) => {
      const m = (st.model?.members || []).find((x) => x.projectKey === member);
      const r = await releaseCheckout({ api: (...a) => { show(); return api(...a); }, url: `${base}/checkout${q}`, members: [member], external: true,
        dir: m?.checkout?.worktreeDir || 'the folder', confirm });
      if (r && (await after(r))?.ok) st.notice = released(true, r);
    }, { showNow: false }),
    onDiscard: async (members) => busyWhile(memberKeys('discard', members), async (show) => {
      const r = await releaseCheckout({ api: (...a) => { show(); return api(...a); }, url: `${base}/checkout${q}`, members, confirm, refused: () => refresh() });
      if (r && (await after(r))?.ok) st.notice = released(false, r);
    }, { showNow: false }),
    ...(downloadPatch ? { onDiff: async (member, btnEl) => {
      const m = (st.model?.members || []).find((x) => x.projectKey === member);
      const qs = new URLSearchParams(scopeQuery || '');
      if (member) qs.set('member', member);
      await downloadPatch({ url: `${base}/checkout/diff?${qs}`, branch: m?.branch || runId, btn: btnEl });
    } } : {}),
    onStart: async (member, actionId) => busyWhile([`start:${member}:${actionId}`], async () => {
      const r = await api('POST', `${base}/actions/${encodeURIComponent(actionId)}/start${q}`, { member });
      if (!r.ok) return fail(r);
      st.notice = null;
      if (r.status === 202) {
        st.queued.add(`${member}:${actionId}`);
        subscribe(r.data?.instanceId || instanceIdOf(member, actionId));
      } else {
        upsert(r.data);
        if (r.data?.instanceId) subscribe(r.data.instanceId);
      }
      return undefined;
    }),
    onStop: async (member, actionId) => after(await api('POST', `${base}/actions/${encodeURIComponent(actionId)}/stop${q}`, { member })),
    onBuiltin: async (member, key) => { const r = await api('POST', `${base}/builtins/${encodeURIComponent(key)}${q}`, { member }); if (!r.ok) fail(r); },
    onOpenBeforeCheckout: async (member, key, label) => {
      const m = (st.model?.members || []).find((x) => x.projectKey === member);
      if (m?.heldBy) return handlers.onUseExisting(member, { then: { key, label } });
      const ok = await confirm({ title: `Check out to open ${label}?`,
        message: [`${label} opens the run's checkout, which doesn't exist yet. Worca checks out `,
          m?.branch ? { strong: m.branch } : "the run's branch", ` first (a few seconds), then opens ${label}.`,
          ...(m?.setup ? [' Then the setup command runs: ', { strong: m.setup }] : [])],
        confirmLabel: `Check out and open` });
      if (!ok) return;
      const r = await busyWhile([`checkout:${member}`], async () => after(await api('POST', `${base}/checkout${q}`, { members: [member] })));
      if (r?.ok) await handlers.onBuiltin(member, key);
    },
    onSetupAgain: async (member) => {
      const r = await api('POST', `${base}/setup${q}`, { member });
      if (!r.ok) return fail(r);
      if (r.data?.instanceId) subscribe(r.data.instanceId);
      await refresh();
    },
    onCopyFailed: (what, text) => {
      st.notice = { text: `Could not copy the ${what}. Copy it from here: ${text}`, kind: 'error' };
      render();
    },
    onStack: async (stackId, op) => after(await api('POST', `${base}/stacks/${encodeURIComponent(stackId)}/${op === 'stop' ? 'stop' : 'start'}${q}`, {})),
  };

  function onFrame(msg) {
    if (st.dead || !msg || typeof msg.instanceId !== 'string' || !msg.instanceId.startsWith(prefix)) return;
    if (Number.isInteger(msg.seq)) {
      if (msg.seq <= (st.lastSeq.get(msg.instanceId) ?? -Infinity)) return;
      st.lastSeq.set(msg.instanceId, msg.seq);
    }
    if (msg.type === 'action-line') {
      const line = { stream: msg.stream || 'out', text: String(msg.text ?? '') };
      const tail = st.logs.get(msg.instanceId) || [];
      tail.push(line);
      if (tail.length > LOG_TAIL) tail.splice(0, tail.length - LOG_TAIL);
      st.logs.set(msg.instanceId, tail);
      const pre = [...host.querySelectorAll('pre.act-log')].find((x) => x.dataset.instanceId === msg.instanceId);
      if (pre) {
        pre.append(logLine(doc, line));
        while (pre.childNodes.length > LOG_TAIL) pre.firstChild.remove();
      }
      return;
    }
    if (msg.type === 'action-status') {
      if (msg.snapshot) {
        upsert(msg.snapshot);
        subscribe(msg.snapshot.instanceId);
        st.queued.delete(`${msg.snapshot.member}:${msg.snapshot.actionId}`);
      } else st.queued.delete(msg.instanceId.slice(prefix.length));
      if (typeof msg.error === 'string' && msg.error) st.notice = { text: msg.error, kind: 'error' };
      render();
    }
  }

  function destroy() { st.dead = true; if (st.ticker) clearInterval(st.ticker); st.ticker = null; host.replaceChildren(); }

  return { runId, refresh, onFrame, destroy };
}
