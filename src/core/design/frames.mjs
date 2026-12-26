import { createHash } from 'node:crypto';

export const DESIGN_FILE_TEXT_MAX = 262144;

const COMMON_FIELDS = new Set(['type', 'designId', 'buildId', 'seq', 'ts']);
const TERMINAL_AGENT = new Set(['done', 'stopped', 'error', 'interrupted']);
const TERMINAL_BUILD = new Set(['paused', 'done', 'stopped', 'error', 'interrupted']);

export function createFrameEmitter({ designId, buildId, emit, seqStart = 0, now = Date.now,
  setTimer = setTimeout, clearTimer = clearTimeout, throttleMs = 500 }) {
  let seq = seqStart;
  const windows = new Map();

  function stamp(type, fields) {
    const frame = { type, designId, buildId, seq: ++seq, ts: now() };
    for (const [k, v] of Object.entries(fields ?? {})) if (!COMMON_FIELDS.has(k)) frame[k] = v;
    emit(frame);
  }

  function cancel(w) {
    if (w.timer != null) clearTimer(w.timer);
    w.timer = null; w.token = null; w.pending = null;
  }

  function trailing(w, token) {
    if (w.token !== token) return;
    const p = w.pending;
    w.timer = null; w.token = null; w.pending = null;
    if (!p) return;
    w.last = now();
    try { stamp(p.type, p.fields); } catch (err) {
      console.error(`[design] ${p.type} frame for ${designId}/${buildId} not sent: ${err && err.message ? err.message : err}`);
    }
  }

  function throttled(key, type, fields, terminal) {
    const t = now();
    let w = windows.get(key);
    if (!w) { w = { last: null, pending: null, timer: null, token: null }; windows.set(key, w); }
    if (terminal) { cancel(w); w.last = t; stamp(type, fields); return; }
    if (w.timer == null && (w.last == null || t - w.last >= throttleMs)) { w.last = t; stamp(type, fields); return; }
    w.pending = { type, fields };
    if (w.timer != null) return;
    const token = {};
    w.token = token;
    w.timer = setTimer(() => trailing(w, token), Math.max(0, throttleMs - (t - w.last)));
  }

  function build(fields) {
    throttled('build', 'design-build', fields, TERMINAL_BUILD.has(fields?.status));
  }

  function agent(agentId, fields) {
    throttled(`agent:${agentId}`, 'design-agent', Object.assign({ agentId }, fields, { agentId }), TERMINAL_AGENT.has(fields?.status));
  }

  return {
    send(type, fields) {
      if (type === 'design-build') return build(fields);
      if (type === 'design-agent') return agent(fields?.agentId, fields);
      stamp(type, fields);
    },
    build,
    agent,
    file({ path, sectionId, part, rev, text }) {
      const bytes = Buffer.byteLength(text, 'utf8');
      const fields = { path, sectionId, part, rev, sha256: createHash('sha256').update(text, 'utf8').digest('hex'), bytes };
      if (bytes <= DESIGN_FILE_TEXT_MAX) fields.text = text;
      stamp('design-file', fields);
    },
    delta({ agentId, path, sectionId, part, rev, splice }) {
      stamp('design-delta', { agentId, path, sectionId, part, rev, splice });
    },
    flush() {
      for (const w of windows.values()) {
        const p = w.pending;
        cancel(w);
        if (p) { w.last = now(); stamp(p.type, p.fields); }
      }
    },
    lastSeq() { return seq; },
  };
}
