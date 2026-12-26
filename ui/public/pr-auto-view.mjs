import { PR_OPEN, PR_OPEN_LABELS, prSourceText } from '../../src/shared/pr-auto.mjs';
import { notify, cardAlert } from './feedback.mjs';
import { h as node } from './dom.mjs';
import { jsonResult, refusalText } from './http.mjs';

const optionOf = (doc, value, label) => { const el = node(doc, 'option', null, label); el.value = value; return el; };
const jsonOf = async (response) => { try { return await response.json(); } catch { return null; } };

export function prRowText(pr) {
  if (!pr) return '';
  return PR_OPEN_LABELS[pr.open] || '';
}

export function prFormState(runDefaults, presetPr = null) {
  const base = runDefaults && runDefaults.pr ? runDefaults.pr : { open: { value: 'none', source: 'default' } };
  const open = presetPr && PR_OPEN.includes(presetPr.open) ? { value: presetPr.open, source: 'run' } : base.open;
  return { open };
}

export function prBodyOf(current, defaults) {
  const base = defaults && defaults.pr ? defaults.pr : null;
  if (!base) return undefined;
  const out = {};
  if (current.open && PR_OPEN.includes(current.open) && current.open !== base.open.value) out.open = current.open;
  return Object.keys(out).length ? out : undefined;
}

const reasonOf = (o) => o.reason || '';

export function prAutoOutcome(prAuto) {
  if (!prAuto) return null;
  const o = prAuto.outcome;
  return o && o.status ? { status: o.status, reason: reasonOf(o) } : null;
}

const KNOWN = new Map();
const ASKING = new Map();
let ASKS = 0;
const RECHECK_MS = 4000;
const KNOWN_MAX = 200;
const TERMINAL = ['opened', 'failed', 'skipped'];
const isTerminal = (prAuto) => {
  if (!prAuto) return false;
  const own = prAuto.outcome;
  if (!own || own.final === false) return false;
  return TERMINAL.includes(own.status);
};
const idOf = (key) => key.slice(0, key.lastIndexOf(':'));
export function knownPrExempt(id) {
  if (!id) return null;
  for (const [key, hit] of KNOWN) if (idOf(key) === id && hit.prAuto && hit.prAuto.exempt) return hit.prAuto.exempt;
  return null;
}

export function knownPrAuto(id) {
  if (!id) return undefined;
  let best = null;
  for (const [key, hit] of KNOWN) if (idOf(key) === id && (!best || hit.seq > best.seq)) best = hit;
  return best ? best.prAuto : undefined;
}

export function loadRunPrAuto(id, status, { fetchFn = (url) => fetch(url), now = () => Date.now() } = {}) {
  if (!id) return Promise.resolve(undefined);
  const key = `${id}:${status || ''}`;
  const hit = KNOWN.get(key);
  if (hit && (isTerminal(hit.prAuto) || now() - hit.at <= RECHECK_MS)) return Promise.resolve(hit.prAuto);
  if (ASKING.has(key)) return ASKING.get(key);
  const seq = ++ASKS;
  const asked = (async () => {
    let data = null;
    try { const r = await fetchFn(`/api/pipelines/${encodeURIComponent(id)}/pr-auto`); data = r.ok ? await jsonOf(r) : null; } catch { data = null; }
    if (!data) return undefined;
    const prAuto = data.prAuto || null;
    KNOWN.set(key, { at: now(), seq, prAuto });
    if (KNOWN.size > KNOWN_MAX) KNOWN.delete(KNOWN.keys().next().value);
    return prAuto;
  })().finally(() => { ASKING.delete(key); });
  ASKING.set(key, asked);
  return asked;
}

