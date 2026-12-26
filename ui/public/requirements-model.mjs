import { effortsOn, runsOn } from '../../src/shared/connections.mjs';
import { engineLabel } from '../../src/shared/engine-switch.mjs';
import { fmtUsd } from '../../src/shared/format.mjs';
import { andList } from '../../src/shared/text.mjs';
import { appendModelGroups } from './model-options.mjs';
import { lockEngineOptions } from './engine-locks.mjs';
import { button, h as node, svg } from './dom.mjs';
import { strokeSvg } from './icons.mjs';

export function infoIcon(doc, size = 14) {
  const s = strokeSvg(doc, [], { size });
  s.append(svg(doc, 'circle', { cx: 12, cy: 12, r: 9 }), svg(doc, 'path', { d: 'M12 8h.01M11 12h1v5h1' }));
  return s;
}

const usd = (n) => fmtUsd(n, { empty: '$0.00', round: 'fixed' });

export function priceWords(est) {
  if (est && typeof est.usd === 'number') return usd(est.usd);
  return est && est.reason === 'no-price' ? 'cost unknown' : 'no estimate yet';
}
const part = (est, what, noun) => (est && typeof est.usd === 'number' ? { ok: true, text: `about ${usd(est.usd)} ${what}` }
  : { ok: false, words: priceWords(est), text: `${priceWords(est)} for ${noun}` });
const costs = (est, repo) => {
  const parts = [...(repo ? [part(est && est.look, 'for a code look', 'a code look')] : []), part(est && est.round, 'a round', 'a round')];
  if (parts.length > 1 && parts.every((p) => !p.ok && p.words === parts[0].words)) return parts[0].words;
  return parts.map((p) => p.text).join(', ');
};

export function harnessLine(engine, harness) {
  if (!engine || engine === 'claude') return null;
  const name = engineLabel(engine);
  return harness && harness.repo === false ? `${name} can't read the repo. Files go to it as text.` : `${name} reads the repo read-only. Files go to it as text.`;
}

function harnessOption(doc, h) {
  const o = node(doc, 'option');
  o.value = h.engine;
  o.textContent = `${h.choiceLabel || engineLabel(h.engine)}${h.repo === false ? " · Can't read the repo" : ''}${h.ready === false && !h.broker ? ` · ${h.short || 'Not ready'}` : ''}`;
  if (h.ready === false) o.disabled = true;
  return o;
}

