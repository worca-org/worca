import { resolveOrOutType } from '../../../src/shared/graph/ports.mjs';
import { modelGroups, modelSourceSuffix, pickEffortsOn } from '../../../src/shared/connections.mjs';
import { ENGINES, engineLabel, sessionSupport, SESSION_SUBAGENTS_VERIFIED } from '../../../src/shared/engine-switch.mjs';
import { sessionCandidates, sessionNotes, SESSION_DEFAULT_LABEL, SESSION_SHARED_SELECTABLE } from '../../../src/shared/graph/sessions.mjs';
import { SESSION_LABEL_MAX } from '../../../src/shared/graph/constants.mjs';
import { icon } from '../icons.mjs';
import { markTile } from '../models/brand-marks.mjs';
import { columnsValue, columnsLabel, pickEfforts } from '../models/model-columns.mjs';
import { subagentAliasLabel, subagentAliasTitle } from '../../../src/shared/model-roles.mjs';
import { DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS, wirableParams, hasParamsPort } from '../../../src/shared/graph/script-meta.mjs';
import { nodeLimitError } from '../../../src/shared/graph/validate.mjs';
import { fieldError } from '../feedback.mjs';
import {
  h, field, select, toggle, number, text, renderParamsForm, renderPortEditor,
} from '../script-forms.mjs';

const ARITY_KINDS = new Set(['and', 'or', 'combine']);
const FLOW_TITLES = { task: 'Task', end: 'End', and: 'AND', or: 'OR', combine: 'Combine' };
const FLOW_BLURB = {
  task: 'The pipeline entry: the prompt and its attached files.',
  end: 'The pipeline sink. A token arriving here completes the run.',
  and: 'Fires when ALL of its inputs are fresh. Payloads are discarded (pure sequencing).',
  or: 'Fires on ANY fresh input and forwards the freshest payload.',
  combine: 'Joins its md inputs into one document, in port order.',
};

