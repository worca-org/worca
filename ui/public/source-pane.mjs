import { h } from './dom.mjs';

export function debounce(fn, ms, timers = {}) {
  const set = timers.setTimeout || ((f, t) => setTimeout(f, t));
  const clear = timers.clearTimeout || ((id) => clearTimeout(id));
  let pending = null;
  return (...args) => {
    if (pending != null) clear(pending);
    pending = set(() => { pending = null; fn(...args); }, ms);
  };
}

function taskBody(doc, text, renderMarkdown) {
  const out = text && typeof renderMarkdown === 'function' ? renderMarkdown(text) : null;
  if (out && out.kind === 'md' && out.frag) {
    const box = h(doc, 'div', 'sp-prev-body artifact-markdown');
    box.appendChild(out.frag);
    return box;
  }
  return h(doc, 'pre', 'sp-prev-body', text);
}

function collectInputs(pane) {
  const inputs = {};
  for (const node of pane.querySelectorAll('[data-input-key]')) {
    if (node.classList.contains('sp-task-browser')) continue;
    inputs[node.dataset.inputKey] = node.value;
  }
  return inputs;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function formatUpdated(iso, now = Date.now()) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { text: String(iso), title: String(iso) };
  const title = d.toLocaleString(undefined, {
    day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
  const age = now - d.getTime();
  let text;
  if (age < 0 || age < MINUTE) text = 'just now';
  else if (age < HOUR) text = `${Math.floor(age / MINUTE)}m ago`;
  else if (age < DAY) text = `${Math.floor(age / HOUR)}h ago`;
  else if (age < 7 * DAY) text = `${Math.floor(age / DAY)}d ago`;
  else {
    const sameYear = d.getFullYear() === new Date(now).getFullYear();
    text = d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
  }
  return { text, title };
}

function taskRow(doc, t, now) {
  const row = h(doc, 'div', 'sp-row');
  row.dataset.taskId = t.id;
  const title = h(doc, 'span', 'sp-row-title');
  const id = typeof t.key === 'string' ? t.key : (t.id == null ? '' : String(t.id));
  const text = t.title == null ? '' : String(t.title);
  if (id && !text.startsWith(id)) title.appendChild(h(doc, 'span', 'sp-key', id));
  title.appendChild(doc.createTextNode(text));
  row.appendChild(title);
  const meta = h(doc, 'span', 'sp-row-meta');
  for (const l of t.labels || []) meta.appendChild(h(doc, 'span', 'sp-label', l));
  if (t.updatedAt) {
    const { text, title } = formatUpdated(t.updatedAt, now);
    const el = h(doc, 'span', 'sp-updated', `updated ${text}`);
    el.title = `Updated ${title}`;
    el.dataset.updatedAt = t.updatedAt;
    meta.appendChild(el);
  }
  row.appendChild(meta);
  return row;
}

export function renderSourcePane(source, { call, doc = globalThis.document, timers, now, renderMarkdown } = {}) {
  const clock = typeof now === 'function' ? now : () => Date.now();
  const pane = h(doc, 'div', 'sp-pane');
  pane.dataset.plugin = source.plugin;
  pane.dataset.sourceId = source.sourceId;
  let rerun = null;
  for (const input of source.inputs || []) {
    const field = h(doc, 'div', 'field');
    field.appendChild(h(doc, 'label', '', input.label || input.key));
    if (input.type === 'text') {
      const t = h(doc, 'input', 'input');
      t.type = 'text';
      t.value = input.default != null ? String(input.default) : '';
      t.dataset.inputKey = input.key;
      field.appendChild(t);
    } else if (input.type === 'select') {
      const s = h(doc, 'select', 'select');
      for (const o of input.options || []) {
        const opt = h(doc, 'option', '', typeof o === 'object' ? (o.label ?? o.value) : String(o));
        opt.value = typeof o === 'object' ? String(o.value) : String(o);
        s.appendChild(opt);
      }
      if (input.default != null) s.value = String(input.default);
      s.dataset.inputKey = input.key;
      field.appendChild(s);
    } else if (input.type === 'remote-select') {
      const s = h(doc, 'select', 'select sp-remote');
      const ph = h(doc, 'option', '', 'Click to load…');
      ph.value = '';
      s.appendChild(ph);
      s.dataset.inputKey = input.key;
      s.dataset.optionsFrom = input.optionsFrom || '';
      s.addEventListener('focus', () => {
        if (s._load) return;
        s._load = (async () => {
          const options = await call(input.optionsFrom, {});
          s.replaceChildren();
          for (const o of options || []) {
            const opt = h(doc, 'option', '', o.label != null ? o.label : String(o.value));
            opt.value = String(o.value);
            s.appendChild(opt);
          }
        })().catch(() => {
          s.replaceChildren(h(doc, 'option', '', 'failed to load. Refocus to retry'));
          s._load = null;
        });
      });
      field.appendChild(s);
    } else if (input.type === 'task-browser') {
      const tb = h(doc, 'div', 'sp-task-browser');
      tb.dataset.inputKey = input.key;
      const search = h(doc, 'input', 'input sp-search');
      search.type = 'text';
      search.placeholder = `Search ${source.displayName || 'tasks'}…`;
      const results = h(doc, 'div', 'sp-results');
      const preview = h(doc, 'div', 'sp-preview viewer');
      preview.hidden = true;
      const hidden = h(doc, 'input', 'sp-task-id');
      hidden.type = 'hidden';
      let searchSeq = 0;
      const runSearch = async (text) => {
        const seq = ++searchSeq;
        results.replaceChildren(h(doc, 'div', 'hint', 'Searching…'));
        const inputs = collectInputs(pane);
        const asked = text || Object.values(inputs).some((v) => String(v || '').trim());
        try {
          const r = await call('listTasks', { inputs, search: text });
          if (seq !== searchSeq) return;
          results.replaceChildren();
          const tasks = (r && r.tasks) || [];
          for (const t of tasks) results.appendChild(taskRow(doc, t, clock()));
          if (!tasks.length) {
            results.appendChild(h(doc, 'div', 'hint', asked ? 'No tasks matched.' : 'Type to search.'));
          }
        } catch (e) {
          if (seq !== searchSeq) return;
          results.replaceChildren(asked
            ? h(doc, 'div', 'hint err', `search failed: ${e.message}`)
            : h(doc, 'div', 'hint', 'Type to search.'));
        }
      };
      const debounced = debounce(runSearch, 300, timers);
      search.addEventListener('input', () => debounced(search.value.trim()));
      rerun = () => debounced(search.value.trim());
      pane._search = runSearch;
      results.addEventListener('click', (e) => {
        const row = e.target.closest('.sp-row');
        if (!row) return;
        for (const r of results.querySelectorAll('.sp-row.sel')) r.classList.remove('sel');
        row.classList.add('sel');
        hidden.value = row.dataset.taskId;
        preview.hidden = false;
        preview.textContent = 'Loading task…';
        preview._load = (async () => {
          const task = await call('getTask', { id: row.dataset.taskId });
          preview.replaceChildren(
            h(doc, 'b', 'sp-prev-title', (task && task.title) || row.dataset.taskId),
            taskBody(doc, (task && task.body) || '', renderMarkdown),
          );
        })().catch((e) => { preview.textContent = `preview failed: ${e.message}`; });
      });
      tb.append(search, results, preview, hidden);
      field.appendChild(tb);
    }
    pane.appendChild(field);
  }
  if (rerun) {
    for (const node of pane.querySelectorAll('[data-input-key]')) {
      if (node.classList.contains('sp-task-browser')) continue;
      node.addEventListener('input', rerun);
      node.addEventListener('change', rerun);
    }
    pane._initial = pane._search('');
  }
  return pane;
}

function profileOptions(doc, sel, profiles) {
  for (const p of profiles || []) {
    const id = typeof p === 'string' ? p : String(p.id || '');
    const label = typeof p === 'string' ? '' : (p.label || '');
    const opt = h(doc, 'option', '', label ? `${label} (${id})` : id);
    opt.value = id;
    sel.appendChild(opt);
  }
  return sel;
}

const VIA_NOTE = {
  only: 'the only profile configured',
  members: 'inherited from this workspace’s projects',
  binding: '',
};

export function renderProfileBar(info, { doc = globalThis.document, onChange } = {}) {
  const { source = {}, profiles = [], profile, via, scopeLabel = '' } = info || {};
  const bar = h(doc, 'div', 'sp-profile-bar');
  bar.dataset.plugin = source.plugin || '';
  bar.dataset.sourceId = source.sourceId || '';
  if (profile) bar.dataset.profile = profile;
  bar.appendChild(h(doc, 'label', '', 'Profile'));

  const sel = profileOptions(doc, h(doc, 'select', 'select sp-profile-sel'), profiles);
  if (profile) sel.value = profile;
  sel.addEventListener('change', () => { if (typeof onChange === 'function') onChange(sel.value); });
  bar.appendChild(sel);

  const note = VIA_NOTE[via] || '';
  if (note) bar.appendChild(h(doc, 'small', 'hint', note));
  else if (scopeLabel) bar.appendChild(h(doc, 'small', 'hint', `bound to ${scopeLabel}`));
  return bar;
}

export function renderProfileGate(info, { doc = globalThis.document, onPick } = {}) {
  const { source = {}, profiles = [], via, candidates = [], scopeLabel = '' } = info || {};
  const root = h(doc, 'div', 'sp-profile-gate');
  const name = source.displayName || source.sourceId || 'This source';

  if (!profiles.length) {
    root.appendChild(h(doc, 'p', 'hint', `${name} has no profiles configured yet.`));
    const link = h(doc, 'a', 'sp-profile-settings', 'Add one on the Marketplace page');
    link.href = '#marketplace';
    root.appendChild(link);
    return root;
  }

  root.appendChild(h(doc, 'p', 'hint', via === 'conflict'
    ? `The projects in ${scopeLabel || 'this workspace'} disagree about which ${name} profile to use (${candidates.join(', ')}). Pick the one this run should read from.`
    : `Which ${name} profile does ${scopeLabel || 'this project'} pull from? Asked once, then remembered.`));

  const sel = profileOptions(doc, h(doc, 'select', 'select sp-profile-sel'), profiles);
  root.appendChild(sel);

  const use = h(doc, 'button', 'btn btn-primary btn-sm sp-profile-use', 'Use this profile');
  use.type = 'button';
  use.addEventListener('click', () => { if (typeof onPick === 'function') onPick(sel.value); });
  root.appendChild(use);
  return root;
}

export function collectSourcePane(paneEl) {
  const inputs = collectInputs(paneEl);
  const hidden = paneEl.querySelector('.sp-task-id');
  const taskId = hidden ? hidden.value : '';
  if (!taskId) return { error: 'Pick a task from the list first.' };
  return { inputs, taskId };
}
