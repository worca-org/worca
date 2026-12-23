// ui/public/settings/look.mjs — Settings › Appearance: the theme (its two switchers, the page and the browser's own bar) and the
// screensaver.
import { jsonResult, refusalText } from '../http.mjs';
import { notify } from '../feedback.mjs';
import { failedTitle } from '../action-errors.mjs';

// ── Appearance ──────────────────────────────────────
// The mode lives in settings.json and is server-rendered into <html data-theme>
// for the first paint; this block keeps it live: the two switchers (Settings ›
// General's segmented control, the account menu's icons), the theme-color meta, the `worca:theme` event the thinking orb listens to, and
// the OS-change listener for system mode. Nothing is stored in this browser.
const THEME_MODES = ['system', 'light', 'dark'];
function syncThemeColorMeta() {
  const meta = document.querySelector('meta[name="theme-color"]');
  // Resolved by the browser; never getPropertyValue('--bg'), which is the raw light-dark() text.
  // `window.` — the bare global is not the jsdom window's under the test boots (house rule, as in attachMentionHighlight).
  let bg = '';
  try { bg = window.getComputedStyle(document.body).backgroundColor || ''; } catch { bg = ''; }
  // A fully transparent background is "no colour": read the alpha rather than comparing
  // against a literal — the theme rules ban `rgba(` followed by a digit in browser JS (no longer
  // tested: the ui-js-colors guard is gone).
  const alpha = Number((/^rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)$/.exec(bg) || [])[1] ?? '1');
  if (meta && bg && alpha > 0) meta.setAttribute('content', bg);
}
function applyTheme(mode) {
  const m = THEME_MODES.includes(mode) ? mode : 'system';
  document.documentElement.dataset.theme = m;
  syncThemeColorMeta();
  document.dispatchEvent(new window.CustomEvent('worca:theme', { detail: { mode: m } }));   // window.CustomEvent: jsdom rejects Node's
  return m;
}
const themeNotSaved = (status, data) => notify({ tone: 'err', key: 'theme',
  title: failedTitle(status, 'Theme not saved', 'The theme may not have been saved'), detail: refusalText(status, data) });
const THEME_SWITCHERS = '#theme-seg button[data-theme-mode], #acct-theme button[data-theme-mode]';
/** Light `mode` in both switchers: aria-pressed on the Settings buttons, aria-checked on the menu's radios. */
function paintThemeButtons(mode) {
  for (const b of document.querySelectorAll(THEME_SWITCHERS)) {
    const on = b.dataset.themeMode === mode;
    b.classList.toggle('on', on);
    b.setAttribute(b.getAttribute('role') === 'menuitemradio' ? 'aria-checked' : 'aria-pressed', on ? 'true' : 'false');
  }
}
// Settings › Appearance › Screensaver: the switch and its Start after minutes. Each control saves only its own field
// (the server merges a partial { screensaver }), with the same optimistic paint and revert as chooseTheme.
const SCREENSAVER_MINUTES = [5, 10, 15, 20, 25, 30];
const screensaverNotSaved = (status, data) => notify({ tone: 'err', key: 'screensaver',
  title: failedTitle(status, 'Screensaver not saved', 'The screensaver may not have been saved'), detail: refusalText(status, data) });
/** The settings the SERVER holds after it refused a save. With no answer to that save there is nobody to ask. */
const heldSettings = async (status) => (status ? (await jsonResult('GET', '/api/settings')).data : {});

