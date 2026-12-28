import { createDialog } from '../design-system/layers.mjs';
import { kindTile } from './kinds.mjs';
import { renderNoMarketplaces } from './browse.mjs';
import { renderMarketplaceCards, repoWebUrl } from './marketplaces-view.mjs';
import { button, h } from '../dom.mjs';
import { icon } from '../icons.mjs';

const enc = encodeURIComponent;

export function createMarketplacesTab({ doc, win, deps, page }) {
  const busyIds = new Set();
  let pending = null;
  let removing = null;

  const make = (tag, cls, text) => h(doc, tag, cls, text);
  const busy = (b, on) => {
    if (on) { b.setAttribute('aria-disabled', 'true'); b.setAttribute('aria-busy', 'true'); }
    else { b.removeAttribute('aria-disabled'); b.removeAttribute('aria-busy'); }
  };
  const byId = (id) => (page.state.marketplaces || []).find((m) => m?.id === id) || null;

  win.addEventListener('hashchange', () => {
    if (removing && !String(win.location?.hash ?? '').startsWith('#marketplace')) removing.close();
  });
  const dropPending = () => { pending = null; };
  doc.addEventListener('pointerdown', dropPending, true);
  doc.addEventListener('keydown', dropPending, true);

  function applyFocus() {
    if (pending == null) return;
    const card = [...doc.querySelectorAll('#mk-root section.mk-mkt')].find((n) => n.dataset.id === pending);
    if (!card) return;
    pending = null;
    card.focus({ focusVisible: true });
    card.scrollIntoView?.({ block: 'nearest' });
  }

  async function refreshOne(btn, m) {
    if (busyIds.has(m.id)) return;
    busyIds.add(m.id);
    busy(btn, true);
    try {
      const r = await deps.api('POST', `/api/marketplaces/${enc(m.id)}/refresh`, {});
      if (!r?.ok && r?.status !== 404) deps.notify({ tone: 'err', title: r?.data?.error || 'refresh failed' });
    } catch (e) {
      deps.notify({ tone: 'err', title: e?.message || 'refresh failed' });
    } finally {
      busyIds.delete(m.id);
      for (const b of [btn, ...doc.querySelectorAll('#mk-root .mk-mkt-refresh, #mk-root .mk-mkt-retry')]) if (b.dataset.id === m.id) busy(b, false);
    }
    await page.load();
  }

  async function copyUrl(url) {
    try {
      await win.navigator.clipboard.writeText(String(url ?? ''));
      deps.notify({ tone: 'ok', title: 'URL copied.' });
    } catch {
      deps.notify({ tone: 'err', title: 'Could not copy the URL.' });
    }
  }

  function openRemove(m, opener) {
    const name = m.name || m.id;
    const dlg = createDialog({ doc, win, width: 'md', onClose: () => {
      if (removing === dlg) removing = null;
      (doc.querySelector('#mk-root .mk-head-actions .mk-add-mkt') || doc.querySelector('#mk-root a.mk-tab[aria-current="page"]'))?.focus();
    } });
    dlg.panel.dataset.kind = 'remove-marketplace';
    dlg.panel.setAttribute('aria-labelledby', 'mk-rm-title');
    const title = make('h2', 'section-title', `Remove ${name}?`);
    title.id = 'mk-rm-title';
    const close = button(doc, null, { variant: 'quiet', cls: 'btn-icon mk-dlg-close' });
    close.setAttribute('aria-label', 'Close');
    close.append(icon(doc, 'x', 16));
    close.addEventListener('click', () => dlg.close());
    const err = make('p', 'hint err mk-dlg-err');
    err.setAttribute('role', 'alert');
    err.hidden = true;
    const body = make('div', 'mk-dlg-body');
    body.append(make('p', 'mk-meta mk-consequence', 'Installed plugins keep working.'), err);
    const cancel = button(doc, 'Cancel', { variant: 'quiet' });
    cancel.addEventListener('click', () => dlg.close());
    const confirm = button(doc, 'Remove', { variant: 'danger', cls: 'mk-confirm' });
    const hold = (on) => { if (on && dlg.panel.contains(doc.activeElement)) dlg.panel.focus(); dlg.setBusy(on); cancel.disabled = on; confirm.disabled = on; };
    confirm.addEventListener('click', async () => {
      if (confirm.disabled) return;
      hold(true);
      let r;
      try { r = await deps.api('DELETE', `/api/marketplaces/${enc(m.id)}`); } catch (e) { r = { ok: false, data: { error: e?.message } }; }
      if (r?.ok) {
        dlg.close();
        deps.notify({ tone: 'ok', title: 'Marketplace removed. Installed plugins remain.' });
        if (page.state.filters?.from === m.id) page.setFilters({ from: null });
        await page.load();
        const a = doc.activeElement;
        if (!a || a === doc.body) doc.querySelector('#mk-root .mk-head-actions .mk-add-mkt')?.focus();
        return;
      }
      const msg = r?.data?.error || 'remove failed';
      if (!dlg.isOpen()) { deps.notify({ tone: 'err', title: msg }); return; }
      hold(false);
      err.textContent = msg;
      err.hidden = false;
      confirm.focus();
    });
    dlg.replace({ head: [kindTile(doc, 'mkt', { size: 'md' }), title, close], body, foot: [cancel, confirm] });
    removing = dlg;
    dlg.open(opener);
  }

  function openBranch(m, opener) {
    const dlg = createDialog({ doc, win, width: 'md', kind: 'form', onClose: () => {
      (doc.querySelector(`#mk-root button.mk-mkt-more[data-id="${m.id}"]`) || doc.querySelector('#mk-root .mk-head-actions .mk-add-mkt'))?.focus();
    } });
    dlg.panel.dataset.kind = 'marketplace-branch';
    dlg.panel.setAttribute('aria-labelledby', 'mk-br-title');
    const title = make('h2', 'section-title', `Change branch of ${m.name || m.id}`);
    title.id = 'mk-br-title';
    const close = button(doc, null, { variant: 'quiet', cls: 'btn-icon mk-dlg-close' });
    close.setAttribute('aria-label', 'Close');
    close.append(icon(doc, 'x', 16));
    close.addEventListener('click', () => dlg.close());
    const field = make('div', 'field');
    const label = make('label', null, 'Branch');
    label.htmlFor = 'mk-br-input';
    const input = make('input', 'input');
    input.id = 'mk-br-input';
    input.type = 'text';
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.value = m.ref || '';
    input.dataset.autofocus = '';
    const err = make('p', 'hint err mk-dlg-err');
    err.setAttribute('role', 'alert');
    err.hidden = true;
    field.append(label, input, make('p', 'hint', 'Leave empty to follow the default branch.'), err);
    const cancel = button(doc, 'Cancel', { variant: 'quiet' });
    cancel.addEventListener('click', () => dlg.close());
    const save = button(doc, 'Change branch', { variant: 'primary', cls: 'mk-confirm' });
    const hold = (on) => { dlg.setBusy(on); cancel.disabled = on; save.disabled = on; };
    const go = async () => {
      if (save.disabled) return;
      hold(true);
      let r;
      try { r = await deps.api('POST', `/api/marketplaces/${enc(m.id)}/branch`, { branch: input.value.trim() || null }); }
      catch (e) { r = { ok: false, data: { error: e?.message } }; }
      if (r?.ok) {
        dlg.close();
        deps.notify({ tone: 'ok', title: 'Branch changed.' });
        await page.load();
        (doc.querySelector(`#mk-root button.mk-mkt-more[data-id="${m.id}"]`) || doc.querySelector('#mk-root .mk-head-actions .mk-add-mkt'))?.focus();
        return;
      }
      hold(false);
      err.textContent = r?.data?.error || 'could not change the branch';
      err.hidden = false;
      input.focus();
    };
    save.addEventListener('click', go);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void go(); } });
    dlg.replace({ head: [kindTile(doc, 'mkt', { size: 'md' }), title, close], body: field, foot: [cancel, save] });
    dlg.open(opener);
  }

  function openMore(btn, m) {
    const items = [{ label: 'Copy URL', icon: 'copy', onSelect: () => { void copyUrl(m.url); } }];
    const web = repoWebUrl(m.url);
    if (web) items.push({ label: 'Open repository', icon: 'external', onSelect: () => win.open(web, '_blank', 'noopener') });
    if (!m.needsGit) items.push({ label: 'Change branch…', icon: 'chevron', onSelect: () => openBranch(m, btn) });
    items.push({ sep: true }, { label: 'Remove…', icon: 'trash', danger: true, onSelect: () => openRemove(m, btn) });
    deps.openMenu({ doc, anchor: btn, align: 'end', label: m.name || m.id, items });
  }

  function onClick(e) {
    const btn = e.target instanceof win.Element ? e.target.closest('button[data-id]') : null;
    const m = btn ? byId(btn.dataset.id) : null;
    if (!m) return;
    if (btn.matches('.mk-mkt-browse')) {
      page.act('browse', { from: m.id });
      [...doc.querySelectorAll('#mk-root button.mk-facet[data-from]')].find((f) => f.dataset.from === m.id)?.focus();
    }
    else if (btn.matches('.mk-mkt-refresh, .mk-mkt-retry')) { if (btn.getAttribute('aria-disabled') !== 'true') void refreshOne(btn, m); }
    else if (btn.matches('.mk-mkt-more')) openMore(btn, m);
  }

  function header(state, el) {
    const all = button(doc, null, { cls: 'btn mk-refresh-all' });
    all.dataset.focusKey = 'refresh-all';
    all.append(icon(doc, 'refresh', 16), 'Refresh all');
    if (state.refreshing) busy(all, true);
    all.addEventListener('click', () => { if (!page.state.refreshing) void page.load({ refresh: true }); });
    const add = button(doc, null, { variant: 'primary', cls: 'mk-add-mkt' });
    add.dataset.focusKey = 'add-mkt';
    add.append(icon(doc, 'plus', 16), 'Add marketplace');
    add.addEventListener('click', () => page.act('openAddMarketplace', { opener: add }));
    el.replaceChildren(all, add);
  }

  function render(state, el) {
    const list = state.marketplaces || [];
    if (!list.length) {
      if (!el.firstElementChild?.classList.contains('mk-empty-mkts')) {
        el.replaceChildren(renderNoMarketplaces(doc, { onAdd: (url, opener) => page.act('openAddMarketplace', { url, opener }) }));
      }
    } else {
      const notesOpen = new Set([...el.querySelectorAll('section.mk-mkt')]
        .filter((c) => c.querySelector('.mk-disc')?.getAttribute('aria-expanded') === 'true').map((c) => c.dataset.id));
      const cards = renderMarketplaceCards(doc, list, { now: Date.now(), busy: busyIds, notesOpen });
      cards.addEventListener('click', onClick);
      el.replaceChildren(cards);
    }
    applyFocus();
  }

  return {
    spec: { label: 'Marketplaces', count: (state) => (state.marketplaces || []).length, header, render },
    focus(id) {
      pending = id;
      page.setTab('marketplaces');
      applyFocus();
    },
  };
}
