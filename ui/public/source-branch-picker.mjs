// ui/public/source-branch-picker.mjs — the Fixed branch select of Settings › Chat › Chat runs: source branch: local branches
// and a "Remote only" group, read from GET /api/branches (fresh), living on the same line as the mode select.
import { SOURCE_BRANCH_TEXT } from '../../src/shared/chat-source-branch.mjs';

/** Remote branch names with no local twin (the "Remote only" group). */
export function remoteOnlyNames(data) {
  const remote = data && data.remote && Array.isArray(data.remote.branches) ? data.remote : null;
  if (!remote) return [];
  const have = new Set(Array.isArray(data.branches) ? data.branches : []);
  return remote.branches.filter((b) => typeof b === 'string' && b && !have.has(b));
}

/**
 * Mount the branch select into `line` (the mode select's `.drow-control`), after the mode select's box.
 * `own` is the stored branch name (or null). Returns { select, read, setVisible, dirty }:
 * read() → the picked name or null; dirty() → the person changed it.
 */
export function mountFixedBranchPicker(line, { projectDir, own = null, fetchFn = (url) => fetch(url), doc = line.ownerDocument } = {}) {
  const wrap = doc.createElement('div'); wrap.className = 'select-wrap';
  const select = doc.createElement('select'); select.className = 'select inherit-input'; select.setAttribute('aria-label', 'Fixed branch');
  wrap.append(select); wrap.hidden = true; line.append(wrap);
  let changed = false;
  const option = (value, label) => { const o = doc.createElement('option'); o.value = value; o.textContent = label; return o; };
  const only = (text) => { select.replaceChildren(option('', text)); select.disabled = true; };
  only(SOURCE_BRANCH_TEXT.loading);
  const paint = (data) => {
    const local = Array.isArray(data.branches) ? data.branches : [];
    const remote = remoteOnlyNames(data);
    select.disabled = false; select.replaceChildren(option('', SOURCE_BRANCH_TEXT.option));
    const group = (label, names, suffix = '') => {
      if (!names.length) return;
      const g = doc.createElement('optgroup'); g.label = label;
      for (const name of names) g.append(option(name, `${name}${suffix}`));
      select.append(g);
    };
    group('Branches', local);
    group('Remote only', remote, data.remote ? ` (on ${data.remote.name})` : '');
    if (own && !local.includes(own) && !remote.includes(own)) select.append(option(own, `${own} (not found)`));
    select.value = own || '';
  };
  fetchFn(`/api/branches?projectDir=${encodeURIComponent(projectDir)}&fresh=1`)
    .then((r) => (r && r.ok ? r.json() : null)).catch(() => null)
    .then((data) => {
      if (data) { paint(data); return; }
      only(SOURCE_BRANCH_TEXT.failed);
      if (own) { select.append(option(own, `${own} (not found)`)); select.value = own; select.disabled = false; }
    });
  select.addEventListener('change', () => { changed = true; });
  return {
    select,
    read: () => select.value || null,
    setVisible: (on) => { wrap.hidden = !on; },
    dirty: () => changed,
  };
}