export function whoInterviews(doc, { models = [], harnesses = [], choice, defaults = {}, onChange = () => {}, legend = 'Who interviews', repoOnly = false } = {}) {
  const fs = node(doc, 'fieldset', 'req-who');
  fs.append(node(doc, 'legend', null, legend));
  const uid = `req-who-${Math.random().toString(36).slice(2, 8)}`;
  const field = (name, sel) => {
    sel.id = `${uid}-${name.toLowerCase()}`;
    const wrap = node(doc, 'div', 'req-who-field');
    const label = node(doc, 'label', null, name);
    label.setAttribute('for', sel.id);
    const sw = node(doc, 'div', 'select-wrap');
    sw.append(sel);
    wrap.append(label, sw);
    return wrap;
  };
  const harness = node(doc, 'select', 'req-who-harness');
  const model = node(doc, 'select', 'req-who-model');
  const effort = node(doc, 'select', 'req-who-effort');
  const of = (engine) => harnesses.find((x) => x.engine === engine);

  for (const hn of harnesses) {
    const o = harnessOption(doc, hn);
    if (repoOnly && hn.repo === false) o.disabled = true;
    harness.append(o);
  }
  lockEngineOptions(harness);
  for (const o of harness.options) {
    const hn = of(o.value);
    if (hn && hn.broker && !o.textContent.includes('credential broker')) o.textContent += ` · ${hn.short || 'Off while the credential broker is on'}`;
  }
  const entryOf = (id) => models.find((m) => m && m.id === id);
  function fillModel(engine, pick) {
    model.replaceChildren();
    const only = of(engine) && Array.isArray(of(engine).onlyModels) ? of(engine).onlyModels : null;
    appendModelGroups(model, models.filter((m) => runsOn(m, engine) && (!only || only.includes(m.id)) && (!m.hidden || m.id === pick)), { engine });
    const ids = [...model.options].map((o) => o.value);
    model.value = pick && ids.includes(pick) ? pick : (ids[0] || '');
  }
  function fillEffort(engine, pick) {
    effort.replaceChildren();
    const entry = entryOf(model.value);
    const none = node(doc, 'option', null, 'Default effort');
    none.value = '';
    effort.append(none);
    for (const e of effortsOn(entry, engine)) { const o = node(doc, 'option', null, e); o.value = e; effort.append(o); }
    effort.value = pick && [...effort.options].some((o) => o.value === pick) ? pick : '';
    effortWrap.hidden = !!(entry && entry.noEffort);
  }
  const effortWrap = field('Effort', effort);
  fs.append(field('Harness', harness), field('Model', model), effortWrap);

  const start = choice || {};
  const pickable = (e) => !!of(e) && !(repoOnly && of(e).repo === false);
  const firstOpen = [...harness.options].find((o) => !o.disabled) || harness.options[0];
  harness.value = pickable(start.engine) ? start.engine : (firstOpen ? firstOpen.value : '');
  fillModel(harness.value, start.model);
  fillEffort(harness.value, start.effort);

  const value = () => ({ engine: harness.value, model: model.value, effort: effortWrap.hidden ? null : (effort.value || null) });
  harness.addEventListener('change', () => {
    const d = defaults[harness.value] || {};
    fillModel(harness.value, d.model);
    fillEffort(harness.value, '');
    onChange(value());
  });
  model.addEventListener('change', () => { fillEffort(harness.value, effort.value); onChange(value()); });
  effort.addEventListener('change', () => onChange(value()));
  return {
    el: fs,
    value,
    set(c) {
      if (pickable(c.engine) && of(c.engine).ready !== false) harness.value = c.engine;
      fillModel(harness.value, c.model);
      fillEffort(harness.value, c.effort || '');
    },
  };
}

export function recommendationNote(doc, { picked, recommended, estimates, labels = {}, repo = true, kind = 'step', onUse = () => {} } = {}) {
  const p = node(doc, 'p', 'hint req-new-note');
  p.append(infoIcon(doc));
  const body = node(doc, 'span');
  p.append(body);
  const rec = estimates && estimates.recommended;
  if (kind === 'brief') return briefNote(doc, p, body, { picked, recommended, estimates, labels, onUse });
  if (!recommended) {
    body.textContent = `${costs(estimates, repo)[0].toUpperCase()}${costs(estimates, repo).slice(1)}.`;
    return p;
  }
  const lead = `Requirements work best with a strong model, like ${labels.recommended} on ${labels.harness}: ${costs(rec || {}, repo)}.`;
  if (picked === recommended) { body.textContent = lead; return p; }
  body.append(`${lead} You picked ${labels.picked}: ${costs(estimates, repo)}. `);
  const use = node(doc, 'button', 'link-btn req-new-use', `Use ${labels.recommended}`);
  use.type = 'button';
  use.addEventListener('click', () => onUse());
  body.append(use);
  return p;
}

const briefCost = (est) => (est && typeof est.usd === 'number' ? `about ${usd(est.usd)}` : priceWords(est));
function briefNote(doc, p, body, { picked, recommended, estimates, labels, onUse }) {
  const tail = 'Counts toward your limit.';
  if (!recommended) {
    const c = briefCost(estimates && estimates.brief);
    body.textContent = `${c[0].toUpperCase()}${c.slice(1)}. ${tail}`;
    return p;
  }
  const rec = estimates && estimates.recommended;
  const lead = `A brief works best with a strong model, like ${labels.recommended} on ${labels.harness}: ${briefCost(rec && rec.brief)}.`;
  if (picked === recommended) { body.textContent = `${lead} ${tail}`; return p; }
  body.append(`${lead} You picked ${labels.picked}: ${briefCost(estimates && estimates.brief)}. ${tail} `);
  const use = node(doc, 'button', 'link-btn req-new-use', `Use ${labels.recommended}`);
  use.type = 'button';
  use.addEventListener('click', () => onUse());
  body.append(use);
  return p;
}

