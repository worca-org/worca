import { ENDED_SET } from '../../src/shared/run-status.mjs';

export function createThreadModel({ threadId }) {
  let thread = { id: threadId, title: null, model: null, effort: null, totals: {}, updatedAt: null };
  let rows = [];
  let attachments = [];
  const links = new Map();
  let live = null;
  let inFlight = null;
  let dirty = newDirty();
  let worktrees = [];
  let suggestion = null;
  let staleReply = null;

  function newDirty() {
    return { structure: false, messages: new Set(), blocks: new Map(), answer: new Set(), label: false, meters: false, title: false, runLinks: false, worktrees: false, suggestion: false };
  }

  function rowById(id) {
    for (const r of rows) if (r && r.id === id) return r;
    return null;
  }

  function liveAgentCount() {
    const row = live ? rowById(live.messageId) : null;
    if (!row || !Array.isArray(row.blocks)) return 0;
    let n = 0;
    for (const b of row.blocks) if (b && b.kind === 'agent') n += 1;
    return n;
  }

  function newestAssistant() {
    for (let i = rows.length - 1; i >= 0; i -= 1) if (rows[i] && rows[i].role === 'assistant') return rows[i];
    return null;
  }
  function clearSuggestion() {
    if (!suggestion) return;
    suggestion = null;
    dirty.suggestion = true;
  }

  function upsertRow(message) {
    const i = rows.findIndex((r) => r && r.id === message.id);
    if (i >= 0) {
      if (typeof message.seq !== 'number' && typeof rows[i].seq === 'number') {
        message = { ...message, seq: rows[i].seq };
      }
      if (rows[i].supersededBy && !message.supersededBy) message = { ...message, supersededBy: rows[i].supersededBy };
      rows[i] = message;
    } else {
      const seq = typeof message.seq === 'number' ? message.seq : Infinity;
      const at = rows.findIndex((r) => typeof r.seq === 'number' && r.seq > seq);
      if (at === -1) rows.push(message);
      else rows.splice(at, 0, message);
    }
    dirty.structure = true;
  }

  function markSuperseded(ids, by) {
    for (const id of Array.isArray(ids) ? ids : []) {
      const i = rows.findIndex((r) => r && r.id === id);
      if (i < 0 || rows[i].supersededBy) continue;
      rows[i] = { ...rows[i], supersededBy: by };
      dirty.messages.add(id);
      dirty.structure = true;
    }
  }

  function noteAttachmentBlocks(blocks) {
    for (const b of Array.isArray(blocks) ? blocks : []) {
      if (!b || b.kind !== 'attachment' || typeof b.id !== 'string') continue;
      if (attachments.some((a) => a && a.id === b.id)) continue;
      attachments.push({ id: b.id, name: b.name, bytes: Number.isFinite(b.bytes) ? b.bytes : 0, kind: b.attKind ?? 'text', mime: b.mime ?? null });
    }
  }

  function markBlockDirty(messageId, blockId) {
    if (!dirty.blocks.has(messageId)) dirty.blocks.set(messageId, new Set());
    dirty.blocks.get(messageId).add(blockId);
  }

  function ensureStreamingRow(messageId, base = {}) {
    let row = rowById(messageId);
    if (!row) {
      row = {
        id: messageId, threadId, seq: undefined, role: 'assistant', text: '', blocks: [],
        status: 'streaming', reason: null, model: base.model ?? null, effort: base.effort ?? null,
        usage: null, costUsd: null, durationMs: null, createdAt: base.startedAt ?? null,
      };
      upsertRow(row);
    }
    if (!Array.isArray(row.blocks)) row.blocks = [];
    return row;
  }

  function upsertBlock(row, block) {
    const i = row.blocks.findIndex((b) => b && b.id === block.id);
    if (i >= 0) row.blocks[i] = block;
    else row.blocks.push(block);
  }

  function finalizeDone(row, frame) {
    row.text = frame.text ?? '';
    row.blocks = Array.isArray(frame.blocks) ? frame.blocks : row.blocks;
    row.usage = frame.usage ?? null;
    row.costUsd = frame.costUsd ?? null;
    row.durationMs = frame.durationMs ?? null;
    row.status = frame.status || 'done';
    row.reason = frame.reason ?? null;
    row.model = frame.model ?? row.model;
    if (frame.threadTotals) { thread.totals = frame.threadTotals; }
    live = null;
    inFlight = null;
    dirty.structure = true;
    dirty.messages.add(row.id);
    dirty.answer.add(row.id);
    dirty.meters = true;
    dirty.label = true;
  }

  function applyJobFrame(frame) {
    const existing = rowById(frame.messageId);
    if (existing && ENDED_SET.has(existing.status)) return { dropped: 'terminal-message' };
    if (live && frame.messageId === live.messageId) {
      if (frame.type === 'ask-start' && live.adopted && frame.seq < live.lastSeq) {
        live.lastSeq = frame.seq; live.text = ''; live.spoken = ''; live.adopted = false;
        live.userMessageId = frame.userMessageId ?? live.userMessageId;
        live.startedAt = frame.startedAt ?? live.startedAt;
        live.label = 'Thinking';
        dirty.label = true;
      } else {
        if (frame.seq <= live.lastSeq) return { dropped: 'stale-seq' };
        if (frame.seq > live.lastSeq + 1) return { gap: true };
        live.lastSeq = frame.seq;
      }
    } else if (frame.type === 'ask-start') {
      ensureStreamingRow(frame.messageId, frame);
      live = { messageId: frame.messageId, userMessageId: frame.userMessageId ?? null, label: 'Thinking', startedAt: frame.startedAt ?? null, lastSeq: frame.seq, text: '', spoken: '', usage: null, costUsd: null, estimatedCostUsd: null };
      inFlight = { messageId: frame.messageId };
      dirty.label = true;
      clearSuggestion();
    } else if (!live && inFlight && frame.messageId === inFlight.messageId) {
      ensureStreamingRow(frame.messageId);
      live = { messageId: frame.messageId, userMessageId: null, label: null, startedAt: null, lastSeq: frame.seq, text: '', spoken: '', usage: null, costUsd: null, estimatedCostUsd: null, adopted: true };
    } else {
      return { dropped: 'no-live' };
    }

    const row = ensureStreamingRow(frame.messageId, frame);
    switch (frame.type) {
      case 'ask-start':
        row.model = frame.model ?? row.model;
        row.effort = frame.effort ?? row.effort;
        break;
      case 'ask-label':
        live.label = frame.label;
        dirty.label = true;
        break;
      case 'ask-delta':
        live.text += String(frame.text ?? '');
        dirty.answer.add(frame.messageId);
        break;
      case 'ask-spoken':
        live.spoken += String(frame.text ?? '');
        break;
      case 'ask-block':
      case 'ask-card':
        if (frame.block && frame.block.id != null) {
          upsertBlock(row, frame.block);
          markBlockDirty(frame.messageId, frame.block.id);
          if (frame.type === 'ask-block' && frame.block.kind === 'agent') dirty.meters = true;
        }
        break;
      case 'ask-usage':
        live.usage = frame.usage ?? null;
        live.costUsd = frame.costUsd ?? null;
        live.estimatedCostUsd = Number.isFinite(frame.estimatedCostUsd) ? frame.estimatedCostUsd : null;
        dirty.meters = true;
        break;
      case 'ask-done':
        finalizeDone(row, frame);
        break;
      case 'ask-error':
        row.text = live.text;
        if (Array.isArray(frame.blocks)) row.blocks = frame.blocks;
        row.status = 'error';
        row.errorMessage = frame.message || 'unknown error';
        row.errorCode = frame.code || null;
        live = null;
        inFlight = null;
        dirty.structure = true;
        dirty.messages.add(row.id);
        dirty.answer.add(row.id);
        dirty.label = true;
        dirty.meters = true;
        break;
      default:
        break;
    }
    return { ok: true };
  }

  function suggestionFits(messageId) {
    const last = rows[rows.length - 1];
    return !!last && !live && !inFlight && last.id === messageId && last.role === 'assistant'
      && last.status === 'done' && staleReply !== messageId;
  }

  function applyOutOfTurn(frame) {
    switch (frame.type) {
      case 'ask-title':
        thread.title = frame.title ?? null;
        dirty.title = true;
        return { ok: true };
      case 'ask-message': {
        const m = frame.message;
        if (!m || typeof m.id !== 'string') return { dropped: 'no-live' };
        const reply = newestAssistant();
        if (reply && (m.id === reply.id || !rowById(m.id))) {
          staleReply = reply.id;
          clearSuggestion();
        }
        upsertRow(m);
        noteAttachmentBlocks(m.blocks);
        dirty.messages.add(m.id);
        return { ok: true };
      }
      case 'ask-run-status': {
        if (typeof frame.runId !== 'string') return { dropped: 'no-live' };
        const cur = links.get(frame.runId) || { pipelineId: null, cardId: null, status: null, phase: null };
        links.set(frame.runId, {
          pipelineId: frame.pipelineId ?? cur.pipelineId,
          cardId: frame.cardId ?? cur.cardId,
          status: frame.status ?? cur.status,
          phase: frame.phase ?? cur.phase,
          ...(frame.origin || cur.origin ? { origin: frame.origin ?? cur.origin } : {}),
        });
        dirty.runLinks = true;
        return { ok: true };
      }
      case 'ask-worktrees':
        if (!Array.isArray(frame.worktrees)) return { dropped: 'no-live' };
        worktrees = frame.worktrees.slice();
        dirty.worktrees = true;
        return { ok: true };
      case 'ask-suggestion': {
        const text = typeof frame.text === 'string' ? frame.text.trim() : '';
        if (!text || !suggestionFits(frame.messageId)) return { dropped: 'stale' };
        suggestion = { messageId: frame.messageId, text };
        dirty.suggestion = true;
        return { ok: true };
      }
      case 'ask-superseded':
        if (!Array.isArray(frame.messageIds) || typeof frame.by !== 'string') return { dropped: 'no-live' };
        markSuperseded(frame.messageIds, frame.by);
        return { ok: true };
      case 'ask-engine':
        if (typeof frame.engine !== 'string' || typeof frame.model !== 'string') return { dropped: 'no-live' };
        thread = { ...thread, engine: frame.engine, model: frame.model, effort: typeof frame.effort === 'string' ? frame.effort : thread.effort, sessionId: null };
        if (frame.threadTotals && typeof frame.threadTotals === 'object') { thread.totals = frame.threadTotals; dirty.meters = true; }
        return { ok: true };
      default:
        return { dropped: 'no-live' };
    }
  }

  return Object.freeze({
    threadId,
    load(snapshot) {
      thread = { ...snapshot.thread };
      rows = Array.isArray(snapshot.messages) ? snapshot.messages.slice() : [];
      attachments = Array.isArray(snapshot.attachments) ? snapshot.attachments.slice() : [];
      links.clear();
      for (const l of Array.isArray(snapshot.runLinks) ? snapshot.runLinks : []) {
        links.set(l.runId, { pipelineId: l.pipelineId ?? null, cardId: l.cardId ?? null, status: l.status ?? null, phase: l.phase ?? null, ...(l.origin ? { origin: l.origin } : {}) });
      }
      worktrees = Array.isArray(snapshot.worktrees) ? snapshot.worktrees.slice() : [];
      live = null;
      inFlight = snapshot.inFlight ?? null;
      suggestion = null;
      staleReply = null;
      const last = rows[rows.length - 1];
      const saved = last && typeof last.suggestion === 'string' ? last.suggestion.trim() : '';
      if (saved && suggestionFits(last.id)) suggestion = { messageId: last.id, text: saved };
      dirty = newDirty();
      dirty.suggestion = true;
      dirty.structure = true;
      dirty.title = true;
      dirty.meters = true;
      dirty.runLinks = true;
      dirty.label = true;
      dirty.worktrees = true;
    },
    apply(frame) {
      if (!frame || frame.threadId !== threadId) return { dropped: 'other-thread' };
      if (typeof frame.seq === 'number') return applyJobFrame(frame);
      return applyOutOfTurn(frame);
    },
    takeDirty() {
      const d = dirty;
      dirty = newDirty();
      return d;
    },
    messages() { return rows.some((r) => r && r.supersededBy) ? rows.filter((r) => !(r && r.supersededBy)) : rows; },
    markSuperseded,
    thread() { return thread; },
    totals() {
      const base = thread.totals && typeof thread.totals === 'object' ? thread.totals : {};
      const liveAgents = live ? liveAgentCount() : 0;
      return {
        ...base,
        ...(liveAgents ? { agents: (Number.isFinite(base.agents) ? base.agents : 0) + liveAgents } : {}),
        live: live ? { usage: live.usage, costUsd: live.costUsd, estimatedCostUsd: live.estimatedCostUsd } : null,
      };
    },
    inFlight() { return inFlight; },
    live() { return live; },
    runLinks() { return links; },
    runLinkByPipeline(pipelineId) {
      if (!pipelineId) return null;
      let hit = null;
      for (const [runId, l] of links) if (l.pipelineId === pipelineId) hit = { runId, ...l };
      return hit;
    },
    runLinkForCard(cardId) {
      if (!cardId) return null;
      let hit = null;
      for (const [runId, l] of links) if (l.cardId === cardId) hit = { runId, ...l };
      return hit;
    },
    worktrees() { return worktrees; },
    suggestion() { return suggestion; },
    setWorktrees(list) {
      worktrees = Array.isArray(list) ? list.slice() : [];
      dirty.worktrees = true;
    },
    attachments() { return attachments.map((a) => ({ ...a })); },
    findCard(cardId) {
      for (const r of rows) {
        const b = (r && Array.isArray(r.blocks) ? r.blocks : []).find((x) => x && x.kind === 'card' && x.id === cardId);
        if (b) return { message: r, block: b };
      }
      return null;
    },
    noteLocalUserMessage({ id, text, attachments: atts, createdAt }) {
      clearSuggestion();
      if (rowById(id)) { dirty.messages.add(id); return; }
      const blocks = (Array.isArray(atts) ? atts : []).map((a) => ({ kind: 'attachment', id: a.id ?? null, name: a.name, bytes: a.bytes, attKind: a.attKind ?? 'text', mime: a.mime ?? null }));
      upsertRow({
        id, threadId, seq: undefined, role: 'user', text: String(text ?? ''),
        blocks,
        status: null, reason: null, model: null, effort: null, usage: null, costUsd: null, durationMs: null, createdAt: createdAt ?? new Date().toISOString(),
      });
      noteAttachmentBlocks(blocks);
      dirty.messages.add(id);
    },
  });
}
