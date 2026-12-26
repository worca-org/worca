import { registerComposerAddon } from './extensions.mjs';
import { homeIcon } from './home-icons.mjs';
import { KIND_ICONS } from '../design/library.mjs';

export const DESIGN_FORMAT_ADDON_ID = 'design-format';
export const DESIGN_FORMATS = Object.freeze({
  web: Object.freeze({ label: 'Page', placeholder: 'What is the page for, and who will read it?' }),
  presentation: Object.freeze({ label: 'Presentation', placeholder: 'What is the talk about, and who is it for?' }),
  pitch: Object.freeze({ label: 'Pitch deck', placeholder: 'Who is the deck for, and what should it ask for?' }),
  video: Object.freeze({ label: 'Video', placeholder: 'What should the film show, and who will watch it?' }),
  document: Object.freeze({ label: 'Document', placeholder: 'What should the document propose or specify?' }),
});

const known = (k) => typeof k === 'string' && Object.hasOwn(DESIGN_FORMATS, k);

export function createDesignFormatAddon({ start, enabled = () => true, settings = null }) {
  let current = null;
  let busy = false;
  const mounts = new Set();
  const subscribers = new Set();
  const changed = () => { for (const fn of [...subscribers]) { try { fn(); } catch {} } };

  function set(kind, { focus = true } = {}) {
    if (!known(kind) || !enabled()) return false;
    current = kind;
    for (const m of mounts) m.paint(focus);
    changed();
    return true;
  }
  function clear({ focus = false } = {}) {
    if (current == null) return;
    current = null;
    for (const m of mounts) m.paint(focus);
    changed();
  }

  function mount(leadEl, ctx = {}) {
    const doc = ctx.doc || leadEl.ownerDocument;
    const call = (name, ...args) => (typeof ctx[name] === 'function' ? ctx[name](...args) : undefined);
    const chip = doc.createElement('span');
    chip.className = 'chat-intent chat-design-format';
    const ic = doc.createElement('span');
    ic.className = 'chat-intent-ic';
    const label = doc.createElement('span');
    label.className = 'chat-intent-l';
    const x = doc.createElement('button');
    x.type = 'button';
    x.className = 'chat-intent-x';
    x.setAttribute('aria-label', 'Remove format');
    x.title = 'Remove format';
    x.appendChild(homeIcon(doc, 'x', 12));
    chip.append(ic, label, x);

    const composer = typeof leadEl.closest === 'function' ? leadEl.closest('.ask-composer') : null;
    const input = (composer && composer.querySelector('.ask-input')) || doc.querySelector('[data-chat-page] .ask-input');
    const page = (typeof leadEl.closest === 'function' && leadEl.closest('[data-chat-page]')) || doc.querySelector('[data-chat-page]');
    const onHome = () => !page || page.dataset.view === 'home';
    let shown = null;
    let mine = null;
    let gear = null;
    let gearKey = null;
    const scopeKey = () => (call('scope') || {}).projectKey || null;
    function addGear() {
      const end = ctx.endEl;
      if (typeof settings !== 'function' || gear || !end || typeof end.appendChild !== 'function') return;
      gearKey = scopeKey();
      gear = settings(doc, { projectKey: gearKey }) || null;
      if (!gear) return;
      if (gear.el) end.appendChild(gear.el);
      call('refit');
    }
    function dropGear() {
      if (!gear) return;
      const g = gear;
      gear = null;
      try { g.destroy(); } catch {}
      if (g.el && typeof g.el.remove === 'function') g.el.remove();
      call('refit');
    }

    function own(text) { mine = text; call('setPlaceholder', text); }
    function release() {
      if (mine == null) return;
      const ours = !input || input.placeholder === mine;
      mine = null;
      if (ours) call('setPlaceholder', null);
    }
    function paint(focus) {
      if (current !== shown) {
        shown = current;
        if (current) {
          const f = DESIGN_FORMATS[current];
          chip.dataset.format = current;
          ic.innerHTML = KIND_ICONS[current];
          label.textContent = f.label;
          if (chip.parentNode !== leadEl) leadEl.appendChild(chip);
          addGear();
          own(f.placeholder);
          call('announce', f.label);
        } else {
          dropGear();
          chip.remove();
          delete chip.dataset.format;
          release();
        }
      }
      if (focus) call('focus');
    }
    x.addEventListener('click', () => clear({ focus: true }));
    const onKey = (e) => {
      if (e.key !== 'Backspace' || current == null || e.isComposing) return;
      if (!e.target || e.target.value !== '') return;
      e.preventDefault();
      clear();
    };
    if (input) input.addEventListener('keydown', onKey);
    const onNewChat = (e) => {
      const t = e.target;
      if (t && typeof t.closest === 'function' && t.closest('[data-ask-new-btn]')) clear();
    };
    if (page) page.addEventListener('click', onNewChat, true);

    const handle = {
      paint,
      update() {
        if (current != null && !onHome()) { clear(); return; }
        if (gear && scopeKey() !== gearKey) { gearKey = scopeKey(); gear.setProject(gearKey); }
      },
      async beforeSend(text) {
        if (current == null) return false;
        if (busy) return 'keep';
        busy = true;
        try {
          const scope = call('scope') || {};
          const files = call('attachedFileData') || [];
          const g = gear;
          const res = await start({ kind: current, text: String(text ?? '').trim(), projectKey: scope.projectKey || null, files,
            ...(g ? { fast: g.fast(), models: g.picks(), pictures: g.pictures(), engine: () => g.engine() } : {}) });
          if (res && res.ok) { call('clearAttachedFiles', files); clear(); return true; }
          if (res && res.canceled) return 'keep';
          call('announce', (res && res.error) || 'Could not create the design. Nothing changed.');
          return 'keep';
        } finally { busy = false; }
      },
      destroy() {
        dropGear();
        if (input) input.removeEventListener('keydown', onKey);
        if (page) page.removeEventListener('click', onNewChat, true);
        chip.remove();
        mounts.delete(handle);
      },
    };
    mounts.add(handle);
    if (current) paint(false);
    return handle;
  }

  function onChange(fn) { subscribers.add(fn); return () => { subscribers.delete(fn); }; }

  return { addon: Object.freeze({ id: DESIGN_FORMAT_ADDON_ID, mount }), set, clear, current: () => current, onChange };
}

export function installDesignFormatAddon(opts) {
  const ctl = createDesignFormatAddon(opts);
  registerComposerAddon(ctl.addon);
  return ctl;
}