export function defaultLine(doc, { choice, defaultChoice, labels = {}, lead = '', onUse = () => {} } = {}) {
  const differs = !!choice && !!defaultChoice && !(choice.engine === defaultChoice.engine && choice.model === defaultChoice.model);
  if (!differs) return lead ? node(doc, 'p', 'hint req-new-default', lead.trim()) : null;
  const p = node(doc, 'p', 'hint req-new-default', `${lead}Your default: ${labels.model} on ${labels.harness}. `);
  p.append(button(doc, 'Use the default', { cls: 'link-btn req-new-use', onClick: () => onUse() }));
  return p;
}

export function fallbackLine(doc, reason) {
  if (!reason) return null;
  return node(doc, 'p', 'hint req-new-fallback', reason);
}

export function otherHarnessPrivacy(modelLabel, harnessName) {
  return `Worca sends each file to ${modelLabel} on ${harnessName} to read it. Text is checked for keys and passwords first. ${harnessName} gets files as text: PDFs and images are skipped.`;
}

export function modelButton(doc, f, onOpen = () => {}) {
  const b = button(doc, null, { size: 'sm', cls: 'req-model-btn', data: { ui: 'model-btn' }, onClick: () => onOpen(b) });
  b.setAttribute('aria-haspopup', 'dialog');
  b.append(node(doc, 'span', 'req-model-btn-label', f.modelLabel),
    strokeSvg(doc, 'M6 9l6 6 6-6', { size: 12 }));
  return b;
}

export function sentTo(harness, entry, label) {
  // Why: Keep in step with the server's companyOf, or the page names the wrong company for the text.
  const own = !!entry && (((entry.custom === 'global' || entry.custom === 'plugin') && entry.hasEnv === true)
    || !!entry.bridged || !!entry.upstream || !!entry.upstreamApi);
  const name = label || (entry && (entry.label || entry.id)) || '';
  return harness && harness.company && !own ? { company: harness.company, named: true } : { company: `the provider of ${name}`, named: false };
}

// Why: Same limit as the server's inline reads, or the confirm misses a file that gets skipped.
const TEXT_INLINE_BYTES = 24 * 1024;

export function switchConfirm({ from, to, harnesses = [], models = [], files, feature } = {}) {
  if (!from || !to) return null;
  const of = (e) => harnesses.find((x) => x.engine === e) || {};
  const entry = (id) => models.find((m) => m && m.id === id) || null;
  const label = (id) => { const m = entry(id); return (m && (m.label || m.id)) || id; };
  const hf = of(from.engine);
  const ht = of(to.engine);
  const name = engineLabel(to.engine);
  const lines = [];
  const move = from.engine !== to.engine;
  if (hf.repo !== false && ht.repo === false) lines.push(`${name} can't read the repo: code looks are skipped, for this feature and for the Product brief.`);
  if (hf.files && !ht.files) {
    const all = Array.isArray(files) ? files : (feature && feature.attachments) || [];
    const skipped = all.filter((a) => a && !(a.kind === 'text' && Number(a.bytes) <= TEXT_INLINE_BYTES)).map((a) => a.name);
    if (skipped.length) lines.push(`Attached files go as text: ${andList(skipped)} ${skipped.length === 1 ? 'is' : 'are'} skipped.`);
  }
  if (move && ht.keepsCopy && !hf.keepsCopy) lines.push(`${name} keeps its own copy of each step in its history on this computer.`);
  const a = sentTo(hf, entry(from.model), label(from.model));
  const b = sentTo(ht, entry(to.model), label(to.model));
  if (!(a.named && b.named && a.company === b.company)) lines.push(`Your feature's description, answers and attachments are sent to ${b.company}.`);
  if (hf.reportsCost !== false && ht.reportsCost === false) lines.push(`${name} reports no cost. Worca estimates it from list prices where it can.`);
  if (!lines.length) return null;
  return {
    title: `Switch this feature to ${name}?`,
    message: `Worca's next step runs on ${name} with ${label(to.model)}. Steps already done keep their answers and their cost.\n\nWhat changes:\n${lines.map((l) => `• ${l}`).join('\n')}`,
    confirmLabel: `Switch to ${name}`,
  };
}

