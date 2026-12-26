import { h, svg } from './dom.mjs';
import { icon, strokeSvg } from './icons.mjs';
import { guardModal } from './modal-guard.mjs';

export const GETTING_STARTED_STEPS = Object.freeze([
  { id: 'claude',      label: 'Connect a model',                 vig: 'claude' },
  { id: 'project',     label: 'Add your first project',          vig: 'project' },
  { id: 'run',         label: 'Watch a run end to end',          vig: 'run' },
  { id: 'ask',         label: 'Ask about a run in Chat',         vig: 'ask' },
  { id: 'realRun',     label: 'Run a real pipeline',             vig: 'realRun' },
  { id: 'workflows',   label: 'Explore the built-in workflows',  vig: 'workflow' },
  { id: 'workspace',   label: 'Group projects into a workspace', vig: 'workspace',   level: 'advanced', later: true },
  { id: 'teamMetrics', label: 'Turn on team metrics',            vig: 'teamMetrics', level: 'expert', later: true },
  { id: 'teamPolicy',  label: 'Set a team policy',               vig: 'teamPolicy',  level: 'expert', later: true },
]);

const SETUP_STEP = Object.freeze({ id: 'setup', label: 'Finish setup', vig: 'project' });
const LEVEL_ORDER = ['simple', 'advanced', 'expert'];
const LEVEL_LABEL = { advanced: 'Advanced', expert: 'Expert' };

const TILE_HOLD = 0.32;
const DONE_HOLD = 0.1;

export const doneCount = (status) => GETTING_STARTED_STEPS.filter((s) => !!status?.steps?.[s.id]).length;
export const allStepsDone = (status) => doneCount(status) === GETTING_STARTED_STEPS.length;

export function laterSteps(_status) {
  return GETTING_STARTED_STEPS.filter((s) => s.later);
}

export function gsPillText(status) {
  if (!status?.steps || typeof status.steps !== 'object') return null;
  return allStepsDone(status) ? null : 'Finish setup';
}

const el = (tag, cls, d, attrs) => `<${tag} class="${cls}" style="--d:${d}s" ${attrs}/>`;
const node = (d, cx, cy, r = 6, extra = '') => el('circle', `gs-pop gs-node ${extra}`.trim(), d, `cx="${cx}" cy="${cy}" r="${r}"`);
const wire = (d, path, extra = '') => el('path', `gs-draw gs-wire ${extra}`.trim(), d, `pathLength="1" d="${path}"`);
const shape = (d, tag, cls, attrs) => el(tag, `gs-pop ${cls}`, d, attrs);

