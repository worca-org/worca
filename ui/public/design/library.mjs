import { createFlyout } from '../side-flyout.mjs';
import { DESIGN_KIND_LABELS, DESIGN_FAST_DEFAULT, titleFromBrief } from '../../../src/shared/design-names.mjs';
import { fmtUsd } from '../../../src/shared/format.mjs';
import { isObj } from '../../../src/shared/is.mjs';

export { titleFromBrief };
import { openEngineGateDialog } from './engine-gate-dialog.mjs';
import { UNREACHABLE_DETAIL } from '../action-errors.mjs';
import { h } from '../dom.mjs';

const LIST_URL = '/api/design';
const DAY_MS = 86_400_000;
const DELETE_LOSS = 'Its files go; its chat stays. What it cost stays in Statistics.';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const STATE_WORDS = Object.freeze({
  planning: 'Building', building: 'Building', integrating: 'Building', paused: 'Paused',
  stopped: 'Stopped', error: 'Failed', interrupted: 'Interrupted',
});
const GATE_CODES = Object.freeze(['engine-gated', 'engine-refused']);

const SVG_OPEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
export const KIND_ICONS = Object.freeze({
  web: `${SVG_OPEN}<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9h17"/></svg>`,
  presentation: `${SVG_OPEN}<rect x="3.5" y="5" width="17" height="11" rx="2"/><path d="M9 20h6M12 16v4"/></svg>`,
  pitch: `${SVG_OPEN}<path d="M4 20h16M7 16v-4M12 16V7M17 16v-6"/></svg>`,
  video: `${SVG_OPEN}<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="M10.5 9.5v5l4-2.5z"/></svg>`,
  document: `${SVG_OPEN}<path d="M6 3.5h8.5L19 8v11a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19V5a1.5 1.5 0 0 1 1-1.5z"/><path d="M14.5 3.5V8H19M8.5 12h7M8.5 15h7M8.5 18h4"/></svg>`,
});
const starts = new Map();

const errorOf = (body, fallback) => (isObj(body) && typeof body.error === 'string' && body.error ? body.error : fallback);
const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

export function kindWord(kind) {
  return typeof kind === 'string' && Object.hasOwn(DESIGN_KIND_LABELS, kind) ? DESIGN_KIND_LABELS[kind] : 'Design';
}

export function takeStart(designId) {
  const start = starts.get(designId);
  if (!start) return null;
  starts.delete(designId);
  return start;
}

export function tileTime(iso, now = Date.now()) {
  const t = typeof iso === 'string' ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return '';
  const ago = now - t;
  if (ago < 60_000) return 'Just now';
  if (ago < 3_600_000) return `${Math.floor(ago / 60_000)}m ago`;
  const then = new Date(t);
  const today = new Date(now);
  const days = Math.round((midnight(today) - midnight(then)) / DAY_MS);
  if (days <= 0) return `${Math.floor(ago / 3_600_000)}h ago`;
  if (days === 1) return 'Yesterday';
  if (days <= 5) return WEEKDAYS[then.getDay()];
  const day = `${MONTHS[then.getMonth()]} ${then.getDate()}`;
  return then.getFullYear() === today.getFullYear() ? day : `${day}, ${then.getFullYear()}`;
}

export function tileMeta(row, now = Date.now()) {
  const r = isObj(row) ? row : {};
  const state = typeof r.status === 'string' && Object.hasOwn(STATE_WORDS, r.status) ? STATE_WORDS[r.status] : tileTime(r.updatedAt, now);
  let cost = '';
  if (r.costKnown === false) cost = 'cost unknown';
  else if (Number.isFinite(r.costUsd) && r.costUsd > 0) cost = fmtUsd(r.costUsd, { round: 'fixed' });
  return [kindWord(r.kind), state, cost].filter(Boolean).join(' · ');
}

let menuSeq = 0;

