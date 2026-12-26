import { button, svg } from '../dom.mjs';
import { jsonResult } from '../http.mjs';
import { manifestAgents, manifestPortsFn, manifestTemplate } from '../graph/run-decor.mjs';
import { nodeLabel } from '../run-glance.mjs';
import { fmtUsd, dueTime } from '../../../src/shared/format.mjs';
import { stopAfter } from '../../../src/shared/text.mjs';
import { execEnvTitle } from '../exec-envs.mjs';
import { guardModal } from '../modal-guard.mjs';
import { createGraphView } from '../graph/view.mjs';
import { FLOW_SCALE } from '../graph/model.mjs';
import { proposalBands, renderAutoProposal } from '../auto-proposal.mjs';
import { tagLevel } from '../ui-level.mjs';
import { askKindOf, askRendererFor, registerAskRenderer } from '../ask/registry.mjs';
import { AGREEMENT_CHIP, AGREEMENT_TITLE, renderAgreementAsk } from '../requirements-attach/agreement-card.mjs';
import { gateTitle, renderGateCard } from '../ask/gate-card.mjs';
import { recoveryTitle, renderRecoveryCard } from '../ask/recovery-card.mjs';
import { errLine, notSentText } from '../ask/card-chrome.mjs';
import { forgetAnswer, noteAnswer } from '../ask/answer-receipt.mjs';
import { renderAskForm } from '../ask/form-renderer.mjs';
import { visibleFields as visibleAnswerFields } from '../../../src/shared/forms/layout.mjs';
import { openQuestion } from '../../../src/shared/run-status.mjs';
import { option } from '../page-util.mjs';
import { gateWireCopy, isTerminalStatus } from './step-model.mjs';

function questionIcon() {
  return svg(document, 'svg', { width: 17, height: 17, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2 },
    svg(document, 'path', { d: 'M5 4.5h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-6.5L8 21v-3.5H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z', 'stroke-linejoin': 'round', 'stroke-width': '1.8' }),
    svg(document, 'path', { d: 'M9.9 9.1a2.2 2.2 0 1 1 3.2 2c-.7.4-1.1.9-1.1 1.6', 'stroke-linecap': 'round' }),
    svg(document, 'circle', { cx: 12, cy: '14.9', r: '.5', fill: 'currentColor', 'stroke-width': '1.4' }));
}

