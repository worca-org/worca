// ui/public/marketplace/storage-sheet.mjs — the Storage sheet (Installed header › Storage): what plugins and
// marketplaces keep on disk, and what can go. Loads when it opens and again after each deletion.
import { createDialog } from './layers.mjs';
import { kindTile } from './kinds.mjs';
import { icon } from '../icons.mjs';
import { renderStorageBody, renderStorageFoot, renderLeftoversConfirm } from './storage-view.mjs';

export function createStorageSheet({ doc, win, page, deps }) {
  let dlg = null;
  let report = null;
  let confirming = null;   // { only } while the leftovers confirm shows

  const make = (tag, cls, text) => { const n = doc.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

  function head() {
    const title = make('h2', 'section-title', 'Storage');
    title.id = 'mk-storage-title';
    const close = make('button', 'btn btn-quiet btn-icon mk-dlg-close');
    close.type = 'button';
    close.dataset.dlg = 'close';
    close.setAttribute('aria-label', 'Close');
    close.append(icon(doc, 'x', 16));
    return [kindTile(doc, 'mkt', { size: 'md' }), title, close];
  }

  function paint({ notice = '' } = {}) {
    if (!dlg) return;
    confirming = null;
    dlg.replace({ head: head(), body: report ? renderStorageBody(doc, report, { notice }) : make('p', 'mk-meta', notice || 'Reading…'), foot: report ? renderStorageFoot(doc, report) : [] });
    refocus();
  }

  // replace() detaches the focused button: put focus back on Close so Tab stays inside the modal.
  function refocus() {
    const target = dlg?.panel.querySelector('[data-dlg="close"]');
    if (target && typeof target.focus === 'function') target.focus();
  }

  async function load(notice = '') {
    const r = await deps.api('POST', '/api/plugins/storage', {});
    if (!dlg) return;
    if (r?.ok) { report = r.data; paint({ notice }); }
    else { report = null; paint({ notice: r?.data?.error || 'Could not read plugin storage.' }); }
  }

  async function clean(body, btn) {
    if (btn) btn.disabled = true;
    const d = dlg;
    d.setBusy(true);   // Close, Escape and the backdrop wait for the answer
    const r = await deps.api('POST', '/api/plugins/storage/clean', body);
    d.setBusy(false);
    if (r?.ok) {
      const failed = r.data?.failed || [];
      const detail = failed.map((f) => `${f.id}: ${f.error}`).join(' · ');
      deps.notify({ tone: failed.length ? 'err' : 'ok', title: failed.length ? `${failed.length} could not be deleted: ${detail}` : 'Cleaned up.' });
      if (dlg === d) await load(failed.length ? `${failed.length} could not be deleted: ${detail}` : '');
      await page.load({ background: true });
      return { ok: true };
    }
    // A busy answer keeps the sheet and says what is running; so does any refusal.
    const msg = r?.data?.error || 'Clean up failed.';
    if (dlg !== d) { deps.notify({ tone: 'err', title: msg }); return { ok: false, error: r?.data?.error }; }
    await load(msg);
    return { ok: false, error: r?.data?.error };
  }

  function confirmLeftovers(only) {
    confirming = { only };
    const cancel = make('button', 'btn btn-quiet', 'Cancel');
    cancel.type = 'button';
    cancel.dataset.dlg = 'back';
    const go = make('button', 'btn btn-danger mk-confirm', 'Delete leftovers');
    go.type = 'button';
    go.dataset.dlg = 'confirm-leftovers';
    dlg.replace({ head: head(), body: renderLeftoversConfirm(doc, report, only), foot: [cancel, go] });
    refocus();
  }

  async function onClick(e) {
    const b = e.target instanceof win.Element ? e.target.closest('button[data-act], button[data-dlg]') : null;
    if (!b || b.disabled || !dlg) return;
    if (b.dataset.dlg === 'close') return dlg.close();
    if (b.dataset.dlg === 'back') return paint();
    if (b.dataset.dlg === 'confirm-leftovers') {
      const only = confirming?.only ?? null;
      // Exactly the plugins the confirm listed, never "whatever is a leftover by now".
      const ids = (report?.leftovers || []).filter((l) => l.deletable && (!only || l.plugin === only)).map((l) => l.id);
      if (!ids.length) return paint();
      return clean({ items: ids.map((id) => ({ kind: 'leftover', id })), confirm: true }, b);
    }
    switch (b.dataset.act) {
      case 'clean': return clean({ caches: true, versions: true }, b);
      case 'delete-cache': return clean({ items: [{ kind: 'cache', id: b.dataset.id }] }, b);
      case 'delete-leftovers': return confirmLeftovers(null);
      case 'delete-leftover': return confirmLeftovers(b.dataset.id);
      default: return undefined;
    }
  }

  function open({ opener = null } = {}) {
    if (dlg) dlg.close();
    const d = createDialog({ doc, win, width: 'lg', kind: 'viewer', onClose: () => { if (dlg === d) { dlg = null; report = null; confirming = null; } } });
    dlg = d;
    d.panel.dataset.kind = 'storage';
    d.panel.setAttribute('aria-labelledby', 'mk-storage-title');
    d.panel.addEventListener('click', (e) => { void onClick(e); });
    paint({ notice: '' });
    d.open(opener);
    void load();
  }

  return { open, isOpen: () => !!dlg };
}
