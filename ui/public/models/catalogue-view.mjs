import { button, h as el } from '../dom.mjs';
import { icon } from '../icons.mjs';
import { plural } from '../../../src/shared/text.mjs';
import { makeSwitch } from '../switch.mjs';
import { copyButton } from '../copy-button.mjs';
import { markTile, VENDOR_MARKS } from './brand-marks.mjs';

const FILTERS = Object.freeze([['all', 'All'], ['used', 'In use'], ['setup', 'Needs setup'], ['imported', 'Just imported']]);
const SOURCES = Object.freeze([['any', 'Any source'], ['yours', 'Yours'], ['plugin', 'Plugin'], ['team', 'Team'], ['project', 'Project']]);

const mark = (doc, m, size) => markTile(doc, {
  kind: m.kind, key: m.key ?? '', size,
  label: m.kind === 'vendor' && Object.hasOwn(VENDOR_MARKS, m.key) ? VENDOR_MARKS[m.key].name : '',
});

const stateWord = (doc, st) => el(doc, 'span', `mdl-st ${st.tone}`, st.text);

function toolbar(doc, vm, { query, filter, source }) {
  const bar = el(doc, 'div', 'mdl-toolbar');
  const search = el(doc, 'input', 'input mv-search');
  search.type = 'search';
  search.setAttribute('placeholder', 'Search models');
  search.setAttribute('aria-label', 'Search models');
  search.value = query;
  const chips = el(doc, 'div', 'mv-filters');
  const counts = vm.chips || {};
  for (const [key, word] of FILTERS) {
    if (key === 'imported' && counts.imported == null) continue;
    const chip = button(doc, word, { cls: 'filter-chip' });
    chip.dataset.filter = key;
    chip.setAttribute('aria-pressed', String(filter === key));
    chip.append(el(doc, 'span', 'n', String(counts[key] ?? 0)));
    chips.append(chip);
  }
  const select = el(doc, 'select', 'select-sm mdl-source');
  select.setAttribute('aria-label', 'Source');
  for (const [value, word] of SOURCES) {
    const option = el(doc, 'option', null, word);
    option.value = value;
    select.append(option);
  }
  select.value = source;
  bar.append(search, chips, select);
  return bar;
}

function subHead(doc, engine, s) {
  const head = el(doc, 'div', 'mdl-sub-h');
  head.dataset.sub = s.key;
  head.append(el(doc, 'span', 'mdl-sub-name', s.name), el(doc, 'span', 'badge', String(s.count)));
  if (s.state) head.append(stateWord(doc, s.state));
  if (s.fixRow && s.state) {
    const fix = button(doc, s.state.fix, { size: 'sm', cls: 'mdl-fix' });
    fix.dataset.row = s.fixRow;
    head.append(fix);
  }
  if (s.hide) {
    const { row } = makeSwitch(doc, {
      label: 'Hide built-in models', ariaLabel: s.hide.ariaLabel, checked: s.hide.on,
      inputClass: 'mv-hide-builtin', rowClass: 'mdl-hide', data: { engine },
    });
    head.append(row);
  }
  return head;
}

function modelRow(doc, r) {
  const row = button(doc, null, { cls: 'row-btn mdl-row mdl-cols' });
  row.dataset.id = r.id;
  if (r.used) row.classList.add('mdl-used');
  if (r.selected) row.classList.add('mdl-sel');
  const model = el(doc, 'span', 'mdl-row-model');
  model.append(mark(doc, r.mark, 'md'), el(doc, 'span', 'mdl-row-name', r.name));
  if (r.chip) model.append(el(doc, 'span', 'badge slate', r.chip));
  const st = el(doc, 'span', 'mdl-row-st');
  if (r.state) st.append(stateWord(doc, r.state));
  row.append(model, el(doc, 'span', 'mdl-row-used', r.usedText || ''), st, icon(doc, 'chevron', 16, 'ic mdl-row-go'));
  return row;
}

function agyMergeText(m) {
  if (!m.baseExists) return `${m.name} is in the catalogue ${m.count} times, once per effort.`;
  return `${m.name} is in the catalogue ${m.count} times: the model and ${plural(m.variants ?? m.count - 1, 'effort variant')}.`;
}

