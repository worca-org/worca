import { createComposerSettings, createPicturesRow } from './composer-settings.mjs';
import { createModelPills } from './model-pills.mjs';
import { startModelsUrl } from './library.mjs';
import { makeSwitch } from '../switch.mjs';
import { DESIGN_FAST_DEFAULT, DESIGN_FAST_LABEL, DESIGN_PICTURES_DEFAULT } from '../../../src/shared/design-names.mjs';
import { h } from '../dom.mjs';
import { isObj } from '../../../src/shared/is.mjs';

const LIMITS_URL = '/api/design/limits';

const fresh = () => ({ fast: DESIGN_FAST_DEFAULT, pictures: DESIGN_PICTURES_DEFAULT, models: null });
let session = fresh();

export function _resetDesignStartSettings() { session = fresh(); }

export function createDesignStartSettings({ doc, win, fetch: fetchFn, projectKey = null, mode = 'up' }) {
  const make = (tag, cls, text) => h(doc, tag, cls, text);
  let project = projectKey;
  let destroyed = false;
  const settings = createComposerSettings({ doc, win, mode, onOpen: () => { void pics.load().then((c) => { if (c) settings.reposition(); }); } });
  const pills = createModelPills({ doc, win, fetch: fetchFn, mode: 'beside', parent: settings.panel,
    url: () => startModelsUrl(project), seed: session.models,
    onChange: () => { session.models = { engine: pills.engine(), ...pills.picks() }; } });
  const sw = makeSwitch(doc, { label: 'Build fast', checked: session.fast, rowClass: 'dz-fast', inputClass: 'dz-fast-input' });
  const capEl = make('span', 'dz-fast-cap dz-fast-n', DESIGN_FAST_LABEL);
  capEl.hidden = !sw.input.checked;
  sw.row.append(capEl);
  sw.input.addEventListener('change', () => { capEl.hidden = !sw.input.checked; session.fast = sw.input.checked; });
  const pics = createPicturesRow({ doc, fetch: fetchFn, checked: session.pictures });
  pics.input.addEventListener('change', () => { session.pictures = pics.input.checked; });
  settings.fill(pills.el, settings.divider(), sw.row, pics.el);
  void pills.load();
  void pics.load();

  async function loadLimits() {
    let body = null;
    try {
      const res = await fetchFn(LIMITS_URL);
      body = res.ok ? await res.json() : null;
    } catch {
      body = null;
    }
    if (destroyed || !isObj(body) || !Number.isInteger(body.fast) || !Number.isInteger(body.calm)) return;
    capEl.textContent = `up to ${body.fast}`;
  }
  void loadLimits();

  return {
    el: settings.el,
    picks: () => pills.picks(),
    fast: () => sw.input.checked,
    pictures: () => (pics.ready() ? pics.input.checked : undefined),
    engine: () => pills.engine(),
    setProject(key) {
      if ((key || null) === project) return;
      project = key || null;
      void pills.load();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      pills.destroy();
      settings.destroy();
    },
  };
}
