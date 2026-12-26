import { normaliseLabels } from '../../src/shared/run-labels.mjs';
import { parseTag, formatTag } from '../../src/shared/run-tags.mjs';
import { doneStatusWord } from '../../src/shared/ship-words.mjs';
import { keyGlyph } from './list-keys.mjs';
import { DATE_GROUP_TITLE } from './runs-list.mjs';

export const VIEW_KEY = 'worca-cc.runs.view';
export const DEFAULT_VIEW = Object.freeze({ show: 'all', groupBy: 'none', person: '', labels: Object.freeze([]), tags: Object.freeze([]) });
const SHOW = [['all', 'All'], ['needs', 'Needs you'], ['running', 'Running'], ['waiting', 'Waiting'], ['finished', 'Finished'], ['ready', doneStatusWord('ready')], ['archived', 'Archived']];
const GROUP = [['date', 'Date', DATE_GROUP_TITLE], ['project', 'Project'], ['none', 'None']];
const OLD_SHOW = { all: 'all', live: 'running', finished: 'finished', needs: 'needs', archived: 'archived' };

function cleanTags(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const r = typeof raw === 'string' ? parseTag(raw) : { error: true };
    if (r.error) continue;
    const t = raw.includes(':') ? formatTag(r.tag) : r.tag.key;
    if (!out.includes(t)) out.push(t);
  }
  return out.slice(0, 20);
}

function clean(v) {
  return {
    show: SHOW.some(([id]) => id === v?.show) ? v.show : 'all',
    groupBy: GROUP.some(([id]) => id === v?.groupBy) ? v.groupBy : 'none',
    person: typeof v?.person === 'string' ? v.person : '',
    labels: normaliseLabels(Array.isArray(v?.labels) ? v.labels.filter((l) => typeof l === 'string') : []).labels.slice(0, 20),
    tags: cleanTags(v?.tags),
  };
}

export function loadRunsView(storage) {
  try {
    const raw = storage.getItem(VIEW_KEY);
    if (raw) return clean(JSON.parse(raw));
    const f = storage.getItem('worca-cc.runs.filter');
    const g = storage.getItem('worca-cc.runs.groupBy');
    if (f == null && g == null) return { ...DEFAULT_VIEW };
    const v = clean({ show: OLD_SHOW[f] || 'all', groupBy: g === 'project' || g === 'date' ? g : 'none' });
    storage.setItem(VIEW_KEY, JSON.stringify(v));
    storage.removeItem('worca-cc.runs.filter');
    storage.removeItem('worca-cc.runs.groupBy');
    return v;
  } catch { return { ...DEFAULT_VIEW }; }
}

export function saveRunsView(storage, v) {
  // Why: setItem throws when browser storage is full: uncaught, a choice in the View menu does nothing.
  try { storage.setItem(VIEW_KEY, JSON.stringify(clean(v))); } catch {}
}

const isUnfiltered = (v) => v.show === 'all' && !v.person && !(v.labels || []).length && !(v.tags || []).length;

export function viewChip(v, { shown, total, personName = '' }) {
  if (isUnfiltered(v)) return '';
  const parts = [];
  if (v.show !== 'all') parts.push(SHOW.find(([id]) => id === v.show)[1]);
  if (v.person) parts.push(personName || v.person);
  parts.push(v.show === 'archived' ? `${shown} run${shown === 1 ? '' : 's'}` : `${shown} of ${total} runs`);
  return parts.join(' · ');
}

const segment = (label, value, opts, onSelect) => ({ segmented: true, label, value,
  options: opts.map(([id, l, title]) => ({ id, label: l, ...(title ? { title } : {}) })), onSelect });

export function viewMenuItems(v, counts, { people = [], onPick, showOpts = SHOW, sortOpts = null, groupOpts = GROUP, extraSegments = [], mac = false, onTags = null }) {
  const n = (x) => (x == null ? '' : String(x));
  const items = [{ header: 'Show' }];
  for (const [id, label] of showOpts) items.push({ label, hint: n(counts[id]), checked: v.show === id, onSelect: () => onPick({ show: id }) });
  if (sortOpts) items.push(segment('Sort by', v.sort, sortOpts, (id) => onPick({ sort: id })));
  items.push(segment('Group by', v.groupBy, groupOpts, (id) => onPick({ groupBy: id })));
  for (const x of extraSegments) items.push(segment(x.label, v[x.key], x.opts, (id) => onPick({ [x.key]: id })));
  if (people.length) {
    items.push({ header: 'Started by' }, { label: 'Everyone', checked: !v.person, onSelect: () => onPick({ person: '' }) });
    for (const p of people) items.push({ label: p.name, checked: v.person === p.key, onSelect: () => onPick({ person: p.key }) });
  }
  if (onTags) items.push({ label: 'Tags', onSelect: onTags });
  items.push({ sep: true }, { label: 'Select', hint: `${keyGlyph('mod', mac)} click`, onSelect: () => onPick({ select: true }) },
    { label: 'Keyboard shortcuts', hint: '?', onSelect: () => onPick({ shortcuts: true }) });
  return items;
}
