// ui/public/chat/guide-line.mjs — the composer's Refiner switch (a CONTRACT §2 composer add-on, registered right after
// the role picker; code names keep "guide"). With the shaperSmallRuns flag on and the Shaper pin set, the composer's bar
// gains a "Refiner" switch right before the model picker. Its tip (the bar's own data-tip, on an aria-hidden span so it
// stays out of the switch's name) and the input's aria-description say what Refiner does and the model it runs on. The
// prefs and the model's name are read once per mount (GET /api/shape/guide); nothing shows before that read lands. A
// switch use saves `on` only and is announced once. Before Send the composer is quiet: no line, no request, no timer.
// With the flag off or no Shaper pin there is no switch and no request. It never takes, holds or rewords a send: no
// beforeSend, no transformSend. Its sendFields() hook (CONTRACT §2, read by the panel from this add-on only) gives the
// draft `{ storySwitch: true }` while the switch is shown, read and on, so a message keeps the state it had at Send.
import { registerComposerAddon } from './extensions.mjs';
import { makeSwitch } from '../switch.mjs';
import { flagOn as liveFlagOn, onFlagChange as liveOnFlagChange } from '../flags.mjs';

export const GUIDE_ADDON_ID = 'guide';
export const TIP_HEAD = "Refiner fills in what your message leaves open, on the feature's card. Applies from your next message. Runs on";

const FLAG = 'shaperSmallRuns';
const LABEL_MAX = 80;   // a model name longer than this is cut, so the tip stays a sentence

/** The switch's tip, naming the Refiner model (or saying there is none yet). */
export function guideTip(label) {
  return label ? `${TIP_HEAD} ${label} (change it in Models › Jobs).` : `${TIP_HEAD} no model yet (pick one in Models › Jobs).`;
}

