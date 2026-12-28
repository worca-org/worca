import { icon } from '../icons.mjs';

export const MODELS_PAGE_TABS = Object.freeze(['catalogue', 'jobs', 'providers']);
export const PROVIDER_ROWS = Object.freeze(['copilot', 'openrouter', 'openai', 'anthropic', 'speech', 'images', 'sound']);

const LABELS = Object.freeze({ catalogue: 'Catalogue', jobs: 'Jobs', providers: 'Providers' });
const ICON_OF = Object.freeze({ catalogue: 'layers', jobs: 'briefcase', providers: 'cloud' });
const JOBS_CARDS = new Set(['engine', 'engine-settings-card', 'model-roles-card', 'title-model']);

export function parseModelsParam(param = '') {
  const text = String(param ?? '');
  const cut = text.indexOf('/');
  const first = cut === -1 ? text : text.slice(0, cut);
  if (first === 'jobs' || first === 'providers') return { tab: first, rest: cut === -1 ? '' : text.slice(cut + 1) };
  if (JOBS_CARDS.has(text)) return { tab: 'jobs', rest: text };
  return { tab: 'catalogue', rest: text };
}

export function modelsHash(tab, rest = '') {
  const base = tab === 'catalogue' ? 'models' : `models/${tab}`;
  return rest ? `${base}/${rest}` : base;
}

export function renderModelsTabs(doc, { active = 'catalogue', count = null } = {}) {
  const nav = doc.createElement('nav');
  nav.id = 'models-tabs';
  nav.className = 'tabs mdl-tabs';
  nav.setAttribute('aria-label', 'Models');
  for (const tab of MODELS_PAGE_TABS) {
    const a = doc.createElement('a');
    a.className = 'tab mdl-tab';
    a.dataset.tab = tab;
    a.setAttribute('href', `#${modelsHash(tab)}`);
    const name = doc.createElement('span');
    name.className = 'mdl-tab-name';
    name.textContent = LABELS[tab];
    a.append(icon(doc, ICON_OF[tab], 16), name);
    if (tab === 'catalogue') {
      const pill = doc.createElement('span');
      pill.className = 'badge mdl-tab-count';
      pill.hidden = true;
      a.append(pill);
    }
    nav.append(a);
  }
  paintModelsTabs(nav, { active, count });
  return nav;
}

export function paintModelsTabs(nav, { active, count }) {
  for (const a of nav.querySelectorAll('a.mdl-tab')) {
    const on = a.dataset.tab === active;
    a.classList.toggle('on', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  const pill = nav.querySelector('.mdl-tab-count');
  if (!pill) return;
  pill.hidden = count == null;
  pill.textContent = count == null ? '' : String(count);
}
