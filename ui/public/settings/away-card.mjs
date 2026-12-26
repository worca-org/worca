// ui/public/settings/away-card.mjs — Settings › Runs › Away mode: the form of the person's own values, its summary and the strip that
// turns it on or off now.
import { jsonResult } from '../http.mjs';
import { notify } from '../feedback.mjs';
import { statusActions } from '../../../src/shared/away-mode/labels.mjs';
import { parseWindow } from '../../../src/shared/away-mode/activation.mjs';
import { readNightForm, renderNightForm, updateAwaySummary } from '../night-mode-form.mjs';
import { postSettingsCard } from './cards.mjs';
import { fetchTitleModelCatalog } from '../models/model-lists.mjs';
import { failedTitle } from '../action-errors.mjs';

// ---- Away mode (Settings › Runs) ----
// Settings › Away mode: the user layer (night-mode-form.mjs), its live summary and the status strip.
/** A GET /api/away-mode body, or null. Other UI tests' fetch stubs answer unknown URLs with
 *  unrelated JSON (e.g. {config:{steps}}), so check the shape, never just `config`. */
const isAwayBody = (d) => !!(d && d.config && typeof d.config === 'object' && typeof d.toggle === 'string');
export async function fetchAwayMode(dir = null) {
  const { ok, data } = await jsonResult('GET', dir ? `/api/away-mode?projectDir=${encodeURIComponent(dir)}` : '/api/away-mode');
  return ok && isAwayBody(data) ? data : null;
}

export function createAwayCard({ deps }) {
  const { state, settingsCardPainted, paintAwayMenuRow, settingsCardDirty } = deps;

  let _awayPaintSeq = 0;
  // The catalog the Away mode forms' "Decided by" picker offers (fetchTitleModelCatalog): the last one fetched.
  let awayModelCatalog = [];
  // Held by reference: renderNightForm moves it below the summary, and every re-render detaches it first.
  const awayStatusEl = document.getElementById('awayStatus');
  /** The card always renders its fields. Before the first GET answers, or when it fails, paint the
   *  stored user layer from the /api/settings body; the summary then says "Away mode settings could not be read." */
  function paintNightFallback(host, data) {
    const user = (data && data.nightMode && typeof data.nightMode === 'object') ? data.nightMode : {};
    const toggle = typeof data?.nightModeToggle === 'string' ? data.nightModeToggle : 'auto';
    paintAwayStatus(toggle, !!parseWindow(user.window));
    renderNightForm(host, { level: 'user', values: user, effective: data?.nightModeEffective || user, sources: {}, inherited: { config: null, sources: {} }, toggle, now: Date.now(), statusEl: awayStatusEl, models: awayModelCatalog });
    settingsCardPainted('nightModeSave');
  }
  /** `catalog`: the model list loadSettings already asked for (a promise); without one the card asks itself. */
  async function paintNightSettings(data, catalog = null) {
    try {
      const host = document.getElementById('night-mode-host');
      if (!host) return;
      const seq = ++_awayPaintSeq;
      if (!host.firstChild && host.dataset.dirty !== '1') paintNightFallback(host, data);   // never a blank card while the GET is in flight
      const [d, models] = await Promise.all([fetchAwayMode(), catalog || fetchTitleModelCatalog()]);
      // Why: An older answer that comes late would paint old values, and the next Save would store them again.
      if (seq !== _awayPaintSeq) return;                       // a newer paint won
      awayModelCatalog = models;
      if (!d) { if (host.dataset.dirty !== '1' && data) paintNightFallback(host, data); return; }
      state.awayMode = d;
      paintAwayStatus(d.toggle, !!parseWindow(d.config.window));
      paintAwayMenuRow();
      if (host.dataset.dirty === '1') { updateAwaySummary(host, { toggle: d.toggle, hereSince: d.hereSince ?? null, now: Date.now(), inherited: d.inherited }); return; }   // keep unsaved edits
      renderNightForm(host, { level: 'user', values: d.user, effective: d.config, sources: d.sources, inherited: d.inherited, toggle: d.toggle, hereSince: d.hereSince ?? null, now: Date.now(), statusEl: awayStatusEl, models });
      // Never on the keep-dirty branch above: settings-changed from another card's save lands
      // here too, and re-cleaning would hide unsaved Away edits.
      settingsCardPainted('nightModeSave');
    } catch { /* the card keeps what it shows; never an unhandled rejection */ }
  }
  /** `hours` = away hours are set: without them no tip mentions them. */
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
    // The server emits settings-changed BEFORE it answers the POST, so the event's paint can run after
    // this one. Clear the dirty flag synchronously on success: whichever paint runs last re-renders the
    // saved values, and the form never stays stuck "dirty". When fetchAwayMode fails the repaint returns
    // early, and postSettingsCard's own markClean is what clears the card.
    const host = document.getElementById('night-mode-host');
    return postSettingsCard(body, {
      card: document.getElementById('night-settings-card'), dirty: settingsCardDirty('nightModeSave'),
      // Why: Without this the saved form still counts as edited, and later changes from elsewhere never show in it.
      paint: () => { if (host) delete host.dataset.dirty; void paintNightSettings(null); },
      appliesWhen: 'The summary above is what will happen.', ...opts });
  }

  /** The listeners of the page, put on once by app.js. */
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
    // "Use defaults" keeps today's body: it also returns the status to "follow my away hours".
    document.getElementById('nightModeReset')?.addEventListener('click', (e) => postNightSettings({ nightMode: null, nightModeToggle: 'auto' },
      { button: e.currentTarget, gate: false, busy: 'Resetting…', done: 'Reset' }));
    settingsCardDirty('nightModeSave');
  }

  return {
    paintNightSettings, wire,
    get awayModelCatalog() { return awayModelCatalog; }, set awayModelCatalog(v) { awayModelCatalog = v; },
  };
}
