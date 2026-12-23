// ui/public/projects/folder-browser.mjs — the folder browser (#folder-browser): one folder, or several with ticks. The caller
// says where the pick goes; the New run form's own two buttons open it too.
import { jsonFetch } from '../http.mjs';
import { guardModal } from '../modal-guard.mjs';

/** Where the browser remembers the project picked last. */
export const LAST_PROJECT_KEY = 'worca-cc.lastProject';

export function createFolderBrowser({ host: el, deps }) {
  const {
    localStorage, renderProjectOptions, hideAddProject, routePickedFolders, openProjectBulkModal, setAddMsg,
    pickFolder, pickedPaths,
  } = deps;

  // --- Folder selector (Browse…): native OS dialog, in-app modal fallback ----
  let folderState = { path: '', parent: null, home: '' };

  // New Pipeline's inline form: one picked folder fills it (as before); several open the
  // review list — the form hides, and on close the dropdown selects the first added project
  // (the single Save's auto-select), else it falls back to the last project.
  function newPipelinePicks(paths) {
    routePickedFolders(paths, {
      single: applyPickedFolder,
      many: (list) => {
        hideAddProject();
        openProjectBulkModal(list, {
          onDone: ({ added }) => renderProjectOptions(added[0] || localStorage.getItem(LAST_PROJECT_KEY) || ''),
        });
      },
    });
  }

  function browseNewProjectInWorca() {
    return openFolderBrowser(el.newProjectPath.value.trim(), applyPickedFolder, { multiple: true, onSelectMany: newPipelinePicks });
  }

  // Fill the path field; prefill an EMPTY name with the folder's basename.
  function applyPickedFolder(path) {
    el.newProjectPath.value = path;
    if (!el.newProjectName.value.trim()) {
      const base = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
      if (base) el.newProjectName.value = base;
    }
  }

  // The in-app browser is shared by every Browse… button, so each opener names
  // where "Select this folder" lands. Default sink = the add-project fields.
  let folderSink = applyPickedFolder;
  // Multi mode: set only by an opener that passes { multiple: true, onSelectMany }.
  // Ticked folders (path -> name) survive navigation; every open starts empty.
  let folderManySink = null;
  const folderPicks = new Map();

  async function openFolderBrowser(seedPath, onSelect, { multiple = false, onSelectMany = null } = {}) {
    folderSink = onSelect || applyPickedFolder;
    folderManySink = multiple && typeof onSelectMany === 'function' ? onSelectMany : null;
    folderPicks.clear();
    el.folderBrowser.classList.toggle('multi', !!folderManySink);
    if (el.folderBrowserTitle) el.folderBrowserTitle.textContent = folderManySink ? 'Select folders' : 'Select a folder';
    syncFolderPicks();
    el.folderBrowser.classList.remove('hidden');
    folderGuard.opened();
    // A stale or mistyped seed path from the text field 400s; fall back to home.
    // Only the SEED gets this retry — navigation failures keep the current
    // listing (loadFolders shows the error) instead of yanking the user home.
    if (!(await loadFolders(seedPath)) && seedPath) await loadFolders('');
  }

  // Footer state for multi mode: the count line and "Add N selected"; hidden in single mode.
  function syncFolderPicks() {
    if (!el.folderSelectMany) return;
    const multi = !!folderManySink;
    const n = folderPicks.size;
    el.folderSelectMany.classList.toggle('hidden', !multi);
    el.folderPickCount.classList.toggle('hidden', !multi);
    el.folderSelectMany.disabled = n === 0;
    el.folderSelectMany.textContent = n ? `Add ${n} selected` : 'Add selected';
    el.folderPickCount.textContent = n === 1 ? '1 folder selected' : `${n} folders selected`;
    // One primary action: in multi mode "Add N selected" is it, "Select this folder" steps back.
    el.folderSelect.classList.toggle('btn-primary', !multi);
  }

  function closeFolderBrowser() {
    el.folderBrowser.classList.add('hidden');
  }

  /** Load a listing into the modal. Returns true on success. */
  async function loadFolders(path) {
    setFolderMsg('');
    try {
      const data = await jsonFetch('GET', `/api/fs/dirs?path=${encodeURIComponent(path || '')}`);
      folderState = data;
      renderFolders(data);
      return true;
    } catch (e) {
      setFolderMsg(e.message, 'err');
      return false;
    }
  }

  // Limited listing (a hosted Worca, terminal and actions off): say so, and offer each allowed
  // folder, since Up stops at them. The server refuses anything outside (403 FS_OUTSIDE_ALLOWED).
  function renderFolderScope(data) {
    if (!el.folderScope) return;
    el.folderScope.textContent = '';
    el.folderScope.classList.toggle('hidden', !data.limited);
    if (!data.limited) return;
    el.folderScope.append('This hosted Worca only browses its own data and projects folders.');
    const roots = Array.isArray(data.roots) ? data.roots : [];
    if (roots.length < 2) return;
    for (const r of roots) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn btn-sm folder-root';
      b.textContent = r.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || r;
      b.title = r;
      b.addEventListener('click', () => loadFolders(r));
      el.folderScope.append(' ', b);
    }
  }

  function renderFolders(data) {
    el.folderCurrent.textContent = data.path;
    el.folderCurrent.title = data.path;
    el.folderUp.disabled = !data.parent;
    renderFolderScope(data);
    el.folderList.textContent = '';
    if (!data.dirs.length) {
      const li = document.createElement('li');
      li.className = 'folder-empty hint';
      li.textContent = 'No subfolders.';
      el.folderList.appendChild(li);
      return;
    }
    for (const d of data.dirs) {
      const li = document.createElement('li');
      if (folderManySink) {
        li.className = 'folder-row';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'folder-pick';
        cb.checked = folderPicks.has(d.path);
        cb.setAttribute('aria-label', `Select ${d.name}`);
        cb.addEventListener('change', () => {
          if (cb.checked) folderPicks.set(d.path, d.name); else folderPicks.delete(d.path);
          syncFolderPicks();
        });
        li.appendChild(cb);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'folder-item';
      btn.textContent = d.name;
      btn.addEventListener('click', () => loadFolders(d.path));
      li.appendChild(btn);
      el.folderList.appendChild(li);
    }
  }

  function setFolderMsg(text, kind) {
    el.folderMsg.textContent = text || '';
    el.folderMsg.className = 'hint' + (kind ? ' ' + kind : '');
  }
  // A picker, often over another dialog: a backdrop click never closes it. Escape closes it, asking first
  // only when folders are ticked (multi mode); its Cancel closes at once.
  const folderGuard = guardModal(el.folderBrowser, { kind: 'form', close: () => closeFolderBrowser(), isDirty: () => folderPicks.size > 0 });

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    el.newProjectBrowse.addEventListener('click', async () => {
      el.newProjectBrowse.disabled = true;
      setAddMsg('');
      try {
        const data = await pickFolder('project', { multiple: true });   // never throws
        if (data.status === 'picked' && pickedPaths(data).length) newPipelinePicks(pickedPaths(data));
        else if (data.status === 'canceled') { /* user dismissed the dialog */ }
        else if (data.status === 'busy') setAddMsg('A folder dialog is already open. Finish or cancel it first.', 'err');
        else await browseNewProjectInWorca();                            // unsupported / error -> in-app fallback
      } finally {
        el.newProjectBrowse.disabled = false;
      }
    });
    // Worca's own browser, straight away: multi-select where the native dialog has none (Windows).
    if (el.newProjectBrowseMany) el.newProjectBrowseMany.addEventListener('click', () => { void browseNewProjectInWorca(); });

    el.folderUp.addEventListener('click', () => { if (folderState.parent) loadFolders(folderState.parent); });
    el.folderHome.addEventListener('click', () => loadFolders(''));
    el.folderSelect.addEventListener('click', () => {
      if (folderState.path) folderSink(folderState.path);
      closeFolderBrowser();
    });
    el.folderSelectMany.addEventListener('click', () => {
      const sink = folderManySink;
      const paths = [...folderPicks.keys()];
      closeFolderBrowser();
      if (sink && paths.length) sink(paths);
    });
    el.folderBrowserClose.addEventListener('click', () => folderGuard.cancel());
  }

  return {
    openFolderBrowser, wire,
  };
}