function agyMergeBanner(doc, m) {
  const note = el(doc, 'div', 'mdl-note mdl-agy-merge');
  note.append(el(doc, 'span', 'mdl-agy-merge-tx', agyMergeText(m)), button(doc, 'Merge', { size: 'sm', cls: 'mdl-agy-merge-go', data: {
    base: m.base, name: m.name, count: m.count, variants: m.variants ?? m.count, baseExists: m.baseExists ? '1' : null,
    uses: m.uses, efforts: (m.efforts || []).join(' · '), loses: m.loses || '',
  } }));
  return note;
}

function harnessGroup(doc, g) {
  const sect = el(doc, 'section', 'mdl-grp');
  sect.dataset.engine = g.engine;
  sect.setAttribute('aria-label', g.name);
  const head = el(doc, 'div', 'mdl-grp-head');
  const toggle = button(doc, null, { cls: 'row-btn mdl-grp-toggle' });
  toggle.setAttribute('aria-expanded', String(!!g.open));
  const caret = el(doc, 'span', 'mdl-grp-caret');
  caret.append(icon(doc, 'chevron', 16));
  toggle.append(caret, markTile(doc, { kind: 'harness', key: g.engine, size: 'lg', label: '' }), el(doc, 'span', 'mdl-grp-title', g.name));
  if (g.nBuilt > 0) toggle.append(el(doc, 'span', 'badge', String(g.nBuilt)));
  if (g.customText) toggle.append(el(doc, 'span', 'badge mdl-grp-custom', g.customText));
  if (g.hiddenText) toggle.append(el(doc, 'span', 'badge', g.hiddenText));
  if (g.isDefault) toggle.append(el(doc, 'span', 'badge slate', 'Default'));
  if (g.beta) toggle.append(el(doc, 'span', 'badge blue', 'Beta'));
  if (g.state) toggle.append(stateWord(doc, g.state));
  const more = button(doc, null, { size: 'sm', variant: 'quiet', cls: 'btn-icon mdl-grp-more' });
  more.setAttribute('aria-label', `More for ${g.name}`);
  more.append(icon(doc, 'more', 16));
  head.append(toggle, more);
  sect.append(head);
  if (g.open) {
    const body = el(doc, 'div', 'mdl-grp-body');
    if (g.emptyText) body.append(el(doc, 'div', 'mdl-note', g.emptyText));
    for (const m of Array.isArray(g.agyMerge) ? g.agyMerge : []) body.append(agyMergeBanner(doc, m));
    for (const s of g.subs) {
      body.append(subHead(doc, g.engine, s));
      if (s.note) body.append(el(doc, 'div', 'mdl-note', s.note));
      for (const r of s.rows) body.append(modelRow(doc, r));
    }
    sect.append(body);
  }
  return sect;
}

export function renderCatalogue(vm, { doc = globalThis.document, query = '', filter = 'all', source = 'any' } = {}) {
  const v = vm || {};
  const root = el(doc, 'div', 'mdl-cat');
  root.append(toolbar(doc, v, { query: String(query ?? ''), filter, source }));
  const scroll = el(doc, 'div', 'mdl-scroll');
  const list = el(doc, 'div', 'mdl-list');
  const cols = el(doc, 'div', 'mdl-cols mdl-cols-head');
  cols.setAttribute('aria-hidden', 'true');
  for (const word of ['Model', 'Used by', 'Status', '']) cols.append(el(doc, 'span', null, word));
  list.append(cols);
  for (const g of Array.isArray(v.groups) ? v.groups : []) list.append(harnessGroup(doc, g));
  scroll.append(list);
  root.append(scroll);
  if (v.noMatch) {
    const none = el(doc, 'div', 'mdl-nomatch');
    none.append(el(doc, 'span', 'mdl-nomatch-text', 'No model matches'), button(doc, 'Show all', { size: 'sm', cls: 'mdl-show-all' }));
    root.append(none);
  }
  return root;
}

