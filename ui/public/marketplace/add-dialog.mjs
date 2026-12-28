import { createDialog } from '../design-system/layers.mjs';
import { kindTile, glyphTile, pluginIconKind, kindCounts, addsSummary, secretsSummary, chip } from './kinds.mjs';
import { buildCatalog } from './catalog.mjs';
import { displayUrl, isLocalPath, marketplaceNotes, renderNotes, renderDisclosure } from './marketplaces-view.mjs';
import { renderNeedsGit } from '../plugins-view.mjs';
import { fieldError, clearFieldErrors } from '../feedback.mjs';
import { button, h as el } from '../dom.mjs';
import { icon } from '../icons.mjs';
import { plural } from '../../../src/shared/text.mjs';

export const ADD_POLL_MS = 2000;
export const PHASES = Object.freeze(['resolving', 'fetching', 'reading', 'checking']);
export function phaseLines(job) {
  const at = job.phase === 'saved' ? PHASES.length : Math.max(0, PHASES.indexOf(job.phase));
  const state = (i) => (i < at ? 'done' : i === at ? 'current' : 'pending');
  return [
    { state: state(0), text: 'Found', value: displayUrl(job.resolvedUrl || job.url) },
    { state: state(1), text: 'Fetched', value: job.sha ? String(job.sha).slice(0, 7) : '' },
    { state: state(2), text: 'Reading plugins…', value: '' },
    { state: state(3), text: 'Checking what each plugin asks for', value: '' },
  ];
}

const sha7 = (sha) => (typeof sha === 'string' && sha ? sha.slice(0, 7) : '');
const reach = (job) => (!job ? -1 : job.state === 'done' || job.state === 'error' ? PHASES.length + 1
  : job.phase === 'saved' ? PHASES.length : Math.max(0, PHASES.indexOf(job.phase)));