function playIcon() {
  return svg(document, 'svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'currentColor' }, svg(document, 'path', { d: 'M6 4l14 8-14 8V4Z' }));
}

function realOptions(q) {
  const opts = Array.isArray(q && q.options) ? q.options : [];
  return opts.filter((o) => typeof o === 'string' && o.trim() !== '');
}

function askFileUrl(r, pq, index) {
  if (!r || !pq || !pq.askId) return null;
  return `/api/runs/${encodeURIComponent(r.runId)}/ask-files/${encodeURIComponent(pq.askId)}/${encodeURIComponent(index)}`;
}

export function disposeQpanel(panel) {
  if (panel && typeof panel.__dispose === 'function') { try { panel.__dispose(); } catch {} }
  if (panel) panel.__dispose = null;
}
export function disposeQpanelsIn(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  for (const p of root.querySelectorAll('.qpanel')) disposeQpanel(p);
}

function realQuestions(pq) {
  return (Array.isArray(pq && pq.questions) ? pq.questions : []).filter(
    (q) => q && typeof q.question === 'string' && q.question.trim() !== ''
  );
}

const stopBubble = (fn) => (e) => { e.stopPropagation(); fn(e); };

function openWorkflowPopup(w, wf, handle, opener) {
  const m = w.manifest || { graph: { nodes: [], wires: [] } };
  const bands = proposalBands(w, wf.nodes);
  const ov = document.createElement('div');
  ov.className = 'viewer-modal wf-pop'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', 'Workflow');
  const card = document.createElement('div'); card.className = 'card wf-pop-card';
  const head = document.createElement('div'); head.className = 'wf-pop-head';
  const title = document.createElement('h2'); title.textContent = `Workflow: ${handle.getName() || 'untitled'}`;
  const close = document.createElement('button'); close.type = 'button'; close.className = 'btn btn-sm'; close.textContent = 'Close';
  head.append(title, close);
  const canvas = document.createElement('div'); canvas.className = 'wf-pop-canvas gv-host';
  const foot = document.createElement('div'); foot.className = 'wf-pop-hint'; foot.textContent = 'drag to pan \u00b7 \u2318/ctrl+scroll to zoom';
  card.append(head, canvas, foot); ov.appendChild(card);
  document.body.appendChild(ov);

  const view = createGraphView(canvas, {
    doc: document, mode: 'monitor', portsFn: manifestPortsFn(m), agents: manifestAgents(m), zoomMin: 0.3, zoomMax: 2.5,
    scale: FLOW_SCALE, layout: 'flow', band: (n) => bands[n.id] || null, order: Array.isArray(w.order) && w.order.length ? [...w.order] : null,
  });
  view.render(manifestTemplate(m), {});
  const nav = document.createElement('div'); nav.className = 'gv-nav';
  const btn = (label, glyph, onClick) => nav.append(button(document, glyph, { cls: 'btn btn-icon gv-nav-btn', title: label, label, onClick }));
  const zoom = (mult) => view.zoomAbout(view.getTransform().z * mult, canvas.clientWidth / 2, canvas.clientHeight / 2);
  const fit = () => {
    const r = { width: canvas.clientWidth, height: canvas.clientHeight };
    if (!(r.width > 0 && r.height > 0)) return;
    const lay = view.relayout(r.width / 1.4);
    if (!lay) return;
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
    for (const p of Object.values(lay.pos)) {
      x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x + lay.cardW); y1 = Math.max(y1, p.y + p.h + lay.bottomBand);
    }
    if (!(x1 > x0)) return;
    const pad = 32; const bw = x1 - x0 + 2 * pad; const bh = y1 - y0 + 2 * pad;
    const z = Math.max(0.3, Math.min(r.width / bw, r.height / bh, 2.5));
    view.setTransform({ x: (r.width - (x1 - x0) * z) / 2 - x0 * z, y: (r.height - (y1 - y0) * z) / 2 - y0 * z, z });
  };
  btn('Zoom in', '+', () => zoom(1.2)); btn('Zoom out', '\u2212', () => zoom(1 / 1.2)); btn('Fit workflow to view', '\u25a1', fit);
  canvas.appendChild(nav);
  const pan = view.createNav({});
  fit();

  function shut() {
    pan.destroy(); view.destroy(); ov.remove();
    if (opener && opener.isConnected) opener.focus();
  }
  close.addEventListener('click', shut);
  guardModal(ov, { kind: 'viewer', close: shut }).opened();
  close.focus();
}

