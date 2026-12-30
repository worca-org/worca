import { turnPhase } from '../dot-orb.mjs';
import { buildRunLineCard } from './run-line-row.mjs';
import { createCommandCard, createCommandGroup, COMMAND_CARD_TYPE } from '../ask-command-card.mjs';
import { commandRuns } from '../ask-command-group.mjs';
import { playAssembly } from '../auto-build.mjs';
import { parseMcpToolName } from '../../../src/shared/mcp-tool-name.mjs';
import { isEngineSetupNotice } from '../ask-engine.mjs';
import { parseQuotedMessage } from '../pinpoint-model.mjs';
import { currentLevel, levelShows } from '../ui-level.mjs';
import { CHANGE_CARD_BUILDERS, CHANGE_CARD_TYPES } from './change-cards.mjs';
import { flagOn } from '../flags.mjs';
import { renderSentFeatureCard } from '../requirements-attach/sent-card.mjs';
import { platformName } from '../chat-origin.mjs';
import { isSilentRunReply } from '../../../src/shared/run-replies.mjs';
import { closedProposal } from '../../../src/shared/old-shaper-card.mjs';
import { icon, ICONS as ICON_NAMES } from '../icons.mjs';
import { copyButton, copyFromButton } from '../copy-button.mjs';
import { ASK_COMPOSER_CARD_TYPES } from '../ask-composer-cards.mjs';
import { cardKit, scriptApprovalCardView } from '../workflows/card-views.mjs';
import { fmtTokens, ctxLevel, fmtCtx, ctxTitle, fmtUsd } from '../ask-meter.mjs';
import { fmtElapsed } from '../ask-context-view.mjs';

const isShellNotice = (b) => b.finding?.state === 'shell';

