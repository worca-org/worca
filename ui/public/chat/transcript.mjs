// ui/public/chat/transcript.mjs — the messages of the open chat, kept in the column by message id: a row that stays is
// patched where it stands, so the focus, a selection and the scroll position hold. The cards inside them are cached by card
// id, and one tick a second drives the run lines.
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
import { ASK_COMPOSER_CARD_TYPES } from '../ask-composer-cards.mjs';
import { cardKit, scriptApprovalCardView } from '../workflows/card-views.mjs';
import { fmtTokens, ctxLevel, fmtCtx, ctxTitle, fmtUsd } from '../ask-meter.mjs';
import { fmtElapsed } from '../ask-context-view.mjs';

function mmss(ms) {
  const s = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** A tool row's args: the persisted input as JSON, or the preview of one the server clipped (events.mjs clipJson caps
 *  both at limits.blockIoMaxChars). Never cut here: the row's CSS clamps it to two lines and the hover holds it all. */
function toolArgs(input) {
  if (input && input._truncated === true) return String(input.preview ?? '');
  if (input == null) return '';
  try { return JSON.stringify(input); } catch { return String(input); }
}

const SCRIPT_TOOL_NAMES = new Set(['list_scripts', 'get_script', 'save_script', 'test_script']);
const SCRIPT_APPROVAL_CARD_TYPE = 'script-approval';   // src/core/ask/script-approval.mjs

/** The script tools' thread line: the key instead of a JSON blob, plus what came back once the call finished. `block.script` is
 *  stamped by the reducer (events.mjs#scriptToolKey at the call, #scriptResultNote at the result) and persisted with the block,
 *  so the line survives a reload and a clipped input. The row already names the tool (test_script), so this is its args: the key
 *  and the outcome. null for every other tool — those show their input.
 *  @returns {{target: string}|null}  e.g. { target: 'runTests → blocking, exit 1' } */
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

/** ctx: { doc, win, fetch, now, st, el, orbs, renderer, refChips, fileLinks, cardCtx, … } plus the panel's functions named below.
 *  The cache of cards (st.cardEls), the rows (st.rowEls) and the command handles (st.commands) stay on the panel's state: the
 *  moment track, the stream and the tool panel read them. `destroy` ends the tick. */