function head(doc, title, sub) {
  const w = h(doc, 'div', 'ins-head');
  w.appendChild(h(doc, 'div', 'ins-name', title));
  if (sub) w.appendChild(h(doc, 'div', 'ins-sub', sub));
  return w;
}
function portList(doc, ports) {
  const wrap = h(doc, 'div', 'ins-ports');
  const zone = (label, list, dir) => {
    if (!list.length) return;
    wrap.appendChild(h(doc, 'div', 'ins-zone', label));
    const ul = h(doc, 'div', 'ins-plist');
    for (const p of list) {
      const item = h(doc, 'div', `ins-pitem${p.synthetic ? ' gate' : ''}`);
      item.appendChild(h(doc, 'i', p.synthetic ? 'gdot' : `dot ${p.type}`));
      item.appendChild(h(doc, 'span', 'pn', p.id));
      const bits = [p.type];
      if (p.synthetic || p.engine) bits.push('engine');
      else if (dir === 'in') bits.push(p.loop ? 'loop' : (p.required === false ? 'optional' : 'required'));
      else if (p.when && p.when !== 'always') bits.push(`on ${p.when}`);
      if (p.expands) bits.push('fan-out');
      item.appendChild(h(doc, 'span', 'pt mla', bits.join(' · ')));
      ul.appendChild(item);
    }
    wrap.appendChild(ul);
  };
  zone('Inputs', ports.inputs, 'in');
  zone('Outputs', ports.outputs, 'out');
  return wrap;
}
export function renderNodeInspector(node, { template, portsFn, meta = null, models = [], efforts = [], subagentModels = [], editorFor = null, session = null, defaultEngine = 'claude', doc = globalThis.document } = {}) {
  const ports = portsFn(node) || { inputs: [], outputs: [] };
  const root = h(doc, 'div', `ins-panel ins-${node.kind === 'agent' ? 'agent' : node.kind === 'script' ? 'script' : `flow ins-${node.kind}`}`);
  root.dataset.nodeId = node.id;
  const body = h(doc, 'div', 'ins-body-in');

  if (node.kind === 'agent') {
    root.appendChild(head(doc, (meta && meta.displayName) || node.key || node.id, `${node.key} · ${node.id}`));
    if (session) body.appendChild(memberRow(doc, node.id, session));
    body.appendChild(modelField(doc, node.config, models, meta));
    const effortList = pickEfforts(columnsValue(node.config), { catalog: models, defaultEngine, effortsOf: pickEffortsOn });
    body.appendChild(select(doc, 'ins-effort', 'effort', 'Effort',
      [{ value: '', text: 'default' }, ...effortList.map((e) => ({ value: e, text: e }))], node.config.effort));
    if (meta && meta.fanOut) {
      body.appendChild(lv(toggle(doc, 'ins-fanout', 'fanOut', 'Research fan-out', 'parallel research sub-agents',
        { checked: node.config.fanOut === true }), 'expert', node.config.fanOut === true));
      const chosen = node.config.model ? models.find((m) => m && m.id === node.config.model) : null;
      body.appendChild(lv(chosen && chosen.routed
        ? select(doc, 'ins-subagent', 'subagentModel', 'Sub-agent model',
          [{ value: node.config.subagentModel || '', text: 'same endpoint (locked)' }],
          node.config.subagentModel || '',
          { disabled: true, title: 'This model routes to a custom endpoint; its sub-agents run the same model. Pick a non-routed model to edit.' })
        : select(doc, 'ins-subagent', 'subagentModel', 'Sub-agent model',
          [{ value: '', text: 'default (agent picks)' },
            ...subagentModels.map((m) => ({ value: m, text: subagentAliasLabel(m), title: subagentAliasTitle(m) }))],
          node.config.subagentModel), 'expert', !!node.config.subagentModel));
    }
    if (meta && meta.asksQuestions) {
      const locked = Boolean(meta.questionsLocked);
      const saved = node.config.askQuestions;
      body.appendChild(lv(toggle(doc, 'ins-questions', 'askQuestions', 'Ask questions', 'pauses the run for input', {
        checked: locked ? Boolean(meta.questionsDefault) : (typeof saved === 'boolean' ? saved : Boolean(meta.questionsDefault)),
        disabled: locked,
        title: locked ? (meta.questionsDefault ? 'Always on for this agent' : 'Always off for this agent') : '',
      }), 'expert', !locked && typeof saved === 'boolean'));
    }
    body.appendChild(lv(toggle(doc, 'ins-awaitall', 'awaitAll', 'Await all inputs', 'gate until every wire fires',
      { checked: node.config.awaitAll === true }), 'expert', node.config.awaitAll === true));
    for (const lim of NODE_LIMITS) body.append(...limitField(doc, node, lim));
  } else if (node.kind === 'script') {
    root.appendChild(head(doc, (meta && meta.displayName) || node.key || node.id, `${node.key} · ${node.id}`));
    const chips = h(doc, 'div', 'ins-chiprow');
    chips.append(h(doc, 'span', 'badge', (meta && meta.origin) || 'builtin'), h(doc, 'span', 'chip rt', (meta && meta.runtime) || 'script'));
    body.appendChild(chips);
    body.appendChild(renderParamsForm(meta, node.config, { doc, editorFor, subject: `${(meta && meta.displayName) || node.key || node.id} · ${node.id}` }));
    const ms = Number.isInteger(node.config.timeoutMs) ? node.config.timeoutMs : ((meta && meta.timeoutMs) || DEFAULT_TIMEOUT_MS);
    const timeout = number(doc, 'ins-timeout', 'timeoutMs', 'Timeout (s)', Math.round(ms / 1000), 1);
    timeout.querySelector('input').max = String(MAX_TIMEOUT_MS / 1000);
    body.appendChild(lv(timeout, 'expert', Number.isInteger(node.config.timeoutMs)));
    body.appendChild(lv(toggle(doc, 'ins-awaitall', 'awaitAll', 'Await all inputs', 'gate until every wire fires',
      { checked: node.config.awaitAll === true }), 'expert', node.config.awaitAll === true));
    if (node.config.paramsPort === true || hasParamsPort(meta, { ...node.config, paramsPort: true })) {
      body.appendChild(lv(toggle(doc, 'ins-paramsport', 'paramsPort', 'Params from a wire', `json sets: ${wirableParams(meta).map((p) => p.id).join(', ') || 'nothing'}`,
        { checked: node.config.paramsPort === true }), 'expert', node.config.paramsPort === true));
    }
    body.appendChild(lv(h(doc, 'div', 'ins-sep'), 'expert'));
    body.appendChild(lv(meta && meta.ports === 'config'
      ? renderPortEditor(node.config.ports, { doc, hasVerdict: Boolean(meta && meta.verdict) })
      : portList(doc, ports), 'expert'));
    root.appendChild(body);
    return root;
  } else {
    root.appendChild(head(doc, FLOW_TITLES[node.kind] || node.kind, node.id));
    body.appendChild(h(doc, 'p', 'ins-blurb', FLOW_BLURB[node.kind] || ''));
    if (ARITY_KINDS.has(node.kind)) {
      body.appendChild(number(doc, 'ins-arity', 'arity', 'Input count', Number.isInteger(node.config.arity) ? node.config.arity : 2, 2));
    }
    if (node.kind === 'or') {
      const resolved = resolveOrOutType(template, portsFn, node.id, new Set());
      body.appendChild(h(doc, 'div', 'ins-resolved', resolved ? `forwards: ${resolved}` : 'unresolved'));
    }
    if (node.kind === 'task') {
      body.appendChild(lv(toggle(doc, 'ins-seed', 'planStoreSeed', 'Seed the plan store', 'treat an attached plan as the run’s plan',
        { checked: node.config.planStoreSeed === true }), 'expert', node.config.planStoreSeed === true));
    }
    if (node.kind === 'end') body.appendChild(h(doc, 'div', 'ins-result', ''));
  }
  body.appendChild(lv(h(doc, 'div', 'ins-sep'), 'expert'));
  body.appendChild(lv(portList(doc, ports), 'expert'));
  root.appendChild(body);
  return root;
}

