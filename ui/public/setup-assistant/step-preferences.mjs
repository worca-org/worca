import { icon } from '../icons.mjs';
import { makeSwitch } from '../switch.mjs';
import { docsLink } from '../docs-links.mjs';
import { postureBadge } from '../security-status-view.mjs';
import { LEVEL_INFO, UI_LEVELS } from '../ui-level.mjs';
import { el as make, button as makeButton, badge } from './ui.mjs';
import { smartNamesOn, smartNamingLock } from './answers.mjs';

export const EXEC_ENV_CHOICES = Object.freeze([
  Object.freeze({ name: 'local', label: 'Local', tile: 'Local', icon: 'desktop', line: 'Agents run on this machine as you. Not sandboxed.' }),
  Object.freeze({ name: 'docker', label: 'Local sandbox (Docker)', tile: 'Docker', icon: 'cube', line: 'Each run gets its own container on this machine. The first run builds the image.' }),
  Object.freeze({ name: 'e2b', label: 'E2B sandbox', tile: 'E2B', icon: 'cloud', line: 'Each run gets its own E2B sandbox. Commits, pushes and PRs stay here.' }),
]);
export const LEVEL_ADDS = Object.freeze({
  simple: 'Shows Chat, Runs, Workflows and Projects.',
  advanced: 'Adds Schedules, Statistics, Workspaces, Marketplace and Connectors.',
  expert: 'Adds Team metrics, Team policy and Models.',
});
const TEAM_LINE = 'Your team recommends some of these values.';
const HOW_TO_GET = Object.freeze({ docker: 'Start Docker, then open the setup again.', e2b: 'Set an E2B key, then open the setup again.' });
const DOCKER_NOTES = Object.freeze({ down: 'Docker is not running.', missing: 'Docker is not installed.' });
const E2B_NOTES = Object.freeze({ warn: 'The e2b package is not installed with Worca.', no: 'No E2B key is set.' });
const SECTION_KEYS = Object.freeze({
  level: ['uiLevel'], place: ['execEnv'],
  limits: ['pipelineCostLimitUsd', 'totalCostLimitUsd', 'costLimitResetPeriod'], helpers: ['autoGeneratePrDescription', 'smartNaming'],
});

const checkRow = (detect, id) => (detect?.checks || []).find((c) => c.id === id) || null;
const inABox = (posture) => !!posture && typeof posture.where === 'string' && posture.where !== 'native';
function unavailableNote(detect, name) {
  const row = checkRow(detect, name);
  if (name === 'docker') return DOCKER_NOTES[row?.facts?.state] || '';
  if (name === 'e2b') return row?.facts && !row.timedOut ? E2B_NOTES[row.state] || '' : '';
  return '';
}