const VIGNETTES = {
  claude: () => [
    shape(0.05, 'rect', 'gs-frame', 'x="12" y="14" width="56" height="42" rx="7"'),
    shape(0.3, 'path', 'gs-glyph', 'd="M24 28l8 7-8 7M36 42h12"'),
    wire(0.5, 'M68 35 C 80 35, 86 35, 96 35'),
    node(0.8, 102, 35, 6, 'gs-accent'),
  ],
  project: () => [
    shape(0.05, 'path', 'gs-frame', 'd="M14 22a4 4 0 0 1 4-4h12l6 6h22a4 4 0 0 1 4 4v22a4 4 0 0 1-4 4H18a4 4 0 0 1-4-4z"'),
    wire(0.35, 'M62 38 C 76 38, 84 30, 96 26'),
    node(0.6, 102, 24, 6, 'gs-accent'),
  ],
  run: () => [
    node(0.05, 16, 35, 5),
    wire(0.15, 'M22 35h18'),
    node(0.3, 46, 35, 5),
    wire(0.4, 'M52 35h18'),
    node(0.55, 76, 35, 5),
    wire(0.65, 'M82 35h18'),
    node(0.8, 106, 35, 5, 'gs-accent'),
    wire(0.9, 'M76 41 C 76 58, 46 58, 46 41'),
  ],
  realRun: () => [
    node(0.05, 18, 35, 5),
    wire(0.15, 'M24 35h16'),
    node(0.3, 46, 35, 5),
    wire(0.4, 'M52 35h16'),
    node(0.55, 74, 35, 5),
    wire(0.65, 'M80 35h14'),
    shape(0.85, 'path', 'gs-spark gs-accent', 'd="M104 26l2.2 5.6 5.6 2.2-5.6 2.2-2.2 5.6-2.2-5.6-5.6-2.2 5.6-2.2z"'),
  ],
  ask: () => [
    shape(0.05, 'path', 'gs-frame', 'd="M14 18h34a7 7 0 0 1 7 7v10a7 7 0 0 1-7 7H28l-9 9v-9h-5a7 7 0 0 1-7-7V25a7 7 0 0 1 7-7z"'),
    shape(0.25, 'path', 'gs-glyph', 'd="M24 31h18"'),
    wire(0.45, 'M55 34 C 72 34, 82 40, 96 40'),
    node(0.7, 102, 40, 6, 'gs-accent'),
  ],
  workflow: () => [
    node(0.05, 22, 22, 6),
    node(0.15, 22, 50, 6),
    node(0.25, 64, 36, 6),
    wire(0.4, 'M28 24 C 44 28, 50 32, 58 34'),
    wire(0.5, 'M28 48 C 44 44, 50 40, 58 38'),
    wire(0.65, 'M70 36 C 82 36, 88 36, 96 36', 'gs-accent'),
    node(0.85, 102, 36, 6, 'gs-accent'),
  ],
  workspace: () => [
    shape(0.05, 'rect', 'gs-frame', 'x="14" y="26" width="26" height="22" rx="5"'),
    shape(0.15, 'rect', 'gs-frame', 'x="48" y="26" width="26" height="22" rx="5"'),
    wire(0.35, 'M27 26 C 27 12, 61 12, 61 26'),
    wire(0.5, 'M74 37 C 84 37, 90 37, 96 37'),
    node(0.75, 102, 37, 6, 'gs-accent'),
  ],
  teamMetrics: () => [
    node(0.05, 18, 18, 5),
    node(0.15, 18, 35, 5),
    node(0.25, 18, 52, 5),
    wire(0.35, 'M24 18 C 44 18, 50 35, 64 35'),
    wire(0.45, 'M24 35h40'),
    wire(0.55, 'M24 52 C 44 52, 50 35, 64 35'),
    wire(0.65, 'M64 35h30'),
    shape(0.85, 'path', 'gs-chart gs-accent', 'd="M84 46l6-8 5 4 7-10"'),
  ],
  teamPolicy: () => [
    shape(0.05, 'rect', 'gs-frame', 'x="12" y="12" width="40" height="46" rx="6"'),
    shape(0.25, 'path', 'gs-glyph', 'd="M22 24h20M22 33h20"'),
    shape(0.4, 'path', 'gs-chart gs-accent', 'd="M22 45l4 4 8-8"'),
    wire(0.5, 'M52 35 C 70 35, 76 20, 94 20'),
    wire(0.6, 'M52 35h42'),
    wire(0.7, 'M52 35 C 70 35, 76 50, 94 50'),
    node(0.85, 100, 20, 5),
    node(0.9, 100, 35, 5),
    node(0.95, 100, 50, 5),
  ],
};

export function vignette(doc, id, { animate = true, delay = 0 } = {}) {
  const vig = svg(doc, 'svg', { viewBox: '0 0 120 70', 'aria-hidden': 'true', class: `gs-vig-svg ${animate ? 'play' : 'static'}` });
  vig.style.setProperty('--tile-delay', `${delay}s`);
  const parts = (VIGNETTES[id] || (() => []))();
  vig.innerHTML = parts.join('');
  return vig;
}

const isText = (v) => typeof v === 'string' && v !== '';