const NODE_LIMITS = [
  { key: 'timeLimitMinutes', cls: 'ins-timelimit', label: 'Time limit (min)',
    hint: 'Leave empty for no limit, or enter minutes as an upper limit.' },
  { key: 'idleLimitMinutes', cls: 'ins-idlelimit', label: 'Idle limit (min)',
    hint: 'Stops the step after this many minutes with no output. Leave empty for no limit.' },
];

function limitField(doc, node, { key, cls, label, hint }) {
  const value = node.config[key];
  const keep = value !== undefined;
  const wrap = lv(text(doc, cls, key, label, value ?? ''), 'expert', keep);
  const input = wrap.querySelector('input');
  input.setAttribute('inputmode', 'decimal');
  input.id = `${cls}-${node.id}`;
  wrap.querySelector('label.ins-label').htmlFor = input.id;
  const err = keep ? nodeLimitError(value) : null;
  if (err) {
    fieldError(input, err, { focus: false });
    const again = (ev) => {
      if (ev.type === 'keydown' && ev.key !== 'Enter') return;
      if (input.isConnected && !input._fbErr && input.value.trim() === String(value).trim()) fieldError(input, err, { focus: false });
    };
    input.addEventListener('keydown', again);
    input.addEventListener('blur', again);
    return [wrap];
  }
  const note = lv(h(doc, 'small', 'ins-hint', hint), 'expert', keep);
  note.id = `${input.id}-hint`;
  input.setAttribute('aria-describedby', note.id);
  return [wrap, note];
}