export function paintPreferences(ctx) {
  const { doc, S } = ctx;
  const el = (tag, cls, text) => make(doc, tag, cls, text);
  const btn = (text, cls, on) => makeButton(doc, text, cls, on);
  const w = S.answers.work;
  const team = (S.answers.found?.team || []).filter((k) => k.startsWith('work.') && k !== 'work.runEngine');
  const out = doc.createDocumentFragment();

  if (team.length) {
    const line = el('p', 'hint sg-team-line');
    line.append(badge(doc, 'team', 'Team'), doc.createTextNode(` ${TEAM_LINE}`));
    out.append(line);
  }
  const section = (id, mark, title, ...parts) => {
    const s = el('section', 'sg-pref'); s.dataset.section = id;
    const head = el('div', 'sg-pref-head');
    head.append(icon(doc, mark, 16), el('h3', 'sg-pref-title', title));
    if (SECTION_KEYS[id].some((k) => team.includes(`work.${k}`))) head.append(badge(doc, 'team', 'Team'));
    s.append(head, ...parts);
    return s;
  };
  const hint = (text) => el('p', 'hint sg-pref-hint', text);

  const shown = w.uiLevel || doc.documentElement.dataset.level || 'simple';
  const levels = el('div', 'sg-tiles sg-levels'); levels.setAttribute('role', 'group'); levels.setAttribute('aria-label', 'Interface');
  for (const l of UI_LEVELS) {
    const info = LEVEL_INFO[l];
    const t = btn(null, 'sg-tile sg-level', () => { if (l !== shown) ctx.edit((a) => { a.work.uiLevel = l; }); });
    t.dataset.value = l; t.setAttribute('aria-pressed', String(l === shown)); t.title = info.adds;
    const dot = el('span', 'sg-tile-dot'); dot.setAttribute('aria-hidden', 'true'); dot.append(icon(doc, 'check', 10));
    const text = el('span', 'sg-tile-text'); text.append(el('span', 'sg-tile-name', info.label), el('span', 'sg-tile-line', info.who));
    t.append(dot, text);
    levels.append(t);
  }
  const level = el('div', 'sg-level-group');
  const adds = el('p', 'hint sg-level-adds', LEVEL_ADDS[shown] || '');
  if (SECTION_KEYS.level.some((k) => team.includes(`work.${k}`))) adds.prepend(badge(doc, 'team', 'Team'), ' ');
  level.append(levels, adds);
  out.append(level);

  const grid = el('div', 'sg-pref-grid');
  const guide = el('p', 'hint sg-where-guide'); guide.append(docsLink(doc, 'choose-a-setup', 'Which setup fits you?'));
  if (inABox(S.posture)) out.append(section('place', 'cube', 'Where agents run', ...postureParts(doc, el, S.posture), guide));
  else grid.append(section('place', 'cube', 'Where agents run', ...placeParts({ ctx, el, btn, w }), guide));

  const money = (k, id, label) => {
    const f = el('div', 'field sg-field sg-pref-money');
    const lab = el('label', null, label); lab.htmlFor = id;
    const i = el('input', 'input'); i.type = 'number'; i.id = id; i.min = '0'; i.step = '0.01'; i.placeholder = 'No limit';
    i.value = w[k] == null ? '' : String(w[k]); i.dataset.saField = `work.${k}`;
    i.addEventListener('input', () => { S.limitsOpen = true; ctx.edit((a) => { a.work[k] = i.value.trim() === '' ? null : Number(i.value); }, { repaint: false }); });
    f.append(lab, i);
    return f;
  };
  const limited = S.limitsOpen || w.pipelineCostLimitUsd != null || w.totalCostLimitUsd != null || /^work\.\w*(?:CostLimit|costLimit)/.test(S.errField || '');
  if (!limited) {
    const row = el('div', 'sg-pref-row');
    row.append(el('span', 'sg-pref-value', 'No limit'), btn('Set a limit', 'btn btn-sm sg-set-limit', () => ctx.set({ limitsOpen: true })));
    grid.append(section('limits', 'scale', 'Spending limits', row, hint('A run that reaches its limit pauses before the next step.')));
  } else {
    const pair = el('div', 'sg-pref-pair');
    pair.append(money('pipelineCostLimitUsd', 'sg-pref-per-run', 'Per run ($)'), money('totalCostLimitUsd', 'sg-pref-total', 'Total ($)'));
    const period = w.costLimitResetPeriod || 'monthly';
    const resets = el('div', 'seg'); resets.setAttribute('role', 'group'); resets.setAttribute('aria-label', 'Total resets');
    for (const [v, t] of [['weekly', 'Weekly'], ['monthly', 'Monthly']]) {
      const b = btn(t, null, () => { if (v !== period) ctx.edit((a) => { a.work.costLimitResetPeriod = v; }); });
      b.dataset.value = v; b.setAttribute('aria-pressed', String(v === period));
      resets.append(b);
    }
    const resetRow = el('div', 'sg-pref-row'); resetRow.append(el('span', 'sg-pref-label', 'Total resets'), resets);
    grid.append(section('limits', 'scale', 'Spending limits', pair, resetRow));
  }

  const sw = (label, checked, cls, onValue, locked = null) => {
    const { row, input } = makeSwitch(doc, { label, checked, inputClass: cls, rowClass: 'sg-pref-switch', locked });
    input.addEventListener('change', () => ctx.edit((a) => onValue(a, input.checked), { repaint: false }));
    if (locked) row.querySelector('.switch-why')?.classList.add('sg-pref-lock');
    return row;
  };
  grid.append(section('helpers', 'brain', 'AI helpers',
    sw('Smart run names', smartNamesOn(S.answers), 'sg-smart-naming', (a, on) => {
      a.flags = { ...a.flags, smartRunNaming: on };
      a.work.smartNaming = on ? { ...(a.work.smartNaming || {}), suggestTitle: true, suggestBranch: true } : structuredClone(JSON.parse(S.opened).work.smartNaming ?? null);
    }, smartNamingLock(S.saved)),
    sw('AI-written PR descriptions', w.autoGeneratePrDescription !== false, 'sg-pr-desc', (a, on) => { a.work.autoGeneratePrDescription = on; }),
    hint('Short calls on the Quick jobs model.')));
  out.append(grid);
  return out;
}

function placeParts({ ctx, el, btn, w }) {
  const { doc, S } = ctx;
  const current = w.execEnv || 'local';
  const savedEnv = S.saved?.settings?.execEnv || 'local';
  const ready = { local: true, docker: checkRow(S.detect, 'docker')?.state === 'ok', e2b: checkRow(S.detect, 'e2b')?.state === 'ok' };
  const offered = (name) => ready[name] || name === current || name === savedEnv;
  const tiles = el('div', 'sg-places'); tiles.setAttribute('role', 'group'); tiles.setAttribute('aria-label', 'Where agents run');
  for (const c of EXEC_ENV_CHOICES) {
    const t = btn(null, 'sg-tile sg-place', () => { if (c.name !== current) ctx.edit((a) => { a.work.execEnv = c.name === 'local' ? null : c.name; }); });
    t.dataset.value = c.name; t.setAttribute('aria-pressed', String(c.name === current));
    t.append(icon(doc, c.icon, 18), el('span', 'sg-place-name', c.tile));
    let tip = c.line;
    if (!offered(c.name)) { t.disabled = true; tip = `${unavailableNote(S.detect, c.name) || HOW_TO_GET[c.name]}\n${c.line}`; }
    t.dataset.tip = tip; t.setAttribute('aria-description', tip.replace('\n', ' '));
    tiles.append(t);
  }
  return [tiles];
}

function postureParts(doc, el, posture) {
  const where = posture.where === 'hosted' ? 'on a hosted server' : posture.where === 'hardened' ? 'in the hardened box' : 'in a container';
  const list = el('div', 'sg-posture');
  for (const r of posture.rows || []) {
    const row = el('div', 'sg-posture-row'); row.dataset.posture = r.id;
    if (r.title) row.title = r.title;
    row.append(el('span', 'sg-posture-label', r.label), postureBadge(doc, { value: r.value || r.status, tone: r.tone }));
    if (r.detail) row.append(el('span', 'sg-posture-detail', r.detail));
    list.append(row);
  }
  return [el('p', 'hint sg-posture-line', `Worca runs ${where}, so its agents already run inside it.`), list];
}
