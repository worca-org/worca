import { ASK_LIMITS } from '../../../src/shared/forms/catalog.mjs';
import { FORM_ID_RE, validateFormDef } from '../../../src/shared/forms/form-def.mjs';
import { projectForm } from '../../../src/shared/forms/project.mjs';
import { previewAskFromDef, previewFileUrl } from '../ask/form-preview.mjs';
import { renderAskForm } from '../ask/form-renderer.mjs';
import { createCodeEditor } from '../code-editor.mjs';
import { fmField, fmHint, fmInput, fmMini, fmSetText, formHost } from './agent-form-fields.mjs';

const BLANK_FORM_DEF = {
  version: 1,
  title: 'New form',
  data: { type: 'object', properties: { summary: { type: 'string', maxLength: 4000 } } },
  answer: { type: 'object', required: ['verdict'], properties: { verdict: { type: 'string', enum: ['yes', 'no'] } } },
  layout: [
    { widget: 'markdown', bind: 'data.summary' },
    { widget: 'select', field: 'verdict', label: 'Verdict' },
  ],
  example: { summary: '' },
};

export function readFormRow(row) {
  const id = row.querySelector('.afm-id').value.trim();
  const text = row.__editor ? row.__editor.getValue() : '';
  let def = null;
  try { def = JSON.parse(text); } catch { def = null; }
  if (def && typeof def === 'object' && !Array.isArray(def)) row.dataset.def = JSON.stringify(def);
  else { try { def = JSON.parse(row.dataset.def || 'null'); } catch { def = null; } }
  if (!id && !def) return null;
  return { id, def };
}

