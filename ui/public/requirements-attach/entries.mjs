import { flagOn as pageFlagOn, onFlagChange as pageOnFlagChange } from '../flags.mjs';
import { jsonFetch } from '../http.mjs';
import { pullLabel } from './cards.mjs';
import { openAttachPicker } from './picker.mjs';
import { revalidate } from './revalidate.mjs';

const FLAG = 'requirements';
const SEARCH_URL = '/api/requirements/search';

export function jsonFetcher(fetchFn = (...a) => globalThis.fetch(...a)) {
  return async (url, { method = 'GET', body, signal } = {}) => {
    try { return await jsonFetch(method, url, body, { signal, fetch: fetchFn }); } catch (err) {
      if (err.status) err.message = `HTTP ${err.status}`;
      throw err;
    }
  };
}

const firstOf = (list) => (Array.isArray(list) && typeof list[0] === 'string' && list[0] ? list[0] : null);

export function newRunScope(target) {
  const t = target || {};
  if (t.runTarget === 'project' && t.projectKey) return { scope: { scopeType: 'project', scopeKey: t.projectKey }, projectDir: t.projectPath || null };
  if (t.runTarget === 'workspace' && t.workspaceId) return { scope: { scopeType: 'workspace', scopeKey: t.workspaceId }, projectDir: firstOf(t.workspacePaths) };
  return { scope: null, projectDir: null };
}

function chatScope(s) {
  if (!s) return null;
  if (s.scopeType && s.scopeKey) return { scopeType: s.scopeType, scopeKey: s.scopeKey };
  if (s.projectKey) return { scopeType: 'project', scopeKey: s.projectKey };
  if (s.workspaceId) return { scopeType: 'workspace', scopeKey: s.workspaceId };
  return null;
}

function searchFnFor(fetchJson) {
  return ({ scopeType, scopeKey, q = '', exclude = [] }) => {
    const params = new URLSearchParams({ scopeType, scopeKey, q });
    if (exclude.length) params.set('exclude', exclude.join(','));
    return fetchJson(`${SEARCH_URL}?${params}`);
  };
}

const objectBody = (fetchJson) => (url, opts = {}) => {
  const { headers: _headers, body, ...rest } = opts;
  return fetchJson(url, { ...rest, ...(typeof body === 'string' ? { body: JSON.parse(body) } : body === undefined ? {} : { body }) });
};

function mountEntry({ button, store, getScope, getProjects, onProject, doc, flagOn, onFlagChange, fetchJson, paint = null }) {
  if (!button) return () => {};
  const searchFn = searchFnFor(fetchJson);
  const toObjectBody = objectBody(fetchJson);
  let picking = false;

  const syncLabel = () => {
    const n = store.get().items.length;
    if (paint) paint(button, n); else button.textContent = pullLabel(n);
  };
  const recheck = () => revalidate(store, toObjectBody, getScope(), flagOn).catch(() => ({ ok: false, changed: false }));
  const syncFlag = () => { button.hidden = !flagOn(); };

  syncFlag();
  syncLabel();
  const offStore = store.subscribe(syncLabel);
  const offFlag = onFlagChange(() => { syncFlag(); void recheck(); });

  const onClick = async () => {
    if (!flagOn() || picking) return;
    picking = true;
    try {
      const projects = getScope() ? [] : await getProjects();
      await openAttachPicker({ store, scope: getScope, searchFn, onProject, projects, trigger: button, doc });
    } finally { picking = false; }
  };
  button.addEventListener('click', onClick);
  void recheck();

  return () => {
    button.removeEventListener('click', onClick);
    offStore();
    offFlag();
  };
}

export function mountNewRunAttach({
  button, store, getTarget, setRunTarget, projectSelect = null, doc = globalThis.document,
  flagOn = () => pageFlagOn(FLAG), onFlagChange = (fn) => pageOnFlagChange(FLAG, fn), fetchJson = jsonFetcher(),
}) {
  const getScope = () => newRunScope(getTarget()).scope;
  const getProjects = async () => [...(projectSelect?.options || [])]
    .filter((o) => o.value).map((o) => ({ key: o.value, name: o.textContent.trim() || o.value }));
  const onProject = (key) => {
    setRunTarget('project');
    if (!projectSelect) return;
    projectSelect.value = key;
    projectSelect.dispatchEvent(new (doc.defaultView.Event)('change', { bubbles: true }));
  };
  return mountEntry({ button, store, getScope, getProjects, onProject, doc, flagOn, onFlagChange, fetchJson });
}

export function mountChatAttach({
  button, store, getScope, setScope, doc = globalThis.document,
  flagOn = () => pageFlagOn(FLAG), onFlagChange = (fn) => pageOnFlagChange(FLAG, fn), fetchJson = jsonFetcher(), paint = null,
}) {
  const scopeNow = () => chatScope(getScope());
  const getProjects = async () => {
    try {
      const data = await fetchJson('/api/projects');
      return ((data && data.projects) || []).filter((p) => p && p.key).map((p) => ({ key: p.key, name: p.name || p.key }));
    } catch { return []; }
  };
  const onProject = (key) => { setScope({ pinned: true, projectKey: key }); };
  return mountEntry({ button, store, getScope: scopeNow, getProjects, onProject, doc, flagOn, onFlagChange, fetchJson, paint });
}