export function createTranscript(ctx) {
  const { doc, win, fetch, now, st, el, showTerminal, openEngineSetup, runStore, chatDeps, summariseCommands, commandCardOf, emitWatch,
    renderer, resolveFetch, refChips, fileLinks, orbs, make, requirementsOn, renderFeatureMarkdown, syncView, containsNode,
    buildAttachmentPill, buildNotice, buildDivider, buildWorkflowCard, postCardJson, cardCtx, composerCards, registeredCardBuilder,
    closedProposalLine, registeredRev, isProgressBlock, keepInPlace, scheduleFlush } = ctx;
  const expandedAgents = new Set();
  const expandedActivity = new Set();   // assistant message ids whose activity body (tool rows, sub-agents) the user opened
  const commandFrames = new Map();      // blockId → the last ask-command view that arrived before its card was built
  const commandsOpen = new Set();       // blockIds whose output the user unfolded (the card's toggle; outlives a rebuild of the card)
  const commandsRowOpen = new Map();    // blockId → the person's open choice on a summary row; absent = none
  const commandsGroupOpen = new Map();  // a group's first blockId → the person's recorded fold
  const commandGroupOf = new Map();     // blockId → its group { ids, box, live }, for the head's live total
  let cardMemo = null;                  // card id → element built in the current renderTranscript pass (one build per card)
  let lastAnswerRender = 0;
  let mdKicked = false;                 // the Markdown library was asked for once
  let runTick = null;                   // the run lines' one-second tick

  // ---- card cache: ONE element per card id, rebuilt only on a STATE change (a card's graph mount and its ResizeObserver must
  // not be made again on each streaming re-render) ---------------------------------------------------------------------------
  // One build per card per reconcile. renderTranscript asks for a card twice (is it away? then the tail paint); a card the cache
  // never keeps (a terminal proposal) or a stale one must not be built, and disposed, twice.
  function buildCard(block) {
    if (!cardMemo) return buildCardNow(block);
    if (!cardMemo.has(block.id)) cardMemo.set(block.id, buildCardNow(block));
    return cardMemo.get(block.id);
  }
  function buildCardNow(block) {
    if (!st.cardEls) st.cardEls = new Map();
    const cached = st.cardEls.get(block.id);
    // A registered builder wins. The built-ins' cache rule: reused while the state holds, rebuilt (the old
    // entry disposed) when it changes. A registered card's payload may also change while its state holds (the
    // pull-request card fills `card.result`): the handle's blockChanged(block) absorbs it when the handle has one, else
    // the card is rebuilt. A builder that throws falls back to the built-in card; the entry keeps the builder
    // (`custom`) and the payload (`rev`), so the fallback is not retried on every render.
    const custom = registeredCardBuilder(block);
    // A handle with statesInPlace takes a state change through blockChanged too, so its element and the
    // focus stay; its revision covers the block, not only its card.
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
    // A command card is built in the mode the gate gives; a changed mode rebuilds it (the dispose below clears its ticker).
    const sumStale = isCommand && cached && cached.sum !== summariesOn();
    // Ask's draft cards also change with the cards AROUND them (a newer draft of the key replaces one): rebuilt when
    // what they show changes, not only their state.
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
    try { if (c.cancelAnim) c.cancelAnim(); } catch { /* ignore */ }
    try { if (c.dispose) c.dispose(); } catch { /* a dead mount never breaks a render */ }
  }
  /** Drop cached card elements whose block is gone (keep = the live ids), or every one. */
  function pruneCardEls(keep = null) {
    if (!st.cardEls) return;
    for (const [id, c] of st.cardEls) {
      if (keep && keep.has(id)) continue;
      disposeCardEntry(c);
      st.cardEls.delete(id);
    }
  }
  /** After a flush: measure the attached graph hosts once per width (jsdom: 0 ⇒ the 702 default) and start a pending build animation.
   *  A width change DURING a build lands it first: view.relayout re-creates the wire paths, which would drop their `is-hid`
   *  mid-choreography (measured) — so cancel() (which lands everything) runs before the relayout. A canvas well
   *  (`handle.well`) never moves a node or rewrites a wire on relayout: its build keeps running. */
  function relayoutCards() {
    if (!st.cardEls) return;
    for (const c of st.cardEls.values()) {
      if (!c.handle || !c.el.isConnected) continue;
      // A built-in handle measures its graph host; an extension card's handle has no `parts` — its element then.
      const w = (c.handle.parts ? (c.handle.parts.graph && c.handle.parts.graph.clientWidth) : c.el.clientWidth) || 0;
      if (w !== c.lastW) {
        if (c.cancelAnim && !c.handle.well) { try { c.cancelAnim(); } catch { /* ignore */ } c.cancelAnim = null; }
        c.lastW = w;
        if (typeof c.handle.relayout === 'function') c.handle.relayout(w);
      }
      // A canvas well's description footers fill in once the library behind them loads (ask-composer-cards describe):
      // text only — the footer heights are fixed, so no card moves and a running build keeps its hidden wires.
      if (st.composerCards && typeof c.handle.setDescriptions === 'function' && c.descAt !== st.composerCards.describedAt()) {
        c.descAt = st.composerCards.describedAt();
        c.handle.setDescriptions(st.composerCards.describe);
      }
      if (c.animate) { c.animate = false; c.cancelAnim = playAssembly(c.handle, { win, onDone: () => { c.cancelAnim = null; } }); }
    }
  }

  /** True while a card whose graph well shows description footers is in the column (relayoutCards fills them in). */
  function describedGraphShowing() {
    if (!st.cardEls) return false;
    for (const c of st.cardEls.values()) if (c.handle && typeof c.handle.setDescriptions === 'function' && c.el.isConnected) return true;
    return false;
  }

  /** The card that asks before a draft script runs or a saved one is replaced (workflows/card-views.mjs, shared with
   *  the Workflows chat). Its click runs or saves on the server and starts the event turn. */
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

  // ---- command cards (ui/public/ask-command-card.mjs) ------------------------------------------
  /** The gate: the Labs flag and the person's Settings › Chat switch. */
  function summariesOn() { return flagOn('commandSummaries', doc) && summariseCommands() !== false; }
  function stopCommand(sid) {
    return Promise.resolve().then(() => fetch(`/api/terminal/sessions/${encodeURIComponent(sid)}/stop`, { method: 'POST' }))
      .catch(() => { /* the next frame says what happened */ });
  }
  /** One command Ask ran: hydrated once over REST (a reload, a finished block), then live from ask-command frames. */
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
      emitWatch('commands');                                     // the buffered frame's emit could not see this card
    }
    const tid = st.threadId;
    if (!early && tid) {
      fetch(`/api/ask/threads/${tid}/commands/${encodeURIComponent(blockId)}`)
        .then((r) => (r && r.ok ? r.json() : null))
        .catch(() => null)
        .then((view) => {
          if (st.destroyed || st.commands.get(blockId) !== handle) return;
          // A `running` reply may be older than a frame that already landed (even the final one): it only fills an empty card.
          if (view && typeof view.status === 'string') { if (!handle.view || view.status !== 'running') handle.update(view); }
          else if (!handle.view) handle.update({ status: 'done', exitCode: null, tail: '' });   // 404/403: the command, an `ended` pill
          // A reloaded group's words, total and fold (a failure opens it) come from these views too.
          const g = commandGroupOf.get(blockId);
          if (g) paintGroupHead(g);
          emitWatch('commands');                                   // a quiet running command sends no frame after a reload
        });
    }
    // No `handle` here: relayoutCards() measures a graph on cached handles, and this card has none.
    return { el: handle.el, dispose: () => { if (st.commands.get(blockId) === handle) st.commands.delete(blockId); handle.destroy(); } };
  }
  /** An ask-command frame: the card's live state. Never a row change, so it never reaches the model. */
  function applyCommandFrame(view) {
    if (!view || typeof view.blockId !== 'string') return;
    const handle = st.commands.get(view.blockId);
    if (handle) {
      handle.update(view);
      const g = commandGroupOf.get(view.blockId);
      if (g) paintGroupHead(g);
      emitWatch('commands');                                     // after the update: a listener reads runningCommands() now
      return;
    }
    commandFrames.set(view.blockId, view);                  // the turn's card block and the first frames race
    if (commandFrames.size > 50) commandFrames.delete(commandFrames.keys().next().value);
    emitWatch('commands');
  }

  /** The group head's words, live total and fold. */
  function paintGroupHead(g) {
    const handles = g.ids.map((id) => st.commands.get(id) || {});
    const run = handles.find((x) => x.view && x.view.status === 'running');
    g.box.update(handles.map((x) => x.view || null), { live: g.live(), current: run ? run.text || '' : '' });
  }
  /** The flag or the person's switch changed: rebuild the command cards in the other mode. */
  function refreshCommandCards() { if (st.model) { renderTranscript(); scheduleFlush(); } }

  // ---- run lines (run-line-row.mjs; the panel's one-second tick, the run links) ------------------
  const RUN_TICK_MS = 1000;
  /** A `progress` block where no builder is registered (the panel harness): the run's one line, as the app draws it.
   *  Stop reaches the host's run controls (chatDeps.runControls, read at build time). */
  function buildProgressCard(block) {
    const controls = chatDeps && chatDeps.runControls && typeof chatDeps.runControls === 'object' ? chatDeps.runControls : null;
    return buildRunLineCard(block, cardCtx, { controls, runStore, ...(typeof now === 'function' ? { now } : {}) });
  }
  /** The cached cards whose handle takes the panel's run tick (a run's line: the proposal card's, a sequence's, a
   *  progress block's), on screen. */
  function tickedCards() {
    const out = [];
    if (!st.cardEls) return out;
    for (const c of st.cardEls.values()) if (c.handle && typeof c.handle.tick === 'function') out.push(c);
    return out;
  }
  /** The chat's run links moved (a first `state` reveals the pipeline id; a resume moves the live id), or the chat was
   *  loaded again (`hydrate`: a thread load, a reconnect, the page shown again): every run line takes them. */
  function repaintProgressCards({ hydrate = false } = {}) {
    st.runPoked = false;
    for (const c of tickedCards()) {
      if (!c.el.isConnected || typeof c.handle.linkChanged !== 'function') continue;
      try { c.handle.linkChanged(hydrate); } catch (err) { console.warn('[worca] a run line failed to repaint', err); }
    }
  }
  /** The one-second tick of every run line (the row owns no timer): started when a card that takes it is built, ended
   *  when none is left. */
  function ensureRunTick() {
    if (runTick || st.destroyed) return;
    // Bare setInterval, unref'd — the startElapsed() precedent (a jsdom window timer has no unref()).
    runTick = setInterval(onRunTick, RUN_TICK_MS);
    if (runTick && typeof runTick.unref === 'function') runTick.unref();
  }
  function onRunTick() {
    const cards = st.destroyed ? [] : tickedCards();
    if (!cards.length) { if (runTick) { clearInterval(runTick); runTick = null; } return; }
    if (!st.open) return;                                       // the tick idles behind a closed panel; openPage() catches up
    for (const c of cards) {
      // A page hidden by app.js (the `.hidden` class) or a hidden host: no clock to move, no run to read.
      if (!c.el.isConnected || c.el.closest('.hidden, [hidden]')) continue;
      try { c.handle.tick(); } catch (err) { console.warn('[worca] a run line tick failed', err); }
    }
  }

  /** A tool row's name and args. Worca's own tools drop their `mcp__worca__` prefix (list_projects), built-ins keep their name
   *  (Read, Grep). The special cases keep their own args: an MCP registry copy's tool is named `<copy> · <tool>`; a set skill shows
   *  its qualified name (and its args); a script tool its key and outcome — its input is a whole program, so the JSON is worth
   *  nothing there. */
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
    rowEl.dataset.minLevel = 'advanced';            // what the assistant ran, step by step
    rowEl.appendChild(make('span', `ask-tool-dot${block.status === 'running' ? ' is-running' : block.status === 'error' ? ' is-error' : ''}`));
    // The name and the args flow as one text, clamped to two lines by CSS (.ask-tool-target); the hover holds it all.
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
    const level = ctxLevel(block.ctx, block.ctxWindow);             // null without a window: no colour, as before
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

  /** A woken turn's reply that said nothing is not drawn; its cost stays in the chat's totals. Only an assistant row is
   *  touched (a quiet user row hides itself in buildMessage). `prev` is the row before it. A row turns `done` only through a
   *  structural repaint (ask-model finalizeDone, upsertRow), so renderTranscript's row loop, which also refreshes a kept row
   *  in place, is the one caller. */
  function paintRunReply(row, prev) {
    if (!row || row.role !== 'assistant') return;
    const entry = st.rowEls.get(row.id);
    const silent = isSilentRunReply(row, prev);
    if (entry && entry.el.hidden !== silent) entry.el.hidden = silent;
  }
  const isLiveRow = (row) => !!(row && st.model && st.model.live() && st.model.live().messageId === row.id);

  /** The block above the answer: one head line (`Done · 7.4s · 19.8k ctx · $0.05`) over a body holding the tool rows and the
   *  sub-agent section. The body is collapsed by default in every state, live turns included, so nothing jumps when a turn lands;
   *  an open body keeps updating live. The head is a button (aria-expanded, a chevron) only while the body holds rows the current
   *  mode shows — tool rows are Advanced, sub-agents Expert (docs/ui-levels.md) — so a Simple user never gets a toggle that opens
   *  nothing. What is open is kept here (expandedActivity, by message id, like expandedAgents): it outlives the per-frame sync and
   *  a structural repaint.
   *  `update(row)` patches it IN PLACE: the head is re-stated, a tool/agent row already on screen is replaced by its own fresh node,
   *  and a new one is appended into its group. Nothing outside `.ask-activity` is touched, so an ask-label or ask-block frame can no
   *  longer re-create the message around the text being read (which replayed the entry animation on every frame of a turn). */
  function buildActivity(row) {
    const activity = make('div', 'ask-activity');
    let head = make('div', 'ask-activity-head');
    const body = make('div', 'ask-activity-body');
    body.hidden = true;
    activity.append(head, body);
    let cur = row;
    const toolEls = new Map();     // block id → the row currently rendered for it
    const agentEls = new Map();
    let agents = null;             // the .ask-agents section, once the row has one
    let agentsCount = null;

    function renderHead(r, canOpen) {
      const stopped = r.status === 'stopped' || r.status === 'error';
      // A turn still running that no frame has made live yet (a chat loaded mid-turn, before the subscribe replay
      // adopts it) is in progress too: its unfinished row has no duration or cost, and "Done" would be a lie.
      const inFlight = st.model && st.model.inFlight();
      const isLive = isLiveRow(r) || (!stopped && (r.status === 'streaming' || !!(inFlight && inFlight.messageId === r.id)));
      const parts = [];
      // The head names its state in one word — Thinking, Done, or Stopped after — and nothing more while the turn is live:
      // the orb row at the bottom of the message owns the elapsed and the meter, and printing either set twice is the noise
      // this replaced. A turn that ended badly says so instead of Done; nothing else marks a stop. A turn that ended before
      // any result, or within a few ms (a signed-out CLI answers in ~20 ms), has no duration worth printing: plain Stopped,
      // never a dangling "Stopped after" or "Stopped after 0.0s". The rest follows on the same line, dot-separated.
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
    /** Re-render the tracked rows of one kind against `blocks`, in order, inside `host` before `before`. */
    function syncRows(blocks, els, build, host, before) {
      const keep = new Set();
      for (const b of blocks) {
        const fresh = build(b);
        const prev = els.get(b.id);
        if (prev) prev.replaceWith(fresh);      // a block upserts by id: same slot, new node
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
        agents.dataset.minLevel = 'expert';           // per-agent logs (docs/ui-levels.md)
        const cap = make('div', 'ask-agents-cap');
        cap.appendChild(make('span', null, 'Sub-agents'));
        agentsCount = make('span', 'ask-agents-count', '');
        cap.appendChild(agentsCount);
        agents.appendChild(cap);
        body.appendChild(agents);
      }
      // Tool rows go before the sub-agent section, so a tool that lands after the first agent still slots into its own group.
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
        // Rare (the first row lands, the mode changes): the head becomes a button or stops being one.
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

  // The ONE orb: created on first live turn and re-parented into each live row a STRUCTURAL repaint rebuilds (a tool block no
  // longer rebuilds the row — see buildMessage's patch path). Rebuilding it per row would restart the canvas and the sphere
  // would visibly snap back mid-turn.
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
    // ask-usage marks only `meters` dirty, so the row is NOT rebuilt when the
    // numbers move — this runs every flush instead (updateLiveElapsed).
    const rest = [fmtCtx(live.usage && live.usage.ctx), fmtUsd(live.costUsd)].filter(Boolean).join(' · ');
    el.thinkingUsage.textContent = rest ? ` · ${rest}` : '';
    // Thinking · a tool or sub-agent running · writing, as in the Workflows chat. Only once the row is in the page:
    // the orb reads its colour from the canvas's computed `color` (.dot-orb in style.css). A row renderTail builds
    // detached gets its phase at the end of the same flush (updateLiveElapsed).
    const row = rowOf(live.messageId);
    if (el.orb.isConnected) orbs.set(el.orb, turnPhase(live, row && row.blocks));
  }

  /** A card that sits inside the answer where it happened (textAt: the answer's length then — a command card), in block order. */
  function inlineCards(row) {
    return (row.blocks || []).filter((b) => b && b.kind === 'card' && Number.isFinite(b.textAt));
  }
  /** The answer cut at each inline card's offset: one more piece than there are cards (clamped, never backwards). */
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
  /** Render the answer into its pieces: `divs[0]` before the first inline card, `divs[i]` after card i. */
  function renderAnswerInto(divs, row) {
    const isLive = !!(st.model && st.model.live() && st.model.live().messageId === row.id);
    const full = isLive ? st.model.live().text : row.text || '';
    const pieces = answerPieces(full, inlineCards(row).slice(0, divs.length - 1));
    divs.forEach((div, i) => {
      renderAnswerPiece(div, pieces[i] || '', isLive);
      if (i > 0) div.hidden = !(pieces[i] || '').trim();      // no empty gap between two cards, or after the last
    });
  }
  function renderAnswerPiece(div, text, isLive) {
    // Seed the size ladder's clock here, not only in renderAnswerFor: a structural flush repaints answers through
    // renderTranscript (reconciled), which never passes through renderAnswerFor — left at 0, the ladder's wait would be
    // permanently over and the ladder dead.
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
      if (!isLive) renderer.highlight(div); // fire-and-forget; highlight on done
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
  /** The chat links setting changed: every files card on screen is built again in place, since its icons
   *  (Open in panel or Quick look) follow the setting. */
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

  /** What the region BELOW the answer is made of — the notices, the cards, the error line and whether the orb row belongs
   *  here. Rebuilding that region on every frame would re-insert the cards inside the message, and a re-inserted element
   *  replays its OWN entry animation (.ask-wfcard/.ask-rc all carry wr-rise), so it is rebuilt only when this string changes. */
  function tailSignature(row) {
    const parts = [];
    for (const b of row.blocks || []) {
      if (!b) continue;
      if (b.kind === 'notice') parts.push(`n:${b.id ?? ''}:${b.text || ''}:${b.href || ''}`);
      else if (b.kind === 'card') parts.push(`c:${b.id}:${b.state || ''}:${(b.card && b.card.type) || ''}:${b.runId || ''}:${b.error || ''}:${registeredCardBuilder(b) ? registeredRev(b, st.cardEls && st.cardEls.get(b.id) ? st.cardEls.get(b.id).handle : null) : ''}`);
    }
    parts.push(`r:${row.status || ''}:${row.errorMessage || ''}:${row.errorCode || ''}:${isLiveRow(row) ? 1 : 0}`);
    parts.push(`s:${summariesOn() ? 1 : 0}`);   // a mode change rebuilds the command cards
    return parts.join('|');
  }
  /** What an assistant row's answer shows: the live text while it streams, else its status and stored text. */
  function answerKeyOf(r) {
    const live = st.model && st.model.live();
    return live && live.messageId === r.id ? `l:${live.text}` : `d:${r.status || ''}:${r.text || ''}`;
  }
  /** A user/system row's content, to tell a resync's same row from a changed one (null: treat as changed). */
  function shownKeyOf(r) { try { return JSON.stringify(r); } catch { return null; } }

  /** Freeform chat (discord-chat 0.4.0): a user row's chat-context block — the message it replied to, the channel's
   *  recent history and the files left out — as a collapsed <details>. Quoted text is DATA: text nodes only. */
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

  function buildMessage(row) {
    const wrap = make('div', `ask-msg ask-msg-${row.role}`);
    // The model REPLACES a row object on upsert (ask-model upsertRow), so every
    // closure below reads the latest one through this, never the captured `row`.
    let cur = row;
    let patch = null;   // the in-place update for an assistant row; null ⇒ update() rebuilds
    let relevel = null; // re-decides the activity's toggle after a mode change (assistant rows only)
    let renderAnswer = null;
    let retail = null;     // forgets the tail signature, so the next patch re-renders the tail (assistant rows)
    let answerKey = null;  // answerKeyOf() of the answer on screen (assistant rows)
    const shownKey = row.role === 'user' || row.role === 'system' ? shownKeyOf(row) : null;
    if (row.role === 'user') {
      // A synthetic row (a workflow-card event) is a notice, never a bubble — its text is the model-facing event line.
      const synthetic = (row.blocks || []).filter((b) => b && b.kind === 'notice' && b.synthetic);
      if (synthetic.length) {
        // A quiet notice (a scope switch's event turn) shows nothing — the divider and the answered card say it.
        for (const b of synthetic) if (!b.quiet) wrap.appendChild(buildNotice(b));
        if (synthetic.every((b) => b.quiet)) wrap.hidden = true;
      } else {
        // Pinpoint: a message that opens with a blockquote shows it as a quote card above the bubble.
        const { quote, rest } = parseQuotedMessage(row.text || '');
        if (quote) {
          const card = make('div', 'ask-user-quote');
          card.append(make('div', 'ask-user-quote-h', quote.src ? `From ${quote.src}` : 'Quoted'), make('div', 'ask-user-quote-t', quote.text));
          wrap.appendChild(card);
        }
        // Freeform chat: the quoted reply / history a chat message brought, collapsed above the person's own words.
        const chatCtx = (row.blocks || []).find((b) => b && b.kind === 'chat-context');
        if (chatCtx) wrap.appendChild(buildChatContext(chatCtx));
        const bubbleText = quote ? rest : (row.text || '');
        // A chat message with only a reply or files has no words of its own: no empty bubble under its context.
        if (bubbleText || (!quote && !chatCtx)) wrap.appendChild(make('div', 'ask-user-bubble', bubbleText));
        const atts = (row.blocks || []).filter((b) => b && b.kind === 'attachment');
        if (atts.length) {
          const pills = make('div', 'extras-pills ask-user-pills');
          for (const b of atts) pills.appendChild(buildAttachmentPill(b));
          wrap.appendChild(pills);
        }
        // Requirements attach: each attached feature as a card; click opens its frozen snapshot in place.
        const feats = (row.blocks || []).filter((b) => b && b.kind === 'feature' && Number.isInteger(b.seq));
        if (feats.length) {
          const cards = make('div', 'ask-user-features');
          for (const b of feats) cards.appendChild(renderSentFeatureCard(doc, b, { fetchJson: resolveFetch, flagOn: requirementsOn, renderMarkdown: renderFeatureMarkdown }));
          wrap.appendChild(cards);
        }
        // Ask worca beside the page: where the message was sent ("on Run · Diff"), from the server's where block.
        const where = (row.blocks || []).find((b) => b && b.kind === 'where' && typeof b.label === 'string' && b.label);
        if (where) {
          const cap = make('div', 'ask-user-where');
          if (typeof where.icon === 'string' && Object.hasOwn(ICON_NAMES, where.icon)) cap.appendChild(icon(doc, where.icon, 12));
          cap.appendChild(make('span', null, `on ${where.label}`));
          wrap.appendChild(cap);
        }
      }
    } else if (row.role === 'system') {
      // Notices and dividers — and a card worca posted out of turn (a PR fix run's progress card, ui/server/ask-followers.mjs askPrFixRun).
      const shown = (row.blocks || []).filter((b) => b && (b.kind === 'notice' || b.kind === 'divider' || b.kind === 'card'));
      if (shown.length) for (const b of shown) wrap.appendChild(b.kind === 'card' ? buildCard(b) : b.kind === 'divider' ? buildDivider(b) : buildNotice(b));
      else wrap.appendChild(buildNotice({ text: row.text }));
    } else {
      const activity = buildActivity(row);
      wrap.appendChild(activity.el);
      const answer = make('div', 'ask-answer');
      wrap.appendChild(answer);
      // Inline cards (a command card) sit between answer pieces, in the order they happened: [card, piece] per card.
      let inline = [];
      const answerDivs = () => [answer, ...inline.map((x) => x.piece)];
      const groups = new Map();   // a group's first blockId → its box in this message
      /** Consecutive command cards with only blank text between them sit in one group box (summary mode only). */
      const paintGroups = () => {
        const cards = inlineCards(cur);
        // Most streamed tokens land in a message with no command card: stop before any work (renderAnswer runs per token).
        if (!cards.some((b) => b.card && b.card.type === COMMAND_CARD_TYPE)) return;
        const handles = cards.map((b) => (b.card && b.card.type === COMMAND_CARD_TYPE ? st.commands.get(String(b.card.blockId || '')) : null));
        for (const b of cards) if (b.card && b.card.blockId) commandGroupOf.delete(String(b.card.blockId));
        const live = () => !!(st.model && st.model.live() && st.model.live().messageId === cur.id);
        const runs = summariesOn() ? commandRuns(handles.map(Boolean), answerPieces(live() ? st.model.live().text : cur.text || '', cards)) : [];
        // The first renderAnswer runs before renderTail builds `inline`, and a patch can run while `inline` still holds
        // the previous card list: move elements only when `inline` is exactly these cards.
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
            // The box stands where the first card stood; only an out-of-place element moves (keeps scroll, no re-animation).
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
        // A card in no group goes back before its answer piece; a box with no group goes away.
        if (placed) cards.forEach((b, i) => { if (!grouped.has(i) && inline[i].card.parentNode !== wrap) inline[i].piece.before(inline[i].card); });
        for (const [id, box] of groups) if (!kept.has(id)) { box.el.remove(); groups.delete(id); }
      };
      renderAnswer = () => { answerKey = answerKeyOf(cur); renderAnswerInto(answerDivs(), cur); paintGroups(); };
      renderAnswer();
      let tailSig = null;
      retail = () => { tailSig = null; };
      const renderTail = () => {
        const sig = tailSignature(cur);
        if (sig === tailSig) return;
        tailSig = sig;
        const cards = inlineCards(cur);
        // The cards this message already shows, in order, stay where they are: a new card (the next command of a
        // stack) only adds its own element. Rebuilding them all re-inserted every row and group, so each new command
        // replayed the rows' entrance and flashed the group head.
        let keep = 0;
        while (keep < inline.length && keep < cards.length && cards[keep].id === inline[keep].id) keep += 1;
        // Kept in place: a card swaps its element only when buildCard hands back a new one. The old element may already be
        // detached (a command card's dispose removes it), and the same element may sit in a gone row: either way the card goes
        // back before its answer piece.
        for (let i = 0; i < keep; i += 1) {
          const cardEl = buildCard(cards[i], cur);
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
            const card = buildCard(b, cur);
            const piece = make('div', 'ask-answer');
            wrap.append(card, piece);
            return { id: b.id, card, piece };
          }));
          renderAnswer();
        }
        paintGroups();
        for (const b of cur.blocks || []) {
          if (!b) continue;
          if (b.kind === 'notice') wrap.appendChild(buildNotice(b));
          else if (b.kind === 'card' && !Number.isFinite(b.textAt)) wrap.appendChild(buildCard(b, cur));
        }
        if (cur.status === 'error') {
          if (cur.errorCode === 'claude-signed-out' && typeof openEngineSetup === 'function') {
            // The CLI's raw "Not logged in" → one line whose link opens Connect Claude Code.
            const line = make('div', 'ask-error-line', "Claude Code isn't signed in. ");
            const link = make('a', '', 'Sign in…');
            link.href = '#';
            link.addEventListener('click', (e) => { e.preventDefault(); openEngineSetup('claude'); });
            line.appendChild(link);
            wrap.appendChild(line);
          } else {
            // A classified notice (errorClass on the block) IS the explanation — it renders the human line and, at expert,
            // the raw detail in its own expander. The raw line here is only for the unclassified case.
            const classified = (cur.blocks || []).some((b) => b && b.kind === 'notice' && (b.errorClass || isEngineSetupNotice(b)));
            if (!classified) {
              const explained = (cur.blocks || []).some((b) => b && b.kind === 'notice');
              if (cur.errorMessage) wrap.appendChild(make('div', 'ask-error-line', cur.errorMessage));
              else if (!explained) wrap.appendChild(make('div', 'ask-error-line', 'This turn ended with an error.'));
            }
          }
        }
        if (isLiveRow(cur)) {
          wrap.appendChild(ensureThinking());   // last child: the bottom of the message
          el.elapsed = el.thinkingElapsed;      // the ONE live elapsed node
          // Also the adoption path: a thread whose ask-start the ring buffer already evicted goes live without ever passing
          // through startElapsed(); the orb's phase comes from the live turn here, not from a start call.
          updateThinking();
        }
      };
      renderTail();
      // The answer is deliberately NOT re-rendered here: its text only ever moves on `dirty.answer` (renderAnswerFor) or with
      // `dirty.structure`, and replacing its subtree per tool row is exactly what defeated the browser's scroll anchoring
      // mid-turn.
      patch = (row2) => { cur = row2; activity.update(row2); renderTail(); };
      relevel = () => activity.update(cur);
    }
    // A card the row should hold but no longer does. buildCard hands back the cached element (its cache rule
    // still runs: a stale card is rebuilt, once per pass through cardMemo) or a fresh one; either one outside
    // `wrap` means the row must be painted again. A user row renders no cards, so it never asks.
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
        // An assistant row is PATCHED. Rebuilding it handed the column a brand-new `.ask-msg` on every ask-label and every
        // ask-block frame, so the whole message — entry animation, answer subtree and cards — was re-created under the text
        // being read. A user/system row carries nothing live and changes only through a structural repaint (reconciled:
        // refresh), so it still rebuilds.
        if (patch) { patch(row2); return; }
        const fresh = buildMessage(row2);
        wrap.replaceWith(fresh.el);
        st.rowEls.set(row2.id, fresh);
      },
      /** A structural flush refreshes a row it keeps instead of building it again. The element stays in the column, so the
       *  scroll position has nothing to clamp against and a focused control inside stays put. */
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
    // A card element outlives its row entry (it is cached by card id): drop — and dispose — the ones no row carries any more.
    const keep = new Set();
    if (st.model) for (const row of st.model.messages()) for (const b of row.blocks || []) if (b && b.kind === 'card' && b.id != null) keep.add(b.id);
    pruneCardEls(keep);
    const prev = st.rowEls || new Map();
    st.rowEls = new Map();
    const col = el.transcriptCol;
    if (!st.model) { col.replaceChildren(); syncView(); return; }
    // Reconcile by message id. ask-start, ask-done, every ask-message and a resync used to empty the column and
    // build every row again: a focused control lost the focus, and a card laying out mid-rebuild clamped the scroll
    // position to the partial column. A kept row stays connected and is refreshed in place; new rows are built, gone
    // ones removed, and only a row out of order moves.
    const rows = st.model.messages();
    const ids = new Set(rows.map((r) => r.id));
    cardMemo = new Map();
    try {
      for (const [id, entry] of prev) if (!ids.has(id)) entry.el.remove();
      let before = null;
      for (const row of rows) {
        const kept = prev.get(row.id);
        if (kept) {
          kept.refresh(row);                         // a rebuilt user/system row (update) stores its fresh entry itself
          if (!st.rowEls.has(row.id)) st.rowEls.set(row.id, kept);
        } else st.rowEls.set(row.id, buildMessage(row));
        paintRunReply(row, before);                  // a silent woken reply is not drawn
        before = row;
        // The entry animation belongs to a message this transcript has never shown (a row update() rebuilt too). The
        // ledger is written at the END of a flush, not here: see flush().
        if (!st.seenRows.has(row.id)) st.rowEls.get(row.id).el.setAttribute('data-ask-enter', '');
      }
    } finally { cardMemo = null; }
    let at = col.firstChild;
    for (const row of rows) {
      const node = st.rowEls.get(row.id).el;
      if (node === at) at = at.nextSibling;
      else col.insertBefore(node, at);
    }
    while (at) { const next = at.nextSibling; at.remove(); at = next; }   // only row elements live in the column
    syncView();                                      // home ↔ thread: the composer follows the first message
  }

  // ---- one row: found by its message, and its answer while it streams -------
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

  // Streaming answers re-parse the whole accumulated text; the ladder bounds the cost: up to 8,000 characters every flush,
  // above that at most one render per 100 ms, above 32,000 one per 250 ms (measured ≈50 ms/64 KB under jsdom), >200 KB the
  // renderer itself falls back to plain. A live selection inside the answer defers the render to the next flush.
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

  /** The run lines' tick ends; the cached cards go with pruneCardEls(). */
  function destroy() {
    if (runTick) { clearInterval(runTick); runTick = null; }
  }

  return { pruneCardEls, relayoutCards, describedGraphShowing, stopCommand, applyCommandFrame, refreshCommandCards, repaintProgressCards,
    refreshRow, updateThinking, rerenderAnswers, renderTranscript, rowOf, hasSelectionInside, renderAnswerFor, destroy };
}
