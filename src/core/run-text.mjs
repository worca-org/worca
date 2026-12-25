// src/core/run-text.mjs
// The small texts and marks the run harness and its parts share: one line out of an error, a clipped text, the mark on a
// line that came from a program's stderr, and the answer a run with nobody watching gives. It imports no harness code, so
// a part can use it without a cycle.
import { redactHead, redactTail } from './ask/redact.mjs';

/**
 * `attr` marking a log line whose text came from a subprocess's stderr.
 *
 * ONE convention for every subprocess worca spawns — the agent CLI (framed
 * line-by-line by claude-runner), git (`_git`), and graphify. It records the
 * origin CHANNEL, never the severity: each call site keeps the level it already
 * had, because these git/graphify lines are worca's own summaries of a failure,
 * not raw stderr echoes. Frozen and shared: `_log` only reads from `attr`.
 */
export const ERR_STREAM = Object.freeze({ stream: 'err' });

/** The `: <stderr>` suffix for a failed subprocess result, or '' when it said
 *  nothing. runGraphifyUpdate already returns its child's stderr and the log
 *  line used to drop it — tagging a line as stderr-derived while discarding the
 *  stderr would make the tag a lie. Clipped in the middle: a build failure can be verbose, and says why last. */
export function errDetail(res, max = 200) {
  const text = (res?.stderr || '').trim().replace(/\s+/g, ' ');
  return text ? `: ${clipMiddle(text, max)}` : '';
}

/** attr for a log line whose text embeds subprocess output: ERR_STREAM only
 *  when the subprocess actually said something on stderr. A `|| 'exit N'`
 *  fallback carries no stderr bytes — tagging it would make the tag a lie
 *  (the same rule errDetail documents for the text itself). */
export function errStreamAttr(stderrText, extra = null) {
  if (!(stderrText && String(stderrText).trim())) return extra;
  return extra ? { ...extra, ...ERR_STREAM } : ERR_STREAM;
}

export function firstLine(text) {
  if (!text) return '';
  for (const line of String(text).split(/\r?\n/)) {
    const t = line.replace(/^#+\s*/, '').trim();
    if (t) return t;
  }
  return '';
}

/** Collapse whitespace and truncate to n chars with an ellipsis. What is cut is masked first: later no reader could. */
export function clip(text, n) {
  if (!text) return '';
  const s = String(text).replace(/\s+/g, ' ').trim();
  return s.length > n ? redactHead(s, n - 1) + '…' : s;
}

/** clip(), but keeping HEAD and TAIL with an ellipsis between when over budget.
 *  For runner exit details the frame ("claude exited with code N") leads and
 *  the terminal cause sits at the END — the runner tail-caps for that reason —
 *  so a head-only clip discards exactly the cause. Tail gets the larger share. */
export function clipMiddle(text, n) {
  if (!text) return '';
  const s = String(text).replace(/\s+/g, ' ').trim();
  if (s.length <= n) return s;
  const head = Math.floor((n - 1) / 3);
  return redactHead(s, head) + '…' + redactTail(s, n - 1 - head);
}

/** The --yes pick: the agent's recommendation when it is a real option, else the first non-blank option. */
export function autoChoice(q) {
  const opts = (q && Array.isArray(q.options) ? q.options : []).filter((o) => typeof o === 'string' && o.trim());
  if (typeof q?.recommended === 'string' && opts.includes(q.recommended)) return q.recommended;
  return opts[0] || 'auto';
}

/**
 * The answer `--yes` would give an ask, as an `answer()`-valid payload. Night mode uses it
 * as the last-resort fallback in a night-owned `--yes` run, which must never hang. Mirrors
 * the `_ask` auto branch except `workflow`, which uses the shape `sanitizeProposalAnswer`
 * accepts through `answer()`.
 */
export function autoAnswerPayload(q) {
  switch (q?.kind) {
    case 'clarify': case 'questions': return { answers: (q.questions || []).map((x) => ({ id: x.id, choice: autoChoice(x) })) };
    case 'form': return { form: q.form, version: q.version, values: q.autoValues || {} };
    case 'recovery': return { decision: 'pause' };
    case 'workflow': return { decision: 'accept', name: q.workflow?.name, nodes: {} };
    default: return { decision: 'continue' };
  }
}