export function choiceBox(doc, { catalog, choice, defaultChoice = null, fallbackReason = null, lead = '', kind = 'step', legend, repoOnly = false, hint = true,
  extra = [], fetchEstimate = async () => null, onChange = () => {} } = {}) {
  const el = node(doc, 'div', 'req-who-box');
  const slots = { fallback: node(doc, 'div'), hint: node(doc, 'div'), extra: node(doc, 'div'), def: node(doc, 'div'), note: node(doc, 'div') };
  slots.note.setAttribute('aria-live', 'polite');
  const modelLabel = (id) => { const m = catalog.models.find((x) => x && x.id === id); return (m && (m.label || m.id)) || id; };
  const harnessOf = (e) => catalog.harnesses.find((x) => x.engine === e) || {};
  let lastEst = null;
  let estNo = 0;
  let who = null;
  const drawNote = () => {
    const c = who.value();
    const rec = (catalog.recommended && catalog.recommended[c.engine]) || null;
    const line = recommendationNote(doc, { picked: c.model, recommended: rec, estimates: lastEst, kind, repo: kind === 'brief' || harnessOf(c.engine).repo !== false,
      labels: { harness: engineLabel(c.engine), picked: modelLabel(c.model), recommended: rec ? modelLabel(rec) : '' },
      onUse: () => { who.set({ engine: c.engine, model: rec, effort: '' }); onPick(); onChange(who.value()); } });
    slots.note.replaceChildren(line);
  };
  function onPick() {
    const c = who.value();
    const hl = hint ? harnessLine(c.engine, harnessOf(c.engine)) : null;
    slots.hint.replaceChildren(...(hl ? [node(doc, 'p', 'hint req-new-harness', hl)] : []));
    const dl = defaultLine(doc, { choice: c, defaultChoice, lead, labels: defaultChoice ? { model: modelLabel(defaultChoice.model), harness: engineLabel(defaultChoice.engine) } : {},
      onUse: () => { who.set(defaultChoice); onPick(); onChange(who.value()); } });
    slots.def.replaceChildren(...(dl ? [dl] : []));
    const mine = ++estNo;
    Promise.resolve().then(() => fetchEstimate(c)).then((e) => e, () => null).then((e) => {
      if (mine !== estNo) return;
      lastEst = e;
      drawNote();
    });
  }
  who = whoInterviews(doc, { models: catalog.models, harnesses: catalog.harnesses, choice, defaults: catalog.defaults, legend, repoOnly,
    onChange: (c) => { onPick(); onChange(c); } });
  const fb = fallbackLine(doc, fallbackReason);
  if (fb) slots.fallback.append(fb);
  slots.extra.append(...extra);
  el.append(who.el, slots.fallback, slots.hint, slots.extra, slots.def, slots.note);
  onPick();
  return { el, value: who.value, set(c) { who.set(c); onPick(); }, note: slots.note };
}

const dialogId = () => `req-dlg-${Math.random().toString(36).slice(2, 8)}`;
const dialogCard = (doc, cls, titleText) => {
  const id = dialogId();
  const card = node(doc, 'section', `card req-dialog ${cls}`);
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-labelledby', id);
  const title = node(doc, 'h2', null, titleText);
  title.id = id;
  return { card, title };
};