export function createLookSettings({ host: el }) {
  let screensaverPref = { enabled: false, idleMinutes: 5 };   // Settings › Appearance › Screensaver, as the server last said (getState reads it)
  let confirmedTheme = 'system';       // the last SERVER-confirmed mode (GET, POST 200, settings-changed)
  let themeSeq = 0;                    // out-of-order POST resolutions never repaint a stale answer
  function paintTheme(mode) {
    const m = applyTheme(mode);
    confirmedTheme = m;
    paintThemeButtons(m);
  }
  async function chooseTheme(mode) {
    const mine = ++themeSeq;
    const previous = confirmedTheme;
    applyTheme(mode);                                                        // optimistic (not a confirmation)
    paintThemeButtons(mode);
    const { ok, status, data } = await jsonResult('POST', '/api/settings', { theme: mode });
    if (mine !== themeSeq) return;                                           // a later click owns the paint now
    if (!ok) {
      themeNotSaved(status, data);
      // Paint what the SERVER holds, not what this tab guessed. When it cannot say, fall back to the last
      // CONFIRMED mode, never to an undefined theme (applyTheme would normalise it to 'system').
      const { theme } = await heldSettings(status);
      if (mine === themeSeq) paintTheme(THEME_MODES.includes(theme) ? theme : previous);
      return;
    }
    paintTheme(data.theme);
  }
  let screensaverSeq = 0;              // out-of-order POST resolutions never repaint a stale answer
  function paintScreensaver(s) {
    const enabled = s?.enabled === true;
    const idleMinutes = SCREENSAVER_MINUTES.includes(s?.idleMinutes) ? s.idleMinutes : 5;
    screensaverPref = { enabled, idleMinutes };
    if (el.screensaverOn) el.screensaverOn.checked = enabled;
    if (el.screensaverAfterRow) el.screensaverAfterRow.hidden = !enabled;
    if (el.screensaverAfter) el.screensaverAfter.value = String(idleMinutes);
  }
  async function chooseScreensaver(patch) {
    const mine = ++screensaverSeq;
    const previous = { ...screensaverPref };
    paintScreensaver({ ...previous, ...patch });                             // optimistic
    const { ok, status, data } = await jsonResult('POST', '/api/settings', { screensaver: patch });
    if (mine !== screensaverSeq) return;                                     // a later change owns the paint now
    if (!ok) {
      screensaverNotSaved(status, data);
      const { screensaver } = await heldSettings(status);
      if (mine === screensaverSeq) paintScreensaver(screensaver || previous);
      return;
    }
    paintScreensaver(data.screensaver);
  }

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    el.screensaverOn?.addEventListener('change', () => chooseScreensaver({ enabled: el.screensaverOn.checked }));
    el.screensaverAfter?.addEventListener('change', () => chooseScreensaver({ idleMinutes: Number(el.screensaverAfter.value) }));
    for (const id of ['theme-seg', 'acct-theme']) {
      document.getElementById(id)?.addEventListener('click', (e) => {
        const btn = e.target.closest && e.target.closest('button[data-theme-mode]');
        if (btn) chooseTheme(btn.dataset.themeMode);
      });
    }
    // The menu's icons are one row: Left and Right move between them (the menu's Up and Down walk every item).
    document.getElementById('acct-theme')?.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const list = [...e.currentTarget.querySelectorAll('button[data-theme-mode]')];
      const i = list.indexOf(document.activeElement);
      if (i < 0) return;
      e.preventDefault();
      list[(i + (e.key === 'ArrowRight' ? 1 : list.length - 1)) % list.length].focus();
    });
    // Boot: the shell arrived with the stored mode on <html>; normalise it, sync the
    // meta, tell the orb, and seed `confirmedTheme` + the seg buttons from it (paintTheme,
    // not applyTheme: otherwise a click before the General GET resolves would remember
    // 'system' as `previous`). No fetch — the server already rendered the right attribute.
    // One worca:theme event fires here and none elsewhere at boot (boot routes to 'new';
    // loadSettings runs only on the General tab and on settings-changed).
    paintTheme(document.documentElement.dataset.theme);
    // System mode: the OS can flip underneath; the CSS follows on its own, the meta
    // and the orb need a nudge. Guarded — jsdom has no matchMedia.
    try {
      const mq = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
      if (mq && typeof mq.addEventListener === 'function') mq.addEventListener('change', () => applyTheme(document.documentElement.dataset.theme));
    } catch { /* no media queries here */ }
  }

  return {
    paintTheme, paintScreensaver, wire,
    get screensaverPref() { return screensaverPref; },
  };
}