function modelField(doc, config, models, meta) {
  const wrap = field(doc, 'ins-model', 'Model');
  const value = columnsValue(config);
  const lbl = columnsLabel(value, models, { modelRole: meta?.modelRole });
  const btn = h(doc, 'button', `mdl-pick${lbl.inherit ? ' inherit' : ''}`);
  btn.type = 'button';
  btn.dataset.field = 'model';
  btn.value = value ? value.model : '';
  btn.dataset.engine = lbl.engine;
  btn.setAttribute('aria-haspopup', 'dialog');
  btn.setAttribute('aria-expanded', 'false');
  btn.setAttribute('aria-label', `Model: ${lbl.text}${lbl.engine ? `, on ${engineLabel(lbl.engine)}` : ''}`);
  if (lbl.engine) btn.append(markTile(doc, { kind: 'harness', key: lbl.engine, size: 'sm', label: engineLabel(lbl.engine) }));
  btn.append(h(doc, 'span', 'mdl-pick-text', lbl.text), icon(doc, 'chevron-down', 14));
  wrap.appendChild(btn);
  return wrap;
}

function lv(el, min, keep = false) {
  el.dataset.minLevel = min;
  if (keep) el.dataset.levelKeep = '1';
  return el;
}

export function renderWireInspector(wire, { loop = false, doc = globalThis.document } = {}) {
  const root = h(doc, 'div', `ins-panel ins-wire${loop ? ' ins-loop' : ''}`);
  root.dataset.wireId = wire.id;
  root.appendChild(head(doc, loop ? 'Loop wire' : 'Wire', `${wire.from.node}.${wire.from.port} → ${wire.to.node}.${wire.to.port}`));
  const body = h(doc, 'div', 'ins-body-in');
  if (loop) {
    const budgeted = !!(wire.config && Number.isInteger(wire.config.maxCycles));
    body.appendChild(lv(number(doc, 'ins-maxcycles', 'maxCycles', 'Max cycles',
      budgeted ? wire.config.maxCycles : 3, 1), 'expert', budgeted));
    body.appendChild(lv(h(doc, 'small', 'ins-hint', 'How many times this loop may re-deliver before the gate asks.'), 'expert', budgeted));
    const plain = h(doc, 'p', 'ins-blurb ins-loop-plain', 'A loop: work flows back here until it passes, up to a cycle limit. Expert mode sets the limit.');
    plain.dataset.maxLevel = 'advanced';
    body.appendChild(plain);
  } else {
    body.appendChild(h(doc, 'p', 'ins-blurb', 'Plain data wire. Delete it to rewire the target input.'));
  }
  root.appendChild(body);
  return root;
}

function memberRow(doc, nodeId, { sid, label, index, count }) {
  const row = h(doc, 'div', 'ins-member');
  row.appendChild(h(doc, 'span', 'ins-member-t', `In ${label} · step ${index} of ${count}`));
  const pick = h(doc, 'button', 'btn btn-quiet btn-sm', 'Select session');
  pick.type = 'button';
  pick.dataset.sessSelect = sid;
  const leave = h(doc, 'button', 'btn btn-quiet btn-sm', 'Leave');
  leave.type = 'button';
  leave.dataset.sessLeave = nodeId;
  row.append(pick, leave);
  return row;
}

const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const MODE_HINT = {
  live: 'Each step runs as its own sub-agent with a fresh context. The main agent hands work over and keeps their reports.',
  separate: 'Each step runs in its own session, one after another.',
  shared: 'Every step is a turn of one conversation: each step sees the earlier steps\' work. Steps keep their own model and tools.',
};

