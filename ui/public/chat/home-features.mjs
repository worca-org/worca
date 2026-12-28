import { toggleMenu } from '../workflows/menu.mjs';
import { levelShows } from '../ui-level.mjs';
import { INTENTS } from './intent.mjs';
import { homeIcon } from './home-icons.mjs';
import { KIND_ICONS } from '../design/library.mjs';
import { createDesignsGrid } from '../design/designs-grid.mjs';
import { DEFAULT_HOME_PINS, visiblePins } from '../../../src/shared/home-pins.mjs';
import { MEMORY_DEFRAG_WORKFLOW_NAME } from '../../../src/shared/workflow-capabilities.mjs';
import { h as make } from '../dom.mjs';

export const FEATURE_TABS = Object.freeze(['build', 'review', 'design', 'automate']);
export const FEATURE_TAB_LABELS = Object.freeze({ build: 'Build', review: 'Review', design: 'Design', automate: 'Automate' });
export const FEATURE_TAB_KEY = 'worca-cc.chat.featureTab';
export const DESIGNS_OPEN_KEY = 'worca-cc.chat.designsOpen';
export const PICKER_MAX = 8;

export const STARTER_PROMPTS = Object.freeze({
  fix: 'Fix this issue: ',
  research: 'Research this and write a report: ',
  reviewPr: 'Review this pull request and say whether it is ready to merge or needs changes: ',
  security: 'Do a deep security review of this pull request: ',
  reviewDoc: 'Review this document and leave comments: ',
  chain: 'When this run finishes, start a run that ',
  watch: 'Every hour, review the new pull requests in ',
});

const card = (id, label, hint, icon, act, min = 'simple', extra = {}) => Object.freeze({ id, label, hint, icon, min, ...extra, act: Object.freeze(act) });
const kindCard = (kind, label, hint) => card(kind, label, hint, KIND_ICONS[kind], { design: kind });
export const FEATURE_CARDS = Object.freeze({
  build: Object.freeze([
    card('run', 'New run', 'Start a pipeline', 'run', { intent: 'run' }),
    card('workflow', 'Build workflow', 'Describe it, get the graph', 'workflow', { intent: 'workflow' }),
    card('fix', 'Fix an issue', 'From GitHub or Jira', 'target', { prefill: 'fix' }),
    card('research', 'Research', 'Dig in, get a report', 'book-open', { prefill: 'research' }),
    card('script', INTENTS.script.label, 'Automate a check', 'script', { intent: 'script' }, 'simple', { flag: 'scripts' }),
  ]),
  review: Object.freeze([
    card('review-pr', 'Review a PR', 'Ready or changes', 'pull-request', { prefill: 'reviewPr' }),
    card('security', 'Security review', 'Deep pass over a PR', 'shield', { prefill: 'security' }),
    card('review-doc', 'Review a document', 'Comments on a doc', 'file-check', { prefill: 'reviewDoc' }),
    card('diff', 'Explain a diff', 'What a run changed', 'diff', { intent: 'diff', picker: 'finished' }, 'advanced', { needsGit: true }),
  ]),
  design: Object.freeze([
    kindCard('web', 'Page', 'A page or poster'),
    kindCard('presentation', 'Presentation', 'Slides with notes'),
    kindCard('pitch', 'Pitch deck', 'Slides that ask'),
    kindCard('video', 'Video', 'A short promo film'),
    kindCard('document', 'Document', 'A proposal or spec'),
  ]),
  automate: Object.freeze([
    card('schedule', 'Schedule', 'Nightly or on a timer', 'schedule', { intent: 'schedule' }, 'advanced'),
    card('chain', 'Chain runs', 'Start after another', 'link', { prefill: 'chain' }, 'advanced'),
    card('watch', 'Watch PRs', 'Review new PRs hourly', 'eye', { prefill: 'watch' }, 'advanced'),
    card('track', 'Track a run', 'Follow it live', 'track', { intent: 'track', picker: 'live' }),
    card('away', 'Away mode', 'Answers while you’re out', 'away', { arm: 'away' }),
  ]),
});

export const BUILD_MAX = 5;

const PICKERS = Object.freeze({
  live: Object.freeze({ header: 'Live', empty: 'Nothing running' }),
  finished: Object.freeze({ header: 'Finished', empty: 'No finished runs' }),
});