export function modelDialog(doc, { catalog, choice, defaultChoice = null, fetchEstimate, onSave = () => {}, onCancel = () => {} } = {}) {
  const { card, title } = dialogCard(doc, 'req-model-dialog', 'Model for this feature');
  const box = choiceBox(doc, { catalog, choice, defaultChoice, fetchEstimate, legend: 'Model',
    extra: [node(doc, 'p', 'hint req-model-applies', 'Applies from the next step. Steps already done keep the model that ran them.')] });
  box.el.querySelector('legend').className = 'sr-only';
  const cancel = button(doc, 'Cancel', { cls: 'btn', data: { ui: 'model-cancel' } });
  const save = button(doc, 'Save', { variant: 'primary', data: { ui: 'model-save' } });
  cancel.addEventListener('click', () => onCancel());
  save.addEventListener('click', () => onSave(box.value(), save));
  const btns = node(doc, 'div', 'req-dlg-btns');
  btns.append(cancel, save);
  card.append(title, node(doc, 'p', 'req-dlg-lead', 'Interviews, code looks, file reads and Feature chat use it.'), box.el, btns);
  return { card, first: box.el.querySelector('select'), value: box.value, save };
}

export function briefRefreshDialog(doc, { catalog, choice, defaultChoice = null, madeWith = null, branch = null, workspace = false, fetchEstimate,
  onSave = () => {}, onCancel = () => {} } = {}) {
  const { card, title } = dialogCard(doc, 'req-brief-refresh', 'Refresh the brief');
  const sub = node(doc, 'p', 'req-dlg-lead');
  if (workspace) sub.append("One look at each project's default branch, read-only, 3 to 5 minutes. Your edits are kept.");
  else if (branch) sub.append('One look at ', node(doc, 'code', null, branch), ', read-only, 3 to 5 minutes. Your edits are kept.');
  else sub.append('One look, read-only, 3 to 5 minutes. Your edits are kept.');
  const labelOf = (id) => { const m = catalog.models.find((x) => x && x.id === id); return (m && (m.label || m.id)) || id; };
  const lead = madeWith && madeWith.model ? `Last made with ${madeWith.label || labelOf(madeWith.model)} on ${engineLabel(madeWith.engine)}. ` : '';
  const box = choiceBox(doc, { catalog, choice, defaultChoice, lead, kind: 'brief', legend: 'Who makes it', repoOnly: true, hint: false, fetchEstimate });
  box.el.querySelector('legend').className = 'sr-only';
  const cancel = button(doc, 'Cancel', { cls: 'btn', data: { ui: 'brief-refresh-cancel' } });
  const go = button(doc, 'Refresh the brief', { variant: 'primary', data: { ui: 'brief-refresh-go' } });
  cancel.addEventListener('click', () => onCancel());
  go.addEventListener('click', () => onSave(box.value(), go));
  const btns = node(doc, 'div', 'req-dlg-btns');
  btns.append(cancel, go);
  card.append(title, sub, box.el, btns);
  return { card, first: box.el.querySelector('select'), value: box.value, go };
}

export function costWord(kind, amount, nothing = false) {
  if (kind === 'unknown') return 'cost unknown';
  if (!(Number(amount) > 0)) return nothing ? 'nothing spent' : null;
  return `${kind === 'estimated' ? '≈' : ''}${usd(amount)}`;
}

export function totalCostWord(amount, { unknownSteps = 0, anyEstimated = false } = {}) {
  if (!(Number(amount) > 0) && Number(unknownSteps) > 0) return 'cost unknown';
  return `${anyEstimated && Number(amount) > 0 ? '≈' : ''}${usd(amount)}`;
}

export function stepMeta(item, { error = false } = {}) {
  if (!item) return null;
  const engine = item.engine || (item.model ? 'claude' : null);
  const label = item.modelLabel || item.model || null;
  const ranOn = engine ? (label ? `${label} on ${engineLabel(engine)}` : engineLabel(engine)) : label;
  return [ranOn, costWord(item.costKind, item.costUsd, error)].filter(Boolean).join(' · ') || null;
}

