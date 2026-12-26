import { MAX_PORTS_PER_SIDE, PORT_ID_RE } from '../../../src/shared/graph/constants.mjs';
import { createAgentIconPicker } from '../agent-icon-picker.mjs';
import { fmCheck, fmField, fmHint, fmInput, fmSelect, fmSetText, formHost, readExtra } from './agent-form-fields.mjs';
import { buildPortRow, buildPortsSection, readPortRow, syncPortRow } from './agent-ports.mjs';
import { createAgentQuestionForms, readFormRow } from './agent-question-forms.mjs';

const RUNNER_TYPES = ['producer', 'verifier', 'clarifier'];
const AGENT_COLORS = ['green', 'peach', 'red', 'blue', 'violet', 'amber'];
const AGENT_SCOPES = ['project', 'workspace-only'];
const WORKSPACE_STRATEGIES = ['explore', 'task', 'review'];
const AGENT_OWN_KEYS = [
  'key', 'displayName', 'description', 'color', 'runnerType', 'order', 'domain', 'scope', 'icon', 'iconImage',
  'fanOut', 'asksQuestions', 'questionsLocked', 'questionsDefault', 'inputs', 'outputs', 'verdict',
  'sideEffect', 'mockRole', 'wantsRequest', 'workspaceFanOut', 'workspaceStrategy',
  'workspaceVariantOf', 'placeable', 'requiresSkills', 'promptHints', 'metaVersion', 'ask',
  'origin', 'agentPath', 'agentFile', 'descriptionDerived', 'portSummary',
];
const AS_REQUIRES_TYPE = { answers: 'json', 'fix-review': 'md', worktree: 'void' };
const FILENAME_TOKENS = ['cycle', 'vsuffix', 'base'];
const BASENAME_BAD = (f) => /[\\/]/.test(f) || f.includes('..');

export const ICON_STAGED_MSG = 'Add this icon to the gallery or cancel it before saving.';

export function disposeAgentForm(root) {
  for (const row of root.querySelectorAll('.agent-form-row')) {
    try { row.__editor?.destroy(); } catch {}
    try { row.__preview?.dispose(); } catch {}
  }
  for (const el of root.querySelectorAll('.aip-root')) {
    try { el.__picker?.destroy(); } catch {}
  }
}

