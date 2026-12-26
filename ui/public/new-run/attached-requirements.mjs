import { flagOn, onFlagChange } from '../flags.mjs';
import { renderAttachedCards } from '../requirements-attach/cards.mjs';
import { jsonFetcher as attachFetcher, mountNewRunAttach, newRunScope } from '../requirements-attach/entries.mjs';
import { attachHashSearch } from '../requirements-attach/hash-search.mjs';
import { revalidate as revalidateAttached } from '../requirements-attach/revalidate.mjs';
import { guardScopeChange } from '../requirements-attach/scope-guard.mjs';
import { createAttachStore } from '../requirements-attach/store.mjs';
import { suggestTitle } from '../requirements-attach/title.mjs';
import { mentionAnchor } from './mentions.mjs';

export function createAttachedRequirements({ host: el, deps, form }) {
  const { state, confirmModal } = deps;

  const newRunAttachStore = createAttachStore({ storage: (() => { try { return window.sessionStorage; } catch { return null; } })(), key: 'worca-cc.attach.newrun' });
  const newRunHash = new Map();
  const attachAllowed = () => flagOn('requirements') && !state.activePluginSource;
  function newRunTarget() {
    const workspaceId = (el.workspaceSelect && el.workspaceSelect.value) || '';
    return { runTarget: state.runTarget, projectKey: form.selectedProjectKey(), projectPath: form.selectedProjectPath(), workspaceId,
      workspacePaths: ((state.workspaces || []).find((w) => w && w.id === workspaceId) || {}).projectPaths || [] };
  }
  function guardNewRunScope(apply, revert, changed = true) {
    if (!changed) return Promise.resolve(apply());
    return guardScopeChange({ store: newRunAttachStore, apply, revert, ask: askNewRunRemoveFeatures });
  }
  async function askNewRunRemoveFeatures() {
    return (await confirmModal({
      title: 'Remove attached features?', confirmLabel: 'Remove features and change', cancelLabel: 'Cancel', danger: true,
      message: 'The attached features belong to the current project or workspace. Changing the target removes them.',
    })) ? 'remove' : 'cancel';
  }
  function newRunHashInput(ta) {
    const hash = newRunHash.get(ta);
    if (!hash) return;
    if (attachAllowed()) hash.onInput(); else hash.close();
  }

  const pullBtn = document.getElementById('pull-from-requirements');
  const attachFetch = attachFetcher();
  const attachByKey = {
    get options() { return (state.projects || []).filter((p) => p && p.key).map((p) => ({ value: p.key, textContent: p.name || p.key })); },
    set value(key) { const p = (state.projects || []).find((x) => x && x.key === key); if (p) attachByKeyPath = p.path; },
    dispatchEvent: () => { if (attachByKeyPath) void form.applyNewRunProject(attachByKeyPath); return true; },
  };
  let attachByKeyPath = '';
  function cycleNewRunProject() {
    const projects = (state.projects || []).filter((p) => p && p.path);
    if (!projects.length) return;
    const at = projects.findIndex((p) => p.path === el.projectSelect.value);
    void form.applyNewRunProject(projects[(at + 1) % projects.length].path);
  }

  function syncNewRunAttach() {
    if (pullBtn) pullBtn.disabled = !!state.activePluginSource;
    const items = newRunAttachStore.get().items;
    el.title.placeholder = items.length ? suggestTitle(items) : NEW_RUN_TITLE_PLACEHOLDER;
    const cards = document.getElementById('attach-cards');
    if (cards) {
      const shown = state.activePluginSource ? [] : items;
      renderAttachedCards(cards, shown, { onRemove: (seq) => newRunAttachStore.remove(seq), flagOn: () => flagOn('requirements') });
      cards.hidden = !shown.length;
    }
    const field = document.getElementById('pull-field');
    if (field) field.hidden = !flagOn('requirements') && !(state.activePluginSource ? [] : items).length;
  }
  const NEW_RUN_TITLE_PLACEHOLDER = el.title.placeholder;

  function restoreNewRunAttach() {
    syncNewRunAttach();
    const fetchJson = (url, opts = {}) => attachFetch(url, { ...opts, body: typeof opts.body === 'string' ? JSON.parse(opts.body) : opts.body, method: opts.method });
    void revalidateAttached(newRunAttachStore, fetchJson, newRunScope(newRunTarget()).scope, () => flagOn('requirements')).catch(() => {});
  }

  function mountAttachedRequirements() {
    for (const ta of [el.prompt, el.promptMarkdown]) {
      newRunHash.set(ta, attachHashSearch({
        textarea: ta, store: newRunAttachStore, doc: document, onProjectCycle: cycleNewRunProject,
        getScope: () => newRunScope(newRunTarget()).scope,
        searchFn: ({ scopeType, scopeKey, q = '', exclude = [] }) => {
          const params = new URLSearchParams({ scopeType, scopeKey, q });
          if (exclude.length) params.set('exclude', exclude.join(','));
          return attachFetch(`/api/requirements/search?${params}`);
        },
        position: (t, caret) => {
          const { x, y } = mentionAnchor(t, caret);
          return { left: Math.min(x, Math.max(0, (window.innerWidth || 0) - 330)), top: y + 4 };
        },
      }));
    }
    // Why: A real one here would move the run target before the person answers, and Cancel could not undo it.
    mountNewRunAttach({ button: pullBtn, store: newRunAttachStore, getTarget: newRunTarget, setRunTarget: () => {}, projectSelect: attachByKey });
    newRunAttachStore.subscribe(syncNewRunAttach);
    onFlagChange('requirements', syncNewRunAttach);
    el.sourceSeg?.addEventListener('click', () => setTimeout(syncNewRunAttach, 0));
    syncNewRunAttach();
  }

  return {
    newRunAttachStore, newRunHash, guardNewRunScope, askNewRunRemoveFeatures, newRunHashInput, restoreNewRunAttach,
    mountAttachedRequirements,
  };
}