export function stepNotices(doc, notices) {
  const list = (Array.isArray(notices) ? notices : []).filter((n) => typeof n === 'string' && n);
  if (!list.length) return null;
  const ul = node(doc, 'ul', 'req-step-notices');
  ul.setAttribute('aria-label', 'What this step could not do');
  for (const n of list) {
    const li = node(doc, 'li');
    li.append(infoIcon(doc, 14), node(doc, 'span', 'hint', n));
    ul.append(li);
  }
  return ul;
}

const stepsWord = (n) => `${n} step${n === 1 ? '' : 's'}`;
export function costSentence(data) {
  const billed = Number(data.billedUsd) || 0;
  const estimated = Number(data.estimatedUsd) || 0;
  const unknown = Number(data.unknownSteps) || 0;
  const parts = [billed > 0 ? `${usd(billed)} billed` : null, estimated > 0 ? `≈${usd(estimated)} estimated` : null].filter(Boolean);
  let first = parts.join(' and ');
  if (unknown) first = first ? `${first}, plus ${stepsWord(unknown)} with cost unknown` : `${stepsWord(unknown)} with cost unknown`;
  const period = data.resetPeriod === 'weekly' ? 'week' : 'month';
  const none = !(Number(data.totalUsd) > 0);
  const total = none ? 'nothing' : `${data.anyEstimated ? '≈' : ''}${usd(data.totalUsd)}`;
  const limit = typeof data.limitUsd === 'number' ? ` of ${usd(data.limitUsd)}` : '';
  const who = unknown === 1 ? 'the step' : `the ${unknown} steps`;
  const budget = `The Requirements budget counts ${total}${limit} this ${period}${unknown ? `; ${who} with cost unknown ${unknown === 1 ? 'is' : 'are'} not counted` : ''}.`;
  return `${first ? `${first}. ` : ''}${budget}`;
}

export function costDialog(doc, { data, onClose = () => {} } = {}) {
  const { card, title } = dialogCard(doc, 'req-cost-dialog', 'Cost of this feature');
  const table = node(doc, 'table', 'req-cost-table');
  const head = node(doc, 'tr');
  for (const [name, cls] of [['Step', ''], ['Ran on', ''], ['Cost', 'req-cost-num']]) {
    const th = node(doc, 'th', cls, name);
    th.setAttribute('scope', 'col');
    head.append(th);
  }
  const thead = node(doc, 'thead');
  thead.append(head);
  const body = node(doc, 'tbody');
  for (const r of data.rows || []) {
    const tr = node(doc, 'tr');
    tr.append(node(doc, 'td', null, r.label), node(doc, 'td', 'req-cost-ran', r.ranOn), node(doc, 'td', `req-cost-num${r.kind === 'unknown' ? ' req-cost-unknown' : ''}`, costWord(r.kind, r.usd) || 'cost unknown'));
    body.append(tr);
  }
  const sum = node(doc, 'tr', 'req-cost-total');
  const label = node(doc, 'td', null, 'So far');
  label.setAttribute('colspan', '2');
  sum.append(label, node(doc, 'td', 'req-cost-num', Number(data.totalUsd) > 0 ? `${data.anyEstimated ? '≈' : ''}${usd(data.totalUsd)}` : Number(data.unknownSteps) > 0 ? 'cost unknown' : usd(0)));
  body.append(sum);
  table.append(thead, body);
  const close = button(doc, 'Close', { variant: 'primary', data: { ui: 'cost-close' } });
  close.addEventListener('click', () => onClose());
  const btns = node(doc, 'div', 'req-dlg-btns');
  btns.append(close);
  card.append(title, table, node(doc, 'p', 'hint req-cost-sentence', costSentence(data)), btns);
  return { card, first: close };
}