export async function mountWorkspacePrSetting(host, { workspaceId, fetchFn = (url, options) => fetch(url, options) }) {
  const doc = host.ownerDocument;
  const url = `/api/workspaces/${encodeURIComponent(workspaceId)}/settings`;
  host.classList.add('pd-settings-card', 'wd-pr-setting');
  const paint = (data) => {
    host.replaceChildren();
    const effective = data.effective['pr.open'];
    const row = node(doc, 'div', 'field drow');
    const label = node(doc, 'label', 'drow-label', 'Create a PR when a run finishes');
    const select = node(doc, 'select', 'select');
    select.append(optionOf(doc, '', 'Use team policy / Worca default'), ...PR_OPEN.map((v) => optionOf(doc, v, PR_OPEN_LABELS[v])));
    select.value = data.own['pr.open'] || '';
    const hint = node(doc, 'small', 'hint drow-help', `Now: ${PR_OPEN_LABELS[effective.value]} (${prSourceText(effective.source)})`);
    const save = node(doc, 'button', 'btn btn-primary btn-sm', 'Save'); save.type = 'button';
    row.append(label, node(doc, 'div', 'select-wrap', null), hint);
    row.querySelector('.select-wrap').append(select);
    host.append(node(doc, 'h3', null, 'Pull requests'), row, save);
    save.addEventListener('click', async () => {
      cardAlert(host, null);
      const { ok, status, data } = await jsonResult('PATCH', url, { 'pr.open': select.value || null }, { fetch: fetchFn });
      if (!ok) { cardAlert(host, { title: status ? 'Not saved' : 'It may not have been saved', detail: refusalText(status, data) }); return; }
      if (!data.own || !data.effective) { cardAlert(host, { title: 'It may not have been saved', detail: 'The answer cannot be read. Reload the page to see the setting as it is.' }); return; }
      paint(data);
      notify({ tone: 'ok', title: 'Saved', detail: 'New runs of this workspace use it.' }, { doc });
    });
  };
  try {
    const response = await fetchFn(url);
    const data = response.ok ? await jsonOf(response) : null;
    if (data && data.effective) paint(data); else host.hidden = true;
  } catch { host.hidden = true; }
}

export function createRunPrFields({ doc, getTarget, fetchFn = (url) => fetch(url), onChange = () => {} }) {
  const open = doc.getElementById('prOpen');
  if (!open) return { refresh: async () => {}, body: () => undefined, apply: () => {} };
  const openRow = doc.getElementById('pr-open-row');
  const openSource = doc.getElementById('prOpenSource');
  open.replaceChildren(...PR_OPEN.map((v) => optionOf(doc, v, PR_OPEN_LABELS[v])));
  let defaults = null; let preset = null; let gen = 0; let targetKey = ''; let touched = false;
  const kindOf = () => getTarget().kind;
  const paint = () => {
    const field = prFormState(defaults, preset).open;
    openRow.hidden = kindOf() === 'none' || !defaults;
    if (!touched) open.value = field.value;
    if (openSource) openSource.textContent = open.value !== field.value ? 'This run only' : prSourceText(field.source);
  };
  const refresh = async () => {
    const mine = ++gen;
    const target = getTarget();
    const key = `${target.kind}|${target.projectDir || ''}|${target.workspaceId || ''}`;
    // Why: A refresh of the same target must keep the person's pick, or a run opens a PR they switched off.
    if (key !== targetKey) { targetKey = key; touched = false; }
    let data = null;
    const known = target.kind === 'workspace' ? target.workspaceId : target.kind === 'project' ? target.projectDir : '';
    if (known) {
      const query = target.kind === 'workspace' ? `workspaceId=${encodeURIComponent(target.workspaceId || '')}` : `projectDir=${encodeURIComponent(target.projectDir || '')}`;
      try { const r = await fetchFn(`/api/run-defaults?${query}`); data = r.ok ? await jsonOf(r) : null; } catch { data = null; }
    }
    if (mine !== gen) return;
    defaults = data && data.pr ? data : null;
    paint();
  };
  open.addEventListener('change', () => { touched = true; paint(); onChange(); });
  return {
    refresh,
    body: () => {
      if (defaults) return prBodyOf({ open: open.value }, defaults);
      if (!preset || kindOf() === 'none') return undefined;
      return PR_OPEN.includes(preset.open) ? { open: preset.open } : undefined;
    },
    apply(pr) { preset = pr && typeof pr === 'object' ? pr : null; touched = false; paint(); },
  };
}
