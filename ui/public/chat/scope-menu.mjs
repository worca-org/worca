import { NO_PROJECT_LABEL, scopeFromContext, scopeKind, scopeIcon, kindChip, projectKind } from './scope-ui.mjs';
import { checkMark } from '../ask/composer-parts.mjs';

export function createScopeMenu(ctx) {
  const { doc, fetch, st, el, chatDeps, onToolScope, make, setTip, scopeProjectKey, recheckAttached, guardedScope, focusComposer,
    closePopover, menuItems, openPopover, menuItem, loadCardOptions, chatDep, scheduleMcpRefresh } = ctx;

  function scopedContext(page) {
    const ctx = { ...page };
    delete ctx.projectDir;
    delete ctx.projectKey;
    delete ctx.workspaceId;
    delete ctx.projectSource;
    if (!st.scope.pinned) return { ...ctx, pinned: false };
    ctx.pinned = true;
    if (st.scope.projectKey) ctx.projectKey = st.scope.projectKey;
    else if (st.scope.workspaceId) ctx.workspaceId = st.scope.workspaceId;
    return ctx;
  }

  function updateScopeButton() {
    if (!el.scopeLabel) return;
    const label = st.scope.pinned
      ? (st.scope.label || st.scope.projectKey || st.scope.workspaceId)
      : NO_PROJECT_LABEL;
    el.scopeLabel.textContent = label;
    el.scopeBtn.setAttribute('aria-label', `Chat scope: ${label}`);
    setTip(el.scopeBtn, `Chat scope: ${label}`);
    const kind = scopeKind(st.scope);
    const drawn = kind === 'none' ? 'unset' : kind;
    if (drawn !== el.scopeIcoKind) {
      const ico = scopeIcon(doc, drawn, 16);
      el.scopeIco.replaceWith(ico);
      el.scopeIco = ico;
      el.scopeIcoKind = drawn;
    }
    el.scopeBtn.classList.toggle('is-pinned', st.scope.pinned);
    el.scopeBtn.classList.toggle('is-bare', !st.scope.pinned);
    if (el.fitBar) el.fitBar();
    onToolScope();
    if (st.ext && typeof st.ext.onScope === 'function') { try { st.ext.onScope(scopeProjectKey()); } catch {} }
  }

  function pickScope(next) {
    const same = !!next.pinned === st.scope.pinned && (next.projectKey || null) === st.scope.projectKey && (next.workspaceId || null) === st.scope.workspaceId;
    if (same) { applyPickedScope(next); return; }
    closePopover({ focusTrigger: false });
    void guardedScope(() => applyPickedScope(next), next);
  }
  function applyPickedScope(next) {
    st.scopeFollowsPage = false;
    setScope(next);
  }
  function setScope(next, { persist = true, focus = true } = {}) {
    st.scope = {
      pinned: !!next.pinned,
      projectKey: next.projectKey || null,
      workspaceId: next.workspaceId || null,
      label: next.label || null,
    };
    updateScopeButton();
    scheduleMcpRefresh();
    void recheckAttached();
    if (focus) {
      closePopover({ focusTrigger: false });
      focusComposer();
    }
    if (!persist || !st.threadId) return;
    const id = st.threadId;
    const scope = st.scope.pinned
      ? (st.scope.projectKey ? { pinned: true, projectKey: st.scope.projectKey } : { pinned: true, workspaceId: st.scope.workspaceId })
      : { pinned: false };
    Promise.resolve()
      .then(() => fetch(`/api/ask/threads/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scope }) }))
      .then((r) => {
        if (r && r.ok) { if (st.scopeHeld === id) st.scopeHeld = null; return; }
        if (r && r.status === 409) return r.json().then((b) => { if (b && b.code === 'TURN_IN_FLIGHT' && st.threadId === id) st.scopeHeld = id; }, () => {});
      })
      .catch(() => {});
  }

  function setScopeFromApi(scope) {
    if (st.destroyed || !scope || typeof scope !== 'object' || typeof scope.pinned !== 'boolean') return false;
    const next = scopeFromContext(scope);
    if (scope.pinned === true && !next.pinned) return false;
    const label = typeof scope.label === 'string' && scope.label ? scope.label : null;
    st.scopeFollowsPage = false;
    setScope({ ...next, label }, { focus: false });
    if (next.pinned && !label) resolveScopeLabel();
    return true;
  }

  function applyThreadScope(context) {
    st.scope = { ...scopeFromContext(context), label: null };
    updateScopeButton();
    if (st.scope.pinned) resolveScopeLabel();
    void recheckAttached();
  }

  function applyServerScope(scope, rawLabel) {
    const label = typeof rawLabel === 'string' && rawLabel ? rawLabel : null;
    st.scopeHeld = null;
    setScope({ ...scopeFromContext(scope), label }, { persist: false, focus: false });
    if (st.scope.pinned && !label) resolveScopeLabel();
  }

  function resolveScopeLabel() {
    const want = { projectKey: st.scope.projectKey, workspaceId: st.scope.workspaceId };
    loadCardOptions().then((opts) => {
      if (st.destroyed || !st.scope.pinned) return;
      if (st.scope.projectKey !== want.projectKey || st.scope.workspaceId !== want.workspaceId) return;
      const p = want.projectKey ? opts.projects.find((x) => x && x.key === want.projectKey) : null;
      const w = want.workspaceId ? opts.workspaces.find((x) => x && x.id === want.workspaceId) : null;
      st.scope.label = (p && p.name) || (w && (w.name || w.id)) || null;
      updateScopeButton();
    });
  }

  function openScopePopover(trigger) {
    const caption = (text) => {
      const c = make('div', 'ask-pop-caption', text);
      c.setAttribute('role', 'presentation');
      return c;
    };
    const divider = () => {
      const d = make('div', 'ask-pop-divider');
      d.setAttribute('role', 'separator');
      return d;
    };
    const panel = openPopover({
      panelClass: 'ask-pop-scope',
      trigger,
      onClose: () => trigger.setAttribute('aria-expanded', 'false'),
      build: (p) => { p.appendChild(caption('Chat scope')); },
    });
    if (!panel) return;
    panel.setAttribute('aria-label', 'Chat scope');
    trigger.setAttribute('aria-expanded', 'true');
    loadCardOptions().then((opts) => {
      if (!st.popover || st.popover.panel !== panel) return;
      const radio = (cls, on, kids, onPick) => {
        const it = menuItem(`ask-scope-item ${cls}`, onPick);
        it.setAttribute('role', 'menuitemradio');
        it.setAttribute('aria-checked', on ? 'true' : 'false');
        for (const k of kids) it.appendChild(k);
        const slot = make('span', 'ask-scope-check');
        slot.setAttribute('aria-hidden', 'true');
        if (on) {
          const check = checkMark(doc);
          check.setAttribute('aria-hidden', 'true');
          slot.appendChild(check);
        }
        it.appendChild(slot);
        return it;
      };
      const col = (name, chip, sub) => {
        const c = make('span', 'ask-scope-col');
        const line = make('span', 'ask-scope-line');
        line.appendChild(make('span', 'ask-model-name', name));
        if (chip) line.appendChild(chip);
        c.appendChild(line);
        if (sub) c.appendChild(make('span', 'ask-scope-sub', sub));
        return c;
      };
      panel.appendChild(radio('ask-scope-none', !st.scope.pinned,
        [scopeIcon(doc, 'none', 14), make('span', 'ask-model-name', NO_PROJECT_LABEL)],
        () => pickScope({ pinned: false })));
      const projects = opts.projects.filter((p) => p && p.key);
      if (projects.length) {
        panel.appendChild(divider());
        panel.appendChild(caption('Projects'));
        for (const p of projects) {
          const it = radio('ask-scope-proj', st.scope.pinned && st.scope.projectKey === p.key, [
            scopeIcon(doc, 'project', 14),
            col(p.exists === false ? `${p.name} (missing)` : p.name, kindChip(doc, projectKind(p)), p.displayPath || p.path),
          ], () => pickScope({ pinned: true, projectKey: p.key, label: p.name }));
          if (p.path) it.title = p.path;
          panel.appendChild(it);
        }
      }
      const workspaces = opts.workspaces.filter((w) => w && w.id);
      if (workspaces.length) {
        panel.appendChild(divider());
        panel.appendChild(caption('Workspaces'));
        for (const w of workspaces) {
          panel.appendChild(radio('ask-scope-ws', st.scope.pinned && st.scope.workspaceId === w.id, [
            scopeIcon(doc, 'workspace', 14),
            col(w.name || w.id, null, null),
          ], () => pickScope({ pinned: true, workspaceId: w.id, label: w.name || w.id })));
        }
      }
      if (chatDeps && typeof chatDeps.openAddProject === 'function') {
        panel.appendChild(divider());
        const add = menuItem('ask-scope-item ask-scope-add', () => {
          closePopover({ focusTrigger: false });
          chatDep('openAddProject');
        });
        add.appendChild(scopeIcon(doc, 'add', 14));
        add.appendChild(make('span', 'ask-model-name', 'Add project…'));
        panel.appendChild(add);
      }
      const first = menuItems(panel)[0];
      if (first) { first.tabIndex = 0; try { first.focus(); } catch {} }
    });
  }

  return { scopedContext, applyPickedScope, setScope, setScopeFromApi, applyThreadScope, applyServerScope, resolveScopeLabel,
    openScopePopover };
}