function buildTunablesTable(w, wf, handle) {
  const models = Array.isArray(w.models) ? w.models : [];
  const table = document.createElement('table');
  table.className = 'qtune';
  table.innerHTML = '<colgroup><col><col style="width:160px"><col style="width:160px"><col style="width:90px"><col style="width:100px"></colgroup>'
    + '<thead><tr><th>Agent</th><th>Model</th><th>Effort</th><th>Fan-out</th><th>Questions</th></tr></thead>';
  const tb = document.createElement('tbody');
  const cur = (id) => ({ ...(w.nodes[id] || {}), ...(wf.nodes[id] || {}) });
  const set = (id, patch) => { wf.nodes[id] = { ...(wf.nodes[id] || {}), ...patch }; handle.setNodeTunables(id, patch); };
  const sel = (label, opts, value) => {
    const wrap = document.createElement('span'); wrap.className = 'select-wrap';
    const s = document.createElement('select'); s.setAttribute('aria-label', label);
    for (const [v, t] of opts) s.appendChild(option(v, t));
    s.value = value; wrap.appendChild(s); return { wrap, s };
  };
  const sw = (label, on, locked, onChange) => {
    const l = document.createElement('label'); l.className = 'qtune-sw';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.className = 'sw-input'; cb.checked = !!on; cb.setAttribute('aria-label', label);
    if (locked) { cb.disabled = true; cb.dataset.locked = '1'; }
    cb.addEventListener('change', () => onChange(cb.checked));
    const knob = document.createElement('span'); knob.className = 'switch';
    const t = document.createElement('span'); t.className = 'qtune-sw-t'; t.textContent = label.replace(/ for .*$/, '');
    l.append(cb, knob, t); return l;
  };
  const lockEffort = (s, locked) => { s.disabled = locked; if (locked) s.dataset.locked = '1'; else delete s.dataset.locked; };
  const effortsOf = (mid) => models.find((m) => m.id === mid)?.efforts || [];
  const fillEffort = (s, mid, value) => {
    const list = effortsOf(mid);
    const kids = mid ? list.map((e) => option(e, e)) : [option('', 'default')];
    const picked = mid && list.includes(value) ? value : '';
    // Why: The server drops an empty effort when a model is set, so a choosable "default" would do nothing.
    if (mid && !picked) { const ph = option('', 'default'); ph.disabled = true; kids.unshift(ph); }
    s.replaceChildren(...kids); s.value = picked;
    lockEffort(s, !mid);
  };
  for (const id of Array.isArray(w.order) ? w.order : Object.keys(w.nodes || {})) {
    const n = w.nodes[id]; if (!n) continue;
    const tr = document.createElement('tr'); tr.dataset.nodeId = id;
    const name = document.createElement('td'); name.textContent = n.label || n.key || id; name.title = name.textContent; tr.appendChild(name);
    const tdModel = document.createElement('td'); const tdEffort = document.createElement('td');
    const model = sel(`Model for ${name.textContent}`, [['', 'default'], ...models.map((m) => [m.id, m.label || m.id])], n.model || '');
    const effort = sel(`Effort for ${name.textContent}`, [], '');
    fillEffort(effort.s, n.model || '', n.effort || '');
    model.s.addEventListener('change', () => {
      const mid = model.s.value;
      const list = effortsOf(mid);
      const keep = list.includes(cur(id).effort) ? cur(id).effort : (list[1] || list[0] || '');
      fillEffort(effort.s, mid, keep);
      set(id, { model: mid, effort: mid ? keep : '' });
    });
    effort.s.addEventListener('change', () => set(id, { effort: effort.s.value }));
    tdModel.dataset.label = 'Model'; tdEffort.dataset.label = 'Effort';
    tdModel.appendChild(model.wrap); tdEffort.appendChild(effort.wrap); tr.append(tdModel, tdEffort);
    const tdFan = document.createElement('td'); tdFan.className = 'qtune-sw-cell';
    const fan = sw(`Fan-out for ${name.textContent}`, n.fanOut, !n.canFanOut, (on) => set(id, { fanOut: on }));
    if (n.fanOutLocked) fan.title = 'Runs per project on a workspace';
    tdFan.appendChild(fan); tr.appendChild(tdFan);
    const tdQ = document.createElement('td'); tdQ.className = 'qtune-sw-cell';
    if (n.asksQuestions) tdQ.appendChild(sw(`Questions for ${name.textContent}`, n.askQuestions, n.questionsLocked, (on) => set(id, { askQuestions: on })));
    else tdQ.textContent = '\u2014';
    tr.appendChild(tdQ);
    tb.appendChild(tr);
  }
  table.appendChild(tb);
  return table;
}

async function askLoadText(r, ask, index) {
  const url = askFileUrl(r, ask, index);
  if (!url) throw new Error(`ask file ${index}: no snapshot`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`ask file ${index}: ${res.status}`);
  return res.text();
}

function askFormFieldCount(pq) {
  const layout = Array.isArray(pq && pq.layout) ? pq.layout : [];
  const seeded = {};
  const props = ((pq && pq.answerSchema) || {}).properties || {};
  for (const [k, s] of Object.entries(props)) if (s && s.default !== undefined) seeded[k] = s.default;
  return visibleAnswerFields(layout, seeded).length;
}
function stepDeps(ctx, pq) {
  return { doc: ctx.doc || document, who: pq.nodeId ? nodeLabel(ctx.run.stepper, pq.nodeId) : '' };
}

