// ui/public/settings/cards.mjs — what every Settings card shares: one save, one tracker of unsaved edits, and the wiring of its
// Save and Reset.
import { jsonResult, refusalText } from '../http.mjs';
import { cardAlert, clearFieldErrors, fieldError, notify, trackDirty, withButton } from '../feedback.mjs';
import { option } from '../page-util.mjs';
import { failedTitle } from '../action-errors.mjs';

/** Picks `value` in a list, adding it first when the list has no such option: a value set from the command line or in the
 *  file is not always one the page offers, and a list without it would read as another value and be saved back. */
export function ensureOption(select, value, label) {
  const v = String(value);
  if (![...select.options].some((o) => o.value === v)) select.append(option(v, label));
  select.value = v;
}

export function setHintMsg(id, text, kind) {
  const n = document.getElementById(id);
  if (n) { n.textContent = text || ''; n.className = `hint${kind ? ` ${kind}` : ''}`; }
}
// One Settings card save: the clicked button shows busy → done; a server error with a
// `field` lands on the input that carries it in data-setting; anything else is a card alert
// above the buttons; a change that applies elsewhere also raises a toast. Never throws;
// resolves to { ok:true, data } | { ok:false, error, field } | { ok:false, skipped:true }.
// `gate` = this button is the card's dirty-gated Save (Reset passes gate:false, so it never
// locks itself disabled on a clean card).
export async function postSettingsCard(body, opts = {}) {
  const { card = null, button = null, paint = null, dirty = null, gate = true, done = 'Saved', busy = 'Saving…', appliesWhen = '' } = opts;
  if (card) { clearFieldErrors(card); cardAlert(card, null); }
  // Every Settings caller passes `dirty` (its card's tracker), Reset included: success is
  // the only thing that marks a card clean when nothing repaints it (Chat; Away when
  // fetchAwayMode fails).
  const r = await withButton(button, async () => {
    const { ok, status, data } = await jsonResult('POST', '/api/settings', body);
    return ok ? { ok, data } : { ok, status, error: refusalText(status, data), field: data.field || null };
  }, { busy, done, idleDisabled: () => (gate && dirty ? !dirty.isDirty() : false) });
  if (r.skipped) return r;
  if (r.ok) {
    // A 2xx with an unparsable body yields {}: leave the card as the user set it.
    // Await the paint: the model-picker paints are async and rebuild their selects, so the clean
    // snapshot must be taken after them.
    if (paint && r.data && Object.keys(r.data).length) await paint(r.data);
    dirty?.markClean();
    notify({ tone: 'ok', title: 'Saved', detail: appliesWhen, key: 'settings-saved' });
    return r;
  }
  dirty?.refresh();                           // still dirty after a failure: Save is offered again
  if (!card) return r;                        // the caller reports (Away status strip)
  const targets = settingsFieldEls(card, r.field);
  if (targets.length) fieldError(targets, r.error);
  else cardAlert(card, { title: failedTitle(r.status), detail: r.error });
  return r;
}

// The inputs a server `field` names: [data-setting~="<path>"] (space-separated tokens, so a
// port pair can share actions.portRange). The Away form keeps its own data-field (it is the
// key readNightForm posts), so nightMode.<key> resolves inside #night-mode-host by data-field.
// Inputs hidden inside the card (another level, a collapsed row) are skipped → the error becomes
// a card alert. Only the card's own subtree counts: a closed Settings tab hides every card on it.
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
  const settingsDirty = new Map();   // card id -> its tracker of unsaved edits

  // The tracker of the card that holds this Save button, made the first time. `section.card`, not
  // `.settings-card`: the Defragment model card is `section.card.mem-model-card` on purpose
  // (tooltips census) and must still get one.
  function settingsCardDirty(saveId) {
    const save = document.getElementById(saveId);
    const card = save?.closest('section.card');
    if (!card || !card.id) return null;
    if (!settingsDirty.has(card.id)) settingsDirty.set(card.id, trackDirty(card, { saveBtn: save }));
    return settingsDirty.get(card.id);
  }

  // A card's paint just wrote the stored values: they are the new clean base.
  function settingsCardPainted(saveId) { settingsCardDirty(saveId)?.markClean(); }

  /** Wires one card: its tracker, its Save and its Reset, both to POST /api/settings.
   *  `card`, `save`, `reset`: element ids. `read()` gives the body to save, or null when a field is wrong (it has said so);
   *  `clear()` gives the body that puts the defaults back. `paint(data)` draws the answer, `saved()` runs after a save that
   *  worked, `appliesWhen` is the line of the "Saved" toast. Returns `post(body, opts)`, for a save by another control. */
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
