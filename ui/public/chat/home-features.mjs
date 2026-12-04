// ui/public/chat/home-features.mjs — the Chat home's feature block under the composer: tabs Build · Review · Design ·
// Automate, a grid of cards per tab, and a "More actions" menu. A card only ARMS the composer (an intent chip, a
// starter prompt, a design-format chip) — nothing is sent until the person sends. Track a run and Explain a diff also
// open a run picker whose pick prefills a mention of that run. The remembered tab lives in localStorage
// (`worca-cc.chat.featureTab`); a stored `design` while the design flag is off reads as Build.
import { toggleMenu } from '../workflows/menu.mjs';
import { levelShows } from '../ui-level.mjs';
import { INTENTS } from './intent.mjs';
import { homeIcon } from './home-icons.mjs';
import { KIND_ICONS } from '../design/library.mjs';
import { DEFAULT_HOME_PINS, visiblePins } from '../../../src/shared/home-pins.mjs';

export const FEATURE_TABS = Object.freeze(['build', 'review', 'design', 'automate']);
export const FEATURE_TAB_LABELS = Object.freeze({ build: 'Build', review: 'Review', design: 'Design', automate: 'Automate' });
export const FEATURE_TAB_KEY = 'worca-cc.chat.featureTab';
/** The built-in workflow's name (src/core/graph/builtin-workflows.mjs MEMORY_DEFRAG_WORKFLOW_NAME). */
export const MEMORY_DEFRAG_NAME = 'Memory defragment';
/** Built-in workflow ids (src/core/graph/builtin-workflows.mjs). */
export const BUILTIN_WORKFLOW_IDS = Object.freeze(['wf_default', 'wf_lean_build', 'wf_memory_defrag']);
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
    card('shape', 'Shape a plan', 'Agree, slice, then build', 'shape', { intent: 'shape' }),
    card('workflow', 'Build workflow', 'Describe it, get the graph', 'workflow', { intent: 'workflow' }),
    card('fix', 'Fix an issue', 'From GitHub or Jira', 'target', { prefill: 'fix' }),
    card('research', 'Research', 'Dig in, get a report', 'book-open', { prefill: 'research' }),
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

const PICKERS = Object.freeze({
  live: Object.freeze({ header: 'Live', empty: 'Nothing running' }),
  finished: Object.freeze({ header: 'Finished', empty: 'No finished runs' }),
});

/** The More menu's built-in intents (Away mode is a card): the interface mode each belongs to, as today. */
const MORE_LEVEL = Object.freeze({ metrics: 'expert', model: 'expert', workspace: 'advanced', remember: 'advanced', tasks: 'advanced' });
const MORE_FLAG = Object.freeze({ tasks: 'tasks' });
const DEFAULT_FLAGS = Object.freeze({ scripts: true, tasks: false });

/** The prefill a picked run leaves in the composer: “<title>” (#<pipeline or run id>). */
export function runMention(r) {
  const title = String((r && r.title) || '').trim() || 'Run';
  const id = (r && (r.pipelineId || r.runId)) || '';
  return id ? `“${title}” (#${id})` : `“${title}”`;
}

/** The remembered tab: missing, unknown or unreadable → build; a stored design with the flag off → build. */
export function readFeatureTab(storage, { designOn = true } = {}) {
  let v = null;
  try { v = storage ? storage.getItem(FEATURE_TAB_KEY) : null; } catch { v = null; }
  if (!FEATURE_TABS.includes(v)) return 'build';
  if (v === 'design' && !designOn) return 'build';
  return v;
}

