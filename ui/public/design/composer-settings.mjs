import { UNREACHABLE_DETAIL } from '../action-errors.mjs';
import { createFlyout } from '../side-flyout.mjs';
import { icon } from '../icons.mjs';
import { makeSwitch } from '../switch.mjs';
import { DESIGN_PICTURES_DEFAULT } from '../../../src/shared/design-names.mjs';
import { soundSummary } from '../../../src/shared/sound-services.mjs';

export const SETTINGS_LABEL = 'Models and Build fast';

const IMAGES_URL = '/api/images';
const SETUP_HREF = '#models/providers/images';

let seq = 0;

export function createComposerSettings({ doc, win = doc.defaultView || globalThis, mode = 'up', onOpen = () => {} }) {
  const el = doc.createElement('span');
  el.className = 'dz-set';
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = 'btn btn-quiet btn-icon dz-set-btn';
  btn.title = SETTINGS_LABEL;
  btn.setAttribute('aria-label', SETTINGS_LABEL);
  btn.setAttribute('aria-haspopup', 'true');
  btn.setAttribute('aria-expanded', 'false');
  btn.append(icon(doc, 'settings', 16));
  const panel = doc.createElement('div');
  panel.className = 'menu dz-set-pop';
  panel.id = `dz-set-pop-${++seq}`;
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', SETTINGS_LABEL);
  panel.hidden = true;
  btn.setAttribute('aria-controls', panel.id);
  el.append(btn, panel);
  const fly = createFlyout({ doc, win, trigger: btn, menu: panel, mode, onOpen });
  return {
    el, btn, panel,
    fill: (...rows) => panel.replaceChildren(...rows),
    divider() {
      const d = doc.createElement('div');
      d.className = 'ask-pop-divider';
      return d;
    },
    close: () => { if (fly.isOpen()) fly.close(); },
    reposition: () => fly.reposition(),
    destroy() { fly.destroy(); el.remove(); },
  };
}

export function readImages(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.configured !== 'boolean') return null;
  return { ready: body.configured, model: typeof body.model === 'string' ? body.model : '' };
}

export function createPicturesRow({ doc, fetch: fetchFn, checked = DESIGN_PICTURES_DEFAULT }) {
  const el = doc.createElement('div');
  el.className = 'dz-pics';
  el.hidden = true;
  const sw = makeSwitch(doc, { label: 'Pictures', ariaLabel: 'Pictures', checked, rowClass: 'dz-fast dz-pics-on', inputClass: 'dz-pics-input' });
  const modelEl = doc.createElement('span');
  modelEl.className = 'dz-fast-n dz-pics-model';
  sw.row.append(modelEl);
  const off = doc.createElement('div');
  off.className = 'dz-fast dz-pics-off';
  const offLabel = doc.createElement('span');
  offLabel.className = 'switch-label';
  offLabel.textContent = 'Pictures';
  const setup = doc.createElement('a');
  setup.className = 'dz-pics-setup';
  setup.setAttribute('href', SETUP_HREF);
  setup.setAttribute('data-nav', '');
  setup.textContent = 'Set up';
  off.append(offLabel, setup);
  el.append(sw.row, off);

  let shown = null;
  let asked = 0;

  function paint() {
    el.hidden = !shown;
    sw.row.hidden = !shown || !shown.ready;
    off.hidden = !shown || shown.ready;
    modelEl.textContent = shown && shown.ready ? shown.model : '';
    modelEl.title = modelEl.textContent;
  }
  async function load() {
    const my = ++asked;
    let got = null;
    try {
      const res = await fetchFn(IMAGES_URL);
      got = res.ok ? readImages(await res.json()) : null;
    } catch {
      got = null;
    }
    if (my !== asked || !got) return false;
    const changed = !shown || shown.ready !== got.ready || (got.ready && shown.model !== got.model);
    shown = got;
    if (changed) paint();
    return changed;
  }

  paint();
  return { el, input: sw.input, ready: () => !!shown && shown.ready, load };
}

export function createSoundRow({ doc, fetch: fetchFn, designId, kind, onResult = () => {} }) {
  const url = `/api/design/${encodeURIComponent(designId)}/sound`;
  const divider = doc.createElement('div');
  divider.className = 'ask-pop-divider';
  const el = doc.createElement('div');
  el.className = 'dz-fast dz-sound-row';
  const label = doc.createElement('span');
  label.className = 'switch-label';
  label.textContent = 'Sound';
  const sum = doc.createElement('span');
  sum.className = 'dz-sound-sum';
  const change = doc.createElement('button');
  change.type = 'button';
  change.className = 'btn btn-sm btn-quiet dz-sound-change';
  change.textContent = 'Change';
  el.append(label, sum, change);

  const own = kind === 'video' && typeof designId === 'string' && designId !== '';
  let shown = null;
  let asked = 0;
  let busy = false;

  function paint() {
    el.hidden = !shown || !shown.available;
    divider.hidden = el.hidden;
    sum.textContent = shown && shown.available ? shown.summary : '';
    sum.title = sum.textContent;
  }
  async function load() {
    if (!own) return false;
    const my = ++asked;
    let got = null;
    try {
      const res = await fetchFn(url);
      const body = res.ok ? await res.json() : null;
      got = body && typeof body === 'object' && typeof body.available === 'boolean' ? { available: body.available, summary: soundSummary(body.sound) } : null;
    } catch {
      got = null;
    }
    if (my !== asked || !got) return false;
    const changed = !shown || shown.available !== got.available || shown.summary !== got.summary;
    shown = got;
    if (changed) paint();
    return changed;
  }
  change.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    change.disabled = true;
    let status = 0;
    let body = null;
    try {
      const res = await fetchFn(`${url}/ask`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      status = Number.isSafeInteger(res.status) ? res.status : 0;
      if (status === 409) body = await res.json().catch(() => null);
    } catch {
      status = 0;
    }
    busy = false;
    change.disabled = false;
    const said = body && typeof body.error === 'string' ? body.error.trim() : '';
    if (status === 201) onResult({ close: true, note: '' });
    else if (said) onResult({ close: true, note: said });
    else onResult({ close: status === 409, note: status ? `Sound was not opened (HTTP ${status}).` : `Sound may not have been opened. ${UNREACHABLE_DETAIL}` });
  });

  paint();
  return { el, divider, load };
}