export function createQuestionPanel({ deps }) {
  const { hdMarkdown, alertRun, confirmModal, bindMarkdownReady, pageMarkdown, activeNodes, onLog } = deps;

  function onQuestion(r, msg) {
    // Why: After a resume an old id can return: its old receipt would name a decision nobody took this time.
    if (msg && msg.id && (!r.pendingQuestion || r.pendingQuestion.id !== msg.id)) forgetAnswer(r.runId, msg.id);
    r.pendingQuestion = msg;
    r._decorSeq = (r._decorSeq || 0) + 1;
    // Why: An answer whose end never reached this tab would leave the new question locked: the run waits on.
    r._answering = false;
    if (openQuestion(r)) deps.alerts.onQuestion(alertRun(r), msg);
  }

  function renderQpanel(r, root) {
    if (!root) return;
    const panel = root.querySelector('.qpanel');
    if (!panel) return;
    disposeQpanel(panel);
    const pq = openQuestion(r);
    panel.innerHTML = '';
    panel.classList.toggle('qpanel-workflow', !!(pq && pq.kind === 'workflow'));
    if (!pq) {
      panel.classList.add('hidden');
      return;
    }

    const kind = askKindOf(pq);
    const renderer = askRendererFor(kind) || askRendererFor('clarify');
    if (!renderer) { panel.classList.add('hidden'); return; }
    panel.dataset.kind = kind;
    const ctx = askCtxFor(r, panel);

    const head = document.createElement('div');
    head.className = 'qpanel-head';
    head.appendChild(questionIcon());
    const title = document.createElement('b');
    title.textContent = renderer.title(pq, ctx);
    head.appendChild(title);
    const countText = renderer.count(pq, ctx);
    if (countText != null) {
      const count = document.createElement('span');
      count.className = 'qcount';
      count.textContent = countText;
      head.appendChild(count);
    }
    panel.appendChild(head);

    if (kind === 'workflow') panel.classList.remove('hidden');
    renderer.render(panel, pq, ctx);

    panel.classList.remove('hidden');
    paintQpanelDeadline(r, root);
  }

  function paintQpanelDeadline(r, root) {
    const panel = root && root.querySelector('.qpanel');
    if (!panel) return;
    let line = panel.querySelector('.qpanel-deadline');
    const at = r.pendingQuestion && r.execEnv && r.execEnv !== 'local' && r.execEnvWaitUntil ? new Date(r.execEnvWaitUntil) : null;
    if (!at || Number.isNaN(at.getTime())) { if (line) line.remove(); return; }
    if (!line) {
      line = document.createElement('p');
      line.className = 'qpanel-deadline';
      const head = panel.querySelector('.qpanel-head');
      if (head) head.after(line); else panel.prepend(line);
    }
    const due = dueTime(at);
    line.textContent = `Answer by ${due}${stopAfter(due)} After that worca releases the ${execEnvTitle(r.execEnv)} sandbox and pauses the run; Resume continues in a fresh sandbox.`;
  }

  function askCtxFor(r, panel) {
    return {
      doc: document,
      run: r,
      mode: panel.closest && panel.closest('.run-card') ? 'card' : 'detail',
      fileUrl: (index) => askFileUrl(r, r.pendingQuestion, index),
      submit: (payload) => postAnswer(r, payload),
    };
  }

  function renderClarifyBody(r, panel, pq) {
    const questions = realQuestions(pq);

    r._answers = [];
    // Why: More than one panel can be open: r._answers alone could send the answers picked in another one.
    panel.__answers = r._answers;
    lastClarifyRun = r;

    const answered = document.createElement('span');
    answered.className = 'qanswered';
    const recount = () => {
      const slots = panel.__answers || [];
      const done = slots.filter((s) => typeof s.choice === 'string' && s.choice.trim() !== '').length;
      answered.textContent = `${done} of ${slots.length} answered`;
    };

    if (questions.length === 0) {
      const note = document.createElement('div');
      note.className = 'gate-intro';
      note.textContent =
        'No specific questions. You can submit an empty answer to let the pipeline proceed.';
      panel.appendChild(note);
    }

    questions.forEach((q, i) => {
      const block = document.createElement('div');
      block.className = 'qblock';

      const text = document.createElement('div');
      text.className = 'qtext';
      const qn = document.createElement('span');
      qn.className = 'qn';
      qn.textContent = String(i + 1);
      text.appendChild(qn);
      text.appendChild(document.createTextNode(q.question));
      block.appendChild(text);

      const opts = realOptions(q);
      const slot = { id: q.id, question: q.question, choice: '' };
      r._answers.push(slot);

      const showFree = q.allowFreeText !== false;

      const optsWrap = document.createElement('div');
      optsWrap.className = 'qopts';

      let free = null;
      if (showFree) {
        free = document.createElement('input');
        free.className = 'qfree';
        free.type = 'text';
        free.placeholder = 'Or type your own answer…';
      }

      const conf = Array.isArray(q.confidence) && q.confidence.length === opts.length ? q.confidence : null;
      const rec = conf && typeof q.recommended === 'string' && opts.includes(q.recommended) ? q.recommended : null;
      const select = (btn, optText) => {
        optsWrap.querySelectorAll('.qopt').forEach((b) => {
          const on = b === btn;
          b.classList.toggle('sel', on);
          b.setAttribute('aria-pressed', String(on));
          delete b.dataset.preset;
        });
        if (free) {
          free.value = '';
          free.classList.remove('has');
        }
        slot.choice = optText;
        recount();
      };
      opts.forEach((optText, optIdx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'qopt';
        btn.setAttribute('aria-pressed', 'false');
        btn.dataset.key = String.fromCharCode(65 + optIdx);
        const label = document.createElement('span');
        label.className = 'qopt-txt';
        label.textContent = optText;
        btn.appendChild(label);
        if (optText === rec) {
          const badge = document.createElement('span');
          badge.className = 'qrec';
          badge.textContent = 'Recommended';
          btn.appendChild(badge);
        }
        if (conf) {
          const pct = document.createElement('span');
          pct.className = 'qconf';
          pct.textContent = `${conf[optIdx]}%`;
          pct.title = `${conf[optIdx]}% confidence`;
          pct.setAttribute('aria-label', `${conf[optIdx]}% confidence`);
          btn.appendChild(pct);
        }
        btn.addEventListener('click', () => select(btn, optText));
        optsWrap.appendChild(btn);
        if (optText === rec) { select(btn, optText); btn.dataset.preset = '1'; }
      });
      if (opts.length) block.appendChild(optsWrap);

      if (free) {
        free.addEventListener('input', () => {
          const v = free.value;
          free.classList.toggle('has', v.trim() !== '');
          if (v.trim() !== '') {
            optsWrap.querySelectorAll('.qopt').forEach((b) => {
              b.classList.remove('sel');
              b.setAttribute('aria-pressed', 'false');
            });
          }
          slot.choice = v;
          recount();
        });
        block.appendChild(free);
      }

      panel.appendChild(block);
    });

    const foot = document.createElement('div');
    foot.className = 'qpanel-foot';
    foot.appendChild(answered);
    recount();
    const submit = document.createElement('button');
    submit.type = 'button';
    submit.className = 'btn btn-primary';
    submit.dataset.qpanelSubmit = '';
    submit.appendChild(playIcon());
    submit.appendChild(document.createTextNode('Submit'));
    foot.appendChild(submit);
    panel.appendChild(foot);
  }

  function renderWorkflowBody(r, panel, pq) {
    const w = pq.workflow || {};
    const base = w.nodes || {};
    const wf = { name: w.name || '', nodes: {}, handle: null };
    panel.__wf = wf;
    const classifyRows = (r.subAgents || []).filter((s) => s && s.subagentType === 'auto-classify');
    const costUsd = Math.max(classifyRows.reduce((sum, s) => sum + (Number(s.costUsd) || 0), 0), Number(w.costUsd) || 0);
    const body = document.createElement('div');
    body.className = 'qbody';
    const handle = renderAutoProposal(w, { doc: document, order: ['name', 'warnings'], costUsd, rounds: w.round, onName: (v) => { wf.name = v; } });
    wf.handle = handle;
    panel.__dispose = () => { handle.destroy(); wf.handle = null; };
    body.appendChild(handle.el);
    if (r._autoRevise && (w.round || 1) > 1) {
      const note = document.createElement('div'); note.className = 'qnote';
      const b = document.createElement('b'); b.textContent = `Round ${w.round - 1} revised: `;
      note.append(b, document.createTextNode(`\u201c${r._autoRevise}\u201d`));
      handle.el.insertBefore(note, handle.parts.name);
    }
    const nameRowEl = handle.parts.name.querySelector('.ask-wfcard-namerow');
    if (nameRowEl) { const lab = document.createElement('span'); lab.className = 'wf-namelabel'; lab.textContent = 'Workflow:'; nameRowEl.prepend(lab); }

    const agentCount = Object.keys(base).length;
    const preview = document.createElement('button');
    preview.type = 'button'; preview.className = 'wf-preview';
    preview.setAttribute('aria-label', 'Open the workflow in a larger view');
    preview.appendChild(handle.parts.graph);
    const hint = document.createElement('span'); hint.className = 'wf-preview-hint'; hint.textContent = 'Enlarge';
    preview.appendChild(hint);
    preview.addEventListener('click', stopBubble((ev) => openWorkflowPopup(w, wf, handle, ev.currentTarget)));
    handle.el.insertBefore(preview, handle.parts.warnings || null);

    const disclose = (title, nodes, { open = false } = {}) => {
      const els = nodes.filter(Boolean); if (!els.length) return null;
      const d = document.createElement('details'); d.className = 'wf-disc'; d.open = open;
      const sm = document.createElement('summary'); sm.textContent = title; d.appendChild(sm);
      const inner = document.createElement('div'); inner.className = 'wf-disc-body'; inner.append(...els); d.appendChild(inner);
      return d;
    };
    const facts = document.createElement('dl'); facts.className = 'wf-facts';
    const fact = (k, ...v) => { const dt = document.createElement('dt'); dt.textContent = k; const dd = document.createElement('dd'); dd.append(...v); facts.append(dt, dd); };
    const looks = [w.taskKind, w.size, ...(w.signals || []).filter((x) => !/^fingerprint:/i.test(x) && !/cards? read$/i.test(x))].filter(Boolean);
    if (looks.length) fact('Classified as', looks.join(' \u00b7 '));
    fact('Saved as', handle.parts.match);
    fact('Classifier cost', `\u2248 ${fmtUsd(costUsd, { empty: '$0.00', round: 'fixed' })}${w.round > 1 ? ` \u00b7 ${w.round} rounds` : ''}`);
    const table = buildTunablesTable(w, wf, handle);
    const discs = [
      tagLevel(disclose('Customize agents', [table], { open: agentCount > 1 }), 'expert'),
      disclose('Why this?', [facts]),
    ].filter(Boolean);
    const discBox = document.createElement('div'); discBox.className = 'wf-discs'; discBox.append(...discs);
    handle.el.appendChild(discBox);

    const ta = document.createElement('textarea');
    ta.className = 'qfree qfree-area'; ta.rows = 3; ta.hidden = true;
    ta.placeholder = 'What should change? e.g. "drop the manual web check, add a plan review"';
    ta.setAttribute('aria-label', 'Revision request');
    body.appendChild(ta);
    const foot = document.createElement('div'); foot.className = 'qpanel-foot';
    const mk = (cls, text) => button(document, text, { cls });
    const cancel = mk('btn btn-danger wf-cancel', 'Cancel run');
    const revise = tagLevel(mk('btn wf-revise', 'Revise'), 'advanced');
    const send = mk('btn wf-send', 'Send'); send.hidden = true;
    const accept = mk('btn btn-primary wf-accept', 'Accept & run');
    accept.dataset.qpanelSubmit = '';
    accept.dataset.busyLabel = 'Starting…';
    accept.prepend(playIcon());
    const stop = (fn) => (e) => { e.stopPropagation(); fn(); };
    cancel.addEventListener('click', stop(async () => {
      const ok = await confirmModal({ title: 'Cancel this run?', message: 'The run stops now. Nothing is saved: no workflow row is written.', confirmLabel: 'Cancel run', cancelLabel: 'Keep', danger: true });
      if (ok) postAnswer(r, { decision: 'cancel' });
    }));
    revise.addEventListener('click', stop(() => { ta.hidden = !ta.hidden; send.hidden = ta.hidden; if (!ta.hidden) ta.focus(); }));
    send.addEventListener('click', stop(async () => {
      const text = ta.value.trim().slice(0, 4096);
      if (!text) { ta.classList.add('qfree-err'); ta.focus(); return; }
      if (await postAnswer(r, { decision: 'revise', text })) r._autoRevise = text;
    }));
    ta.addEventListener('input', () => ta.classList.remove('qfree-err'));
    accept.addEventListener('click', stop(() => {
      const nodes = {};
      for (const [id, sel] of Object.entries(wf.nodes)) {
        const diff = {};
        for (const k of ['model', 'effort', 'fanOut', 'askQuestions']) if (sel[k] !== undefined && sel[k] !== (base[id] || {})[k]) diff[k] = sel[k];
        if (diff.model !== undefined && sel.effort !== undefined) diff.effort = sel.effort;
        if (Object.keys(diff).length) nodes[id] = diff;
      }
      postAnswer(r, { decision: 'accept', name: handle.getName(), nodes });
    }));
    foot.append(cancel, revise, send, accept);
    body.appendChild(foot);
    panel.appendChild(body);
    handle.relayout();
  }

  function askFormHost(r, panel, ask) {
    const body = document.createElement('div');
    body.className = 'qbody';
    const answered = document.createElement('span');
    answered.className = 'qanswered';
    const paintProgress = (p) => {
      answered.textContent = p.total ? `${p.done} of ${p.total} answered` : '';
      answered.hidden = !p.total;
    };
    const handle = renderAskForm(ask, {
      doc: document,
      fileUrl: (index) => askFileUrl(r, ask, index),
      loadText: (index) => askLoadText(r, ask, index),
      markdown: pageMarkdown,
      highlight: (el) => hdMarkdown.highlight(el),
      onChange: () => paintProgress(handle.progress()),
    });
    panel.__askForm = handle;
    panel.__dispose = () => { handle.dispose(); panel.__askForm = null; };
    body.appendChild(handle.el);
    paintProgress(handle.progress());

    const foot = document.createElement('div');
    foot.className = 'qpanel-foot';
    foot.appendChild(answered);
    const submit = document.createElement('button');
    submit.type = 'button';
    submit.className = 'btn btn-primary';
    submit.dataset.qpanelSubmit = '';
    submit.appendChild(playIcon());
    submit.appendChild(document.createTextNode('Submit'));
    foot.appendChild(submit);
    body.appendChild(foot);
    panel.appendChild(body);
    bindMarkdownReady().then((ok) => { if (ok) handle.paintMarkdown(); });
    return handle;
  }

  let lastClarifyRun = null;
  function askFallbackAnswers() { return lastClarifyRun ? lastClarifyRun._answers : null; }

  function stepPost(r, payload, opts = {}) {
    let why = '';
    return postAnswer(r, payload, { ...opts, onFail: (m, { lost = false } = {}) => { why = lost ? { lost: m } : m; } }).then((ok) => (ok ? true : (why || false)));
  }

  function submitAnswer(r, panel = null) {
    const renderer = askRendererFor(askKindOf(r && r.pendingQuestion)) || askRendererFor('clarify');
    if (!renderer) return;
    const payload = renderer.collect(panel);
    if (payload == null) return;
    postAnswer(r, payload);
  }

  async function postAnswer(r, payload, { plan = false, onFail = null } = {}) {
    if (!openQuestion(r)) { if (onFail) onFail('this run is not waiting for an answer'); return false; }
    if (r._answering) return false;
    if (r._finished || isTerminalStatus(r.status)) { if (onFail) onFail('this run is over'); return false; }
    const id = r.pendingQuestion.id;
    const runId = r.runId;
    noteAnswer(runId, r.pendingQuestion, payload);

    setPanelBusy(r, true);
    showAnswerNotTaken(r, '');
    r._answering = true;

    const { ok, status, data } = plan
      ? await jsonResult('POST', `/api/runs/${encodeURIComponent(runId)}/answer`, { id, ...payload })
      : await jsonResult('POST', '/api/answer', { runId, id, payload });
    if (ok) return true;
    forgetAnswer(runId, id);
    r._answering = false;
    setPanelBusy(r, false);
    if (status === 422) {
      const errors = Array.isArray(data.errors) ? data.errors : [];
      const renderer = askRendererFor(askKindOf(r.pendingQuestion));
      if (renderer) for (const panel of qpanelsFor(r)) renderer.setErrors(panel, errors);
      onLog(r, { source: 'ui', level: 'error',
        text: `answer rejected: ${errors.length} field${errors.length === 1 ? '' : 's'} to fix`, ts: Date.now() });
      return false;
    }
    const reason = status ? data.error || `the server answered ${status}` : 'the server could not be reached';
    onLog(r, { source: 'ui', level: 'error', text: status ? `answer failed: ${data.error || status}` : `answer error: ${reason}`, ts: Date.now() });
    if (onFail) onFail(reason, { lost: !status }); else showAnswerNotTaken(r, reason, { lost: !status });
    return false;
  }

  const CHAT_QPANELS = new Map();
  function qpanelsFor(r) {
    const out = [];
    const screen = deps.runDetailState.screen;
    if (screen && deps.runDetailState.runId === r.runId) {
      const detail = screen.querySelector('.qpanel');
      if (detail) out.push(detail);
    }
    const chat = CHAT_QPANELS.get(r.runId);
    if (chat) out.push(...chat);
    return out;
  }

  function showAnswerNotTaken(r, reason, { lost = false } = {}) {
    for (const panel of qpanelsFor(r)) {
      panel.querySelectorAll('[data-answer-err]').forEach((el) => el.remove());
      if (!reason) continue;
      const line = errLine(document);
      line.dataset.answerErr = '';
      line.textContent = notSentText(lost ? { lost: reason } : reason);
      line.hidden = false;
      panel.append(line);
    }
  }

  function setPanelBusy(r, busy) {
    for (const panel of qpanelsFor(r)) {
      panel.querySelectorAll('button, input, select, textarea').forEach((node) => { node.disabled = busy || node.dataset.locked === '1'; });
      panel.querySelectorAll('[data-af-drag]').forEach((node) => { node.draggable = !busy; });
      const primary = panel.querySelector('[data-qpanel-submit], .gate-another');
      if (primary && busy && !primary.dataset.label) {
        primary.dataset.label = primary.textContent;
        primary.textContent = primary.dataset.busyLabel || 'Resuming…';
      } else if (primary && !busy && primary.dataset.label) {
        primary.textContent = primary.dataset.label;
        delete primary.dataset.label;
      }
    }
  }

  function clearQpanel(r) {
    for (const panel of qpanelsFor(r)) {
      disposeQpanel(panel);
      panel.classList.remove('qpanel-workflow');
      panel.__wf = null;
      panel.__askForm = null;
      panel.innerHTML = '';
      panel.classList.add('hidden');
      // Why: Else a question asked again under the same id reads as painted, and its panel stays blank.
      delete panel.dataset.qid;
    }
    if (r.el) r.el.classList.remove('attention');
    const screen = deps.runDetailState.screen;
    if (screen && deps.runDetailState.runId === r.runId) {
      const host = screen.querySelector('.rd-questions');
      if (host) host.hidden = true;
    }
  }

  function wire() {
    registerAskRenderer('form', {
      title: (pq, ctx) => (typeof pq.title === 'string' && pq.title.trim() !== ''
        ? pq.title
        : `${(activeNodes(ctx.run)[0] || {}).label || 'Pipeline'} needs your input`),
      count: (pq) => { const n = askFormFieldCount(pq); return `${n} field${n === 1 ? '' : 's'}`; },
      render: (panel, pq, ctx) => { askFormHost(ctx.run, panel, pq); },
      collect: (panel) => {
        const handle = panel && panel.__askForm;
        if (!handle) return null;
        const out = handle.collect();
        handle.setErrors(out.errors);
        if (out.errors.length) return null;
        return { values: out.values };
      },
      setErrors: (panel, errors) => {
        const handle = panel && panel.__askForm;
        if (handle) handle.setErrors(errors);
      },
    });

    registerAskRenderer('clarify', {
      title: (pq, ctx) => (pq.kind === 'questions'
        ? `${pq.agent || 'Agent'} has questions`
        : `${(activeNodes(ctx.run)[0] || {}).label || 'Pipeline'} needs your input`),
      count: (pq) => { const n = realQuestions(pq).length; return `${n} question${n === 1 ? '' : 's'}`; },
      render: (panel, pq, ctx) => { renderClarifyBody(ctx.run, panel, pq); },
      // Why: The fallback holds the panel drawn last, maybe another run's: read the submitted panel first.
      collect: (panel) => ({
        answers: ((panel && panel.__answers) || askFallbackAnswers() || []).map((s) => ({
          id: s.id, question: s.question,
          choice: typeof s.choice === 'string' ? s.choice.trim() : '',
        })),
      }),
    });
    registerAskRenderer('gate', {
      title: () => 'Cycle gate',
      render: (panel, pq, ctx) => { const d = stepDeps(ctx, pq); renderGateCard(panel, pq, { doc: d.doc, title: gateTitle(d.who), chip: 'Gate',
        wireCopy: gateWireCopy(ctx.run, pq.wireId), tagLevel, submit: (p) => stepPost(ctx.run, p) }); },
    });
    registerAskRenderer('recovery', {
      title: (pq) => `${(((pq.recovery || {}).cls) || 'recoverable').replace('_', ' ')} error: action needed`,
      render: (panel, pq, ctx) => { const d = stepDeps(ctx, pq); renderRecoveryCard(panel, pq, { doc: d.doc, title: recoveryTitle(d.who), chip: 'Recovery', submit: (p) => stepPost(ctx.run, p) }); },
    });
    registerAskRenderer('workflow', {
      title: (pq) => `Auto proposes a workflow · round ${(pq.workflow && pq.workflow.round) || 1}`,
      count: () => 'workflow',
      render: (panel, pq, ctx) => renderWorkflowBody(ctx.run, panel, pq),
    });
    registerAskRenderer('plan', {
      title: () => AGREEMENT_TITLE,
      render: (panel, pq, ctx) => (pq.plan && pq.plan.attached
        ? renderAgreementAsk(panel, pq, { doc: ctx.doc || document, title: AGREEMENT_TITLE, chip: AGREEMENT_CHIP,
          submit: (p) => stepPost(ctx.run, p, { plan: true }) })
        : undefined),
      setErrors: (panel, errors) => { if (panel && panel.__plan) panel.__plan.setErrors(errors); },
    });
  }

  return {
    onQuestion, renderQpanel, paintQpanelDeadline, stepPost, submitAnswer, postAnswer, CHAT_QPANELS, setPanelBusy,
    clearQpanel, wire,
  };
}