export function renderGettingStarted(host, status, { onStep, onHide, animate = true, hideLabel = 'Hide', level = 'expert' } = {}) {
  if (!host) return;
  const doc = host.ownerDocument;
  host.replaceChildren();
  if (!status || !status.steps || typeof status.steps !== 'object' || status.hidden) { host.hidden = true; return; }
  host.hidden = false;
  const done = doneCount(status);
  const total = GETTING_STARTED_STEPS.length;

  const card = doc.createElement('section');
  card.className = 'card gs-card';
  card.setAttribute('role', 'complementary');
  card.setAttribute('aria-label', 'Getting started');

  const head = doc.createElement('div');
  head.className = 'gs-head';
  const h2 = doc.createElement('h2');
  h2.className = 'section-title';
  h2.textContent = done === total ? 'All set' : 'Your progress';
  const progress = doc.createElement('span');
  progress.className = 'gs-progress';
  progress.textContent = `${done} of ${total}`;
  const hide = doc.createElement('button');
  hide.type = 'button';
  hide.className = 'btn btn-sm btn-quiet gs-hide';
  hide.textContent = hideLabel;
  hide.title = 'The sidebar entry; Settings › General › Getting started also opens this page';
  hide.addEventListener('click', () => onHide && onHide());
  head.append(h2, progress, hide);
  card.appendChild(head);

  const seq = { at: 0 };
  const tile = (s, isDone) => stepTile(doc, s, { isDone, animate, level, onStep, seq });
  const later = laterSteps(status);

  const tiles = doc.createElement('div');
  tiles.className = 'gs-tiles';
  if (!status.setupFinished) tiles.appendChild(tile(SETUP_STEP, false)).classList.add('gs-setup-tile');
  card.appendChild(tiles);
  card.appendChild(section(doc, 'First steps', GETTING_STARTED_STEPS.filter((s) => !s.later).map((s) => tile(s, !!status.steps[s.id]))));
  card.appendChild(section(doc, 'Later', later.map((s) => tile(s, !!status.steps[s.id]))));
  host.appendChild(card);
}

function stepTile(doc, s, { isDone, animate, level, onStep, seq }) {
  const delay = seq.at;
  seq.at += isDone ? DONE_HOLD : TILE_HOLD;
  const tile = doc.createElement('button');
  tile.type = 'button';
  tile.className = `gs-tile${animate ? ' reveal' : ''}${isDone ? ' done' : ''}`;
  tile.dataset.step = s.id;
  tile.style.setProperty('--tile-delay', `${animate ? delay : 0}s`);
  tile.setAttribute('aria-label', `${s.label}: ${isDone ? 'done' : 'not done yet'}`);
  const mark = doc.createElement('span');
  mark.className = 'gs-mark';
  mark.setAttribute('aria-hidden', 'true');
  mark.append(icon(doc, 'check', 12));
  const vig = doc.createElement('span');
  vig.className = 'gs-vig';
  vig.appendChild(vignette(doc, s.vig, { animate: animate && !isDone, delay }));
  const label = doc.createElement('span');
  label.className = 'gs-label';
  label.textContent = s.label;
  tile.append(mark, vig, label);
  if (s.level && LEVEL_ORDER.indexOf(s.level) > LEVEL_ORDER.indexOf(level)) {
    const lv = doc.createElement('span');
    lv.className = 'lv-pill gs-level';
    lv.dataset.lv = s.level;
    lv.textContent = LEVEL_LABEL[s.level];
    tile.appendChild(lv);
    tile.setAttribute('aria-label', `${tile.getAttribute('aria-label')}, part of ${LEVEL_LABEL[s.level]} mode`);
  }
  tile.addEventListener('click', () => onStep && onStep(s.id));
  return tile;
}

function section(doc, title, children) {
  const sec = doc.createElement('section');
  sec.className = 'gs-section';
  const h3 = doc.createElement('h3');
  h3.className = 'gs-section-title';
  h3.textContent = title;
  const grid = doc.createElement('div');
  grid.className = 'gs-tiles';
  grid.append(...children);
  sec.append(h3, grid);
  return sec;
}

export function renderGettingStartedPill(host, status, onOpen) {
  if (!host) return;
  const doc = host.ownerDocument;
  host.replaceChildren();
  if (!status || !status.steps || status.hidden || allStepsDone(status)) { host.hidden = true; return; }
  host.hidden = false;
  const pillText = gsPillText(status);
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = 'gs-pill';
  btn.setAttribute('aria-label', `Getting started: ${pillText}`);
  btn.title = 'Getting started';
  btn.append(strokeSvg(doc, 'M4 12.5l4.5 4.5L20 6', { stroke: 1.9 }), h(doc, 'span', null, pillText));
  btn.addEventListener('click', () => onOpen && onOpen());
  host.appendChild(btn);
}

export function bindWelcome(modal, { onDoor, onSkip }) {
  if (!modal) return () => {};
  const ac = new modal.ownerDocument.defaultView.AbortController(); const opts = { signal: ac.signal };
  for (const door of modal.querySelectorAll('[data-door]')) {
    door.addEventListener('click', () => onDoor(door.dataset.door), opts);
  }
  modal.querySelector('.ob-skip')?.addEventListener('click', () => onSkip(), opts);
  const guard = guardModal(modal, { kind: 'decision', close: () => onSkip() }).opened();
  return () => { ac.abort(); guard.release(); };
}
