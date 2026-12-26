import { jsonResult } from '../http.mjs';
import { notify } from '../feedback.mjs';
import { statusActions } from '../../../src/shared/away-mode/labels.mjs';
import { parseWindow } from '../../../src/shared/away-mode/activation.mjs';
import { readNightForm, renderNightForm, updateAwaySummary } from '../night-mode-form.mjs';
import { postSettingsCard } from './cards.mjs';
import { fetchTitleModelCatalog } from '../models/model-lists.mjs';
import { failedTitle } from '../action-errors.mjs';

const isAwayBody = (d) => !!(d && d.config && typeof d.config === 'object' && typeof d.toggle === 'string');
export async function fetchAwayMode(dir = null) {
  const { ok, data } = await jsonResult('GET', dir ? `/api/away-mode?projectDir=${encodeURIComponent(dir)}` : '/api/away-mode');
  return ok && isAwayBody(data) ? data : null;
}

export function createAwayCard({ deps }) {
  const { state, settingsCardPainted, paintAwayMenuRow, settingsCardDirty } = deps;

  let _awayPaintSeq = 0;
  let awayModelCatalog = [];
  const awayStatusEl = document.getElementById('awayStatus');
  function paintNightFallback(host, data) {
    const user = (data && data.nightMode && typeof data.nightMode === 'object') ? data.nightMode : {};
    const toggle = typeof data?.nightModeToggle === 'string' ? data.nightModeToggle : 'auto';
    paintAwayStatus(toggle, !!parseWindow(user.window));
    renderNightForm(host, { level: 'user', values: user, effective: data?.nightModeEffective || user, sources: {}, inherited: { config: null, sources: {} }, toggle, now: Date.now(), statusEl: awayStatusEl, models: awayModelCatalog });
    settingsCardPainted('nightModeSave');
  }
  async function paintNightSettings(data, catalog = null) {
    try {
      const host = document.getElementById('night-mode-host');
      if (!host) return;
      const seq = ++_awayPaintSeq;
      if (!host.firstChild && host.dataset.dirty !== '1') paintNightFallback(host, data);
      const [d, models] = await Promise.all([fetchAwayMode(), catalog || fetchTitleModelCatalog()]);
      // Why: An older answer that comes late would paint old values, and the next Save would store them again.
      if (seq !== _awayPaintSeq) return;
      awayModelCatalog = models;
      if (!d) { if (host.dataset.dirty !== '1' && data) paintNightFallback(host, data); return; }
      state.awayMode = d;
      paintAwayStatus(d.toggle, !!parseWindow(d.config.window));
      paintAwayMenuRow();
      if (host.dataset.dirty === '1') { updateAwaySummary(host, { toggle: d.toggle, hereSince: d.hereSince ?? null, now: Date.now(), inherited: d.inherited }); return; }
      renderNightForm(host, { level: 'user', values: d.user, effective: d.config, sources: d.sources, inherited: d.inherited, toggle: d.toggle, hereSince: d.hereSince ?? null, now: Date.now(), statusEl: awayStatusEl, models });
      settingsCardPainted('nightModeSave');
    } catch {}
  }
  function paintAwayStatus(toggle, hours = true) {
    const bar = awayStatusEl;
    if (!bar) return;
    bar.replaceChildren(...statusActions(toggle, { hours }).map((a) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn btn-sm'; b.textContent = a.label; b.title = a.tip; b.dataset.mode = a.mode;
      return b;
    }));
  }
  function postNightSettings(body, opts = {}) {
    const host = document.getElementById('night-mode-host');
    return postSettingsCard(body, {
      card: document.getElementById('night-settings-card'), dirty: settingsCardDirty('nightModeSave'),
      // Why: Without this the saved form still counts as edited, and later changes from elsewhere never show in it.
      paint: () => { if (host) delete host.dataset.dirty; void paintNightSettings(null); },
      appliesWhen: 'The summary above is what will happen.', ...opts });
  }

  function wire() {
    awayStatusEl?.addEventListener('click', async (e) => {
      const b = e.target.closest('button[data-mode]'); if (!b) return;
      // Why: With the card's tracker passed here, unsaved edits in the form would count as saved and get lost.
      const r = await postSettingsCard({ nightModeToggle: b.dataset.mode }, { paint: () => paintNightSettings(null) });
      if (!r.ok) {
        void paintNightSettings(null);
        notify({ tone: 'err', title: failedTitle(r.status, 'Away mode not changed', 'Away mode may not have changed'), detail: r.error, key: 'away-mode' });
      }
    });
    document.getElementById('nightModeSave')?.addEventListener('click', (e) => {
      postNightSettings({ nightMode: readNightForm(document.getElementById('night-mode-host'), { level: 'user' }) }, { button: e.currentTarget });
    });
    document.getElementById('nightModeReset')?.addEventListener('click', (e) => postNightSettings({ nightMode: null, nightModeToggle: 'auto' },
      { button: e.currentTarget, gate: false, busy: 'Resetting…', done: 'Reset' }));
    settingsCardDirty('nightModeSave');
  }

  return {
    paintNightSettings, wire,
    get awayModelCatalog() { return awayModelCatalog; }, set awayModelCatalog(v) { awayModelCatalog = v; },
  };
}