function mmss(ms) {
  const s = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function toolArgs(input) {
  if (input && input._truncated === true) return String(input.preview ?? '');
  if (input == null) return '';
  try { return JSON.stringify(input); } catch { return String(input); }
}

const SCRIPT_TOOL_NAMES = new Set(['list_scripts', 'get_script', 'save_script', 'test_script']);
const SCRIPT_APPROVAL_CARD_TYPE = 'script-approval';

export function scriptToolLine(short, block = {}) {
  if (!SCRIPT_TOOL_NAMES.has(short)) return null;
  const s = block.script && typeof block.script === 'object' ? block.script : null;
  const key = typeof s?.key === 'string' && s.key ? s.key
    : (block.input && typeof block.input.key === 'string' ? block.input.key : '');
  const bits = [];
  if (s) {
    if (typeof s.saved === 'string' && s.saved) bits.push(s.saved);
    if (typeof s.status === 'string' && s.status) bits.push(s.status);
    if (Number.isInteger(s.exitCode)) bits.push(`exit ${s.exitCode}`);
  }
  return { target: [key, bits.length ? `→ ${bits.join(', ')}` : ''].filter(Boolean).join(' ') };
}

export function createTranscript(ctx) {
  const { doc, win, fetch, now, st, el, showTerminal, openEngineSetup, runStore, chatDeps, summariseCommands, commandCardOf, emitWatch,
    renderer, resolveFetch, refChips, fileLinks, orbs, make, requirementsOn, renderFeatureMarkdown, syncView, containsNode,
    buildAttachmentPill, buildNotice, buildDivider, buildWorkflowCard, postCardJson, cardCtx, composerCards, registeredCardBuilder,
    closedProposalLine, registeredRev, isProgressBlock, keepInPlace, scheduleFlush } = ctx;
  const expandedAgents = new Set();
  const expandedActivity = new Set();
  const commandFrames = new Map();
  const commandsOpen = new Set();
  const commandsRowOpen = new Map();
  const commandsGroupOpen = new Map();
  const commandGroupOf = new Map();
  let cardMemo = null;
  let lastAnswerRender = 0;
  let mdKicked = false;
  let runTick = null;

  function buildCard(block) {
    if (!cardMemo) return buildCardNow(block);
    if (!cardMemo.has(block.id)) cardMemo.set(block.id, buildCardNow(block));
    return cardMemo.get(block.id);
  }
  function buildCardNow(block) {
    if (!st.cardEls) st.cardEls = new Map();
    const cached = st.cardEls.get(block.id);
    const custom = registeredCardBuilder(block);
    const inPlace = !!(custom && cached && cached.custom === custom && cached.handle && cached.handle.statesInPlace === true);
    const rev = custom ? registeredRev(block, inPlace ? cached.handle : null) : '';
    if (custom && cached && cached.custom === custom && (cached.state === block.state || inPlace)) {
      if (cached.rev === rev) return cached.el;
      if (cached.handle && typeof cached.handle.blockChanged === 'function') {
        let kept = false;
        try { cached.handle.blockChanged(block); kept = true; } catch (err) { console.warn('[worca] a chat card update failed', err); }
        if (kept) { cached.state = block.state; cached.rev = rev; return cached.el; }
      }
    }
    if (custom) {
      let made = null;
      try { made = custom(block, cardCtx); } catch (err) { console.warn('[worca] a chat card builder failed', err); }
      if (made && made.el) {
        if (cached) disposeCardEntry(cached);
        st.cardEls.set(block.id, { el: made.el, state: block.state, rev: registeredRev(block, made.handle), custom, handle: made.handle || null, dispose: made.dispose || null, animate: !!made.animate, cancelAnim: null, lastW: -1 });
        if (made.handle && typeof made.handle.tick === 'function') ensureRunTick();
        return made.el;
      }
    }
    const isWorkflow = !!(block.card && block.card.type === 'workflow');
    const changeCard = block.card && CHANGE_CARD_TYPES.includes(block.card.type) ? CHANGE_CARD_BUILDERS[block.card.type] : null;
    const isCommand = !!(block.card && block.card.type === COMMAND_CARD_TYPE);
    const isComposer = !!(block.card && ASK_COMPOSER_CARD_TYPES.includes(block.card.type));
    const isScriptApproval = !!(block.card && block.card.type === SCRIPT_APPROVAL_CARD_TYPE);
    const isProgress = isProgressBlock(block);
    const sumStale = isCommand && cached && cached.sum !== summariesOn();
    const view = isComposer ? composerCards().view(block) : '';
    if (cached && !sumStale && cached.state === block.state && (cached.view || '') === view && (isWorkflow || changeCard || isCommand || isComposer || isScriptApproval || isProgress || block.state === 'proposed')) return cached.el;
    if (cached) disposeCardEntry(cached);
    const built = isWorkflow ? buildWorkflowCard(block, cached)
      : changeCard ? changeCard(block, cardCtx)
      : isCommand ? buildCommandCard(block)
      : isComposer ? composerCards().render(block)
      : isScriptApproval ? buildScriptApprovalCard(block)
      : isProgress ? buildProgressCard(block)
        : closedProposal(block.card) ? { el: make('div', 'ask-card-stub', closedProposalLine(block.card)) }
        : { el: make('div', 'ask-card-stub', (block.card && (block.card.summary || block.card.title)) || 'Card unavailable') };
    st.cardEls.set(block.id, { el: built.el, state: block.state, view, rev, custom: custom || null, handle: built.handle || null, dispose: built.dispose || null, animate: !!built.animate, cancelAnim: null, lastW: -1, sum: summariesOn() });
    if (built.handle && typeof built.handle.tick === 'function') ensureRunTick();
    return built.el;
  }
  function disposeCardEntry(c) {
    try { if (c.cancelAnim) c.cancelAnim(); } catch {}
    try { if (c.dispose) c.dispose(); } catch {}
  }
  function pruneCardEls(keep = null) {
    if (!st.cardEls) return;
    for (const [id, c] of st.cardEls) {
      if (keep && keep.has(id)) continue;
      disposeCardEntry(c);
      st.cardEls.delete(id);
    }
  }
  function relayoutCards() {
    if (!st.cardEls) return;
    for (const c of st.cardEls.values()) {
      if (!c.handle || !c.el.isConnected) continue;
      const w = (c.handle.parts ? (c.handle.parts.graph && c.handle.parts.graph.clientWidth) : c.el.clientWidth) || 0;
      if (w !== c.lastW) {
        if (c.cancelAnim && !c.handle.well) { try { c.cancelAnim(); } catch {} c.cancelAnim = null; }
        c.lastW = w;
        if (typeof c.handle.relayout === 'function') c.handle.relayout(w);
      }
      if (st.composerCards && typeof c.handle.setDescriptions === 'function' && c.descAt !== st.composerCards.describedAt()) {
        c.descAt = st.composerCards.describedAt();
        c.handle.setDescriptions(st.composerCards.describe);
      }
      if (c.animate) { c.animate = false; c.cancelAnim = playAssembly(c.handle, { win, onDone: () => { c.cancelAnim = null; } }); }
    }
  }

  function describedGraphShowing() {
    if (!st.cardEls) return false;
    for (const c of st.cardEls.values()) if (c.handle && typeof c.handle.setDescriptions === 'function' && c.el.isConnected) return true;
    return false;
  }

  function buildScriptApprovalCard(block) {
    const { h, button } = cardKit(doc, { onChange: () => scheduleFlush() });
    const wrap = make('div', 'ask-ccard');
    wrap.dataset.cardId = block.id;
    wrap.appendChild(scriptApprovalCardView(block, { h, button, onAnswer: async (body) => {
      try { await postCardJson(block, body); return ''; }
      catch (err) { return err && err.message === 'turn in flight' ? 'Chat is still replying. Try again once the answer lands.' : (err && err.message) || 'failed'; }
    } }));
    return { el: wrap };
  }

  function summariesOn() { return flagOn('commandSummaries', doc) && summariseCommands() !== false; }
  function stopCommand(sid) {
    return Promise.resolve().then(() => fetch(`/api/terminal/sessions/${encodeURIComponent(sid)}/stop`, { method: 'POST' }))
      .catch(() => {});
  }
  function buildCommandCard(block) {
    const card = block.card || {};
    const blockId = String(card.blockId || '');
    const sum = summariesOn();
    const handle = createCommandCard({ doc, card, summarise: sum, onStop: stopCommand, onShow: (sid) => showTerminal(sid), expanded: commandsOpen.has(blockId), keepInPlace, onToggle: (open) => {
      if (open) commandsOpen.add(blockId); else commandsOpen.delete(blockId);
    },
    rowOpen: commandsRowOpen.has(blockId) ? commandsRowOpen.get(blockId) : undefined,
    onRowToggle: (open) => { commandsRowOpen.set(blockId, open); },
    onTick: () => { const g = commandGroupOf.get(blockId); if (g) paintGroupHead(g); } });
    st.commands.set(blockId, handle);
    commandCardOf.set(handle, card);
    const early = commandFrames.get(blockId);
    if (early) {
      commandFrames.delete(blockId);
      handle.update(early);
      emitWatch('commands');
    }
    const tid = st.threadId;
    if (!early && tid) {
      fetch(`/api/ask/threads/${tid}/commands/${encodeURIComponent(blockId)}`)
        .then((r) => (r && r.ok ? r.json() : null))
        .catch(() => null)
        .then((view) => {
          if (st.destroyed || st.commands.get(blockId) !== handle) return;
          if (view && typeof view.status === 'string') { if (!handle.view || view.status !== 'running') handle.update(view); }
          else if (!handle.view) handle.update({ status: 'done', exitCode: null, tail: '' });
          const g = commandGroupOf.get(blockId);
          if (g) paintGroupHead(g);
          emitWatch('commands');
        });
    }
    return { el: handle.el, dispose: () => { if (st.commands.get(blockId) === handle) st.commands.delete(blockId); handle.destroy(); } };
  }
  function applyCommandFrame(view) {
    if (!view || typeof view.blockId !== 'string') return;
    const handle = st.commands.get(view.blockId);
    if (handle) {
      handle.update(view);
      const g = commandGroupOf.get(view.blockId);
      if (g) paintGroupHead(g);
      emitWatch('commands');
      return;
    }
    commandFrames.set(view.blockId, view);
    if (commandFrames.size > 50) commandFrames.delete(commandFrames.keys().next().value);
    emitWatch('commands');
  }

  function paintGroupHead(g) {
    const handles = g.ids.map((id) => st.commands.get(id) || {});
    const run = handles.find((x) => x.view && x.view.status === 'running');
    g.box.update(handles.map((x) => x.view || null), { live: g.live(), current: run ? run.text || '' : '' });
  }
  function refreshCommandCards() { if (st.model) { renderTranscript(); scheduleFlush(); } }

  const RUN_TICK_MS = 1000;
  function buildProgressCard(block) {
    const controls = chatDeps && chatDeps.runControls && typeof chatDeps.runControls === 'object' ? chatDeps.runControls : null;
    return buildRunLineCard(block, cardCtx, { controls, runStore, ...(typeof now === 'function' ? { now } : {}) });
  }
  function tickedCards() {
    const out = [];
    if (!st.cardEls) return out;
    for (const c of st.cardEls.values()) if (c.handle && typeof c.handle.tick === 'function') out.push(c);
    return out;
  }
  function repaintProgressCards({ hydrate = false } = {}) {
    st.runPoked = false;
    for (const c of tickedCards()) {
      if (!c.el.isConnected || typeof c.handle.linkChanged !== 'function') continue;
      try { c.handle.linkChanged(hydrate); } catch (err) { console.warn('[worca] a run line failed to repaint', err); }
    }
  }
  function ensureRunTick() {
    if (runTick || st.destroyed) return;
    runTick = setInterval(onRunTick, RUN_TICK_MS);
    if (runTick && typeof runTick.unref === 'function') runTick.unref();
  }
  function onRunTick() {
    const cards = st.destroyed ? [] : tickedCards();
    if (!cards.length) { if (runTick) { clearInterval(runTick); runTick = null; } return; }
    if (!st.open) return;
    for (const c of cards) {
      if (!c.el.isConnected || c.el.closest('.hidden, [hidden]')) continue;
      try { c.handle.tick(); } catch (err) { console.warn('[worca] a run line tick failed', err); }
    }
  }

  function toolLine(block) {
    const mcp = parseMcpToolName(block.name);
    if (mcp && mcp.server !== 'worca') return { name: `${mcp.server} · ${mcp.tool}`, args: toolArgs(block.input), mcp: true };
    if (block.name === 'Skill' && block.input && typeof block.input.skill === 'string') {
      const args = typeof block.input.args === 'string' && block.input.args ? block.input.args : '';
      return { name: block.name, args: args ? `${block.input.skill} · ${args}` : block.input.skill, mcp: false };
    }
    const short = String(block.name || '').replace(/^mcp__worca__/, '');
    const script = scriptToolLine(short, block);
    return { name: short, args: script ? script.target : toolArgs(block.input), mcp: false };
  }
  function toolRow(block) {
    const rowEl = make('div', 'ask-tool-row');
    rowEl.dataset.minLevel = 'advanced';
    rowEl.appendChild(make('span', `ask-tool-dot${block.status === 'running' ? ' is-running' : block.status === 'error' ? ' is-error' : ''}`));
    const { name, args, mcp } = toolLine(block);
    const text = make('span', 'ask-tool-target');
    text.appendChild(make('span', mcp ? 'ask-tool-name ask-tool-mcp' : 'ask-tool-name', name));
    if (args) text.append(' ', make('span', 'ask-tool-args', args));
    text.title = args ? `${name} ${args}` : name;
    rowEl.appendChild(text);
    const note = block.status === 'error' ? 'error' : block.status === 'running' ? '…' : fmtElapsed(block.durationMs);
    rowEl.appendChild(make('span', 'ask-tool-note', note || ''));
    return rowEl;
  }
  function agentRow(block) {
    const wrap = make('div', 'ask-agent');
    const rowEl = make('button', 'ask-agent-row');
    rowEl.type = 'button';
    rowEl.appendChild(make('span', `ask-dot${block.status === 'running' ? ' ask-dot-run' : block.status === 'done' ? ' ask-dot-done' : ''}`));
    rowEl.appendChild(make('span', 'ask-agent-name', block.label || block.type || 'agent'));
    rowEl.appendChild(make('span', 'ask-agent-model', block.model || ''));
    const fillEl = make('span', 'ask-agent-tokens', fmtCtx(block.ctx, block.ctxWindow) || fmtTokens(block.tokens) || '');
    const level = ctxLevel(block.ctx, block.ctxWindow);
    if (level === 'warn' || level === 'high') fillEl.classList.add(`is-ctx-${level}`);
    const fillTitle = Number.isInteger(block.ctxWindow) ? ctxTitle(block.ctx, block.ctxWindow) : null;
    if (fillTitle) fillEl.title = fillTitle;
    rowEl.appendChild(fillEl);
    rowEl.appendChild(make('span', 'ask-agent-cost', Number.isFinite(block.costUsd) ? `≈${fmtUsd(block.costUsd)}` : ''));
    rowEl.appendChild(make('span', `ask-agent-status${block.status === 'done' ? ' is-done' : ''}`, block.status || ''));
    rowEl.addEventListener('click', () => {
      if (expandedAgents.has(block.id)) expandedAgents.delete(block.id);
      else expandedAgents.add(block.id);
      const found = st.model && findRowOfBlock(block.id);
      if (found) refreshRow(found);
    });
    wrap.appendChild(rowEl);
    if (expandedAgents.has(block.id)) {
      const log = make('div', 'ask-agent-log');
      const head = make('div', 'ask-agent-log-head');
      head.appendChild(make('span', null, [block.model, fmtCtx(block.ctx, block.ctxWindow) || fmtTokens(block.tokens), Number.isFinite(block.costUsd) ? `≈${fmtUsd(block.costUsd)}` : null].filter(Boolean).join(' · ')));
      head.appendChild(make('span', 'ask-agent-log-type', block.type || ''));
      log.appendChild(head);
      const body = make('div', 'ask-agent-log-body');
      for (const line of Array.isArray(block.log) ? block.log : []) {
        const l = make('div', 'ask-agent-log-line');
        l.appendChild(make('span', 'ask-agent-log-t', mmss(line.t)));
        l.appendChild(make('span', 'ask-agent-log-text', line.text || ''));
        body.appendChild(l);
      }
      log.appendChild(body);
      wrap.appendChild(log);
    }
    return wrap;
  }
  function findRowOfBlock(blockId) {
    for (const row of st.model.messages()) {
      if ((row.blocks || []).some((b) => b && b.id === blockId)) return row;
    }
    return null;
  }
  function refreshRow(row) {
    const entry = st.rowEls && st.rowEls.get(row.id);
    if (entry) entry.update(row);
  }

  function paintRunReply(row, prev) {
    if (!row || row.role !== 'assistant') return;
    const entry = st.rowEls.get(row.id);
    const silent = isSilentRunReply(row, prev);
    if (entry && entry.el.hidden !== silent) entry.el.hidden = silent;
  }
  const isLiveRow = (row) => !!(row && st.model && st.model.live() && st.model.live().messageId === row.id);

  function buildActivity(row) {
    const activity = make('div', 'ask-activity');
    let head = make('div', 'ask-activity-head');
    const body = make('div', 'ask-activity-body');
    body.hidden = true;
    activity.append(head, body);
    let cur = row;
    const toolEls = new Map();
    const agentEls = new Map();
    let agents = null;
    let agentsCount = null;

    function renderHead(r, canOpen) {
      const stopped = r.status === 'stopped' || r.status === 'error';
      const inFlight = st.model && st.model.inFlight();
      const isLive = isLiveRow(r) || (!stopped && (r.status === 'streaming' || !!(inFlight && inFlight.messageId === r.id)));
      const parts = [];
      if (isLive) parts.push(make('span', 'ask-activity-label', 'Thinking'));
      else {
        const shown = fmtElapsed(r.durationMs);
        const elapsed = shown && shown !== '0.0s' ? shown : '';
        const meter = [fmtCtx(r.usage && r.usage.ctx), fmtUsd(r.costUsd)].filter(Boolean).join(' · ');
        parts.push(make('span', 'ask-activity-label', stopped ? (elapsed ? 'Stopped after' : 'Stopped') : 'Done'));
        if (elapsed) parts.push(stopped ? ' ' : ' · ');
        parts.push(make('span', 'ask-activity-elapsed', elapsed));
        if (meter) parts.push(' · ');
        parts.push(make('span', 'ask-activity-meter', meter));
      }
      if (canOpen) {
        const chev = make('span', 'ask-activity-chev', '›');
        chev.setAttribute('aria-hidden', 'true');
        parts.push(chev);
      }
      head.replaceChildren(...parts);
    }
    function toggle() {
      if (expandedActivity.has(cur.id)) expandedActivity.delete(cur.id);
      else expandedActivity.add(cur.id);
      keepInPlace(head, () => sync(cur));
    }
    function syncRows(blocks, els, build, host, before) {
      const keep = new Set();
      for (const b of blocks) {
        const fresh = build(b);
        const prev = els.get(b.id);
        if (prev) prev.replaceWith(fresh);
        else host.insertBefore(fresh, before);
        els.set(b.id, fresh);
        keep.add(b.id);
      }
      for (const [id, node] of els) if (!keep.has(id)) { node.remove(); els.delete(id); }
    }
    function sync(r) {
      cur = r;
      const blocks = Array.isArray(r.blocks) ? r.blocks : [];
      const toolBlocks = blocks.filter((b) => b && b.kind === 'tool');
      const agentBlocks = blocks.filter((b) => b && b.kind === 'agent');
      if (agentBlocks.length && !agents) {
        agents = make('div', 'ask-agents');
        agents.dataset.minLevel = 'expert';
        const cap = make('div', 'ask-agents-cap');
        cap.appendChild(make('span', null, 'Sub-agents'));
        agentsCount = make('span', 'ask-agents-count', '');
        cap.appendChild(agentsCount);
        agents.appendChild(cap);
        body.appendChild(agents);
      }
      syncRows(toolBlocks, toolEls, toolRow, body, agents);
      if (agents) {
        agentsCount.textContent = String(agentBlocks.length);
        syncRows(agentBlocks, agentEls, agentRow, agents, null);
        if (!agentBlocks.length) { agents.remove(); agents = null; agentsCount = null; }
      }
      const level = currentLevel(doc);
      const canOpen = (toolBlocks.length > 0 && levelShows(level, 'advanced')) || (agentBlocks.length > 0 && levelShows(level, 'expert'));
      const open = canOpen && expandedActivity.has(r.id);
      if (head.tagName !== (canOpen ? 'BUTTON' : 'DIV')) {
        const next = make(canOpen ? 'button' : 'div', 'ask-activity-head');
        if (canOpen) { next.type = 'button'; next.addEventListener('click', toggle); }
        head.replaceWith(next);
        head = next;
      }
      if (canOpen) head.setAttribute('aria-expanded', String(open));
      renderHead(r, canOpen);
      body.hidden = !open;
    }
    sync(row);
    return { el: activity, update: sync };
  }

  function ensureThinking() {
    if (el.thinking) return el.thinking;
    el.orb = orbs.create(28, 'ask-orb');
    const wrap = make('div', 'ask-thinking');
    wrap.appendChild(el.orb);
    el.thinkingLabel = make('span', 'ask-thinking-label');
    wrap.appendChild(el.thinkingLabel);
    const meter = make('span', 'ask-thinking-meter');
    el.thinkingElapsed = make('span', 'ask-thinking-elapsed');
    el.thinkingUsage = make('span', 'ask-thinking-usage');
    meter.appendChild(el.thinkingElapsed);
    meter.appendChild(el.thinkingUsage);
    wrap.appendChild(meter);
    el.thinking = wrap;
    return wrap;
  }
  function updateThinking() {
    const live = st.model && st.model.live();
    if (!live || !el.thinking) return;
    el.thinkingLabel.textContent = `${live.label || 'Thinking'}…`;
    const rest = [fmtCtx(live.usage && live.usage.ctx), fmtUsd(live.costUsd)].filter(Boolean).join(' · ');
    el.thinkingUsage.textContent = rest ? ` · ${rest}` : '';
    const row = rowOf(live.messageId);
    if (el.orb.isConnected) orbs.set(el.orb, turnPhase(live, row && row.blocks));
  }

  function inlineCards(row) {
    return (row.blocks || []).filter((b) => b && b.kind === 'card' && Number.isFinite(b.textAt));
  }
  function answerPieces(text, cards) {
    const pieces = [];
    let at = 0;
    for (const b of cards) {
      const cut = Math.min(text.length, Math.max(at, b.textAt));
      pieces.push(text.slice(at, cut));
      at = cut;
    }
    pieces.push(text.slice(at));
    return pieces;
  }
  function renderAnswerInto(divs, row) {
    const isLive = !!(st.model && st.model.live() && st.model.live().messageId === row.id);
    const full = isLive ? st.model.live().text : row.text || '';
    const pieces = answerPieces(full, inlineCards(row).slice(0, divs.length - 1));
    divs.forEach((div, i) => {
      renderAnswerPiece(div, pieces[i] || '', isLive);
      if (i > 0) div.hidden = !(pieces[i] || '').trim();
    });
  }
  function renderAnswerPiece(div, text, isLive) {
    lastAnswerRender = now();
    if (!renderer.isReady() && !renderer.isFailed() && !mdKicked) {
      mdKicked = true;
      renderer.ensure().then((ok) => { if (ok && !st.destroyed) rerenderAnswers(); });
    }
    const out = renderer.render(text);
    if (out.kind === 'md') {
      div.classList.add('ask-md');
      div.classList.remove('ask-answer-plain');
      div.replaceChildren(out.frag);
      refChips.decorate(div, { live: isLive });
      fileLinks.decorate(div, { live: isLive });
      if (!isLive) renderer.highlight(div);
    } else {
      div.classList.add('ask-answer-plain');
      div.classList.remove('ask-md');
      div.textContent = text;
    }
  }
  function rerenderAnswers() {
    if (!st.rowEls) return;
    for (const entry of st.rowEls.values()) { if (entry.renderAnswer) entry.renderAnswer(); }
    rebuildFilesCards();
    scheduleFlush();
  }
  function rebuildFilesCards() {
    if (!st.cardEls || !st.model) return;
    for (const row of st.model.messages()) {
      for (const b of row.blocks || []) {
        if (!b || b.kind !== 'card' || !b.card || b.card.type !== 'files') continue;
        const c = st.cardEls.get(b.id);
        if (!c || !c.el || !c.el.isConnected) continue;
        const old = c.el;
        st.cardEls.delete(b.id);
        const el = buildCardNow(b);
        if (el && el !== old) { old.replaceWith(el); disposeCardEntry(c); }
        else st.cardEls.set(b.id, c);
      }
    }
  }

  function tailSignature(row) {
    const parts = [];
    for (const b of row.blocks || []) {
      if (!b) continue;
      if (b.kind === 'notice') parts.push(`n:${b.id ?? ''}:${b.text || ''}:${b.href || ''}`);
      else if (b.kind === 'card') parts.push(`c:${b.id}:${b.state || ''}:${(b.card && b.card.type) || ''}:${b.runId || ''}:${b.error || ''}:${registeredCardBuilder(b) ? registeredRev(b, st.cardEls && st.cardEls.get(b.id) ? st.cardEls.get(b.id).handle : null) : ''}`);
    }
    parts.push(`r:${row.status || ''}:${row.errorMessage || ''}:${row.errorCode || ''}:${isLiveRow(row) ? 1 : 0}`);
    parts.push(`s:${summariesOn() ? 1 : 0}`);
    return parts.join('|');
  }
  function answerKeyOf(r) {
    const live = st.model && st.model.live();
    return live && live.messageId === r.id ? `l:${live.text}` : `d:${r.status || ''}:${r.text || ''}`;
  }
  function shownKeyOf(r) { try { return JSON.stringify(r); } catch { return null; } }

  function buildChatContext(b) {
    const box = make('details', 'ask-user-context');
    const parts = [];
    if (b.replyTo && typeof b.replyTo.author === 'string') parts.push(`reply to ${b.replyTo.author}`);
    const history = Array.isArray(b.history) ? b.history : [];
    if (history.length) parts.push(`${history.length} earlier message${history.length === 1 ? '' : 's'}`);
    const own = Array.isArray(b.files) ? b.files.filter((f) => f && typeof f.name === 'string') : [];
    if (own.length) parts.push(`${own.length} file${own.length === 1 ? '' : 's'} not saved`);
    const where = platformName(b.platform) || 'chat';
    box.appendChild(make('summary', 'ask-user-context-h', `Context from ${where}${parts.length ? `: ${parts.join(', ')}` : ''}`));
    const fileLine = (f) => make('div', 'ask-user-context-f', f.note ? `${f.name}: ${String(f.note)}` : f.name);
    const quote = (q) => {
      if (!q || typeof q !== 'object') return;
      const row = make('div', 'ask-user-context-q');
      const when = typeof q.at === 'string' && Number.isFinite(Date.parse(q.at)) ? new Date(q.at).toLocaleString() : '';
      const head = make('div', 'ask-user-context-by', `${String(q.author || '')}${when ? ` · ${when}` : ''}`);
      if (typeof q.link === 'string' && q.link.startsWith('https://')) {
        const a = make('a', 'ask-user-context-link', 'Open');
        a.href = q.link;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        head.append(' · ', a);
      }
      row.appendChild(head);
      if (typeof q.text === 'string' && q.text) row.appendChild(make('div', 'ask-user-context-t', q.text));
      for (const f of Array.isArray(q.files) ? q.files : []) if (f && typeof f.name === 'string') row.appendChild(fileLine(f));
      box.appendChild(row);
    };
    quote(b.replyTo);
    for (const q of history) quote(q);
    for (const f of own) box.appendChild(fileLine(f));
    for (const n of Array.isArray(b.notes) ? b.notes : []) if (typeof n === 'string' && n) box.appendChild(make('div', 'ask-user-context-f', n));
    return box;
  }

  function buildMessage(firstRow) {
    const wrap = make('div', `ask-msg ask-msg-${firstRow.role}`);
    let latestRow = firstRow;
    let patch = null;
    let relevel = null;
    let renderAnswer = null;
    let retail = null;
    let answerKey = null;
    const shownKey = firstRow.role === 'user' || firstRow.role === 'system' ? shownKeyOf(firstRow) : null;
    if (firstRow.role === 'user') {
      const synthetic = (firstRow.blocks || []).filter((b) => b && b.kind === 'notice' && b.synthetic);
      if (synthetic.length) {
        for (const b of synthetic) if (!b.quiet) wrap.appendChild(buildNotice(b));
        if (synthetic.every((b) => b.quiet)) wrap.hidden = true;
      } else {
        const { quote, rest } = parseQuotedMessage(firstRow.text || '');
        if (quote) {
          const card = make('div', 'ask-user-quote');
          card.append(make('div', 'ask-user-quote-h', quote.src ? `From ${quote.src}` : 'Quoted'), make('div', 'ask-user-quote-t', quote.text));
          wrap.appendChild(card);
        }
        const chatCtx = (firstRow.blocks || []).find((b) => b && b.kind === 'chat-context');
        if (chatCtx) wrap.appendChild(buildChatContext(chatCtx));
        const bubbleText = quote ? rest : (firstRow.text || '');
        if (bubbleText || (!quote && !chatCtx)) {
          const bubble = make('div', 'ask-user-bubble', bubbleText);
          if (bubbleText.trim()) {
            const copy = copyButton(doc, { name: 'Copy message', cls: 'msg-copy' });
            copy.addEventListener('click', () => { void copyFromButton(copy, bubbleText); });
            bubble.appendChild(copy);
          }
          wrap.appendChild(bubble);
        }
        const atts = (firstRow.blocks || []).filter((b) => b && b.kind === 'attachment');
        if (atts.length) {
          const pills = make('div', 'extras-pills ask-user-pills');
          for (const b of atts) pills.appendChild(buildAttachmentPill(b));
          wrap.appendChild(pills);
        }
        const feats = (firstRow.blocks || []).filter((b) => b && b.kind === 'feature' && Number.isInteger(b.seq));
        if (feats.length) {
          const cards = make('div', 'ask-user-features');
          for (const b of feats) cards.appendChild(renderSentFeatureCard(doc, b, { fetchJson: resolveFetch, flagOn: requirementsOn, renderMarkdown: renderFeatureMarkdown }));
          wrap.appendChild(cards);
        }
        const where = (firstRow.blocks || []).find((b) => b && b.kind === 'where' && typeof b.label === 'string' && b.label);
        if (where) {
          const cap = make('div', 'ask-user-where');
          if (typeof where.icon === 'string' && Object.hasOwn(ICON_NAMES, where.icon)) cap.appendChild(icon(doc, where.icon, 12));
          cap.appendChild(make('span', null, `on ${where.label}`));
          wrap.appendChild(cap);
        }
      }
    } else if (firstRow.role === 'system') {
      const shown = (firstRow.blocks || []).filter((b) => b && (b.kind === 'notice' || b.kind === 'divider' || b.kind === 'card'));
      if (shown.length) for (const b of shown) wrap.appendChild(b.kind === 'card' ? buildCard(b) : b.kind === 'divider' ? buildDivider(b) : buildNotice(b));
      else wrap.appendChild(buildNotice({ text: firstRow.text }));
    } else {
      const activity = buildActivity(firstRow);
      wrap.appendChild(activity.el);
      const answer = make('div', 'ask-answer');
      wrap.appendChild(answer);
      let inline = [];
      const answerDivs = () => [answer, ...inline.map((x) => x.piece)];
      const groups = new Map();
      const paintGroups = () => {
        const cards = inlineCards(latestRow);
        if (!cards.some((b) => b.card && b.card.type === COMMAND_CARD_TYPE)) return;
        const handles = cards.map((b) => (b.card && b.card.type === COMMAND_CARD_TYPE ? st.commands.get(String(b.card.blockId || '')) : null));
        for (const b of cards) if (b.card && b.card.blockId) commandGroupOf.delete(String(b.card.blockId));
        const live = () => !!(st.model && st.model.live() && st.model.live().messageId === latestRow.id);
        const runs = summariesOn() ? commandRuns(handles.map(Boolean), answerPieces(live() ? st.model.live().text : latestRow.text || '', cards)) : [];
        const placed = inline.length === cards.length && cards.every((b, i) => inline[i].id === b.id);
        const grouped = new Set();
        const kept = new Set();
        for (const [a, z] of runs) {
          const members = cards.slice(a, z + 1).map((b) => b.card);
          const ids = members.map((c) => String(c.blockId));
          let box = groups.get(ids[0]);
          if (!box) {
            box = createCommandGroup({ doc, keepInPlace, choice: commandsGroupOpen.get(ids[0]),
              onToggle: (open) => { commandsGroupOpen.set(ids[0], open); },
              onStop: () => { for (const c of members) if (((st.commands.get(String(c.blockId)) || {}).view || {}).status === 'running') stopCommand(c.sessionId); } });
            groups.set(ids[0], box);
          }
          kept.add(ids[0]);
          const g = { ids, box, live };
          for (const id of ids) commandGroupOf.set(id, g);
          if (placed) {
            if (box.el.nextSibling !== inline[a].piece) inline[a].piece.before(box.el);
            let prev = null;
            for (let i = a; i <= z; i += 1) {
              const want = prev ? prev.nextSibling : box.body.firstChild;
              if (inline[i].card !== want) box.body.insertBefore(inline[i].card, want);
              prev = inline[i].card;
              grouped.add(i);
            }
          }
          paintGroupHead(g);
        }
        if (placed) cards.forEach((b, i) => { if (!grouped.has(i) && inline[i].card.parentNode !== wrap) inline[i].piece.before(inline[i].card); });
        for (const [id, box] of groups) if (!kept.has(id)) { box.el.remove(); groups.delete(id); }
      };
      renderAnswer = () => { answerKey = answerKeyOf(latestRow); renderAnswerInto(answerDivs(), latestRow); paintGroups(); };
      renderAnswer();
      let tailSig = null;
      retail = () => { tailSig = null; };
      const renderTail = () => {
        const sig = tailSignature(latestRow);
        if (sig === tailSig) return;
        tailSig = sig;
        const cards = inlineCards(latestRow);
        let keep = 0;
        while (keep < inline.length && keep < cards.length && cards[keep].id === inline[keep].id) keep += 1;
        for (let i = 0; i < keep; i += 1) {
          const cardEl = buildCard(cards[i], latestRow);
          if (cardEl !== inline[i].card || !wrap.contains(cardEl)) {
            if (cardEl !== inline[i].card) inline[i].card.remove();
            inline[i].piece.before(cardEl);
            inline[i].card = cardEl;
          }
        }
        const last = keep ? inline[keep - 1].piece : answer;
        while (wrap.lastChild && wrap.lastChild !== last) wrap.removeChild(wrap.lastChild);
        if (keep !== inline.length || keep !== cards.length) {
          inline = inline.slice(0, keep).concat(cards.slice(keep).map((b) => {
            const card = buildCard(b, latestRow);
            const piece = make('div', 'ask-answer');
            wrap.append(card, piece);
            return { id: b.id, card, piece };
          }));
          renderAnswer();
        }
        paintGroups();
        for (const b of latestRow.blocks || []) {
          if (!b) continue;
          if (b.kind === 'notice') { if (!isShellNotice(b)) wrap.appendChild(buildNotice(b)); }
          else if (b.kind === 'card' && !Number.isFinite(b.textAt)) wrap.appendChild(buildCard(b, latestRow));
        }
        if (latestRow.status === 'error') {
          if (latestRow.errorCode === 'claude-signed-out' && typeof openEngineSetup === 'function') {
            const line = make('div', 'ask-error-line', "Claude Code isn't signed in. ");
            const link = make('a', '', 'Sign in…');
            link.href = '#';
            link.addEventListener('click', (e) => { e.preventDefault(); openEngineSetup('claude'); });
            line.appendChild(link);
            wrap.appendChild(line);
          } else {
            const classified = (latestRow.blocks || []).some((b) => b && b.kind === 'notice' && (b.errorClass || isEngineSetupNotice(b)));
            if (!classified) {
              const explained = (latestRow.blocks || []).some((b) => b && b.kind === 'notice' && !isShellNotice(b));
              if (latestRow.errorMessage) wrap.appendChild(make('div', 'ask-error-line', latestRow.errorMessage));
              else if (!explained) wrap.appendChild(make('div', 'ask-error-line', 'This turn ended with an error.'));
            }
          }
        }
        for (const b of latestRow.blocks || []) if (b && b.kind === 'notice' && isShellNotice(b)) wrap.appendChild(buildNotice(b));
        if (isLiveRow(latestRow)) {
          wrap.appendChild(ensureThinking());
          el.elapsed = el.thinkingElapsed;
          updateThinking();
        }
      };
      renderTail();
      patch = (row2) => { latestRow = row2; activity.update(row2); renderTail(); };
      relevel = () => activity.update(latestRow);
    }
    const cardsAway = (r) => r.role !== 'user' && (r.blocks || []).some((b) => {
      if (!b || b.kind !== 'card' || b.id == null) return false;
      const c = buildCard(b);
      return !!c && !wrap.contains(c);
    });
    const entry = {
      el: wrap,
      renderAnswer,
      relevel,
      update(row2) {
        if (patch) { patch(row2); return; }
        const fresh = buildMessage(row2);
        wrap.replaceWith(fresh.el);
        st.rowEls.set(row2.id, fresh);
      },
      refresh(row2) {
        if (patch) {
          if (cardsAway(row2)) retail();
          patch(row2);
          if (answerKey !== answerKeyOf(row2)) renderAnswer();
          return;
        }
        const k = shownKeyOf(row2);
        if (k != null && k === shownKey && !cardsAway(row2)) return;
        entry.update(row2);
      },
    };
    return entry;
  }

  function renderTranscript() {
    const keep = new Set();
    if (st.model) for (const row of st.model.messages()) for (const b of row.blocks || []) if (b && b.kind === 'card' && b.id != null) keep.add(b.id);
    pruneCardEls(keep);
    const prev = st.rowEls || new Map();
    st.rowEls = new Map();
    const col = el.transcriptCol;
    if (!st.model) { col.replaceChildren(); syncView(); return; }
    const rows = st.model.messages();
    const ids = new Set(rows.map((r) => r.id));
    cardMemo = new Map();
    try {
      for (const [id, entry] of prev) if (!ids.has(id)) entry.el.remove();
      let before = null;
      for (const row of rows) {
        const kept = prev.get(row.id);
        if (kept) {
          kept.refresh(row);
          if (!st.rowEls.has(row.id)) st.rowEls.set(row.id, kept);
        } else st.rowEls.set(row.id, buildMessage(row));
        paintRunReply(row, before);
        before = row;
        if (!st.seenRows.has(row.id)) st.rowEls.get(row.id).el.setAttribute('data-ask-enter', '');
      }
    } finally { cardMemo = null; }
    let at = col.firstChild;
    for (const row of rows) {
      const node = st.rowEls.get(row.id).el;
      if (node === at) at = at.nextSibling;
      else col.insertBefore(node, at);
    }
    while (at) { const next = at.nextSibling; at.remove(); at = next; }
    syncView();
  }

  function rowOf(id) {
    if (!st.model) return null;
    for (const r of st.model.messages()) if (r && r.id === id) return r;
    return null;
  }
  function hasSelectionInside(entry) {
    let sel = null;
    try { sel = win.getSelection ? win.getSelection() : null; } catch { return false; }
    if (!sel || !sel.rangeCount || sel.isCollapsed) return false;
    return containsNode(entry.el, sel.anchorNode) || containsNode(entry.el, sel.focusNode);
  }

  const renderWait = (length) => (length > 32_000 ? 250 : length > 8_000 ? 100 : 0);
  function renderAnswerFor(id) {
    const entry = st.rowEls && st.rowEls.get(id);
    const row = rowOf(id);
    if (!row) return;
    if (!entry || !entry.renderAnswer) { refreshRow(row); return; }
    const live = st.model.live();
    const isLive = !!(live && live.messageId === id);
    if (isLive) {
      const wait = renderWait(live.text.length);
      if (wait && now() - lastAnswerRender < wait) { st.answerPending = id; scheduleFlush(); return; }
      if (hasSelectionInside(entry)) { st.answerPending = id; scheduleFlush(); return; }
    }
    lastAnswerRender = now();
    entry.renderAnswer();
  }

  function destroy() {
    if (runTick) { clearInterval(runTick); runTick = null; }
  }

  return { pruneCardEls, relayoutCards, describedGraphShowing, stopCommand, applyCommandFrame, refreshCommandCards, repaintProgressCards,
    refreshRow, updateThinking, rerenderAnswers, renderTranscript, rowOf, hasSelectionInside, renderAnswerFor, destroy };
}