export function agentFormRead(host) {
  const root = formHost(host);
  const extra = readExtra(root);
  const val = (cls) => root.querySelector(`.${cls}`).value;
  const on = (cls) => root.querySelector(`.${cls}`).checked;
  const meta = {
    ...extra,
    metaVersion: 2,
    displayName: val('agent-f-name').trim(),
    description: val('agent-f-desc').trim(),
    color: val('agent-f-color'),
    runnerType: val('agent-f-runner'),
    fanOut: on('agent-f-fanout'),
    asksQuestions: on('agent-f-questions'),
    questionsLocked: on('agent-f-questions-locked'),
    questionsDefault: on('agent-f-questions-default'),
    inputs: [...root.querySelectorAll('.agent-ports-in .port-row')].map((r) => readPortRow(r, 'in')),
    outputs: [...root.querySelectorAll('.agent-ports-out .port-row')].map((r) => readPortRow(r, 'out')),
  };
  const order = Number(val('agent-f-order').trim() === '' ? NaN : val('agent-f-order'));
  if (Number.isFinite(order)) meta.order = order;
  if (root.dataset.agentKey) meta.key = root.dataset.agentKey;
  const verdict = val('agent-f-verdict').trim();
  if (verdict) meta.verdict = { filename: verdict };
  const domain = val('agent-f-domain').trim();
  if (domain) meta.domain = domain;
  if (val('agent-f-scope') === 'workspace-only') meta.scope = 'workspace-only';
  const icon = val('agent-f-icon').trim();
  if (icon) meta.icon = icon;
  const iconImage = val('agent-f-iconimage').trim();
  if (iconImage) meta.iconImage = iconImage;
  const sideEffect = val('agent-f-sideeffect');
  if (sideEffect) meta.sideEffect = sideEffect;
  const mockRole = val('agent-f-mockrole');
  if (mockRole) meta.mockRole = mockRole;
  if (on('agent-f-wantsrequest')) meta.wantsRequest = true;
  if (on('agent-f-ws-fanout')) meta.workspaceFanOut = true;
  const strategy = val('agent-f-ws-strategy');
  if (strategy) meta.workspaceStrategy = strategy;
  const variantOf = val('agent-f-ws-variantof').trim();
  if (variantOf) meta.workspaceVariantOf = variantOf;
  const skills = val('agent-f-skills').split(',').map((s) => s.trim()).filter(Boolean);
  if (skills.length) meta.requiresSkills = skills;
  const promptHints = val('agent-f-hints');
  if (promptHints.trim()) meta.promptHints = promptHints;
  if (!on('agent-f-placeable')) meta.placeable = false;
  const forms = {};
  const problems = [];
  const problemFields = [];
  for (const row of root.querySelectorAll('.agent-form-row')) {
    const read = readFormRow(row);
    if (!read || !read.def) continue;
    if (!read.id) {
      if (!problems.includes('a form id is required')) problems.push('a form id is required');
      problemFields.push([row.querySelector('.afm-id'), 'a form id is required']);
      continue;
    }
    if (Object.hasOwn(forms, read.id)) {
      problems.push(`duplicate form id "${read.id}"`);
      problemFields.push([row.querySelector('.afm-id'), `duplicate form id "${read.id}"`]);
      continue;
    }
    forms[read.id] = read.def;
  }
  if (Object.keys(forms).length) meta.ask = { forms };
  return { meta, markdown: root.querySelector('.agent-f-md').value, problems, problemFields };
}

export function agentEditSnap(pane) {
  return JSON.stringify([...pane.querySelectorAll('input, select, textarea')].filter((n) => !n.closest('.afm-preview') && !n.closest('.aip-transient'))
    .map((n) => (n.type === 'checkbox' ? n.checked : n.value)));
}

export function agentEditDirty(pane) {
  return !pane.hidden && agentEditSnap(pane) !== pane.__agentBase;
}