export function renderSessionInspector(spec, { template = null, portsFn = null, labels = {}, models = [], efforts = [],
  engine = 'claude', verified = SESSION_SUBAGENTS_VERIFIED, members = [], split = false, canAdd = true, doc = globalThis.document } = {}) {
  const s = spec.settings || {};
  const labelOf = (id) => labels[id] || id;
  const root = h(doc, 'div', 'ins-panel ins-session');
  root.dataset.sessionId = spec.sid;
  root.appendChild(head(doc, 'One session', `${spec.sid} · ${plural(spec.members.length, 'step')}`));
  const body = h(doc, 'div', 'ins-body-in');
  const name = text(doc, 'ins-sess-label', 'label', 'Name', s.label || SESSION_DEFAULT_LABEL);
  name.querySelector('input').maxLength = SESSION_LABEL_MAX;
  body.appendChild(name);

  body.appendChild(h(doc, 'div', 'ins-zone', 'Steps'));
  const nodeOf = (id) => ((template && template.nodes) || []).find((n) => n && n.id === id) || null;
  const modelText = (id) => {
    const cfg = (nodeOf(id) || {}).config || {};
    const m = cfg.model ? models.find((x) => x && x.id === cfg.model) : null;
    const name = cfg.model ? ((m && m.label) || cfg.model) : 'inherit';
    return cfg.effort ? `${name} · ${cfg.effort}` : name;
  };
  const ol = h(doc, 'ol', 'ins-steps');
  spec.members.forEach((id, i) => {
    const li = h(doc, 'li', 'ins-step');
    li.dataset.stepId = id;
    li.append(h(doc, 'span', 'idx', String(i + 1)), h(doc, 'span', 'lbl', labelOf(id)), h(doc, 'span', 'mdl', modelText(id)));
    const x = h(doc, 'button', 'btn btn-quiet btn-sm btn-icon ins-step-leave');
    x.appendChild(icon(doc, 'x', 14));
    x.type = 'button';
    x.dataset.sessLeave = id;
    x.title = 'Leave the session';
    x.setAttribute('aria-label', `${labelOf(id)}: leave the session`);
    li.appendChild(x);
    ol.appendChild(li);
  });
  body.appendChild(ol);
  if (canAdd && template && typeof portsFn === 'function') {
    for (const c of sessionCandidates(template, portsFn, { sid: spec.sid, labelOf }).filter((x) => x.ok)) {
      const add = h(doc, 'button', 'btn btn-quiet btn-sm ins-step-add');
      add.append(icon(doc, 'plus', 14), doc.createTextNode(`Add ${labelOf(c.nodeId)} · ${c.side}`));
      add.type = 'button';
      add.dataset.sessAdd = c.nodeId;
      body.appendChild(add);
    }
  }

  const live = sessionSupport(engine, { verified }).subagents;
  const how = field(doc, 'ins-sess-mode', 'How it runs');
  const seg = h(doc, 'div', 'seg');
  seg.setAttribute('role', 'group');
  seg.setAttribute('aria-label', 'How it runs');
  const segBtn = (mode, label) => {
    const on = (s.mode || 'subagents') === mode;
    const b = h(doc, 'button', on ? 'on' : '', label);
    b.type = 'button';
    b.dataset.sessMode = mode;
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    return b;
  };
  const why = canAdd ? 'sub-agents not available yet' : 'off in Settings › Labs';
  if (live) seg.appendChild(segBtn('subagents', 'Sub-agents'));
  else if (s.mode === 'shared') {
    const back = segBtn('subagents', 'Separate sessions');
    back.title = why;
    seg.appendChild(back);
  } else how.appendChild(h(doc, 'span', 'ins-resolved', `Separate sessions (${why})`));
  const shared = segBtn('shared', 'One conversation');
  shared.dataset.minLevel = 'expert';
  if (!SESSION_SHARED_SELECTABLE) { shared.disabled = true; shared.title = 'Not available yet'; }
  seg.appendChild(shared);
  how.appendChild(seg);
  body.appendChild(how);
  const hint = s.mode === 'shared' ? (canAdd ? MODE_HINT.shared : MODE_HINT.separate) : live ? MODE_HINT.live : MODE_HINT.separate;
  body.appendChild(h(doc, 'small', 'ins-hint', hint));

  const offered = models.filter((m) => m && (!m.hidden || m.id === s.hostModel));
  const modelItems = modelGroups(offered).map((g) => ({ group: g.label, items: g.models.map((m) => ({ value: m.id, text: (m.label || m.id) + modelSourceSuffix(m) })) }));
  body.appendChild(lv(select(doc, 'ins-sess-host-model', 'hostModel', 'Main agent model', [{ value: '', text: 'inherit' }, ...modelItems], s.hostModel || ''), 'advanced', Boolean(s.hostModel)));
  const hm = s.hostModel ? models.find((m) => m && m.id === s.hostModel) : null;
  const hostEfforts = hm && Array.isArray(hm.efforts) && hm.efforts.length ? hm.efforts : efforts;
  const effList = s.hostEffort && !hostEfforts.includes(s.hostEffort) ? [...hostEfforts, s.hostEffort] : hostEfforts;
  body.appendChild(lv(select(doc, 'ins-sess-host-effort', 'hostEffort', 'Main agent effort',
    [{ value: '', text: 'default' }, ...effList.map((e) => ({ value: e, text: e }))], s.hostEffort || ''), 'advanced', Boolean(s.hostEffort)));
  if (live && s.mode !== 'shared') body.appendChild(lv(h(doc, 'small', 'ins-hint', 'A small model is enough: the main agent only hands work to its sub-agents.'), 'advanced'));

  const harness = field(doc, 'ins-sess-harness', 'Harness');
  harness.appendChild(h(doc, 'div', 'ins-resolved', "the run's engine, chosen at Start run"));
  const yes = Object.keys(ENGINES).filter((e) => sessionSupport(e, { verified }).subagents);
  harness.appendChild(h(doc, 'small', 'ins-hint', s.mode === 'shared' && canAdd ? 'Every engine runs these steps as one conversation.' : yes.length
    ? `Sub-agents on ${yes.map(engineLabel).join(', ')}; every other engine runs these steps as separate sessions.`
    : 'Every engine runs these steps as separate sessions.'));
  body.appendChild(harness);

  const notes = sessionNotes(spec, { engine, verified, members, labelOf }).filter((n) => canAdd || !['gate-off', 'shared-not-independent', 'asks'].includes(n.code));
  if (!canAdd) notes.unshift({ level: 'info', code: 'flag-off', text: 'One session is off in Settings › Labs: these steps run as separate sessions.' });
  if (notes.length) {
    const ul = h(doc, 'ul', 'ins-notes');
    for (const n of notes) { const li = h(doc, 'li', `ins-note is-${n.level}`, n.text); li.dataset.code = n.code; ul.appendChild(li); }
    body.appendChild(ul);
  }
  body.appendChild(h(doc, 'p', 'ins-blurb', s.mode === 'shared' && canAdd ? 'worca still decides what runs next, so files and loop limits work as they do today.'
    : 'worca still decides what runs next, so files, loop limits and reviews work as they do today.'));
  const acts = h(doc, 'div', 'ins-sess-acts');
  if (split) { const b = h(doc, 'button', 'btn btn-sm', 'Split'); b.type = 'button'; b.dataset.sessAct = 'split'; acts.appendChild(b); }
  const ug = h(doc, 'button', 'btn btn-sm', 'Ungroup');
  ug.type = 'button';
  ug.dataset.sessAct = 'ungroup';
  acts.appendChild(ug);
  body.appendChild(acts);
  root.appendChild(body);
  return root;
}

export function renderEmptyInspector({ doc = globalThis.document } = {}) {
  const root = h(doc, 'div', 'ins-panel ins-empty');
  root.appendChild(h(doc, 'p', 'ins-blurb', 'Select a node or a wire to configure it.'));
  return root;
}

export function stripLevels(root) {
  if (!root || !root.querySelectorAll) return root;
  for (const n of [...root.querySelectorAll('[data-max-level]')]) n.remove();
  for (const n of root.querySelectorAll('[data-min-level]')) { n.removeAttribute('data-min-level'); n.removeAttribute('data-level-keep'); }
  return root;
}