export function createAgentQuestionForms({ deps }) {
  const { hdMarkdown, pageMarkdown, bindMarkdownReady, scriptHighlight, refreshAgentForm } = deps;

  function buildFormRow(id, def) {
    const row = document.createElement('div');
    row.className = 'agent-form-row';
    const body = def && typeof def === 'object' && !Array.isArray(def) ? def : BLANK_FORM_DEF;
    row.dataset.def = JSON.stringify(body);

    const head = document.createElement('div');
    head.className = 'afm-head';
    head.append(
      fmField('Form id', fmInput('afm-id', id || '', { placeholder: 'review-mockups' }), 'afm-f-id'),
      fmMini('afm-remove', 'Remove', 'Remove this form'),
    );

    const editor = document.createElement('div');
    editor.className = 'afm-editor';
    const ed = createCodeEditor({
      doc: document,
      value: JSON.stringify(body, null, 2),
      language: 'json',
      rows: 14,
      highlight: scriptHighlight,
      onInput: () => refreshAgentForm(formHost(row.closest('.agent-form') || row)),
    });
    row.__editor = ed;
    editor.appendChild(ed.el);

    const panes = document.createElement('div');
    panes.className = 'afm-panes';
    const preview = document.createElement('div');
    preview.className = 'afm-preview';
    const projection = document.createElement('pre');
    projection.className = 'afm-projection viewer';
    panes.append(preview, projection);

    row.append(head, editor, fmHint('afm-errors'), panes);
    return row;
  }

  function buildFormsSection(ask) {
    const sec = document.createElement('div');
    sec.className = 'field agent-forms';
    const label = document.createElement('label');
    label.textContent = 'Forms';
    const list = document.createElement('div');
    list.className = 'agent-forms-list';
    const forms = ask && ask.forms && typeof ask.forms === 'object' ? ask.forms : {};
    for (const [id, def] of Object.entries(forms)) list.appendChild(buildFormRow(id, def));
    sec.append(label, list, fmMini('afm-add', '+ form', 'Add a question form'), fmHint('afm-hint-section'));
    return sec;
  }

  function refreshFormsSection(host) {
    const sec = host.querySelector('.agent-forms');
    if (!sec) return;
    const rows = [...sec.querySelectorAll('.agent-form-row')];
    const ids = [];
    for (const row of rows) {
      const msgs = [];
      const id = row.querySelector('.afm-id').value.trim();
      ids.push(id);
      if (!id) msgs.push('a form id is required');
      else if (!FORM_ID_RE.test(id)) msgs.push(`form id "${id}" must match ${FORM_ID_RE}`);
      let def = null;
      let parsed = false;
      try { def = JSON.parse(row.__editor.getValue()); parsed = true; }
      catch (e) { msgs.push(`invalid JSON: ${e.message}`); }
      // Why: Without this a save while the JSON is broken sends the form as it
      // was opened: the good edits between are lost.
      if (def && typeof def === 'object' && !Array.isArray(def)) row.dataset.def = JSON.stringify(def);
      if (parsed) {
        for (const err of validateFormDef(def).errors) {
          msgs.push(`${err.path ? `${err.path}: ` : ''}${err.message}`);
        }
      }
      fmSetText(row.querySelector('.afm-errors'), msgs.join(' · '));
      paintFormPreview(row, id, def);
    }
    const secMsgs = [];
    if (rows.length > ASK_LIMITS.formsPerAgent) secMsgs.push(`at most ${ASK_LIMITS.formsPerAgent} forms per agent`);
    for (const dup of new Set(ids.filter((v, i) => v && ids.indexOf(v) !== i))) secMsgs.push(`duplicate form id "${dup}"`);
    fmSetText(sec.querySelector('.afm-hint-section'), secMsgs.join(' · '));
  }

  function paintFormPreview(row, id, def) {
    if (def === null) return;
    const key = JSON.stringify([id, def]);
    if (row.dataset.previewKey === key) return;
    row.dataset.previewKey = key;
    const host = row.querySelector('.afm-preview');
    try { row.__preview?.dispose(); } catch {}
    row.__preview = null;
    const ask = previewAskFromDef(id || 'form', def);
    try {
      const view = renderAskForm(ask, {
        doc: document, fileUrl: previewFileUrl, readonly: false, values: null, onChange: null,
        markdown: pageMarkdown, highlight: (el) => hdMarkdown.highlight(el),
      });
      row.__preview = view;
      host.replaceChildren(view.el);
      bindMarkdownReady().then((ok) => { if (ok && row.__preview === view) view.paintMarkdown(); });
    } catch {
      // Why: The renderer can throw on a half-written form: uncaught, the forms below it would go unchecked.
      host.replaceChildren();
    }
    let text = '';
    try { text = projectForm(ask); } catch { text = ''; }
    fmSetText(row.querySelector('.afm-projection'), text);
  }

  function paintAgentFormsView(host, meta) {
    if (!host) return;
    for (const v of host.__views || []) { try { v.dispose(); } catch {} }
    host.__views = [];
    host.replaceChildren();
    const forms = meta && meta.ask && meta.ask.forms && typeof meta.ask.forms === 'object' ? meta.ask.forms : {};
    const ids = Object.keys(forms);
    if (!ids.length) { host.hidden = true; return; }
    host.hidden = false;
    for (const id of ids) {
      const row = document.createElement('div');
      row.className = 'afv-row';
      const head = document.createElement('div');
      head.className = 'afv-head';
      const b = document.createElement('b');
      b.className = 'afv-id mono';
      b.textContent = id;
      const t = document.createElement('span');
      t.className = 'afv-title';
      t.textContent = (forms[id] && forms[id].title) || '';
      head.append(b, t);
      const body = document.createElement('div');
      body.className = 'afv-preview';
      try {
        const view = renderAskForm(previewAskFromDef(id, forms[id]), {
          doc: document, fileUrl: previewFileUrl, readonly: true, values: null, onChange: null,
          markdown: pageMarkdown, highlight: (el) => hdMarkdown.highlight(el),
        });
        host.__views.push(view);
        body.appendChild(view.el);
        bindMarkdownReady().then((ok) => { if (ok) view.paintMarkdown(); });
      } catch {}
      row.append(head, body);
      host.appendChild(row);
    }
  }

  return { buildFormRow, buildFormsSection, refreshFormsSection, paintAgentFormsView };
}
