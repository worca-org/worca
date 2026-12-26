import { jsonResult, refusalText } from '../http.mjs';
import { notify } from '../feedback.mjs';
import { failedTitle } from '../action-errors.mjs';

const THEME_MODES = ['system', 'light', 'dark'];
function syncThemeColorMeta() {
  const meta = document.querySelector('meta[name="theme-color"]');
  let bg = '';
  try { bg = window.getComputedStyle(document.body).backgroundColor || ''; } catch { bg = ''; }
  const alpha = Number((/^rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)$/.exec(bg) || [])[1] ?? '1');
  if (meta && bg && alpha > 0) meta.setAttribute('content', bg);
}
function applyTheme(mode) {
  const m = THEME_MODES.includes(mode) ? mode : 'system';
  document.documentElement.dataset.theme = m;
  syncThemeColorMeta();
  document.dispatchEvent(new window.CustomEvent('worca:theme', { detail: { mode: m } }));
  return m;
}
const themeNotSaved = (status, data) => notify({ tone: 'err', key: 'theme',
  title: failedTitle(status, 'Theme not saved', 'The theme may not have been saved'), detail: refusalText(status, data) });
const THEME_SWITCHERS = '#theme-seg button[data-theme-mode], #acct-theme button[data-theme-mode]';
function paintThemeButtons(mode) {
  for (const b of document.querySelectorAll(THEME_SWITCHERS)) {
    const on = b.dataset.themeMode === mode;
    b.classList.toggle('on', on);
    b.setAttribute(b.getAttribute('role') === 'menuitemradio' ? 'aria-checked' : 'aria-pressed', on ? 'true' : 'false');
  }
}
const SCREENSAVER_MINUTES = [5, 10, 15, 20, 25, 30];
const screensaverNotSaved = (status, data) => notify({ tone: 'err', key: 'screensaver',
  title: failedTitle(status, 'Screensaver not saved', 'The screensaver may not have been saved'), detail: refusalText(status, data) });
const heldSettings = async (status) => (status ? (await jsonResult('GET', '/api/settings')).data : {});

export function createLookSettings({ host: el }) {
  let screensaverPref = { enabled: false, idleMinutes: 5 };
  let confirmedTheme = 'system';
  let themeSeq = 0;
  function paintTheme(mode) {
    const m = applyTheme(mode);
    confirmedTheme = m;
    paintThemeButtons(m);
  }
  async function chooseTheme(mode) {
    const mine = ++themeSeq;
    const previous = confirmedTheme;
    applyTheme(mode);
    paintThemeButtons(mode);
    const { ok, status, data } = await jsonResult('POST', '/api/settings', { theme: mode });
    if (mine !== themeSeq) return;
    if (!ok) {
      themeNotSaved(status, data);
      const { theme } = await heldSettings(status);
      if (mine === themeSeq) paintTheme(THEME_MODES.includes(theme) ? theme : previous);
      return;
    }
    paintTheme(data.theme);
  }
  let screensaverSeq = 0;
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
    paintScreensaver({ ...previous, ...patch });
    const { ok, status, data } = await jsonResult('POST', '/api/settings', { screensaver: patch });
    if (mine !== screensaverSeq) return;
    if (!ok) {
      screensaverNotSaved(status, data);
      const { screensaver } = await heldSettings(status);
      if (mine === screensaverSeq) paintScreensaver(screensaver || previous);
      return;
    }
    paintScreensaver(data.screensaver);
  }

  function wire() {
    el.screensaverOn?.addEventListener('change', () => chooseScreensaver({ enabled: el.screensaverOn.checked }));
    el.screensaverAfter?.addEventListener('change', () => chooseScreensaver({ idleMinutes: Number(el.screensaverAfter.value) }));
    for (const id of ['theme-seg', 'acct-theme']) {
      document.getElementById(id)?.addEventListener('click', (e) => {
        const btn = e.target.closest && e.target.closest('button[data-theme-mode]');
        if (btn) chooseTheme(btn.dataset.themeMode);
      });
    }
    document.getElementById('acct-theme')?.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const list = [...e.currentTarget.querySelectorAll('button[data-theme-mode]')];
      const i = list.indexOf(document.activeElement);
      if (i < 0) return;
      e.preventDefault();
      list[(i + (e.key === 'ArrowRight' ? 1 : list.length - 1)) % list.length].focus();
    });
    paintTheme(document.documentElement.dataset.theme);
    try {
      const mq = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
      if (mq && typeof mq.addEventListener === 'function') mq.addEventListener('change', () => applyTheme(document.documentElement.dataset.theme));
    } catch {}
  }

  return {
    paintTheme, paintScreensaver, wire,
    get screensaverPref() { return screensaverPref; },
  };
}
