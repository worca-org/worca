import { jsonResult, refusalText } from '../http.mjs';
import { cardAlert, clearFieldErrors, fieldError, notify, trackDirty, withButton } from '../feedback.mjs';
import { option } from '../page-util.mjs';
import { failedTitle } from '../action-errors.mjs';

export function ensureOption(select, value, label) {
  const v = String(value);
  if (![...select.options].some((o) => o.value === v)) select.append(option(v, label));
  select.value = v;
}

export function setHintMsg(id, text, kind) {
  const n = document.getElementById(id);
  if (n) { n.textContent = text || ''; n.className = `hint${kind ? ` ${kind}` : ''}`; }
}
export async function postSettingsCard(body, opts = {}) {
  const { card = null, button = null, paint = null, dirty = null, gate = true, done = 'Saved', busy = 'Saving…', appliesWhen = '' } = opts;
  if (card) { clearFieldErrors(card); cardAlert(card, null); }
  const r = await withButton(button, async () => {
    const { ok, status, data } = await jsonResult('POST', '/api/settings', body);
    return ok ? { ok, data } : { ok, status, error: refusalText(status, data), field: data.field || null };
  }, { busy, done, idleDisabled: () => (gate && dirty ? !dirty.isDirty() : false) });
  if (r.skipped) return r;
  if (r.ok) {
    // Why: An unreadable answer gives {}: painting it blanks the card, and the next Save stores the blanks.
    if (paint && r.data && Object.keys(r.data).length) await paint(r.data);
    dirty?.markClean();
    notify({ tone: 'ok', title: 'Saved', detail: appliesWhen, key: 'settings-saved' });
    return r;
  }
  dirty?.refresh();
  if (!card) return r;
  const targets = settingsFieldEls(card, r.field);
  if (targets.length) fieldError(targets, r.error);
  else cardAlert(card, { title: failedTitle(r.status), detail: r.error });
  return r;
}

function settingsFieldEls(card, field) {
  const f = String(field || '').replace(/["\\]/g, '');
  if (!card || !f) return [];
  let els = [...card.querySelectorAll(`[data-setting~="${f}"]`)];
  if (!els.length && f.startsWith('nightMode.')) {
    els = [...card.querySelectorAll(`#night-mode-host [data-field="${f.slice('nightMode.'.length).split('.')[0]}"]`)];
  }
  const hiddenInCard = (n) => {
    for (let x = n; x && x !== card; x = x.parentElement) if (x.hidden || x.classList.contains('hidden')) return true;
    return false;
  };
  return els.filter((n) => !hiddenInCard(n));
}

export function createSettingsCards() {
  const settingsDirty = new Map();

  function settingsCardDirty(saveId) {
    const save = document.getElementById(saveId);
    const card = save?.closest('section.card');
    if (!card || !card.id) return null;
    if (!settingsDirty.has(card.id)) settingsDirty.set(card.id, trackDirty(card, { saveBtn: save }));
    return settingsDirty.get(card.id);
  }

  function settingsCardPainted(saveId) { settingsCardDirty(saveId)?.markClean(); }

  function mountSettingsCard({ card, save, read, reset = null, clear = null, paint = null, saved = null, appliesWhen = '' }) {
    const node = () => document.getElementById(card);
    const post = async (body, opts = {}) => {
      const r = await postSettingsCard(body, { card: node(), paint, dirty: settingsCardDirty(save), appliesWhen, ...opts });
      if (r.ok) saved?.();
      return r;
    };
    document.getElementById(save)?.addEventListener('click', (e) => {
      const button = e.currentTarget;
      clearFieldErrors(node());
      const body = read();
      if (body) void post(body, { button });
    });
    if (reset) {
      document.getElementById(reset)?.addEventListener('click', (e) => void post(clear(),
        { button: e.currentTarget, gate: false, busy: 'Resetting…', done: 'Reset' }));
    }
    settingsCardDirty(save);
    return post;
  }

  return { settingsCardDirty, settingsCardPainted, mountSettingsCard };
}