/** The More actions menu's items (D11), in order. Pure apart from the closures that call deps. */
export function moreActionItems({ level = 'expert', flags = {}, pins = [...DEFAULT_HOME_PINS], workflows = null, project = '', deps }) {
  const f = { ...DEFAULT_FLAGS, ...(flags || {}) };
  const arm = (id) => () => deps.setIntent(id);
  const items = [];
  if (f.scripts === true) items.push({ label: INTENTS.script.label, onSelect: arm('script') });
  items.push({ label: 'Add project', onSelect: () => { if (deps.addProject) deps.addProject(); } });
  items.push({ label: 'Readiness check', onSelect: () => { if (deps.readinessCheck) deps.readinessCheck(); } });
  items.push({ label: 'Tidy memory', onSelect: () => {
    deps.setIntent('run');
    deps.prefill(project ? `Run ${MEMORY_DEFRAG_NAME} on ${project}` : `Run ${MEMORY_DEFRAG_NAME}`);
  } });
  for (const id of Object.keys(MORE_LEVEL)) {
    if (!levelShows(level, MORE_LEVEL[id])) continue;
    if (MORE_FLAG[id] && f[MORE_FLAG[id]] !== true) continue;
    items.push({ label: INTENTS[id].label, onSelect: arm(id) });
  }
  const pinned = visiblePins({ pins, workflows }).filter((p) => !p.shaper);
  if (pinned.length) {
    items.push({ header: 'Pinned' });
    for (const p of pinned) items.push({ label: p.name, onSelect: () => deps.setIntent('run', { workflow: { id: p.id, name: p.name } }) });
  }
  return items;
}

export function createFeatureBlock({ doc, deps, getRuns = () => ({ live: [], finished: [] }), storage = null }) {
  const h = (tag, cls, text) => { const n = doc.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const level = () => (typeof deps.level === 'function' ? deps.level() : 'expert');
  const designAllowed = () => (typeof deps.designOn === 'function' ? !!deps.designOn() : true);
  let designOn = designAllowed();
  let flags = { ...DEFAULT_FLAGS };
  let pins = [...DEFAULT_HOME_PINS];
  let workflows = null;
  let menu = null;
  let picked = null;                 // a pick a throwing storage could not keep: this page load only
  let tab = readFeatureTab(storage, { designOn });

  const el = h('section', 'chat-feat');
  el.setAttribute('aria-label', 'Start something');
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
  const more = h('button', 'link-btn chat-feat-more', 'More actions');
  more.type = 'button';
  more.setAttribute('aria-haspopup', 'menu');
  more.setAttribute('aria-expanded', 'false');
  foot.appendChild(more);
  el.append(tablist, panel, foot);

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
      // No focus move: the picker takes focus next, and a jump to the composer would close it.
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
    const nodes = FEATURE_CARDS[tab].map(buildCard);
    if (tab === 'design') {
      const lib = h('a', 'chat-feat-designs', 'Your designs');
      lib.setAttribute('href', '#chat/new/design/all');
      nodes.push(lib);
    }
    panel.replaceChildren(...nodes);
    if (focus) tabBtns.get(tab).focus({ preventScroll: true });
  }
  function select(t, { user = false, focus = false } = {}) {
    if (!FEATURE_TABS.includes(t) || (t === 'design' && !designOn)) return;
    closeMenu();
    tab = t;
    if (user) {
      picked = t;
      try { if (storage) storage.setItem(FEATURE_TAB_KEY, t); } catch { /* storage off: the pick lasts this page load */ }
    }
    paintTabs({ focus });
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
    menu = toggleMenu({ doc, anchor: more, label: 'More actions',
      items: moreActionItems({ level: level(), flags, pins, workflows, project: typeof deps.project === 'function' ? deps.project() || '' : '', deps }) });
  });

  /** Close the picker or More menu THIS block opened (never someone else's). A focus inside it goes back to its
   *  anchor — never to <body>: a scroll of the home closes the menu under the keyboard. */
  function closeMenu() {
    const m = menu;
    menu = null;
    if (!m || !m.el.isConnected) return;
    const had = m.el.contains(doc.activeElement);
    m.close();
    if (had && m.anchor.isConnected) m.anchor.focus({ preventScroll: true });
  }
  // A picker with only a disabled row leaves the focus on its card, so the menu's own Escape never sees the key.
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
    setFlags(next) { flags = { ...DEFAULT_FLAGS, ...(next || {}) }; },
    setPins(next = {}) {
      if (Array.isArray(next.pins)) pins = [...next.pins];
      if (Array.isArray(next.workflows)) workflows = next.workflows;
    },
    /** The design flag changed: the Design tab shows or hides; a stored pick returns when it is on again. */
    setDesignOn(on) {
      designOn = !!on;
      if (!designOn && tab === 'design') tab = 'build';
      else if (designOn && tab === 'build') tab = picked && picked !== 'design' ? picked : readFeatureTab(storage, { designOn });
      paintTabs();
    },
    closeMenu,
    destroy() { closeMenu(); el.remove(); },
  };
}
