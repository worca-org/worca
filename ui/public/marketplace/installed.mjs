import { withButton } from '../feedback.mjs';
import { kindCounts, pluginIconKind } from './kinds.mjs';
import { createDialog, LAYER_CLOSED } from '../design-system/layers.mjs';
import { dialogOpen, typedSince } from '../modal-guard.mjs';
import { updatesChip } from './page.mjs';
import { needsReview } from '../../../src/shared/plugin-access.mjs';
import { updatable, unlisted, goesAway, removeChanges, usedByRow, usedByNote, leftoverIconKind, policyItems } from './installed-model.mjs';
import { renderInstalledHeader, renderInstalledTab } from './installed-view.mjs';
import { renderRemoveDialog, renderBlockedDialog, renderPurgeDialog, renderRemoveAllDialog } from './remove-view.mjs';

const enc = encodeURIComponent;

export function createInstalledTab({ doc, win, page, deps }) {
  const rowOf = (name) => (page.state.plugins || []).find((p) => p.name === name) || null;
  const fail = (title) => deps.notify({ tone: 'err', title });
  const changed = async () => { deps.invalidateAgentCaches?.(); await page.load(); };
  const preview = (name) => deps.api('POST', `/api/plugins/${enc(name)}/update`, {}, { asks: true });
  const gitMissing = (r) => !r.ok && r.data?.code === 'GIT_MISSING';
  const review = (name, ...o) => { if (!dialogOpen(doc)) page.act('openUpdateReview', [name], ...o); };
  const upToDate = (p) => !!p.candidateSha && (p.candidateSha === p.pinnedSha || (Array.isArray(p.commits) && !p.commits.length && !String(p.diffstat ?? '').trim()));

  const iconOf = (row) => pluginIconKind(kindCounts(row || {}));
  let dlg = null;
  let cur = null;
  let opening = 0;
  function paint(kind, parts) {
    dlg.panel.dataset.kind = kind;
    dlg.replace({ head: parts.head, body: parts.body, foot: parts.foot });
  }
  function openDialog(kind, parts, context) {
    const d = createDialog({ doc, win, width: 'md', onClose: () => {
      if (dlg === d) { dlg = null; cur = null; }
      doc.addEventListener(LAYER_CLOSED, refocus, { once: true });
    } });
    d.panel.addEventListener('click', onDialogClick);
    dlg = d;
    cur = context;
    paint(kind, parts);
    d.open(context.opener);
  }
  const refocus = () => { const a = doc.activeElement; if (!a || a === doc.body) doc.querySelector('.mk-tab[data-tab="installed"]')?.focus(); };
  const blockedParts = (name, refs) => renderBlockedDialog(doc, { name, iconKind: iconOf(rowOf(name)), rows: refs.map(usedByRow), note: usedByNote(refs) });
  const showError = (d, msg) => { const e = d.body.querySelector('.mk-dlg-err'); e.textContent = msg; e.hidden = false; };
  const busy = (d, on) => {
    d.setBusy(on);
    const cancel = d.foot.querySelector('[data-dlg="cancel"]');
    if (cancel) cancel.disabled = !!on;
  };
  const refsOf = async (name) => { const r = await deps.api('GET', `/api/plugins/${enc(name)}/references`); return r.ok ? r.data.references || [] : []; };

  async function openRemove(name, { opener = null, onRemoved = null } = {}) {
    const row = rowOf(name);
    if (!row) return;
    const ticket = ++opening;
    const typed = typedSince(doc);
    const [det, refs] = await Promise.all([deps.api('GET', `/api/plugins/${enc(name)}`), refsOf(name)]);
    if (ticket !== opening || typed()) return;
    const inventory = det.ok ? det.data.inventory || null : null;
    const context = { name, opener, onRemoved };
    if (refs.length) openDialog('blocked', blockedParts(name, refs), context);
    else openDialog('remove', renderRemoveDialog(doc, { name, iconKind: iconOf(row), goesAway: goesAway(inventory, row), changes: removeChanges(row, inventory) }), context);
  }
  async function confirmRemove(btn) {
    const d = dlg;
    const { name, onRemoved } = cur;
    const purge = !!d.body.querySelector('.mk-purge-box')?.checked;
    await withButton(btn, async () => {
      busy(d, true);
      const r = await deps.api('DELETE', `/api/plugins/${enc(name)}${purge ? '?purge=1' : ''}`);
      const refs = !r.ok && r.status === 409 ? await refsOf(name) : [];
      busy(d, false);
      if (r.ok) {
        d.close();
        deps.notify({ tone: 'ok', title: `Removed ${name}.` });
        await changed();
        onRemoved?.();
        refocus();
        return { ok: true };
      }
      if (refs.length && dlg === d) {
        paint('blocked', blockedParts(name, refs));
        d.head.querySelector('.mk-dlg-close')?.focus();
        return { ok: false };
      }
      showError(d, String(r.data?.error || 'Remove failed').split('\n')[0]);
      return { ok: false };
    }, { busy: 'Removing…', done: 'Removed' });
  }
  async function openRemoveAll(opener) {
    const ticket = ++opening;
    const names = unlisted(page.state.plugins);
    const entries = await Promise.all(names.map(async (name) => ({ name, blocked: (await refsOf(name)).length > 0 })));
    if (ticket !== opening) return;
    openDialog('remove-all', renderRemoveAllDialog(doc, { entries }), { name: null, opener, onRemoved: null, entries });
  }
  async function confirmRemoveAll(btn) {
    const d = dlg;
    const { entries } = cur;
    const purge = !!d.body.querySelector('.mk-purge-box')?.checked;
    await withButton(btn, async () => {
      busy(d, true);
      const done = [];
      const failed = [];
      for (const e of entries.filter((x) => !x.blocked)) {
        const r = await deps.api('DELETE', `/api/plugins/${enc(e.name)}${purge ? '?purge=1' : ''}`);
        if (r.ok) done.push(e.name);
        else failed.push({ name: e.name, reason: String(r.data?.error || 'Remove failed').split('\n')[0] });
      }
      if (done.length) { deps.notify({ tone: 'ok', title: `Removed ${done.length} plugin${done.length === 1 ? '' : 's'}.` }); await changed(); }
      busy(d, false);
      if (!failed.length) { d.close(); refocus(); return { ok: true }; }
      if (dlg === d) {
        const left = entries.filter((x) => !done.includes(x.name));
        cur = { ...cur, entries: left };
        paint('remove-all', renderRemoveAllDialog(doc, { entries: left, failed, purge }));
        showError(dlg, `${failed.length} could not be removed.`);
      } else if (failed.length) {
        deps.notify({ tone: 'err', title: `${failed.length} could not be removed: ${failed.map((f) => `${f.name} (${f.reason})`).join(', ')}` });
      }
      return { ok: false };
    }, { busy: 'Removing…', done: 'Removed' });
  }
  function openPurge(name, opener) {
    opening += 1;
    openDialog('purge', renderPurgeDialog(doc, { name, iconKind: leftoverIconKind(page.state.catalog, name) }), { name, opener, onRemoved: null });
  }
  async function confirmPurge(btn) {
    const d = dlg;
    const { name } = cur;
    await withButton(btn, async () => {
      busy(d, true);
      const r = await deps.api('DELETE', `/api/plugins/${enc(name)}/data`);
      busy(d, false);
      if (!r.ok) { showError(d, r.data?.error || 'Purge failed'); return { ok: false }; }
      d.close();
      deps.notify({ tone: 'ok', title: `Purged leftover data for ${name}.` });
      await page.load();
      refocus();
      return { ok: true };
    }, { busy: 'Purging…', done: 'Purged' });
  }
  function onDialogClick(e) {
    const b = e.target instanceof win.Element ? e.target.closest('[data-dlg]') : null;
    if (!b || b.disabled || !dlg) return undefined;
    switch (b.dataset.dlg) {
      case 'close': case 'cancel': case 'open': return dlg.close();
      case 'remove': return confirmRemove(b);
      case 'remove-all': return confirmRemoveAll(b);
      case 'purge': return confirmPurge(b);
      default: return undefined;
    }
  }

  async function updateOne(name, { opener = null } = {}) {
    return withButton(opener, async () => {
      const pre = await preview(name);
      if (gitMissing(pre)) { review(name, { opener }); return { ok: false }; }
      if (!pre.ok) { fail(pre.data?.error || 'Update failed'); return { ok: false }; }
      const p = pre.data.preview || pre.data;
      if (upToDate(p)) { deps.notify({ tone: 'ok', title: `${name} is up to date.` }); return { ok: false }; }
      if (!(Array.isArray(p.commits) && p.commits.length) || needsReview(p.access || [])) { review(name, { opener }); return { ok: false }; }
      const r = await deps.api('POST', `/api/plugins/${enc(name)}/update`, { confirm: true, candidateSha: p.candidateSha });
      if (!r.ok && r.data?.code === 'STALE_PREVIEW') { review(name, { opener }); return { ok: false }; }
      if (!r.ok) { fail(r.data?.error || 'Update failed'); return { ok: false }; }
      deps.notify({ tone: 'ok', title: `Updated ${name}.` });
      await changed();
      return { ok: true };
    }, { busy: 'Updating…', done: 'Updated' });
  }

  async function checkForUpdate(name) {
    const pre = await preview(name);
    if (!pre.ok && !gitMissing(pre)) return fail(pre.data?.error || 'Update check failed');
    const p = pre.ok ? (pre.data.preview || pre.data) : null;
    if (p && upToDate(p)) return deps.notify({ tone: 'ok', title: `${name} is up to date.` });
    return review(name);
  }

  async function setEnabled(input) {
    const name = input.dataset.name;
    const on = input.checked;
    const hadFocus = doc.activeElement === input;
    input.disabled = true;
    const r = await deps.api('POST', `/api/plugins/${enc(name)}/enable`, { enabled: on });
    input.disabled = false;
    if (hadFocus && input.isConnected) input.focus();
    if (!r.ok) { input.checked = !on; return fail(r.data?.error || 'toggle failed'); }
    return changed();
  }

  function openRowMenu(btn) {
    const name = btn.dataset.name;
    const row = rowOf(name);
    if (!row) return;
    const items = [];
    if (kindCounts(row).mcpServers > 0) items.push({ label: 'Open in Connectors', icon: 'plug', onSelect: () => deps.navigate('#connectors/servers') });
    items.push({ label: 'Check health', icon: 'pulse', onSelect: () => page.act('checkHealth', name) });
    if (!row.linked) items.push({ label: 'Check for update', icon: 'refresh', onSelect: () => checkForUpdate(name) });
    items.push({ sep: true }, { label: 'Remove…', icon: 'trash', danger: true, onSelect: () => openRemove(name, { opener: btn }) });
    deps.openMenu({ doc, anchor: btn, items, align: 'end', label: `${name} actions` });
  }

  async function policyAct(act, name, opener) {
    const item = policyItems(page.state.policy, page.state.plugins).find((i) => i.name === name);
    if (!item) return undefined;
    if (act === 'policy-install') return page.act('openPlugin', { name, marketplace: item.marketplace });
    if (act === 'policy-setup') return page.act('openManage', name, { section: 'settings', seeds: item.config, opener });
    return withButton(opener, async () => {
      const r = await deps.api('POST', `/api/plugins/${enc(name)}/enable`, { enabled: true });
      if (!r.ok) { fail(r.data?.error || 'toggle failed'); return { ok: false }; }
      await changed();
      return { ok: true };
    }, { busy: 'Turning on…', done: 'Turned on' });
  }

  function onClick(e) {
    const browse = e.target instanceof win.Element ? e.target.closest('a.mk-browse-all') : null;
    if (browse) {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return undefined;
      e.preventDefault();
      return page.setTab('browse');
    }
    const t = e.target instanceof win.Element ? e.target.closest('button') : null;
    if (!t || t.disabled) return undefined;
    const name = t.dataset.name;
    if (t.matches('button.mk-name')) return page.act('openManage', name, { opener: t });
    if (t.matches('button.mk-more')) return openRowMenu(t);
    if (t.matches('button.mk-policy-setup')) return deps.openSetupChecklist();
    switch (t.dataset.act) {
      case 'update': return updateOne(name, { opener: t });
      case 'review': return page.act('openUpdateReview', [name], { opener: t });
      case 'setup': return page.act('openManage', name, { section: 'settings', opener: t });
      case 'health': return page.act('checkHealth', name);
      case 'purge': return openPurge(name, t);
      case 'remove': return openRemove(name, { opener: t });
      case 'remove-all': return openRemoveAll(t);
      case 'policy-update': return updateOne(name, { opener: t });
      case 'policy-install': case 'policy-on': case 'policy-setup': return policyAct(t.dataset.act, name, t);
      default: return undefined;
    }
  }

  function render(state, el) {
    if (!el.dataset.mkInstalled) {
      el.dataset.mkInstalled = '1';
      el.addEventListener('click', onClick);
      el.addEventListener('change', (e) => { if (e.target.matches?.('input.mk-enable')) void setEnabled(e.target); });
    }
    el.replaceChildren(renderInstalledTab(doc, state));
  }
  function header(state, el) {
    const [refresh, all, storage] = renderInstalledHeader(doc, { updates: updatable(state.plugins).length });
    if (state.refreshing) {
      refresh.setAttribute('aria-disabled', 'true');
      refresh.setAttribute('aria-busy', 'true');
    }
    refresh.addEventListener('click', () => { if (!state.refreshing) void page.load({ refresh: true }); });
    all?.addEventListener('click', () => page.act('openUpdateReview', undefined, { opener: all }));
    storage.addEventListener('click', () => page.act('openStorage', { opener: storage }));
    el.replaceChildren(...[refresh, all, storage].filter(Boolean));
  }
  page.registerTab('installed', {
    label: 'Installed', render, header,
    count: (s) => (s.plugins || []).length,
    chip: (s) => updatesChip(doc, updatable(s.plugins).length),
  });
  page.provide('updateOne', updateOne);
  page.provide('openRemove', (name, o) => openRemove(name, o));
  return { updateOne, checkForUpdate, openRemove: (name, o) => openRemove(name, o) };
}
