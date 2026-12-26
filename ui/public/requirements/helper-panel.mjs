import { icon as sharedIcon } from '../icons.mjs';
import { stepMeta, stepNotices } from '../requirements-model.mjs';
import { api, h, icon, ICONS, isLocked, isWorking, measureText, menuItem, sectionTitle, usd, usdSpan } from './parts.mjs';

export function createHelperPanel({ host, repaint, redraw, seqShown, setFocusNext, errText, notReadyBlock, menu }) {
  const helperOpen = new Map();
  let helperData = null;
  let helperUi = freshHelperUi();
  const helperApplied = new Set();
  const helperNodes = new Map();
  const helperTails = new Map();
  let helperLog = null;
  let helperWaitEl = null;
  let helperNewest = null;
  let helperBusy = false;
  let viewGen = 0;
  let helperGen = 0;
  let helperReloads = 0;
  function freshHelperUi() { return { text: '', focus: null, opener: null, error: null, budget: false }; }

  function reset() {
    helperData = null; helperUi = freshHelperUi(); helperApplied.clear(); helperNodes.clear(); helperTails.clear(); helperLog = null; helperWaitEl = null; helperNewest = null;
    helperBusy = false; helperGen += 1; viewGen += 1;
  }
  const isOpen = (seq) => !!helperOpen.get(seq);
  const keepText = (value) => { helperUi.text = value; };

  const HELP_STARTERS = ['Is anything missing from this spec?', "Which criteria can't be tested?", 'What edge cases am I missing?'];
  const HELP_FAILED = 'Worca could not answer. Try again.';
  const HELP_GONE = new Set(['This message is no longer in the chat.', 'This change is no longer in the chat.']);
  const helpErr = (err) => (err && err.status === 404 && err.data && HELP_GONE.has(err.data.error) ? err.data.error : errText(err));
  const helpLabel = (p) => (p.target === 'criterion' ? 'Acceptance criteria' : p.target === 'assumption' ? 'Assumptions' : sectionTitle(p.target));
  function helpRange(est) {
    if (!est || typeof est.low !== 'number' || typeof est.high !== 'number') return '$0.05';
    return usd(est.low) === usd(est.high) ? usd(est.low) : usdSpan(est.low, est.high);
  }
  const helpChat = (f) => helperData || { messages: [], answering: !!(f.helper && f.helper.answering), estimate: null };
  function takeChat(body) {
    const lastId = (d) => { const rows = (d && d.messages) || []; return rows.length ? rows.at(-1).id : null; };
    if (body && ((body.answering && !(helperData && helperData.answering)) || lastId(body) !== lastId(helperData))) {
      helperUi.budget = false;
      helperUi.error = null;
    }
    helperData = body;
  }
  function helpRefused(err) {
    if (err && err.data && err.data.code === 'BUDGET') helperUi.budget = true;
    else helperUi.error = helpErr(err);
  }
  function setComposer(value) {
    helperUi.text = value;
    const el = host.querySelector('[data-ui="helper-in"]');
    if (el) el.value = value;
  }
  function helpCap(m) {
    const fo = m.focus;
    if (!fo) return null;
    if (fo.questionId) return `Help me answer · question ${fo.n}`;
    if (fo.askAgain) {
      const src = ((helperData && helperData.messages) || []).find((x) => x.id === fo.askAgain.msgId);
      const p = src && (src.proposals || []).find((x) => x.n === fo.askAgain.n);
      return p ? `Ask again · ${helpLabel(p)}` : 'Ask again';
    }
    return null;
  }
  function openHelper(f, opener) {
    helperOpen.set(f.seq, true);
    helperUi.opener = opener;
    helperUi.error = null;
    setFocusNext(f.status === 'archived' ? 'helper-more' : 'helper-in');
    redraw();
    void repaint();
  }
  function closeHelper(f, to = null) {
    helperOpen.set(f.seq, false);
    setFocusNext(to || helperUi.opener || 'helper-toggle');
    helperUi.opener = null;
    redraw();
  }
  function toggleHelper(f) {
    if (helperOpen.get(f.seq)) { closeHelper(f, 'helper-toggle'); return; }
    helperUi.focus = null;
    openHelper(f, 'helper-toggle');
  }
  function helpMeAnswer(f, round, q, i) {
    helperOpen.set(f.seq, true);
    helperUi.focus = { roundTurnId: round.turnId, questionId: q.id, n: i + 1 };
    setComposer(q.question);
    helperUi.opener = `help-${round.turnId}-${i}`;
    helperUi.error = null;
    helperUi.budget = false;
    setFocusNext('helper-in');
    redraw();
    void repaint();
  }
  function applyHelperDrafts(round, d) {
    const msgs = (helperData && helperData.messages) || [];
    const m = [...msgs].reverse().find((x) => x.role === 'worca' && x.roundTurnId === round.turnId && (x.drafts || []).some((y) => !y.dropped));
    if (!m) return;
    for (const dr of m.drafts) {
      const k = `${m.id}:${dr.question}`;
      const q = round.questions.find((x) => x.id === dr.question);
      if (dr.dropped || !q || helperApplied.has(k)) continue;
      helperApplied.add(k);
      if (typeof dr.option === 'string' && q.options.includes(dr.option)) { d.picks[q.id] = dr.option; delete d.texts[q.id]; }
      else if (typeof dr.text === 'string' && dr.text) { d.texts[q.id] = dr.text; delete d.picks[q.id]; }
      else continue;
      d.drafted[q.id] = m.id;
    }
  }
  const draftWhy = (msgId, qid) => {
    const m = ((helperData && helperData.messages) || []).find((x) => x.id === msgId);
    const dr = m && (m.drafts || []).find((x) => x.question === qid);
    return dr && dr.why ? dr.why : '';
  };

  const proposalSuffix = (p) => (p.target === 'criterion' ? (p.change === 'add' ? ' · add' : p.change === 'remove' ? ` · remove ${p.id}` : ` · ${p.id}`)
    : p.target === 'assumption' ? ` · ${p.change} ${p.id}` : '');
  function proposalRows(p) {
    const row = (k, value, old = false) => [h('span', { class: 'req-help-k', text: k }), h('span', { class: old ? 'req-help-old' : null }, ...[].concat(value))];
    if (p.target === 'goal') {
      const b = p.before || { text: '', measure: '' };
      const a = p.value || { text: '', measure: '' };
      const measures = b.measure !== a.measure;
      const show = (g) => (measures && g.measure ? [g.text, ' ', h('span', { class: 'hint req-help-measure', text: measureText(g.measure) })] : g.text);
      return [...(b.text ? row('Before', show(b), true) : []), ...row('After', show(a))];
    }
    if (Array.isArray(p.added) || Array.isArray(p.removed)) {
      return [...(p.removed || []).flatMap((x) => row('Before', x, true)), ...(p.added || []).flatMap((x) => row('After', x))];
    }
    if (p.target === 'criterion') {
      if (p.change === 'add') return row('New', p.appliedId ? [h('code', { class: 'req-help-id', text: p.appliedId }), ' ', p.value] : p.value);
      if (p.change === 'reword') return [...row('Before', p.before, true), ...row('After', p.value)];
      return row('Remove', p.before, true);
    }
    const t = (p.before && p.before.text) || p.id;
    return p.change === 'confirm' ? row('Confirm', t) : row('Reject', t, true);
  }
  function proposalOff(p, ctx) {
    if (p.state !== 'proposed') return null;
    if (p.stale) return p.askedAgain ? null : { reject: ctx.archived, other: ctx.answering || ctx.working || ctx.archived };
    return { reject: ctx.archived, other: ctx.answering || ctx.locked };
  }
  function patchProposalButtons(el, m, ctx) {
    for (const p of m.proposals || []) {
      const off = proposalOff(p, ctx);
      if (!off) continue;
      for (const [what, v] of [['reject', off.reject], ['accept', off.other], ['ask-again', off.other]]) {
        const b = el.querySelector(`[data-ui="prop-${what}-${m.id}-${p.n}"]`);
        if (b) b.disabled = !!v;
      }
    }
  }
  function proposalCard(f, m, p, ctx) {
    const label = helpLabel(p);
    const decided = p.state === 'accepted' || p.state === 'rejected';
    const stale = p.state === 'proposed' && !!p.stale;
    const id = `${m.id}-${p.n}`;
    const off = proposalOff(p, ctx);
    const act = (what, words, primary, disabled) => h('button', { type: 'button', class: `btn btn-sm${primary ? ' btn-primary' : ''}`, 'data-ui': `prop-${what}-${id}`, disabled,
      onclick: () => helperPost(f, 'POST', `/messages/${m.id}/proposals/${p.n}/${what}`, what === 'ask-again' ? 'helper-in' : `prop-state-${id}`, null) }, words);
    const btns = (other) => h('div', { class: 'req-help-btns' }, act('reject', 'Reject', false, off.reject), other);
    const stateLine = (cls, ...kids) => h('p', { class: cls, role: 'status', tabindex: '-1', 'data-ui': `prop-state-${id}` }, ...kids);
    const what = p.id && p.change !== 'add' ? p.id : label;
    const name = p.state === 'accepted' ? `Accepted change: ${p.appliedId || what}` : p.state === 'rejected' ? `Rejected change: ${what}`
      : stale ? `Out-of-date change: ${what}` : `Proposed change: ${what}`;
    let foot = null;
    if (p.state === 'accepted') foot = stateLine('req-help-state ok', icon(ICONS.check, { size: 14, width: 2.4 }), 'Accepted · now in the spec as your edit');
    else if (p.state === 'rejected') foot = stateLine('req-help-state', 'Rejected');
    else if (stale) {
      foot = [h('p', { class: 'req-help-stale', role: 'alert', text: 'The spec changed since Worca proposed this.' }),
        off ? btns(act('ask-again', 'Ask again', false, off.other)) : null];
    } else foot = btns(act('accept', 'Accept', true, off.other));
    return h('div', { class: `req-help-card is-${stale ? 'stale' : p.state}`, role: 'group', 'data-proposal': id, 'aria-label': name },
      h('p', { class: 'req-help-card-head', text: `${decided ? 'Change' : 'Proposed change'} · ${label}${proposalSuffix(p)}` }),
      h('div', { class: 'req-help-ba' }, ...proposalRows(p)),
      !decided && !stale ? h('p', { class: 'hint req-help-reason', text: `Why: ${p.reason}` }) : null,
      ...[].concat(foot));
  }

  async function sendHelper(f, text = helperUi.text, focus = helperUi.focus) {
    if (helperBusy) return;
    helperBusy = true;
    const seq = f.seq;
    const vg = viewGen;
    const gen = ++helperGen;
    helperUi.error = null;
    let late = false;
    try {
      const data = await api('POST', `/api/requirements/${seq}/helper/messages`, { text, ...(focus ? { focus } : {}) });
      if (seqShown() !== seq || vg !== viewGen) { late = true; return; }
      helperData = data;
      helperUi.budget = false;
      if (text === helperUi.text) { setComposer(''); helperUi.focus = null; }
    } catch (err) {
      if (seqShown() !== seq || vg !== viewGen) { late = true; return; }
      helpRefused(err);
    } finally {
      if (gen === helperGen) helperBusy = false;
    }
    if (late) return;
    setFocusNext('helper-in');
    redraw();
  }
  async function helperPost(f, method, path, focusUi = null, refusedFocus = focusUi) {
    if (helperBusy) return;
    helperBusy = true;
    const seq = f.seq;
    const vg = viewGen;
    const gen = ++helperGen;
    helperUi.error = null;
    let late = false;
    let refused = false;
    try {
      const data = await api(method, `/api/requirements/${seq}/helper${path}`, method === 'DELETE' ? undefined : {});
      if (seqShown() !== seq || vg !== viewGen) { late = true; return; }
      helperData = data;
      helperUi.budget = false;
    } catch (err) {
      if (seqShown() !== seq || vg !== viewGen) { late = true; return; }
      helpRefused(err);
      refused = true;
    } finally {
      if (gen === helperGen) helperBusy = false;
    }
    if (late) return;
    const to = refused ? refusedFocus : focusUi;
    if (to) setFocusNext(to);
    await repaint();
  }
  async function reloadHelper() {
    if (helperBusy) return;
    helperBusy = true;
    const gen = ++helperGen;
    helperReloads += 1;
    setFocusNext('helper-in');
    try { await repaint(); } finally { if (gen === helperGen) helperBusy = false; }
  }
  function clearHelper(f) {
    if (helperBusy || !window.confirm('Clear the chat? Changes you accepted stay in the spec.')) return;
    void helperPost(f, 'DELETE', '', 'helper-in');
  }

  const budgetLine = (f) => h('p', { class: 'req-help-budget', role: 'alert',
    text: `You have reached the Requirements spending limit for this ${f.resetPeriod === 'weekly' ? 'week' : 'month'}. Worca can answer again when it resets, or raise the limit in Settings › Budget.` });
  function helperLine(f, m, ctx) {
    const code = m && m.error ? m.error.code : null;
    if (code === 'BUDGET') return budgetLine(f);
    if (code === 'NOT_READY' || code === 'NOT_OFFERED') {
      const retry = ctx.newest && !ctx.answering && !ctx.archived
        ? h('button', { type: 'button', class: 'btn btn-sm req-help-retry', 'data-ui': 'helper-retry', disabled: ctx.working,
          onclick: () => helperPost(f, 'POST', '/retry', 'helper-in') }, 'Try again') : null;
      return notReadyBlock(f, { title: 'Feature chat stopped', item: m, message: m.error.message || HELP_FAILED, docsUrl: m.error.docsUrl, retry, cls: 'req-help-fail req-help-notready', locked: ctx.archived });
    }
    const again = ctx.newest && !ctx.answering && !ctx.archived
      ? h('button', { type: 'button', class: 'btn btn-sm req-help-retry', 'data-ui': 'helper-retry', disabled: ctx.working,
        onclick: () => helperPost(f, 'POST', '/retry', 'helper-in') }, 'Try again') : null;
    if (code === 'STOPPED') return h('p', { class: 'hint req-help-stopped' }, 'You stopped this reply.', again ? ' ' : null, again);
    return h('p', { class: 'req-help-fail', role: 'alert' }, HELP_FAILED, again ? ' ' : null, again);
  }
  function helperMessage(f, m) {
    const cap = helpCap(m);
    return h('div', { class: 'req-help-msg-po', 'data-msg': m.id }, cap ? h('span', { class: 'req-help-cap', text: cap }) : null, m.text);
  }
  function helperParts(f, m, ctx) {
    const code = m.error ? m.error.code : null;
    const again = !!code && code !== 'BUDGET' && ctx.newest && !ctx.answering && !ctx.archived;
    const line = !code ? null : code === 'BUDGET' ? f.resetPeriod : [again, again && ctx.working];
    return [
      { k: 'text', sig: JSON.stringify([m.id, m.text, m.error, line]),
        make: () => (m.error ? helperLine(f, m, ctx) : h('p', { class: 'req-help-text', text: m.text })) },
      (m.drafts || []).some((x) => x.dropped) ? { k: 'dropped', sig: '',
        make: () => h('p', { class: 'hint req-help-dropped', text: "The question you asked about has been answered, so Worca's draft for it was dropped." }) } : null,
      ...(m.proposals || []).map((p) => ({ k: `card-${m.id}-${p.n}`, sig: JSON.stringify(p), make: () => proposalCard(f, m, p, ctx) })),
      (m.notices || []).length ? { k: 'notices', sig: JSON.stringify(m.notices), make: () => stepNotices(document, m.notices) } : null,
      !(m.error && (code === 'NOT_READY' || code === 'NOT_OFFERED')) && stepMeta(m) ? { k: 'cost', sig: JSON.stringify([m.modelLabel, m.model, m.engine, m.costUsd, m.costKind]), make: () => h('p', { class: 'hint req-help-cost', text: stepMeta(m) }) } : null,
    ].filter(Boolean);
  }
  function patchWorcaRow(node, parts) {
    const next = new Map();
    for (const part of parts) {
      let had = node.parts.get(part.k);
      if (!had || had.sig !== part.sig) {
        const el = part.make();
        if (had && had.el.parentNode === node.el) had.el.replaceWith(el);
        had = { sig: part.sig, el };
      }
      next.set(part.k, had);
    }
    node.parts = next;
    reconcileLog(node.el, [...next.values()].map((x) => x.el));
  }
  const helperRowKey = (m) => JSON.stringify([m, helpCap(m)]);
  const helperRowCtl = (m, ctx) => (m.role === 'worca' && (m.proposals || []).some((p) => proposalOff(p, ctx))
    ? JSON.stringify((m.proposals || []).map((p) => proposalOff(p, ctx))) : '');
  function helperLogNodes(f, msgs, ctx) {
    const out = [];
    const keep = new Map();
    msgs.forEach((m, i) => {
      const c = { ...ctx, newest: i === msgs.length - 1 };
      let node = helperNodes.get(m.id);
      if (m.role === 'po') {
        const sig = helperRowKey(m);
        if (!node || node.sig !== sig) node = { sig, el: helperMessage(f, m) };
      } else {
        if (!node || !node.parts) node = { parts: new Map(), ctl: null, el: h('div', { class: 'req-help-msg-w', 'data-msg': m.id }) };
        patchWorcaRow(node, helperParts(f, m, c));
        const ctl = helperRowCtl(m, c);
        if (node.ctl !== ctl) { patchProposalButtons(node.el, m, c); node.ctl = ctl; }
      }
      keep.set(m.id, node);
      out.push(node.el);
    });
    helperNodes.clear();
    for (const [id, node] of keep) helperNodes.set(id, node);
    return out;
  }
  function helperTail(k, sig, make) {
    const had = helperTails.get(k);
    if (had && had.sig === sig) return had.el;
    const el = make();
    helperTails.set(k, { sig, el });
    return el;
  }
  function reconcileLog(log, wanted) {
    const keep = new Set(wanted);
    for (const el of [...log.children]) if (!keep.has(el)) el.remove();
    wanted.forEach((el, i) => { if (log.children[i] !== el) log.insertBefore(el, log.children[i] || null); });
  }
  function waitingLine(f) {
    if (!helperWaitEl) {
      helperWaitEl = h('div', { class: 'req-help-waiting' },
        h('p', { class: 'req-help-waiting-line', role: 'status' }, h('span', { class: 'badge blue', text: 'Answering…' }), ' Worca is answering. ',
          h('button', { type: 'button', class: 'btn btn-sm req-help-stop', 'data-ui': 'helper-stop' }, 'Stop')),
        h('p', { class: 'hint', text: 'Send and Accept wait while Worca answers. Stop cancels the reply; your message stays in the chat.' }));
    }
    helperWaitEl.querySelector('.req-help-stop').onclick = () => helperPost(f, 'POST', '/stop', 'helper-in');
    return helperWaitEl;
  }
  const helperEmpty = (f, ctx) => h('div', { class: 'req-help-empty' },
    h('p', { text: 'Ask about this feature here. It knows the spec, the interview so far, the product brief, your files and what its code look found. It can draft answers to open questions and suggest spec changes — nothing changes until you accept.' }),
    ctx.archived ? null : h('div', { class: 'req-help-starters' }, ...HELP_STARTERS.map((q, i) => h('button', { type: 'button', class: 'btn btn-sm req-help-starter',
      'data-ui': `helper-starter-${i}`, disabled: ctx.working, onclick: () => sendHelper(f, q, null) }, q))));
  function helperComposer(f, data, ctx) {
    const ta = h('textarea', { id: 'req-help-in', class: 'req-help-in', rows: '2', 'data-ui': 'helper-in' });
    ta.value = helperUi.text;
    const count = h('p', { class: 'hint req-help-count' });
    const send = h('button', { type: 'button', class: 'btn btn-sm btn-primary req-help-send', 'data-ui': 'helper-send' }, 'Send');
    const cap = helperUi.focus ? h('span', { class: 'req-help-cap', text: `Help me answer · question ${helperUi.focus.n}` }) : null;
    const go = () => { if (!send.disabled) void sendHelper(f); };
    const sync = () => {
      helperUi.text = ta.value;
      if (!ta.value.trim() && helperUi.focus) { helperUi.focus = null; if (cap) cap.remove(); }
      const n = ta.value.length;
      count.hidden = n <= 1800;
      count.textContent = n > 1800 ? `${n.toLocaleString('en-US')} of 2,000 characters` : '';
      const t = ta.value.trim();
      send.disabled = !t || t.length > 2000 || ctx.answering || ctx.working;
    };
    ta.addEventListener('input', sync);
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); go(); } });
    send.addEventListener('click', go);
    sync();
    return h('form', { class: 'req-help-composer', onsubmit: (e) => { e.preventDefault(); go(); } },
      h('label', { class: 'req-help-label', for: 'req-help-in', text: 'Ask about this feature' }),
      helperUi.focus ? cap : null,
      ta, count,
      h('div', { class: 'req-help-foot' },
        h('span', { class: 'hint req-help-costline' },
          f.interview && f.interview.label ? h('span', { class: 'req-help-wide', text: `${f.interview.label} · ` }) : null,
          `about ${helpRange(data.estimate)} a message`,
          h('span', { class: 'req-help-wide', text: ' · Enter sends, Shift+Enter new line' })),
        send),
      helperUi.error ? h('p', { class: 'req-help-refusal', role: 'alert', text: helperUi.error }) : null);
  }
  function helperPanel(f) {
    const data = helpChat(f);
    const msgs = data.messages || [];
    const ctx = { answering: !!data.answering, archived: f.status === 'archived', locked: isLocked(f), working: isWorking(f) };
    if (!helperLog) helperLog = h('div', { class: 'req-help-log', role: 'log', 'aria-live': 'polite', 'aria-label': 'Feature chat messages' });
    const lastRow = msgs.at(-1);
    const unanswered = !ctx.answering && lastRow && lastRow.role === 'po';
    const unloaded = !helperData && !!(f.helper && f.helper.messages > 0);
    reconcileLog(helperLog, [
      ...helperLogNodes(f, msgs, ctx),
      unloaded ? helperTail('unloaded', String(helperReloads), () => h('p', { class: 'req-help-fail req-help-unloaded', role: 'alert' },
        'Worca could not load the chat. Try again. ',
        h('button', { type: 'button', class: 'btn btn-sm req-help-retry', 'data-ui': 'helper-reload', onclick: () => reloadHelper() }, 'Try again'))) : null,
      !msgs.length && !ctx.answering && !unloaded
        ? helperTail('empty', JSON.stringify([ctx.archived, ctx.working]), () => helperEmpty(f, ctx)) : null,
      ctx.answering ? waitingLine(f) : null,
      unanswered ? helperTail('d20', JSON.stringify([lastRow.id, ctx.archived, ctx.working]), () => helperLine(f, null, { ...ctx, newest: true })) : null,
      helperUi.budget ? helperTail('budget', String(f.resetPeriod), () => budgetLine(f)) : null,
    ].filter(Boolean));
    if (!ctx.answering) helperWaitEl = null;
    const more = menu('helper-more', h('button', { type: 'button', class: 'req-ico', 'aria-label': 'More for this chat', title: 'More for this chat', 'data-ui': 'helper-more' },
      icon(ICONS.dots, { size: 16, fill: 'currentColor', stroke: 'none' })), [
      menuItem('Clear chat', () => clearHelper(f), { ui: 'helper-clear', disabled: ctx.answering || ctx.archived || !msgs.length }),
    ]);
    return h('aside', { class: 'req-help', 'aria-label': 'Feature chat', onkeydown: (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      e.preventDefault();
      closeHelper(f);
    } },
      h('div', { class: 'req-help-head' },
        h('button', { type: 'button', class: 'req-ico req-help-back', 'aria-label': `Back to ${f.id}`, 'data-ui': 'helper-back', onclick: () => closeHelper(f) },
          sharedIcon(document, 'chevron-left', 18)),
        h('div', { class: 'req-help-title' }, h('h3', { text: 'Feature chat' }),
          h('p', { class: 'hint' }, `About ${f.id}`, h('span', { class: 'req-help-wide', text: ' · uses what Worca already knows' }))),
        more,
        h('button', { type: 'button', class: 'req-ico req-help-close', 'aria-label': 'Close feature chat', title: 'Close feature chat', 'data-ui': 'helper-close',
          onclick: () => closeHelper(f) }, icon(ICONS.remove, { size: 15 }))),
      helperLog,
      ctx.archived ? h('p', { class: 'hint req-help-archived', text: 'This feature is archived: you can read the chat, not send. Restore the feature to ask again.' })
        : helperComposer(f, data, ctx));
  }

  function showNewest(f) {
    const log = isOpen(f.seq) ? host.querySelector('.req-help-log') : null;
    const rows = log && helperData ? helperData.messages || [] : [];
    const newest = log ? String(rows.length ? rows.at(-1).id : '') : null;
    if (log && newest !== helperNewest) log.scrollTop = log.scrollHeight;
    helperNewest = newest;
  }

  return { helperPanel, toggleHelper, helpMeAnswer, takeChat, applyHelperDrafts, draftWhy, isOpen, keepText, reset, showNewest };
}