async function json(res) {
  if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : 0}`);
  return res.json();
}

/** GET /api/shape/guide: `{ model: { id, label } | null, on, offerSeen, rowsOpen }`; rejects on a non-200. */
export async function loadGuide(fetchFn = (...a) => globalThis.fetch(...a)) {
  return json(await fetchFn('/api/shape/guide'));
}

/** PUT /api/shape/guide/prefs with `{ on?, offerSeen?, rowsOpen? }`; rejects on a non-200. */
export async function saveGuidePrefs(patch, fetchFn = (...a) => globalThis.fetch(...a)) {
  return json(await fetchFn('/api/shape/guide/prefs', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) }));
}

/**
 * @param {{ intent: { current(): string|null, onChange(fn): () => void },
 *   flagOn?: (key: string) => boolean, onFlagChange?: (key: string, fn: Function) => () => void,
 *   load?: () => Promise<object>, save?: (patch: object) => Promise<object> }} deps  Unknown deps are ignored.
 * @returns {{ addon: { id: string, mount(leadEl, ctx) }, refresh(): void, prefs(): object|null }}
 */
export function createGuideLine({
  intent,
  flagOn = (k) => liveFlagOn(k),
  onFlagChange = liveOnFlagChange,
  load = () => loadGuide(),
  save = (patch) => saveGuidePrefs(patch),
} = {}) {
  const mounts = new Set();
  let last = null;   // the prefs the latest landed read (or switch use) holds
  const wanted = () => flagOn(FLAG) === true && intent.current() === 'shape';

  function mount(leadEl, ctx = {}) {
    const doc = ctx.doc || leadEl.ownerDocument;
    const box = leadEl.parentElement;
    let destroyed = false;
    let shown = false;
    let landed = false;     // a read has come back: kept for the mount
    let reading = false;
    let gens = 0;           // only the latest-started read's answer is applied
    let prefs = { on: true, model: null };
    let savedOn = true;     // the on the profile holds, as loaded or last saved
    let changes = 0;        // switch uses so far: only the latest one is put back or announced
    let chain = Promise.resolve();   // saves run one after another
    let saving = 0;         // saves not yet settled: a read landing meanwhile keeps the switch as the person set it

    const sw = makeSwitch(doc, { label: 'Refiner', rowClass: 'ask-guide-sw', inputClass: 'ask-guide-sw-input' });
    const tip = doc.createElement('span');
    tip.className = 'ask-guide-sw-tip';
    tip.setAttribute('aria-hidden', 'true');
    sw.row.append(tip);

    const refit = () => { if (typeof ctx.refit === 'function') ctx.refit(); };
    const queue = (patch) => {
      saving += 1;
      const p = chain.then(() => save(patch));
      chain = p.catch(() => {});
      p.then(() => { saving -= 1; }, () => { saving -= 1; });
      return p;
    };
    /** The bar's model picker, the switch's anchor; null when the composer has no bar or no picker. */
    const anchorOf = () => {
      const bar = box ? box.querySelector(':scope > .ask-composer-row') : null;
      return bar ? bar.querySelector(':scope > [data-ask-model-btn]') : null;
    };

    function remove() {
      if (!sw.row.parentNode) return;
      sw.row.remove();
      refit();
    }
    function paint() {
      if (!shown) return;
      const anchor = anchorOf();
      if (!anchor) { remove(); return; }
      if (anchor.previousElementSibling !== sw.row) {
        anchor.before(sw.row);
        refit();
      }
      sw.input.checked = prefs.on;
      const words = guideTip(prefs.model ? prefs.model.label : null);
      tip.dataset.tip = words;
      sw.input.setAttribute('aria-description', words);
    }
    function detach() {
      shown = false;
      remove();
    }
    function apply(p) {
      const label = p && p.model && typeof p.model.label === 'string' ? p.model.label : '';
      const model = label ? { id: p.model.id, label: label.length > LABEL_MAX ? `${label.slice(0, LABEL_MAX - 1)}…` : label } : null;
      savedOn = p?.on !== false;
      prefs = { on: saving ? prefs.on : savedOn, model };
      last = { ...prefs };
    }
    function start() {
      const gen = ++gens;
      reading = true;
      Promise.resolve()
        .then(() => load())
        .then((p) => {
          if (gen !== gens) return;
          reading = false;
          apply(p);
          landed = true;
          decide();
        }, () => {
          if (gen !== gens) return;
          reading = false;   // no switch; the next pin set reads again
        });
    }
    function decide() {
      if (destroyed || !wanted()) { detach(); return; }
      if (!landed) { if (!reading) start(); return; }
      shown = true;
      paint();
    }

    const say = (text) => { if (typeof ctx.announce === 'function') ctx.announce(text); };
    sw.input.addEventListener('change', () => {
      const next = sw.input.checked;
      prefs = { ...prefs, on: next };
      last = { ...prefs };
      changes += 1;
      const mine = changes;
      paint();
      queue({ on: next }).then(
        () => { savedOn = next; if (mine === changes) say(next ? 'Refiner on.' : 'Refiner off.'); },
        () => {
          if (mine !== changes) return;
          prefs = { ...prefs, on: savedOn };
          last = { ...prefs };
          paint();
          say(`Refiner stays ${savedOn ? 'on' : 'off'}: the change was not saved.`);
        },
      );
      if (typeof ctx.focus === 'function') ctx.focus();
    });

    const offIntent = intent.onChange(decide);
    const offFlag = onFlagChange(FLAG, decide);

    const handle = {
      /** Read once more and repaint (a Models save); a mount not showing drops its kept read instead. */
      refresh() {
        if (destroyed) return;
        if (wanted()) start();
        else if (landed) landed = false;
      },
      /** A repaint only: puts the switch back before the model picker after a composer rebuild. */
      update() { paint(); },
      /** The draft's fields at Send: `{ storySwitch: true }` only while shown (flag on, Shaper pin), read and on. */
      sendFields() { return !destroyed && shown && landed && wanted() && prefs.on === true ? { storySwitch: true } : {}; },
      destroy() {
        destroyed = true;
        gens += 1;
        offIntent();
        offFlag();
        detach();
        mounts.delete(handle);
      },
    };
    mounts.add(handle);
    decide();   // a composer built while the Shaper pin is set reads at once
    return { update: handle.update, destroy: handle.destroy, sendFields: handle.sendFields };
  }

  return {
    addon: Object.freeze({ id: GUIDE_ADDON_ID, mount }),
    refresh() { for (const m of [...mounts]) m.refresh(); },
    prefs: () => (last ? { ...last } : null),
  };
}

const installed = new Set();

/** Create the add-on and register it (CONTRACT §2). app.js calls this right after installRolePicker. */
export function installGuideLine(deps) {
  const ctl = createGuideLine(deps);
  installed.add(ctl);
  registerComposerAddon(ctl.addon);
  return ctl;
}

/** A Models save: every installed Refiner reads its model again. Does nothing when none is installed. */
export function refreshGuideLine() {
  for (const ctl of installed) ctl.refresh();
}