function actionRow(doc, a) {
  const row = el(doc, 'div', 'mdl-acts');
  if (a.test && a.test.shown) {
    const test = button(doc, 'Test', { size: 'sm', cls: 'mdl-act' });
    test.dataset.act = 'test';
    if (a.test.disabled) {
      test.disabled = true;
      if (a.test.title) test.title = a.test.title;
    }
    const result = el(doc, 'span', 'mdl-test-result');
    result.setAttribute('aria-live', 'polite');
    row.append(test, result);
  }
  for (const [key, word] of [['edit', 'Edit'], ['duplicate', 'Duplicate'], ['copy', 'Edit a copy'], ['promote', 'Promote to global']]) {
    if (!a[key]) continue;
    const b = button(doc, word, { size: 'sm', cls: 'mdl-act' });
    b.dataset.act = key;
    row.append(b);
  }
  if (a.del) {
    const more = button(doc, null, { size: 'sm', variant: 'quiet', cls: 'btn-icon mdl-act-more' });
    more.setAttribute('aria-label', 'More');
    more.append(icon(doc, 'more', 16));
    row.append(more);
  }
  return row.childElementCount ? row : null;
}

function factList(doc, facts) {
  const dl = el(doc, 'dl', 'mdl-facts');
  for (const f of facts) {
    const dd = el(doc, 'dd', f.mono ? 'mono' : null);
    if (f.mark) dd.append(mark(doc, f.mark, 'sm'));
    dd.append(el(doc, 'span', 'mdl-fact-v', f.v));
    if (f.copy) dd.append(copyButton(doc, { name: 'Copy the ID', cls: 'mdl-copy-id' }));
    dl.append(el(doc, 'dt', null, f.k), dd);
  }
  return dl;
}

export function renderModelPanel(panel, { doc = globalThis.document } = {}) {
  if (!panel) return null;
  const side = el(doc, 'aside', 'mdl-side');
  side.id = 'model-panel';
  side.setAttribute('aria-label', panel.name);

  const head = el(doc, 'div', 'mdl-side-head');
  const titles = el(doc, 'div', 'mdl-side-titles');
  titles.append(el(doc, 'h2', 'mdl-side-title', panel.name));
  if (panel.state) titles.append(stateWord(doc, panel.state));
  const close = button(doc, null, { size: 'sm', variant: 'quiet', cls: 'btn-icon mdl-side-close' });
  close.setAttribute('aria-label', 'Close');
  close.append(icon(doc, 'x', 16));
  head.append(mark(doc, panel.mark, 'lg'), titles, close);
  side.append(head);

  const acts = actionRow(doc, panel.actions || {});
  if (acts) side.append(acts);

  const facts = el(doc, 'div', 'mdl-side-sec');
  facts.append(factList(doc, panel.facts || []));
  if (panel.secrets && panel.secrets.length) {
    const secrets = el(doc, 'div', 'mdl-secrets');
    for (const s of panel.secrets) {
      const line = el(doc, 'div', 'mdl-secret');
      line.append(el(doc, 'span', 'mono', s.key), s.set ? ': set' : ': not set');
      secrets.append(line);
    }
    facts.append(secrets);
  }
  side.append(facts);

  if (panel.limits && panel.limits.length) {
    const limits = el(doc, 'div', 'mdl-side-sec');
    limits.append(el(doc, 'h3', 'mdl-sect', 'Limits'), factList(doc, panel.limits));
    side.append(limits);
  }

  const used = el(doc, 'div', 'mdl-side-sec');
  used.append(el(doc, 'h3', 'mdl-sect', 'Used by'));
  if (panel.uses && panel.uses.length) {
    const list = el(doc, 'div', 'mdl-uses');
    for (const u of panel.uses) {
      const b = button(doc, null, { cls: 'row-btn mdl-use' });
      b.dataset.engine = u.engine;
      b.dataset.kind = u.kind;
      b.append(el(doc, 'span', 'mdl-use-label', u.label), el(doc, 'span', 'mdl-use-kind', u.kindText));
      list.append(b);
    }
    used.append(list);
  } else {
    used.append(el(doc, 'p', 'mdl-nouse', 'No job yet'));
  }
  side.append(used);
  return side;
}
