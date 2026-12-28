import { SOURCE_BRANCH_TEXT, isFixedBranchName } from '../../src/shared/chat-source-branch.mjs';

export function remoteOnlyNames(data) {
  const remote = data && data.remote && Array.isArray(data.remote.branches) ? data.remote : null;
  if (!remote) return [];
  const have = new Set(Array.isArray(data.branches) ? data.branches : []);
  return remote.branches.filter((b) => typeof b === 'string' && b && !have.has(b));
}

const FRESH_MS = 45_000;

export function mountFixedBranchPicker(line, { projectDir, own = null, fetchFn = (url) => fetch(url), doc = line.ownerDocument, now = () => Date.now() } = {}) {
  const wrap = doc.createElement('div'); wrap.className = 'select-wrap';
  const select = doc.createElement('select'); select.className = 'select'; select.setAttribute('aria-label', 'Fixed branch');
  wrap.append(select); wrap.hidden = true; line.append(wrap);
  let changed = false;
  const option = (value, label) => { const o = doc.createElement('option'); o.value = value; o.textContent = label; return o; };
  const only = (text) => { select.replaceChildren(option('', text)); select.disabled = true; };
  only(SOURCE_BRANCH_TEXT.loading);
  let listed = null;
  const paint = (local, remote, remoteName) => {
    const keep = listed === null ? own : (select.value || null);
    select.disabled = false; select.replaceChildren(option('', SOURCE_BRANCH_TEXT.option));
    const group = (label, names, suffix = '') => {
      if (!names.length) return;
      const g = doc.createElement('optgroup'); g.label = label;
      for (const name of names) g.append(option(name, `${name}${suffix}`));
      select.append(g);
    };
    group('Branches', local);
    group('Remote only', remote, remoteName ? ` (on ${remoteName})` : '');
    if (keep && !local.includes(keep) && !remote.includes(keep)) select.append(option(keep, `${keep} (not found)`));
    select.value = keep || '';
  };
  let busy = false; let readAt = 0; let failed = false; let waiting = null;
  const load = () => {
    if (busy || (readAt && !failed && now() - readAt < FRESH_MS)) return;
    busy = true; select.setAttribute('aria-busy', 'true');
    Promise.resolve().then(() => fetchFn(`/api/branches?projectDir=${encodeURIComponent(projectDir)}&fresh=1`))
      .then((r) => (r && r.ok ? r.json() : null)).catch(() => null)
      .then((data) => {
        busy = false;
        if (!select.isConnected) return;
        select.removeAttribute('aria-busy'); readAt = now(); failed = !data;
        if (!data) {
          if (listed !== null) return;
          select.replaceChildren(option('', SOURCE_BRANCH_TEXT.failedList)); select.disabled = false;
          if (own) { select.append(option(own, own)); select.value = own; }
          return;
        }
        const local = (Array.isArray(data.branches) ? data.branches : []).filter(isFixedBranchName);
        const remote = remoteOnlyNames(data).filter(isFixedBranchName);
        const next = JSON.stringify([local, remote]);
        if (next === listed) return;
        const apply = () => { paint(local, remote, data.remote ? data.remote.name : ''); listed = next; };
        if (listed !== null && doc.activeElement === select) waiting = apply; else apply();
      });
  };
  select.addEventListener('focus', load);
  select.addEventListener('blur', () => { const apply = waiting; waiting = null; if (apply) apply(); });
  select.addEventListener('change', () => { changed = true; });
  return {
    select,
    read: () => select.value || null,
    setVisible: (on) => { wrap.hidden = !on; if (on) load(); },
    dirty: () => changed,
  };
}