const MORE_LEVEL = Object.freeze({ metrics: 'expert', model: 'expert', workspace: 'advanced', remember: 'advanced', tasks: 'advanced' });
const MORE_FLAG = Object.freeze({ tasks: 'tasks' });
const DEFAULT_FLAGS = Object.freeze({ scripts: true, tasks: false });

export function shownCards(tab, { flags = {} } = {}, cards = FEATURE_CARDS) {
  const f = { ...DEFAULT_FLAGS, ...(flags || {}) };
  let list = (cards[tab] || []).filter((c) => !c.flag || f[c.flag] === true);
  if (tab === 'build' && list.length > BUILD_MAX) {
    const without = list.filter((c) => c.id !== 'script');
    list = without.length <= BUILD_MAX ? without : without.slice(0, BUILD_MAX);
  }
  return list;
}

export function runMention(r) {
  const title = String((r && r.title) || '').trim() || 'Run';
  const id = (r && (r.pipelineId || r.runId)) || '';
  return id ? `“${title}” (#${id})` : `“${title}”`;
}

export function readFeatureTab(storage, { designOn = true } = {}) {
  let v = null;
  try { v = storage ? storage.getItem(FEATURE_TAB_KEY) : null; } catch { v = null; }
  if (!FEATURE_TABS.includes(v)) return 'build';
  if (v === 'design' && !designOn) return 'build';
  return v;
}

export function moreActionItems({ level = 'expert', flags = {}, pins = [...DEFAULT_HOME_PINS], workflows = null, project = '', scriptCard = false, deps }) {
  const f = { ...DEFAULT_FLAGS, ...(flags || {}) };
  const arm = (id) => () => deps.setIntent(id);
  const items = [];
  if (f.scripts === true && !scriptCard) items.push({ label: INTENTS.script.label, onSelect: arm('script') });
  items.push({ label: 'Add project', onSelect: () => { if (deps.addProject) deps.addProject(); } });
  items.push({ label: 'Readiness check', onSelect: () => { if (deps.readinessCheck) deps.readinessCheck(); } });
  items.push({ label: 'Tidy memory', onSelect: () => {
    deps.setIntent('run');
    deps.prefill(project ? `Run ${MEMORY_DEFRAG_WORKFLOW_NAME} on ${project}` : `Run ${MEMORY_DEFRAG_WORKFLOW_NAME}`);
  } });
  for (const id of Object.keys(MORE_LEVEL)) {
    if (!levelShows(level, MORE_LEVEL[id])) continue;
    if (MORE_FLAG[id] && f[MORE_FLAG[id]] !== true) continue;
    items.push({ label: INTENTS[id].label, onSelect: arm(id) });
  }
  const pinned = visiblePins({ pins, workflows });
  if (pinned.length) {
    items.push({ header: 'Pinned' });
    for (const p of pinned) items.push({ label: p.name, onSelect: () => deps.setIntent('run', { workflow: { id: p.id, name: p.name } }) });
  }
  return items;
}