export function createAddMarketplaceDialog({ doc, win, deps, page, focusMarketplace,
  timers = { set: (fn, ms) => win.setInterval(fn, ms), clear: (h) => win.clearInterval(h) } }) {
  let ui = null;
  let session = null;
  let poll = null;

  const make = (tag, cls, text) => el(doc, tag, cls, text);
  const sep = () => { const s = make('span', null, '·'); s.setAttribute('aria-hidden', 'true'); return s; };
  const stopPoll = () => { if (poll != null) { timers.clear(poll); poll = null; } };
  win.addEventListener('hashchange', () => {
    if (ui && !String(win.location?.hash ?? '').startsWith('#marketplace')) ui.dlg.close();
  });

  function build() {
    const d = createDialog({ doc, win, width: 'lg', kind: 'form', onClose: () => {
      if (ui?.dlg !== d) return;
      stopPoll();
      session = null;
      ui = null;
      (doc.querySelector('#mk-root .mk-head-actions .mk-add-mkt') || doc.querySelector('#mk-root a.mk-tab[aria-current="page"]'))?.focus();
    } });
    d.panel.dataset.kind = 'add-marketplace';
    d.panel.setAttribute('aria-labelledby', 'mk-add-title');
    const title = make('h2', 'section-title', 'Add marketplace');
    title.id = 'mk-add-title';
    const close = button(doc, null, { variant: 'quiet', cls: 'btn-icon mk-dlg-close' });
    close.setAttribute('aria-label', 'Close');
    close.append(icon(doc, 'x', 16));
    close.addEventListener('click', () => d.close());
    const field = make('div', 'field mk-add-field');
    const label = make('label', null, 'Repository or folder');
    label.htmlFor = 'mk-add-url';
    const input = make('input', 'input');
    input.id = 'mk-add-url';
    input.type = 'text';
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.placeholder = 'owner/repo, GitHub URL or folder';
    input.dataset.autofocus = '';
    field.append(label, input);
    const more = make('div', 'mk-add-more');
    const moreBody = make('div', 'field mk-add-branch-field');
    moreBody.id = 'mk-add-more-body';
    const branchLabel = make('label', null, 'Branch');
    branchLabel.htmlFor = 'mk-add-branch';
    const branch = make('input', 'input');
    branch.id = 'mk-add-branch';
    branch.type = 'text';
    branch.spellcheck = false;
    branch.autocomplete = 'off';
    moreBody.append(branchLabel, branch, make('p', 'hint', 'Leave empty to follow the default branch.'));
    const disc = renderDisclosure(doc, 'More options', moreBody);
    more.append(disc, moreBody);
    const git = make('div', 'mk-add-git');
    const progress = make('ol', 'mk-progress');
    progress.setAttribute('aria-label', 'Progress');
    progress.setAttribute('aria-live', 'polite');
    const secondary = button(doc, null, { variant: 'quiet', cls: 'mk-add-secondary' });
    const primary = button(doc, null, { variant: 'primary', cls: 'mk-add-primary' });
    const u = { dlg: d, title, tile: kindTile(doc, 'mkt', { size: 'md' }), field, input, more, branch, disc, moreBody, git, progress, secondary, primary,
      view: 'idle', onPrimary: null, onSecondary: null };
    d.replace({ head: [u.tile, title, close], body: [field, more, git], foot: [secondary, primary] });
    input.addEventListener('input', () => { if (u.view !== 'adding') paintIdle(u); });
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing || primary.disabled) return;
      e.preventDefault();
      primary.click();
    });
    primary.addEventListener('click', () => { if (!primary.disabled) u.onPrimary?.(); });
    secondary.addEventListener('click', () => u.onSecondary?.());
    return u;
  }

  function frame(u, view, { kind, title = 'Add marketplace', ok = false }) {
    u.view = view;
    u.dlg.panel.dataset.state = view === 'exists' ? 'error' : view;
    u.dlg.setKind(kind);
    u.title.textContent = title;
    const want = ok ? 'mk-t-ok' : 'mk-t-mkt';
    if (!u.tile.classList.contains(want)) {
      const tile = ok ? glyphTile(doc, 'check', 'n', { size: 'md' }) : kindTile(doc, 'mkt', { size: 'md' });
      if (ok) tile.classList.replace('mk-t-n', 'mk-t-ok');
      u.tile.replaceWith(tile);
      u.tile = tile;
    }
  }

  function formBody(u, extra = null) {
    const b = u.dlg.body;
    if (u.field.parentNode !== b) b.replaceChildren(u.field, u.more, u.git);
    for (const n of [...b.children]) if (n !== u.field && n !== u.more && n !== u.git && n !== extra) n.remove();
    if (extra && extra.parentNode !== b) b.append(extra);
  }

  function foot(u, secondary, content, { disabled = false, busy = false } = {}) {
    if (secondary == null) u.secondary.remove();
    else {
      u.secondary.textContent = secondary;
      if (u.secondary.parentNode !== u.dlg.foot) u.dlg.foot.prepend(u.secondary);
    }
    u.primary.replaceChildren(...content);
    u.primary.disabled = !!disabled;
    u.primary.classList.toggle('is-busy', !!busy);
    if (busy) { u.primary.dataset.fbState = 'busy'; u.primary.setAttribute('aria-busy', 'true'); }
    else { delete u.primary.dataset.fbState; u.primary.removeAttribute('aria-busy'); }
  }

  const cancel = (u) => () => u.dlg.close();

  const branchOf = (u) => u.branch.value.trim();
  const openMore = (u) => { if (u.disc.getAttribute('aria-expanded') !== 'true') u.disc.click(); };
  function paintIdle(u) {
    u.input.readOnly = false;
    u.branch.readOnly = false;
    u.git.replaceChildren();
    formBody(u);
    frame(u, 'idle', { kind: 'form' });
    foot(u, 'Cancel', ['Add'], { disabled: !u.input.value.trim() });
    u.onSecondary = cancel(u);
    u.onPrimary = () => { const url = u.input.value.trim(); if (url) void submit(url, branchOf(u)); };
  }

  function paintLines(u, job) {
    const lines = phaseLines(job);
    const sig = JSON.stringify(lines.map((l) => [l.state, l.text, l.value]));
    if (u.linesSig === sig) return;
    u.linesSig = sig;
    u.progress.replaceChildren(...lines.map((l) => {
      const li = make('li', 'mk-phase');
      li.dataset.state = l.state;
      if (l.state === 'done') li.append(icon(doc, 'check', 14));
      else {
        const mark = make('span', l.state === 'current' ? 'mk-phase-spin' : 'mk-phase-dot');
        mark.setAttribute('aria-hidden', 'true');
        li.append(mark);
        if (l.state === 'current') li.setAttribute('aria-current', 'step');
      }
      li.append(doc.createTextNode(l.text));
      if (l.value) li.append(doc.createTextNode(' '), make('span', 'mk-mono', l.value));
      return li;
    }));
  }

  function paintAdding(u, job) {
    frame(u, 'adding', { kind: 'decision' });
    u.input.readOnly = true;
    u.branch.readOnly = true;
    u.git.replaceChildren();
    paintLines(u, job);
    formBody(u, u.progress);
    const spin = make('span', 'btn-spin');
    spin.setAttribute('aria-hidden', 'true');
    foot(u, 'Cancel', [spin, 'Adding…'], { disabled: true, busy: true });
    u.onSecondary = cancel(u);
    u.onPrimary = null;
  }

  function paintExists(u, existing) {
    frame(u, 'exists', { kind: 'form' });
    u.input.readOnly = false;
    u.branch.readOnly = false;
    u.git.replaceChildren();
    const msg = make('div', 'mk-wash mk-add-msg');
    msg.setAttribute('role', 'alert');
    const text = make('span', 'mk-wash-text', 'Already added as ');
    text.append(make('b', null, existing.name || existing.id));
    msg.append(icon(doc, 'check', 16), text);
    if (branchOf(u)) msg.append(make('span', 'mk-meta', ' Change its branch from the ⋯ menu on its card.'));
    const known = (page.state?.marketplaces || []).find((m) => m?.id === existing.id);
    if (known?.builtin) msg.append(chip(doc, 'built', 'Built-in'));
    formBody(u, msg);
    foot(u, 'Cancel', ['Open it', icon(doc, 'chevron', 14)]);
    u.onSecondary = cancel(u);
    u.onPrimary = () => {
      u.dlg.close();
      focusMarketplace(existing.id);
      if (!known) void page.load({ background: true });
    };
    u.dlg.markClean();
    u.primary.focus();
  }

  function paintBad(u, text, detail = null) {
    frame(u, 'error', { kind: 'form' });
    u.input.readOnly = false;
    u.branch.readOnly = false;
    u.git.replaceChildren();
    const msg = make('div', 'mk-wash mk-wash-bad mk-add-msg');
    msg.setAttribute('role', 'alert');
    const body = make('div', 'mk-add-msg-body');
    const line = make('span', 'mk-wash-text');
    line.append(...[].concat(text));
    body.append(line);
    if (detail) body.append(make('span', 'mk-mono mk-add-msg-detail', detail));
    msg.append(icon(doc, 'alert', 16), body);
    formBody(u, msg);
    foot(u, 'Cancel', [icon(doc, 'refresh', 14), 'Try again']);
    u.onSecondary = cancel(u);
    u.onPrimary = () => { const url = u.input.value.trim(); if (url) void submit(url, branchOf(u)); };
    u.input.focus();
  }

  function paintGitMissing(u) {
    paintIdle(u);
    u.git.replaceChildren(renderNeedsGit(doc));
    u.input.focus();
  }

  function pluginRow(kindIcon, name, version) {
    const li = make('li', 'mk-list-row mk-prow');
    li.dataset.name = name;
    const main = make('div', 'mk-row-main mk-prow-main');
    main.append(make('span', 'mk-row-title mk-prow-name', name), make('span', 'mk-meta mk-ver mk-prow-ver', String(version ?? '')));
    li.append(kindTile(doc, kindIcon, { size: 'sm' }), main);
    return { li, main };
  }

  function paintResult(u, m) {
    const name = m.name || m.id;
    frame(u, 'result', { kind: 'decision', title: `Added ${name}`, ok: true });
    const items = buildCatalog([m], page.state?.plugins);
    const n = items.length;
    const meta = make('div', 'mk-add-meta');
    meta.append(icon(doc, isLocalPath(m.url) ? 'folder' : 'git', 14), make('span', 'mk-mono mk-add-path', displayUrl(m.url)));
    const sha = sha7(m.lastSync?.sha);
    if (sha) meta.append(make('span', 'mk-mono', `@ ${sha}`));
    meta.append(sep(), make('span', null, plural(n, 'plugin')));
    const parts = [meta];
    if (n) {
      const ul = make('ul', 'mk-list mk-plist');
      ul.setAttribute('aria-label', 'Plugins in this marketplace');
      for (const item of items) {
        const { li, main } = pluginRow(item.iconKind, item.name, item.entry?.version ?? item.version ?? '');
        const adds = addsSummary(item.counts);
        if (adds) main.append(chip(doc, 'n', adds));
        const secrets = secretsSummary(item.secrets);
        if (secrets) main.append(chip(doc, 'n', secrets, { icon: 'key' }));
        const k = Array.isArray(item.entry?.notes) ? item.entry.notes.length : 0;
        if (k) main.append(chip(doc, 'warn', plural(k, 'note'), { icon: 'alert' }));
        if (item.installed) li.append(chip(doc, 'ok', 'Installed', { icon: 'check' }));
        else {
          const install = button(doc, 'Install', { size: 'sm', cls: 'mk-prow-install' });
          install.setAttribute('aria-label', `Install ${item.name}`);
          install.addEventListener('click', () => {
            u.dlg.close();
            page.act('openPlugin', (page.state?.catalog || []).find((i) => i?.key === item.key) || item);
          });
          li.append(install);
        }
        ul.append(li);
      }
      parts.push(ul);
    }
    const notes = marketplaceNotes(m);
    if (notes.length) {
      const body = renderNotes(doc, notes, 'mk-add-notes');
      parts.push(renderDisclosure(doc, notes.length === 1 ? '1 note from the manifest' : `${notes.length} notes from the manifest`, body), body);
    }
    u.dlg.body.replaceChildren(...parts);
    foot(u, 'Add another', [n >= 2 ? `Browse these ${n} plugins` : n === 1 ? 'Browse 1 plugin' : 'Done']);
    u.onSecondary = () => {
      u.input.value = '';
      u.branch.value = '';
      clearFieldErrors(u.field);
      clearFieldErrors(u.moreBody);
      paintIdle(u);
      u.dlg.markClean();
      u.input.focus();
    };
    u.onPrimary = () => { u.dlg.close(); if (n) page.act('browse', { from: m.id }); };
    u.dlg.markClean();
    u.primary.focus();
  }

  function paintLinked(u, plugin, notice) {
    const row = (page.state?.plugins || []).find((p) => p?.name === plugin.name);
    const counts = kindCounts(row || {});
    frame(u, 'linked', { kind: 'decision', title: `Added ${plugin.name}`, ok: true });
    const meta = make('div', 'mk-add-meta');
    meta.append(icon(doc, 'folder', 14), make('span', 'mk-mono mk-add-path', String(plugin.dir ?? '')));
    const ul = make('ul', 'mk-list mk-plist');
    const { li, main } = pluginRow(pluginIconKind(counts), plugin.name, row?.version ?? '');
    main.append(chip(doc, 'n', 'linked', { icon: 'link' }));
    const adds = addsSummary(counts);
    if (adds) main.append(chip(doc, 'n', adds));
    ul.append(li);
    u.dlg.body.replaceChildren(meta, ul);
    if (notice) u.dlg.body.append(make('p', 'mk-add-note', String(notice)));
    foot(u, null, ['Done']);
    u.onSecondary = null;
    u.onPrimary = () => u.dlg.close();
    u.dlg.markClean();
    u.primary.focus();
  }

  async function pollOnce(s) {
    if (session !== s || !s.jobId || s.polling) return;
    s.polling = true;
    let r;
    try { r = await deps.api('GET', `/api/marketplaces/jobs/${encodeURIComponent(s.jobId)}`); } finally { s.polling = false; }
    if (session !== s || !s.jobId || !ui) return;
    if (r?.ok && r.data?.job) onJob(r.data.job);
    else if (r?.status === 404) { s.jobId = null; stopPoll(); paintBad(ui, r.data?.error || 'add failed'); }
  }

  async function submit(url, branch = '') {
    if (!ui) return;
    const s = { jobId: null, url, early: new Map(), shown: null };
    session = s;
    stopPoll();
    clearFieldErrors(ui.field);
    clearFieldErrors(ui.moreBody);
    paintAdding(ui, { url, phase: 'resolving' });
    ui.secondary.focus();
    const r = await deps.api('POST', '/api/marketplaces', { url, progress: true, ...(branch ? { branch } : {}) });
    if (session !== s || !ui) return;
    const early = s.early;
    s.early = null;
    const data = r?.data || {};
    if (r?.status === 202 && data.jobId) {
      s.jobId = data.jobId;
      const seen = early.get(data.jobId);
      const first = reach(seen) > reach(data.job) ? seen : data.job;
      if (first) onJob(first);
      if (session === s && s.jobId) poll = timers.set(() => pollOnce(s), ADD_POLL_MS);
    } else if (r?.ok && data.linked) {
      await page.load();
      if (session === s && ui) paintLinked(ui, data.plugin || {}, data.notice);
    } else if (r?.ok && data.marketplace) {
      await page.load();
      if (session === s && ui) paintResult(ui, data.marketplace);
    } else if (r?.status === 409 && data.code === 'EXISTS' && data.existing?.id) paintExists(ui, data.existing);
    else if (r?.status === 409 && data.code === 'GIT_MISSING') paintGitMissing(ui);
    else if (r?.status === 400) {
      paintIdle(ui);
      if (branch && /branch/i.test(String(data.error || ''))) { openMore(ui); fieldError(ui.branch, data.error); ui.branch.focus(); }
      else fieldError(ui.input, data.error || 'add failed');
    }
    else paintBad(ui, data.error || 'add failed');
  }

  function branchFailure(job) {
    if (!ui?.branch.value.trim()) return false;
    const text = String(job.error || '');
    if (job.code === 'BAD_REQUEST') return /branch/i.test(text);
    return job.code === 'SYNC_FAILED' && /\bbranch\b.*\bnot found\b|\binvalid branch\b/i.test(text);
  }

  function onJob(job) {
    const s = session;
    if (!s || !ui || !job) return;
    if (!s.jobId) {
      if (s.early && job.id && reach(job) > reach(s.early.get(job.id))) s.early.set(job.id, job);
      return;
    }
    if (job.id !== s.jobId) return;
    if (job.state !== 'done' && job.state !== 'error') {
      if (ui.view === 'adding' && reach(job) >= reach(s.shown)) { s.shown = job; paintLines(ui, job); }
      return;
    }
    s.jobId = null;
    stopPoll();
    if (job.state === 'done') {
      void page.load().then(() => {
        if (session !== s || !ui) return;
        if (job.marketplace) paintResult(ui, job.marketplace);
        else paintBad(ui, 'add failed');
      });
    } else if (branchFailure(job)) {
      paintIdle(ui);
      openMore(ui);
      fieldError(ui.branch, job.error);
      ui.branch.focus();
    } else if (job.code === 'EXISTS' && job.existing?.id) paintExists(ui, job.existing);
    else if (job.code === 'GIT_MISSING') paintGitMissing(ui);
    else if (job.code === 'UNREACHABLE' || job.code === 'SYNC_FAILED') paintBad(ui, ['Can’t reach ', make('span', 'mk-mono', displayUrl(job.resolvedUrl || job.url))], job.error || null);
    else paintBad(ui, job.error || 'add failed');
  }

  function open({ url = '', opener = null } = {}) {
    if (ui) ui.dlg.close();
    const u = build();
    ui = u;
    u.input.value = String(url ?? '');
    paintIdle(u);
    u.dlg.open(opener || doc.activeElement);
    const first = u.input.value.trim();
    if (first) void submit(first, branchOf(u));
    return undefined;
  }

  return {
    open,
    onJob,
    isOpen: () => !!ui && ui.dlg.isOpen(),
    close: () => { ui?.dlg.close(); },
  };
}