export function createAgentForm({ deps }) {
  const { agents, confirmModal, hdMarkdown, pageMarkdown, bindMarkdownReady, scriptHighlight } = deps;

  const questionForms = createAgentQuestionForms({
    deps: { hdMarkdown, pageMarkdown, bindMarkdownReady, scriptHighlight, refreshAgentForm: (...a) => refreshAgentForm(...a) },
  });
  const { buildFormRow, buildFormsSection, refreshFormsSection, paintAgentFormsView } = questionForms;

  function refreshAgentForm(host) {
    const runner = host.querySelector('.agent-f-runner').value;
    const verdict = host.querySelector('.agent-f-verdict').value.trim();
    const agentMsgs = [];
    if (runner === 'verifier' && !verdict) agentMsgs.push('runnerType "verifier" requires verdict: { filename }');
    if (verdict && BASENAME_BAD(verdict)) agentMsgs.push(`verdict filename "${verdict}" must be a plain basename`);
    const variantOf = host.querySelector('.agent-f-ws-variantof').value.trim();
    if (variantOf && host.querySelector('.agent-f-scope').value !== 'workspace-only') {
      agentMsgs.push('workspaceVariantOf requires scope "workspace-only"');
    }
    for (const side of ['in', 'out']) {
      const sec = host.querySelector(`.agent-ports-${side}`);
      const rows = [...sec.querySelectorAll('.port-row')];
      const label = side === 'in' ? 'inputs' : 'outputs';
      sec.querySelector('.pf-count').textContent = `(${rows.length}/${MAX_PORTS_PER_SIDE})`;
      sec.querySelector(`.pf-add-${side}`).disabled = rows.length >= MAX_PORTS_PER_SIDE;
      const seen = new Set();
      const sideMsgs = [];
      for (const row of rows) {
        syncPortRow(row);
        const id = row.querySelector('.pf-id').value.trim();
        const type = row.querySelector('.pf-type').value;
        const msgs = [];
        const notes = [];
        if (id === 'await') {
          msgs.push(`${label}: port id "await" is reserved; the engine synthesizes the await gate port on every agent node`);
        } else if (id && !PORT_ID_RE.test(id)) {
          msgs.push(`${label}: bad port id "${id}"`);
        }
        if (id) {
          if (seen.has(id)) sideMsgs.push(`${label}: duplicate port id "${id}"`);
          seen.add(id);
        }
        if (side === 'in') {
          if (row.querySelector('.pf-expands').checked && type !== 'json') {
            msgs.push(`${label}.${id}: expands is only legal on json inputs`);
          }
          const as = row.querySelector('.pf-as').value;
          if (as) {
            const need = Object.hasOwn(AS_REQUIRES_TYPE, as) ? AS_REQUIRES_TYPE[as] : null;
            if (need ? type !== need : type === 'void') {
              msgs.push(`${label}.${id}: as "${as}" requires a ${need || 'non-void'} port (got ${type})`);
            }
          }
          if (row.querySelector('.pf-loop').checked) {
            notes.push('loop inputs are optional; a fresh token on this port re-fires the agent');
          }
        } else {
          const when = row.querySelector('.pf-when').value;
          if (when !== 'always' && !verdict) {
            msgs.push(`${label}.${id}: when "${when}" requires the agent to declare verdict: { filename }`);
          } else if (when !== 'always') {
            notes.push('"blocking"/"clean" branch on the verdict file above');
          }
          const fn = row.querySelector('.pf-filename').value.trim();
          if (type !== 'void' && !fn) {
            msgs.push(`${label}.${id}: ${type} outputs require a filename template`);
          } else if (fn) {
            if (BASENAME_BAD(fn)) msgs.push(`${label}.${id}: filename "${fn}" must be a plain basename`);
            const bad = [...fn.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]).filter((t) => !FILENAME_TOKENS.includes(t));
            if (bad.length) msgs.push(`${label}.${id}: filename "${fn}" uses unknown token(s) ${bad.map((t) => `{${t}}`).join(', ')}`);
          }
        }
        fmSetText(row.querySelector('.pf-hint-row'), msgs.join(' · '));
        fmSetText(row.querySelector('.pf-note-row'), notes.join(' · '));
      }
      if (side === 'out') {
        if (!rows.length) sideMsgs.push('at least one output port is required');
        if (runner === 'clarifier' && !rows.some((r) => r.querySelector('.pf-type').value === 'json')) {
          agentMsgs.push('runnerType "clarifier" requires at least one json output port');
        }
      }
      fmSetText(sec.querySelector('.pf-hint-side'), sideMsgs.join(' · '));
    }
    fmSetText(host.querySelector('.pf-hint-agent'), agentMsgs.join(' · '));
    const asks = host.querySelector('.agent-f-questions');
    for (const cls of ['.agent-f-questions-locked', '.agent-f-questions-default']) {
      const cb = host.querySelector(cls);
      cb.disabled = !asks.checked;
      if (!asks.checked) cb.checked = false;
    }
    refreshFormsSection(host);
  }

  function agentFormRender(host, meta, opts = {}) {
    const root = formHost(host);
    disposeAgentForm(root);
    root.inert = false;
    const m = meta || {};
    const roles = Array.isArray(opts.mockWriterRoles) ? opts.mockWriterRoles : agents.mockWriterRoles;
    const keys = Array.isArray(opts.registryKeys) ? opts.registryKeys : agents.list.map((a) => a.key);
    root.dataset.agentKey = m.key || '';
    const extra = {};
    for (const [k, v] of Object.entries(m)) if (!AGENT_OWN_KEYS.includes(k)) extra[k] = v;
    root.dataset.extra = JSON.stringify(extra);

    const frag = document.createDocumentFragment();
    frag.appendChild(fmField('Display name', fmInput('agent-f-name', m.displayName)));
    const desc = fmInput('agent-f-desc', m.descriptionDerived ? '' : (m.description || ''));
    if (m.descriptionDerived) desc.placeholder = m.description || '';
    frag.appendChild(fmField('Description', desc));

    const row1 = document.createElement('div');
    row1.className = 'row-2';
    row1.append(
      fmField('Color', fmSelect('agent-f-color', AGENT_COLORS, m.color || 'amber')),
      fmField('Runner type', fmSelect('agent-f-runner', RUNNER_TYPES, m.runnerType || 'producer')),
    );
    const row2 = document.createElement('div');
    row2.className = 'row-2';
    row2.append(
      fmField('Order', fmInput('agent-f-order', m.order != null ? m.order : 99, { type: 'number' })),
      fmField('Verdict filename', fmInput('agent-f-verdict', (m.verdict && m.verdict.filename) || '', {
        placeholder: 'required for verifiers, e.g. review-cycle{cycle}.json',
      })),
    );
    const iconPicker = createAgentIconPicker({
      doc: document,
      value: { icon: m.icon || '', iconImage: m.iconImage || '' },
      getColor: () => m.color || 'amber',
      agents: agents.list,
      fetchImpl: (...a) => fetch(...a),
      confirm: confirmModal,
    });
    const row3 = document.createElement('div');
    row3.className = 'row-3';
    row3.append(
      fmField('Domain', fmInput('agent-f-domain', m.domain || '', { placeholder: 'general' })),
      fmField('Scope', fmSelect('agent-f-scope', AGENT_SCOPES, m.scope || 'project')),
      fmField('Icon', iconPicker.el, 'agent-icon-field'),
    );
    frag.append(row1, row2, row3, fmHint('pf-hint-agent'));
    frag.append(buildPortsSection('in', m.inputs), buildPortsSection('out', m.outputs));

    const caps = document.createElement('div');
    caps.className = 'field agent-caps';
    const capsLabel = document.createElement('label');
    capsLabel.textContent = 'Capabilities';
    caps.append(
      capsLabel,
      fmCheck('agent-f-fanout', 'Research fan-out', m.fanOut),
      fmCheck('agent-f-questions', 'Asks questions', m.asksQuestions),
      fmCheck('agent-f-questions-locked', 'Questions locked', m.questionsLocked),
      fmCheck('agent-f-questions-default', 'Questions on by default', m.questionsDefault),
      fmCheck('agent-f-wantsrequest', 'Carries the original request', m.wantsRequest === true),
      fmCheck('agent-f-placeable', 'Placeable on a canvas', m.placeable !== false),
    );
    frag.appendChild(caps);
    frag.appendChild(fmField('Side effect', fmSelect('agent-f-sideeffect', [
      { value: '', text: 'none: writes only its output ports' },
      { value: 'code', text: 'code: edits the worktree (implementer tool set)' },
      { value: 'memory', text: 'memory: edits worca memory only (no Bash)' },
    ], m.sideEffect || '')));

    const row4 = document.createElement('div');
    row4.className = 'row-2';
    row4.append(
      fmField('Mock role', fmSelect('agent-f-mockrole', [{ value: '', text: 'auto' }, ...roles.map((r) => ({ value: r, text: r }))], m.mockRole || '')),
      fmField('Requires skills', fmInput('agent-f-skills', (m.requiresSkills || []).join(', '), { placeholder: 'skill-one, skill-two' })),
    );
    const hints = document.createElement('textarea');
    hints.className = 'agent-f-hints textarea';
    hints.rows = 3;
    hints.spellcheck = false;
    hints.value = m.promptHints || '';
    frag.append(row4, fmField('Prompt hints', hints));

    const ws = document.createElement('div');
    ws.className = 'field agent-workspace';
    const wsHeadLabel = document.createElement('label');
    wsHeadLabel.textContent = 'Workspace runs';
    const variant = fmInput('agent-f-ws-variantof', m.workspaceVariantOf || '', { placeholder: 'agent key' });
    variant.setAttribute('list', 'agent-f-ws-keys');
    const datalist = document.createElement('datalist');
    datalist.id = 'agent-f-ws-keys';
    for (const k of keys) {
      const o = document.createElement('option');
      o.value = k;
      datalist.appendChild(o);
    }
    const wsRow = document.createElement('div');
    wsRow.className = 'row-2';
    wsRow.append(
      fmField('Strategy', fmSelect('agent-f-ws-strategy', ['', ...WORKSPACE_STRATEGIES], m.workspaceStrategy || '')),
      fmField('Variant of', variant),
    );
    ws.append(wsHeadLabel, fmCheck('agent-f-ws-fanout', 'Force fan-out on workspace runs', m.workspaceFanOut === true), wsRow, datalist);
    frag.appendChild(ws);
    frag.appendChild(buildFormsSection(m.ask));

    const md = document.createElement('textarea');
    md.className = 'agent-f-md textarea';
    md.rows = 16;
    md.spellcheck = false;
    md.value = typeof opts.markdown === 'string' ? opts.markdown : '';
    frag.appendChild(fmField('System prompt (markdown)', md));

    root.replaceChildren(frag);
    refreshAgentForm(root);
    bindAgentForm(root);
  }

  function bindAgentForm(host) {
    if (host.dataset.bound === '1') return;
    host.dataset.bound = '1';
    host.addEventListener('click', (ev) => {
      const t = ev.target;
      if (!t || !t.closest) return;
      const add = t.closest('.pf-add-in, .pf-add-out');
      if (add) {
        if (add.disabled) return;
        const side = add.classList.contains('pf-add-in') ? 'in' : 'out';
        host.querySelector(`.agent-ports-${side} .agent-ports-list`).appendChild(buildPortRow(side, null));
        refreshAgentForm(host);
        return;
      }
      if (t.closest('.afm-add')) {
        host.querySelector('.agent-forms .agent-forms-list').appendChild(buildFormRow('', null));
        refreshAgentForm(host);
        return;
      }
      const formRow = t.closest('.agent-form-row');
      if (formRow && t.closest('.afm-remove')) {
        try { formRow.__editor?.destroy(); } catch {}
        try { formRow.__preview?.dispose(); } catch {}
        formRow.remove();
        refreshAgentForm(host);
        return;
      }
      const row = t.closest('.port-row');
      if (!row) return;
      if (t.closest('.pf-remove')) { row.remove(); refreshAgentForm(host); return; }
      if (t.closest('.pf-up')) {
        if (row.previousElementSibling) row.parentNode.insertBefore(row, row.previousElementSibling);
        refreshAgentForm(host);
        return;
      }
      if (t.closest('.pf-down')) {
        if (row.nextElementSibling) row.parentNode.insertBefore(row.nextElementSibling, row);
        refreshAgentForm(host);
        return;
      }
      if (t.closest('.pf-directive-toggle')) {
        const wrap = row.querySelector('.pf-directive-wrap');
        wrap.hidden = !wrap.hidden;
      }
    });
    host.addEventListener('change', (ev) => {
      if (ev.target && ev.target.matches && ev.target.matches('.agent-f-color')) {
        for (const p of host.querySelectorAll('.aip-root')) p.__picker?.setColor(ev.target.value);
      }
      refreshAgentForm(host);
    });
    host.addEventListener('input', (ev) => {
      if (ev.target && ev.target.matches && ev.target.matches('.pf-id, .pf-filename, .agent-f-verdict, .afm-id')) {
        refreshAgentForm(host);
      }
    });
  }

  return { agentFormRender, paintAgentFormsView };
}