export function createFeatureBlock({ doc, deps, getRuns = () => ({ live: [], finished: [] }), storage = null, timers = null }) {
  const h = (tag, cls, text) => make(doc, tag, cls, text);
  const level = () => (typeof deps.level === 'function' ? deps.level() : 'expert');
  const designAllowed = () => (typeof deps.designOn === 'function' ? !!deps.designOn() : true);
  let designOn = designAllowed();
  let flags = { ...DEFAULT_FLAGS };
  let pins = [...DEFAULT_HOME_PINS];
  let workflows = null;
  let menu = null;
  let picked = null;
  let tab = readFeatureTab(storage, { designOn });
  let designsOpen = false;
  try { designsOpen = !!storage && storage.getItem(DESIGNS_OPEN_KEY) === '1'; } catch { designsOpen = false; }
  let grid = null;

  const el = h('section', 'chat-feat');
  el.setAttribute('aria-label', 'Start something');
  const head = h('div', 'chat-feat-head');
  const tablist = h('div', 'chat-feat-tabs tabs');
  tablist.setAttribute('role', 'tablist');
  tablist.setAttribute('aria-label', 'Start something');
  const tabBtns = new Map();
  for (const t of FEATURE_TABS) {
    const b = h('button', 'chat-feat-tab tab', FEATURE_TAB_LABELS[t]);
    b.type = 'button';
    b.id = `chat-feat-tab-${t}`;
    b.dataset.tab = t;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-controls', 'chat-feat-panel');
    b.addEventListener('click', () => select(t, { user: true }));
    tabBtns.set(t, b);
    tablist.appendChild(b);
  }
  const panel = h('div', 'chat-feat-panel');
  panel.id = 'chat-feat-panel';
  panel.setAttribute('role', 'tabpanel');
  const foot = h('div', 'chat-feat-foot');
  const more = h('button', 'btn btn-quiet btn-icon chat-feat-more');
  more.type = 'button';
  more.title = 'More actions';
  more.setAttribute('aria-label', 'More actions');
  more.append(homeIcon(doc, 'more', 16));
  more.setAttribute('aria-haspopup', 'menu');
  more.setAttribute('aria-expanded', 'false');
  const designsBtn = h('button', 'btn chat-feat-designs-btn');
  designsBtn.type = 'button';
  designsBtn.setAttribute('aria-controls', 'chat-feat-designs');
  let chevron = homeIcon(doc, 'chevron-down', 12);
  let chevronUp = false;
  designsBtn.append(homeIcon(doc, 'widgets', 14), h('span', null, 'Your designs'), chevron);
  const findHold = h('span', 'chat-feat-find');
  findHold.append(homeIcon(doc, 'search', 14));
  foot.append(designsBtn, findHold);
  const region = h('div', 'chat-feat-designs');
  region.id = 'chat-feat-designs';
  head.append(tablist, more);
  el.append(head, panel, foot, region);

  const visibleTabs = () => FEATURE_TABS.filter((t) => t !== 'design' || designOn);

  function arm(id) {
    deps.setIntent(id);
    if (INTENTS[id].prefill) deps.prefill(INTENTS[id].prefill);
  }
  function openPicker(kind, anchor) {
    const p = PICKERS[kind];
    const runs = getRuns() || {};
    const list = Array.isArray(runs[kind === 'live' ? 'live' : 'finished']) ? runs[kind === 'live' ? 'live' : 'finished'].filter(Boolean).slice(0, PICKER_MAX) : [];
    const items = [{ header: p.header }];
    if (!list.length) items.push({ label: p.empty, disabled: true });
    for (const r of list) items.push({ label: String(r.title || 'Run'), hint: String(r.project || ''), onSelect: () => deps.prefill(runMention(r)) });
    menu = toggleMenu({ doc, anchor, items, label: INTENTS[kind === 'live' ? 'track' : 'diff'].label });
  }
  function act(c, anchor) {
    const a = c.act;
    if (a.design) { deps.setDesignFormat(a.design); return; }
    if (a.arm) { arm(a.arm); return; }
    if (a.picker) {
      deps.setIntent(a.intent, { focus: false });
      openPicker(a.picker, anchor);
      return;
    }
    if (a.intent) { deps.setIntent(a.intent); return; }
    deps.prefill(STARTER_PROMPTS[a.prefill]);
    deps.focusComposer();
  }
  function buildCard(c) {
    const b = h('button', 'chat-feat-card');
    b.type = 'button';
    b.dataset.card = c.id;
    b.dataset.minLevel = c.min;
    if (c.needsGit) b.dataset.needsGit = '';
    const ic = c.icon.startsWith('<svg') ? h('span', 'chat-ic') : homeIcon(doc, c.icon, 20);
    if (c.icon.startsWith('<svg')) ic.innerHTML = c.icon;
    b.append(ic, h('span', 'chat-feat-card-l', c.label), h('span', 'chat-feat-card-h', c.hint));
    if (c.act.picker) { b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', 'false'); }
    b.addEventListener('click', () => act(c, b));
    return b;
  }

  function paintTabs({ focus = false } = {}) {
    for (const [t, b] of tabBtns) {
      const on = t === tab;
      b.hidden = t === 'design' && !designOn;
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
      b.classList.toggle('is-on', on);
    }
    panel.setAttribute('aria-labelledby', `chat-feat-tab-${tab}`);
    panel.replaceChildren(...shownCards(tab, { flags }).map(buildCard));
    paintFoot();
    if (focus) tabBtns.get(tab).focus({ preventScroll: true });
  }
  const designsShow = () => designOn && tab === 'design' && designsOpen;
  function paintFoot() {
    const onDesign = designOn && tab === 'design';
    more.hidden = onDesign;
    foot.hidden = !onDesign;
    designsBtn.hidden = !onDesign;
    designsBtn.setAttribute('aria-expanded', designsOpen ? 'true' : 'false');
    if (chevronUp !== designsOpen) {
      const next = homeIcon(doc, designsOpen ? 'chevron-up' : 'chevron-down', 12);
      chevron.replaceWith(next);
      chevron = next;
      chevronUp = designsOpen;
    }
    region.hidden = !designsShow();
    findHold.hidden = !designsShow() || !grid;
  }
  function loadDesigns() {
    if (!designsShow()) return;
    if (!grid) {
      grid = createDesignsGrid({
        doc,
        win: timers && typeof timers.setTimeout === 'function' ? timers : doc.defaultView,
        fetch: (...a) => deps.fetch(...a),
        navigate: (hash) => { if (typeof deps.openDesign === 'function') deps.openDesign(hash); },
      });
      region.append(grid.el);
      findHold.append(grid.find);
      paintFoot();
    }
    void grid.open();
  }
  function dropGrid() {
    grid?.destroy();
    grid = null;
  }
  function select(t, { user = false, focus = false } = {}) {
    if (!FEATURE_TABS.includes(t) || (t === 'design' && !designOn)) return;
    closeMenu();
    const was = tab;
    tab = t;
    if (user) {
      picked = t;
      try { if (storage) storage.setItem(FEATURE_TAB_KEY, t); } catch {}
    }
    paintTabs({ focus });
    if (user && t === 'design' && was !== 'design') loadDesigns();
  }
  tablist.addEventListener('keydown', (e) => {
    const list = visibleTabs();
    const i = list.indexOf(tab);
    let n = null;
    if (e.key === 'ArrowRight') n = list[(i + 1) % list.length];
    else if (e.key === 'ArrowLeft') n = list[(i - 1 + list.length) % list.length];
    else if (e.key === 'Home') n = list[0];
    else if (e.key === 'End') n = list[list.length - 1];
    if (!n) return;
    e.preventDefault();
    select(n, { user: true, focus: true });
  });

  more.addEventListener('click', () => {
    const scriptCard = tab === 'build' && shownCards('build', { flags }).some((c) => c.id === 'script');
    menu = toggleMenu({ doc, anchor: more, align: 'end', label: 'More actions',
      items: moreActionItems({ level: level(), flags, pins, workflows, scriptCard, project: typeof deps.project === 'function' ? deps.project() || '' : '', deps }) });
  });
  designsBtn.addEventListener('click', () => {
    designsOpen = !designsOpen;
    try { if (storage) storage.setItem(DESIGNS_OPEN_KEY, designsOpen ? '1' : '0'); } catch {}
    if (!designsOpen) grid?.reset();
    paintFoot();
    loadDesigns();
  });

  function closeMenu() {
    const m = menu;
    menu = null;
    if (!m || !m.el.isConnected) return;
    const had = m.el.contains(doc.activeElement);
    m.close();
    if (had && m.anchor.isConnected) m.anchor.focus({ preventScroll: true });
  }
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !menu || !menu.el.isConnected) return;
    e.preventDefault();
    e.stopPropagation();
    closeMenu();
  });

  paintTabs();
  return {
    el,
    select,
    tab: () => tab,
    setFlags(next) {
      const was = flags.scripts;
      flags = { ...DEFAULT_FLAGS, ...(next || {}) };
      if (tab !== 'build' || flags.scripts === was) return;
      closeMenu();
      const a = doc.activeElement;
      const inPanel = !!a && panel.contains(a);
      const id = inPanel ? a.dataset.card : null;
      paintTabs();
      if (!inPanel) return;
      const back = (id && panel.querySelector(`[data-card="${id}"]`)) || tabBtns.get(tab);
      back.focus({ preventScroll: true });
    },
    setPins(next = {}) {
      if (Array.isArray(next.pins)) pins = [...next.pins];
      if (Array.isArray(next.workflows)) workflows = next.workflows;
    },
    setDesignOn(on) {
      closeMenu();
      designOn = !!on;
      if (!designOn) dropGrid();
      if (!designOn && tab === 'design') tab = 'build';
      else if (designOn && tab === 'build') tab = picked && picked !== 'design' ? picked : readFeatureTab(storage, { designOn });
      paintTabs();
    },
    showDesign({ designs = false } = {}) {
      if (!designOn) return;
      if (designs) designsOpen = true;
      select('design');
    },
    loadDesigns,
    pushDesignFrame(f) { if (grid && designsShow()) grid.pushFrame(f); },
    closeMenu,
    destroy() { closeMenu(); dropGrid(); el.remove(); },
  };
}
