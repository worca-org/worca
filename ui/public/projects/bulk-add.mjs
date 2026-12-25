// ui/public/projects/bulk-add.mjs — adding several folders at once: a row per picked folder, and what became of each.
import { jsonFetch } from '../http.mjs';
import { cardAlert, fieldError } from '../feedback.mjs';
import { guardModal } from '../modal-guard.mjs';
import { LAST_PROJECT_KEY } from './folder-browser.mjs';
import { failedTitle } from '../action-errors.mjs';

export function createBulkAdd({ host: el, deps }) {
  const { state, localStorage, basenameOf, renderProjectOptions, setProjectsMsg, renderProjectsList } = deps;

  // ---- Add several projects: the review list ------------------------------------
  // Opened with 2+ picked folders (native multi-select, or the folder browser's ticks) from the
  // Projects view or New Pipeline's inline form. `onDone({added, skipped})` runs ONCE when the
  // dialog closes — however it closes — so each entry point repaints its own surface.
  let projBulk = null;   // { rows:[{path, name, include, status:''|'added'|'skipped', reason}], addedNames, onDone, saving }

  function setProjBulkMsg(text, kind) {
    if (!el.projBulkMsg) return;
    el.projBulkMsg.textContent = text || '';
    el.projBulkMsg.className = 'hint' + (kind ? ' ' + kind : '');
  }
  // A refusal concerns the dialog the user is in — a card alert above its button row.
  const projBulkCard = () => el.projectBulkModal && el.projectBulkModal.querySelector('.card');
  function projBulkAlert(title, detail = '') {
    setProjBulkMsg('');
    cardAlert(projBulkCard(), { title, detail });
  }

  // A form: a backdrop click never closes it; Escape asks once a row was unticked or renamed. While the
  // POST is out, Cancel and Escape wait for its answer.
  const projBulkGuard = el.projectBulkModal ? guardModal(el.projectBulkModal, {
    kind: 'form',
    close: () => closeProjectBulkModal(),
    busy: () => !!(projBulk && projBulk.saving),
  }) : null;

  function openProjectBulkModal(paths, { onDone = null } = {}) {
    const known = new Map((state.projects || []).map((p) => [p.path, p.name]));
    const rows = [];
    for (const path of new Set((paths || []).filter(Boolean))) {
      const registeredAs = known.get(path);
      rows.push({
        path,
        name: basenameOf(path),
        include: !registeredAs,                           // an already-registered folder starts unticked
        status: '',
        reason: registeredAs ? `already registered as “${registeredAs}”` : '',
      });
    }
    projBulk = { rows, addedNames: [], onDone, saving: false };
    if (el.projBulkTitle) el.projBulkTitle.textContent = `Add ${rows.length} projects`;
    setProjBulkMsg('');
    cardAlert(projBulkCard(), null);
    renderProjectBulkRows();
    el.projectBulkModal.classList.remove('hidden');
    projBulkGuard?.opened();
    const first = el.projBulkList.querySelector('.pb-name:not(:disabled)');
    if (first) first.focus();
  }

  // Rows that the next Add sends: ticked and not added yet.
  function projBulkPending() {
    return projBulk ? projBulk.rows.filter((r) => r.include && r.status !== 'added') : [];
  }

  function syncProjBulkSave() {
    const n = projBulkPending().length;
    el.projBulkSave.disabled = n === 0 || !!(projBulk && projBulk.saving);
    el.projBulkSave.textContent = n === 1 ? 'Add 1 project' : `Add ${n} projects`;
    if (el.projBulkClose) el.projBulkClose.disabled = !!(projBulk && projBulk.saving);
  }

  function renderProjectBulkRows() {
    el.projBulkList.textContent = '';
    if (!projBulk) return;
    for (const row of projBulk.rows) {
      const li = document.createElement('li');
      li.dataset.path = row.path;
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'pb-include';
      cb.setAttribute('aria-label', `Add ${basenameOf(row.path)}`);
      cb.addEventListener('change', () => { row.include = cb.checked; syncProjBulkSave(); });
      const name = document.createElement('input');
      name.type = 'text';
      name.className = 'input pb-name';
      name.spellcheck = false;
      name.setAttribute('aria-label', `Project name for ${row.path}`);
      name.addEventListener('input', () => { row.name = name.value; });
      name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void saveProjectBulk(); } });
      const path = document.createElement('code');
      path.className = 'pb-path';
      path.textContent = row.path;
      path.title = row.path;
      li.append(cb, name, path, document.createElement('small'));
      paintProjectBulkRow(li, row);
      el.projBulkList.appendChild(li);
    }
    syncProjBulkSave();
  }

  /** What became of a row, into the row as it stands: its fields stay the same ones. */
  function paintProjectBulkRow(li, row) {
    const added = row.status === 'added';
    const [cb, name, , status] = li.children;
    li.className = 'pb-row' + (added ? ' added' : '') + (row.status === 'skipped' ? ' skipped' : '');
    li.toggleAttribute('data-dirty-ignore', added);        // nothing of it is left to lose
    cb.checked = row.include && !added;
    cb.disabled = added;
    name.value = row.name;
    name.disabled = added;
    status.className = 'pb-status' + (row.status === 'skipped' ? ' err' : added ? ' ok' : '');
    status.textContent = added ? 'Added' : row.reason;
  }

  async function saveProjectBulk() {
    if (!projBulk || projBulk.saving) return;
    const pending = projBulkPending();
    if (!pending.length) {
      fieldError(el.projBulkList.querySelector('.pb-include:not(:disabled)'), 'Tick at least one folder to add.');
      return;
    }
    projBulk.saving = true;
    syncProjBulkSave();
    cardAlert(projBulkCard(), null);
    setProjBulkMsg(`Adding ${pending.length} …`);
    const bulk = projBulk;
    try {
      const data = await jsonFetch('POST', '/api/projects/bulk', { projects: pending.map((r) => ({ name: r.name.trim(), path: r.path })) });
      if (Array.isArray(data.projects)) state.projects = data.projects;
      let addedNow = 0;
      for (const r of Array.isArray(data.results) ? data.results : []) {
        const row = pending[r.index];                     // results answer the request BY INDEX
        if (!row) continue;
        if (r.status === 'added') {
          row.status = 'added'; row.reason = ''; row.name = r.name || row.name;
          bulk.addedNames.push(row.name);
          addedNow += 1;
        } else {
          row.status = 'skipped'; row.reason = r.reason || 'not added';
        }
      }
      if (projBulk !== bulk) return;                      // closed while the request was in flight
      const skipped = bulk.rows.filter((r) => r.status === 'skipped');
      if (!skipped.length) { closeProjectBulkModal(); return; }
      projBulkGuard.fill(() => [...el.projBulkList.children].forEach((li, i) => paintProjectBulkRow(li, bulk.rows[i])));   // the answer's own ticks
      projBulkAlert('Not every project was added',
        `${addedNow ? `Added ${addedNow}. ` : ''}${skipped.length} could not be added. See the reason on each row. Rename and press Add again, or close.`);
    } catch (e) {
      projBulkAlert(failedTitle(e.status, 'Projects not added', 'The projects may not have been added'), e.message);
    } finally {
      bulk.saving = false;
      if (projBulk === bulk) syncProjBulkSave();
    }
  }

  function closeProjectBulkModal() {
    if (!projBulk) return;
    const { onDone, addedNames, rows } = projBulk;
    projBulk = null;
    el.projectBulkModal.classList.add('hidden');
    el.projBulkList.textContent = '';
    if (onDone) onDone({ added: addedNames, skipped: rows.filter((r) => r.status === 'skipped') });
  }

  // "Added 3 projects. Skipped 1: beta (a project named "beta" already exists)."
  function bulkAddSummary(added, skipped) {
    const parts = [];
    if (added.length === 1) parts.push(`Added “${added[0]}”.`);
    else if (added.length > 1) parts.push(`Added ${added.length} projects.`);
    if (skipped.length) {
      parts.push(`Skipped ${skipped.length}: ${skipped.map((r) => `${r.name.trim() || basenameOf(r.path)} (${r.reason})`).join('; ')}.`);
    }
    return parts.join(' ');
  }

  // Projects view: repaint the list + New Pipeline dropdown, and say what happened.
  function onProjectsBulkDone({ added, skipped }) {
    if (added.length) {
      renderProjectsList();
      renderProjectOptions(localStorage.getItem(LAST_PROJECT_KEY) || ''); // keep New-pipeline dropdown in sync
    }
    const text = bulkAddSummary(added, skipped);
    if (text) setProjectsMsg(text, skipped.length ? 'warn' : 'ok');
  }

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    if (el.projectBulkModal) {
      el.projBulkSave.addEventListener('click', () => { void saveProjectBulk(); });
      el.projBulkClose.addEventListener('click', () => projBulkGuard.cancel());
    }
  }

  return {
    openProjectBulkModal, saveProjectBulk, closeProjectBulkModal, onProjectsBulkDone, wire,
  };
}
