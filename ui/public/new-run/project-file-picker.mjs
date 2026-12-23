// ui/public/new-run/project-file-picker.mjs — New run › Plan › From the project › Browse…: a small folder browser that
// settles with the path of a plan file (.md, .markdown, .txt) in the project. It reads GET /api/tools/files (the Files tab's route), which
// already keeps every path inside the project, so no server code is new. Folders (and links to folders) open, plan files
// pick, every other entry is shown but cannot be picked. A workspace names its member first; its pick is
// "<projectKey>:<path>", the form the server takes (docs/runs.md "Build from a plan"). It looks like the Files tab: the
// library's breadcrumb and file rows.
import { h } from '../script-forms.mjs';
import { openPickerShell } from '../artifact-picker.mjs';
import { paintFolderCrumbs } from '../breadcrumbs.mjs';
import { icon } from '../icons.mjs';
import { fmtSize } from '../file-size.mjs';
import { PLAN_FILE_TYPES_TEXT, isPlanFileName } from '../../../src/shared/plan-input.mjs';

const join = (dir, name) => (dir ? `${dir}/${name}` : name);

/**
 * Resolves the picked path, or `null` on Cancel or the shell's own Close. `api.files(projectKey, path)` answers
 * `{ ok, status, data: { entries: [{ name, type, size }], truncated } }`. Pass `projectKey` for one project, or
 * `members` (the workspace's project keys) for a workspace. `projectName` labels the breadcrumb's first step (a
 * workspace's is the member's key); the breadcrumb is the library's (breadcrumbs.mjs), the Files tab's own.
 */
export function openProjectFilePicker({ doc = globalThis.document, api, modal, projectKey = '', projectName = '', members = null } = {}) {
  const keys = Array.isArray(members) && members.length ? members : null;
  return openPickerShell({ doc, modal, title: 'Pick a plan file', setup: ({ body, done, failed, isSettled }) => {
    let member = keys ? keys[0] : projectKey;
    let dir = '';
    let seq = 0;

    const seg = keys ? h(doc, 'div', 'seg') : null;
    if (seg) {
      seg.setAttribute('role', 'group');
      seg.setAttribute('aria-label', 'Project');
      for (const k of keys) {
        const b = h(doc, 'button', '', k);
        b.type = 'button';
        b.dataset.member = k;
        seg.appendChild(b);
      }
    }
    const crumbs = h(doc, 'nav', 'crumbs apick-crumbs');
    crumbs.setAttribute('aria-label', 'Folder');
    const list = h(doc, 'div', 'plan-file-list');
    body.append(...(seg ? [seg] : []), crumbs, list);

    function paintSeg() {
      if (!seg) return;
      for (const b of seg.querySelectorAll('button')) {
        const on = b.dataset.member === member;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
      }
    }

    function paintCrumbs() {
      paintFolderCrumbs(crumbs, { root: keys ? member : (projectName || projectKey || 'Project'), path: dir, go: (rel) => void go(rel) });
    }

    // The rows are the Files tab's: the library's file row (docs/design-system.md › Row button), a folder or file icon,
    // the name, the size. A link is followed like there: to a folder it opens. The run reads a plan only from a plain
    // file (run-plan.mjs readProjectPlan lstat), so a link to a file, like a file of another type, shows but does not pick.
    function row(kind, name, { size = null, disabled = false, why = '' } = {}) {
      const r = h(doc, 'button', `row-btn row-btn-file is-${kind}`);
      r.type = 'button';
      r.dataset.kind = kind;
      r.dataset.name = name;
      r.disabled = disabled;
      if (why) r.title = why;
      r.append(icon(doc, kind === 'dir' ? 'folder' : 'file', 14), h(doc, 'span', 'row-btn-name', name));
      if (Number.isFinite(size)) r.append(h(doc, 'span', 'row-btn-meta', fmtSize(size)));
      return r;
    }

    function paintList(entries, truncated) {
      list.replaceChildren();
      if (dir) {
        // "Up one folder", as the Files tab names it; the breadcrumb above goes further up.
        const up = h(doc, 'button', 'row-btn row-btn-file is-up');
        up.type = 'button';
        up.dataset.kind = 'up';
        up.append(icon(doc, 'arrow-up', 14), h(doc, 'span', 'row-btn-name', 'Up one folder'));
        list.appendChild(up);
      }
      const rows = Array.isArray(entries) ? entries.filter((e) => e && typeof e.name === 'string') : [];
      for (const e of rows) {
        const isDir = e.type === 'dir' || (e.type === 'link' && e.target === 'dir');
        if (isDir) { list.appendChild(row('dir', e.name)); continue; }
        if (e.type === 'file') {
          const ok = isPlanFileName(e.name);
          list.appendChild(row('file', e.name, { size: e.size, disabled: !ok, why: ok ? '' : PLAN_FILE_TYPES_TEXT }));
          continue;
        }
        const why = e.type === 'link' && e.target === 'file' ? 'A link to a file: the run reads the plan only from a plain file. Pick the file it leads to.'
          : e.type === 'link' ? 'This link leads outside the folder.' : 'Not a file or folder.';
        list.appendChild(row('file', e.name, { disabled: true, why }));
      }
      if (!rows.length) list.appendChild(h(doc, 'p', 'hint', 'This folder is empty.'));
      if (truncated) list.appendChild(h(doc, 'p', 'hint', `Showing the first ${rows.length} entries. Type the path instead.`));
    }

    // Every move bumps `seq`: a folder that answers after a newer click is dropped, not painted over it. `member` and
    // `dir` are what is painted, so they change together, only once a listing has arrived: a click on a row that is
    // still on screen (or after a failed load) resolves against that row's own member and folder.
    async function go(path, next = member) {
      const my = ++seq;
      const old = body.querySelector('.apick-err');
      if (old) old.remove();
      const r = await api.files(next, path);
      if (isSettled() || my !== seq) return;
      if (!r.ok) return failed(r);
      member = next;
      dir = path;
      paintSeg();
      paintCrumbs();
      paintList(r.data && r.data.entries, r.data && r.data.truncated);
    }

    body.addEventListener('click', (e) => {
      const t = e.target;
      if (!t.closest) return;
      const m = t.closest('[data-member]');
      if (m) { void go('', m.dataset.member); return; }
      const r = t.closest('.row-btn-file');
      if (!r || r.disabled) return;
      if (r.dataset.kind === 'up') { void go(dir.split('/').slice(0, -1).join('/')); return; }
      if (r.dataset.kind === 'dir') { void go(join(dir, r.dataset.name)); return; }
      done(keys ? `${member}:${join(dir, r.dataset.name)}` : join(dir, r.dataset.name));
    });
    return () => go('');
  } });
}