export async function makeDesign({ doc, fetch: fetchFn, body, engine = () => null, onGate = () => {} }) {
  const post = async (b) => {
    try {
      const res = await fetchFn(LIST_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
      let answer = null;
      try { answer = await res.json(); } catch { answer = null; }
      return { ok: res.ok, status: res.status, answer };
    } catch {
      return { ok: false, status: 0, answer: { error: UNREACHABLE_DETAIL } };
    }
  };
  const settle = ({ ok, answer }) => {
    const id = ok && isObj(answer) && isObj(answer.design) && typeof answer.design.id === 'string' && answer.design.id ? answer.design.id : null;
    return id ? { ok: true, id } : { ok: false, error: errorOf(answer, ok ? UNREACHABLE_DETAIL : 'Could not create the design. Nothing changed.') };
  };
  const first = await post(body);
  const { status, answer } = first;
  if (!(status === 409 && isObj(answer) && GATE_CODES.includes(answer.code) && typeof answer.engine === 'string' && answer.engine)) return settle(first);
  return new Promise((resolve) => {
    const again = async (extra) => {
      onGate(null);
      const next = { ...body, ...extra };
      if (extra.engine && extra.engine !== engine()) delete next.models;
      resolve(settle(await post(next)));
    };
    onGate(openEngineGateDialog({
      doc,
      label: typeof answer.label === 'string' && answer.label ? answer.label : answer.engine,
      overridable: answer.overridable === true,
      reasons: Array.isArray(answer.reasons) && answer.reasons.length ? answer.reasons : [errorOf(answer, '')],
      notes: answer.notes,
      // Why: Consent binds to the engine the 409 named: read again from
      // Settings, it could allow one the person never saw.
      onAllow: () => { void again({ allowUnguarded: true, engine: answer.engine }); },
      ...(answer.engine !== 'claude' ? { onClaude: () => { void again({ engine: 'claude' }); } } : {}),
      onCancel: () => { onGate(null); resolve({ ok: false, error: '', canceled: true }); },
    }));
  });
}

export async function startDesign({ doc, fetch: fetchFn, navigate, kind, text, files = [], projectKey = null,
  fast = DESIGN_FAST_DEFAULT, models = null, pictures = undefined, engine = () => null, onGate = () => {}, alive = () => true }) {
  const body = { kind, fast, title: titleFromBrief(text), ...(projectKey ? { projectKey } : {}),
    ...(models && Object.keys(models).length ? { models } : {}), ...(typeof pictures === 'boolean' ? { pictures } : {}) };
  const r = await makeDesign({ doc, fetch: fetchFn, body, engine, onGate });
  if (r.ok && alive()) {
    keepStart(r.id, { text, files });
    navigate(`#design/${encodeURIComponent(r.id)}`);
  }
  return r;
}

export const startModelsUrl = (projectKey) => `${LIST_URL}/models${projectKey ? `?projectKey=${encodeURIComponent(projectKey)}` : ''}`;

export function keepStart(id, start) { starts.set(id, start); }

export function designMoreMenu({ doc, win, button, getDesign, fetch: fetchFn, confirm, prompt, navigate, buildLive, onRenamed, onDeleted = null, onForget = null, library = false }) {
  const make = (tag, cls, text) => h(doc, tag, cls, text);
  const item = (label) => {
    const b = make('button', 'menu-item');
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.append(make('span', null, label));
    return b;
  };

  const menu = make('div', 'menu dz-more');
  menu.id = `dz-more-${++menuSeq}`;
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', 'More');
  menu.hidden = true;
  const renameItem = item('Rename');
  const deleteItem = item('Delete');
  const libraryItem = library ? item('All designs') : null;
  menu.append(...[libraryItem, renameItem, deleteItem].filter(Boolean));
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', menu.id);
  if (button.parentNode) button.after(menu);
  else doc.body.append(menu);

  let destroyed = false;

  const deleteOff = () => {
    const off = !!buildLive?.();
    if (off) {
      deleteItem.setAttribute('aria-disabled', 'true');
      deleteItem.title = 'A build is running';
      deleteItem.classList.remove('is-danger');
    } else {
      deleteItem.removeAttribute('aria-disabled');
      deleteItem.removeAttribute('title');
      deleteItem.classList.add('is-danger');
    }
    return off;
  };
  deleteOff();
  const fly = createFlyout({ doc, win, trigger: button, menu, mode: 'down', onOpen: deleteOff });

  async function send(url, init) {
    try {
      const res = await fetchFn(url, init);
      let body = null;
      try { body = await res.json(); } catch { body = null; }
      return { ok: res.ok, body };
    } catch {
      return { ok: false, body: { error: UNREACHABLE_DETAIL } };
    }
  }

  const designUrl = (d) => `/api/design/${encodeURIComponent(d.id)}`;
  const current = () => {
    const d = getDesign?.();
    return isObj(d) && typeof d.id === 'string' && d.id ? d : null;
  };

  async function rename() {
    const d = current();
    if (!d) return;
    let value = typeof d.title === 'string' ? d.title : '';
    let refusal = null;
    for (;;) {
      let got = null;
      try {
        got = await prompt?.({
          title: 'Rename design',
          ...(refusal ? { message: refusal, messageTone: 'err' } : {}),
          fields: [{ id: 'title', label: 'Name', value, required: true }],
          confirmLabel: 'Rename',
        });
      } catch {
        got = null;
      }
      const title = isObj(got) && typeof got.title === 'string' ? got.title.trim() : '';
      if (!title || destroyed) return;
      const res = await send(designUrl(d), { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title }) });
      if (destroyed) return;
      if (res.ok) {
        if (isObj(res.body)) onRenamed?.(res.body);
        return;
      }
      value = title;
      refusal = errorOf(res.body, 'Could not rename the design. Nothing changed.');
    }
  }

  async function remove() {
    const d = current();
    if (!d) return;
    let refusal = null;
    for (;;) {
      let yes = false;
      try {
        yes = (await confirm?.({
          title: 'Delete this design?',
          message: refusal === null ? DELETE_LOSS : `${/[.!?]$/.test(refusal) ? refusal : `${refusal}.`} ${DELETE_LOSS}`,
          ...(refusal ? { messageTone: 'err' } : {}),
          confirmLabel: 'Delete',
          danger: true,
        })) === true;
      } catch {
        yes = false;
      }
      if (!yes || destroyed) return;
      const res = await send(designUrl(d), { method: 'DELETE' });
      if (destroyed) return;
      if (res.ok) {
        try { onForget?.(d.id); } catch {}
        if (typeof onDeleted === 'function') onDeleted(); else navigate?.('#design');
        return;
      }
      refusal = errorOf(res.body, 'Could not delete the design. Nothing changed.');
    }
  }

  const closeFrom = (e) => fly.close(e.detail === 0 ? {} : { blur: true });
  renameItem.addEventListener('click', (e) => {
    closeFrom(e);
    void rename();
  });
  libraryItem?.addEventListener('click', (e) => {
    closeFrom(e);
    navigate?.('#design');
  });
  deleteItem.addEventListener('click', (e) => {
    if (deleteOff()) return;
    closeFrom(e);
    void remove();
  });

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      fly.destroy();
      menu.remove();
    },
  };
}
