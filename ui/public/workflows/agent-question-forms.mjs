// ui/public/workflows/agent-question-forms.mjs — the question forms an agent can ask with: the editor rows of the agent form (an id, a
// JSON editor, a live preview) and the read-only list on the agent's card.
import { ASK_LIMITS } from '../../../src/shared/forms/catalog.mjs';
import { FORM_ID_RE, validateFormDef } from '../../../src/shared/forms/form-def.mjs';
import { projectForm } from '../../../src/shared/forms/project.mjs';
import { previewAskFromDef, previewFileUrl } from '../ask/form-preview.mjs';
import { renderAskForm } from '../ask/form-renderer.mjs';
import { createCodeEditor } from '../code-editor.mjs';
import { fmField, fmHint, fmInput, fmMini, fmSetText, formHost } from './agent-form-fields.mjs';

/**
 * The def a brand-new form row starts from. It PASSES gate 1 as written, which is
 * deliberate: `title` is mandatory (1–120 chars), `layout` must be non-empty and
 * `example` must validate against `data`, so a `{}` starter would open every new
 * row red and read as a bug. Verified against the executed `validateFormDef`.
 */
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

/** One row back as { id, def }, or null when the row is entirely blank. `def` is
 *  the last good parse (dataset.def), which is also the live text whenever the
 *  text parses. */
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

  /**
   * One form row: the id (the KEY of ask.forms, so it lives outside the JSON) and
   * a code editor over the def. `row.dataset.def` holds the LAST successfully
   * parsed def — text that is not JSON has no representation in a JSON payload, so
   * that is what a save carries while the editor text is broken, and `.afm-errors`
   * says so for as long as it is.
   */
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
      highlight: scriptHighlight,     // the app's one injected highlighter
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

  /** The Forms section: a list of the agent's forms and one add button.
   *  No prose — a label, ids, editors and error sentences. */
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

  /** Gate 1 over every row, painted per row and once for the section. The SAME
   *  validator the store runs, so an inline error and the store's 422 can never
   *  disagree. */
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
      else if (!FORM_ID_RE.test(id)) msgs.push(`form id "${id}" must match ${FORM_ID_RE}`);  // same sentence gate 1 emits
      let def = null;
      let parsed = false;
      try { def = JSON.parse(row.__editor.getValue()); parsed = true; }
      catch (e) { msgs.push(`invalid JSON: ${e.message}`); }
      // The LAST successfully parsed def is what a save carries while the text is
      // broken, so it is refreshed on every good parse — not only when the form is read.
      if (def && typeof def === 'object' && !Array.isArray(def)) row.dataset.def = JSON.stringify(def);
      // `parsed`, not `def !== null`: the literal text `null` parses, and gate 1 is what
      // says "a form is an object". Unparseable text is the only case with no verdict.
      if (parsed) {
        // The paths are rendered VERBATIM: layout items are `layout#<n>` (depth-first,
        // 1-based), schema fields are `answer.verdict` / `example.summary`.
        // The store's 422 body carries the same strings, so the inline hint and the
        // server verdict name the same thing. The id was judged above (blank or
        // malformed); passing it here again would print the same sentence twice.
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

  /**
   * The live preview + the text projection for one row, drawn from the form's own
   * `example` through the SAME renderer a run uses. Rebuilt only when the parsed
   * def actually CHANGED: a keystroke that reformats whitespace must not wipe a
   * half-scrolled preview or a partly-filled control. An unparseable def leaves
   * the last good picture standing — `.afm-errors` is what says the text is broken.
   */
  function paintFormPreview(row, id, def) {
    if (def === null) return;                       // unparseable: keep the last good picture
    // One key per (id, def): JSON of the pair needs no separator byte, so nothing
    // here holds an escape an editor could turn into a raw control character.
    const key = JSON.stringify([id, def]);
    if (row.dataset.previewKey === key) return;
    row.dataset.previewKey = key;
    const host = row.querySelector('.afm-preview');
    try { row.__preview?.dispose(); } catch { /* already gone */ }
    row.__preview = null;
    const ask = previewAskFromDef(id || 'form', def);
    try {
      // `fileUrl: previewFileUrl` (always null) + the envelope's empty `files` are
      // what make the file widgets draw the `.af-nofile` tile.
      const view = renderAskForm(ask, {
        doc: document, fileUrl: previewFileUrl, readonly: false, values: null, onChange: null,
        // The run's own seams — the ask panel and History pass these same two — so the
        // markdown and code widgets draw what a run draws, not their source text.
        markdown: pageMarkdown, highlight: (el) => hdMarkdown.highlight(el),
      });
      row.__preview = view;
      host.replaceChildren(view.el);
      // The bundle is lazy: repaint once it can render, and only while THIS view is
      // still the row's preview (a later keystroke may already have replaced it).
      bindMarkdownReady().then((ok) => { if (ok && row.__preview === view) view.paintMarkdown(); });
    } catch {
      // A def that passes JSON.parse but not gate 1 can still reach the renderer
      // while the author types. The error line already names every failed rule;
      // the preview simply goes blank rather than throwing the form down.
      host.replaceChildren();
    }
    // No `ref`, so the projection carries no `/answer` reply line — there
    // is nothing to reply to from an editor.
    let text = '';
    try { text = projectForm(ask); } catch { text = ''; }
    fmSetText(row.querySelector('.afm-projection'), text);
  }

  /**
   * The agent's forms, read-only, in the always-visible detail pane.
   * This is the ONLY forms surface a built-in or plugin agent has: `buildAgentCard`
   * hides `.agent-edit` for every non-user origin and the store refuses the write
   * (BUILTIN / PLUGIN), so there is nothing to disable here — there is simply no
   * editor. Each row is the id, the title and a `readonly` preview.
   */
  function paintAgentFormsView(host, meta) {
    if (!host) return;
    for (const v of host.__views || []) { try { v.dispose(); } catch { /* already gone */ } }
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
          markdown: pageMarkdown, highlight: (el) => hdMarkdown.highlight(el),   // the run's own seams
        });
        host.__views.push(view);
        body.appendChild(view.el);
        bindMarkdownReady().then((ok) => { if (ok) view.paintMarkdown(); });
      } catch { /* a stored form that no longer passes the catalog shows its head only */ }
      row.append(head, body);
      host.appendChild(row);
    }
  }

  return { buildFormRow, buildFormsSection, refreshFormsSection, paintAgentFormsView };
}
