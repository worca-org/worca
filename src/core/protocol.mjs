import { join } from 'node:path';

export {
  SEVERITIES, BLOCKING, normalizeSeverity, hasBlocking, blockingIssues,
} from '../shared/graph/verdict.mjs';
import { BLOCKING, normalizeSeverity, stoppedOf } from '../shared/graph/verdict.mjs';
import { normalizeReviewChecklist } from '../shared/review/checklist.mjs';
import { readRegularText } from './regular-file.mjs';

function asString(value) {
  if (value === null || value === undefined) return '';
  return String(value);
}

export function fencedBlocks(text, max = Infinity) {
  const out = [];
  let open = text.indexOf('```');
  while (open >= 0 && out.length < max) {
    const close = text.indexOf('```', open + 3);
    if (close < 0) break;
    out.push(text.slice(open + 3, close).replace(/^(?:json|JSON)/, '').trim());
    open = text.indexOf('```', close + 3);
  }
  return out;
}

export const outerBraces = (s) => { const a = s.indexOf('{'); const b = s.lastIndexOf('}'); return a >= 0 && b > a ? s.slice(a, b + 1) : null; };

export function safeParseJson(text) {
  if (text === null || text === undefined) return null;
  let raw = String(text).trim();
  if (!raw) return null;

  const direct = tryParse(raw);
  if (direct !== undefined) return direct;

  const [fence] = fencedBlocks(raw, 1);
  if (fence) {
    const inner = tryParse(fence);
    if (inner !== undefined) return inner;
    raw = fence;
  }

  const balanced = extractFirstBalanced(raw);
  if (balanced !== null) {
    const parsed = tryParse(balanced);
    if (parsed !== undefined) return parsed;
  }

  return null;
}

function tryParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

function extractFirstBalanced(text) {
  const startIdx = firstIndexOfEither(text, '{', '[');
  if (startIdx === -1) return null;

  const open = text[startIdx];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === open) {
      depth++;
    } else if (ch === close) {
      depth--;
      if (depth === 0) {
        return text.slice(startIdx, i + 1);
      }
    }
  }
  return null;
}

function firstIndexOfEither(text, a, b) {
  const ia = text.indexOf(a);
  const ib = text.indexOf(b);
  if (ia === -1) return ib;
  if (ib === -1) return ia;
  return Math.min(ia, ib);
}

const MAX_CLARIFY_QUESTIONS = 8;
const MAX_CLARIFY_OPTIONS = 4;

export function scaleConfidence(values) {
  let clamped = values.map((v) => (v > 0 ? v : 0));
  if (!clamped.every(Number.isFinite)) return null;
  let sum = clamped.reduce((a, b) => a + b, 0);
  if (!(sum > 0)) return null;
  if (!Number.isFinite(sum * 100)) {
    const max = Math.max(...clamped);
    clamped = clamped.map((v) => v / max);
    sum = clamped.reduce((a, b) => a + b, 0);
  }
  const out = clamped.map((v) => Math.floor((v * 100) / sum));
  let top = 0;
  for (let i = 1; i < clamped.length; i++) if (clamped[i] > clamped[top]) top = i;
  out[top] += 100 - out.reduce((a, b) => a + b, 0);
  return out;
}

export function normalizeClarify(data) {
  if (!data || typeof data !== 'object') return { questions: [] };
  const list = Array.isArray(data.questions) ? data.questions : [];
  const questions = [];
  for (let i = 0; i < list.length; i++) {
    const q = list[i];
    if (!q || typeof q !== 'object') continue;
    let id = asString(q.id).trim() || `q${i + 1}`;
    for (let n = 2; questions.some((x) => x.id === id); n++) id = `${asString(q.id).trim() || `q${i + 1}`}_${n}`;
    const question = asString(q.question).trim();
    if (!question) continue;
    const raw = Array.isArray(q.options) ? q.options.map(asString) : [];
    const conf = Array.isArray(q.confidence) && q.confidence.length === raw.length
      && q.confidence.every((c) => typeof c === 'number' && Number.isFinite(c))
      ? q.confidence : null;
    const pairs = raw.map((o, k) => ({ o: o.trim(), c: conf ? conf[k] : 0 }))
      .filter((p) => p.o)
      .slice(0, MAX_CLARIFY_OPTIONS);
    const options = pairs.map((p) => p.o);
    const out = { id, question, options, allowFreeText: true };
    const scaled = conf && options.length ? scaleConfidence(pairs.map((p) => p.c)) : null;
    if (scaled) {
      out.confidence = scaled;
      const pick = asString(q.recommended).trim();
      let best = 0;
      for (let k = 1; k < scaled.length; k++) if (scaled[k] > scaled[best]) best = k;
      out.recommended = options.includes(pick) ? pick : options[best];
    }
    questions.push(out);
  }
  return { questions: questions.slice(0, MAX_CLARIFY_QUESTIONS) };
}

export async function readClarify(pipelineDir) {
  const file = join(pipelineDir, 'clarify.json');
  let text;
  try {
    text = await readRegularText(file);
  } catch {
    return { questions: [] };
  }
  const parsed = safeParseJson(text);
  return normalizeClarify(parsed);
}

export async function readQuestionsFile(absPath) {
  let text;
  try {
    text = await readRegularText(absPath);
  } catch {
    return { questions: [], malformed: false };
  }
  const parsed = safeParseJson(text);
  if (parsed === null) return { questions: [], malformed: true };
  return { ...normalizeClarify(parsed), malformed: false };
}

export function classifyAskPayload(data) {
  if (!data || typeof data !== 'object') return { kind: 'none' };
  if (Array.isArray(data.questions)) return { kind: 'questions', ...normalizeClarify(data) };
  const form = typeof data.form === 'string' ? data.form.trim() : '';
  if (!form) return { kind: 'none' };
  return { kind: 'form', form, data: data.data === undefined ? {} : data.data };
}

export async function readAskFile(absPath) {
  let text;
  try {
    text = await readRegularText(absPath);
  } catch {
    return { kind: 'none', malformed: false };
  }
  const parsed = safeParseJson(text);
  if (parsed === null) return { kind: 'none', malformed: true };
  return { ...classifyAskPayload(parsed), malformed: false };
}

const CLOSED_STATUSES = new Set(['fixed', 'resolved', 'wontfix', 'won\'t fix', 'closed']);
const REJECT_VERDICTS = new Set(['reject', 'rejected', 'fail', 'failed', 'changes_requested', 'request_changes', 'blocked']);

export function normalizeReview(data) {
  if (!data || typeof data !== 'object') return { issues: [], summary: '' };
  const issues = [];
  const closed = [];
  for (const issue of normalizeIssueList(data.issues, true)) {
    if (issue.status) closed.push(issue);
    else issues.push(issue);
  }
  const word = asString(data.verdict).trim().toLowerCase().replace(/[\s-]+/g, '_');
  const openBefore = Number.isInteger(data.openBefore) && data.openBefore >= 0 ? data.openBefore : null;
  const backed = word === 'request_changes' && openBefore !== null && openBefore >= 1;
  if (REJECT_VERDICTS.has(word) && !backed && !issues.some((i) => BLOCKING.has(i.severity))) {
    issues.push({ severity: 'major', title: `Verdict "${asString(data.verdict).trim()}" with no blocking issue listed`,
      detail: asString(data.summary).trim(), location: '' });
  }
  const fixed = normalizeIssueList(data.fixed);
  const checklist = normalizeReviewChecklist(data.checklist);
  const stopped = stoppedOf(data.stopped);

  const verdictWord = word === 'comment' ? 'comment' : (word === 'request_changes' || word === 'changes_requested' ? 'request_changes' : '');
  const score = typeof data.score === 'number' && Number.isFinite(data.score) && data.score >= 0 && data.score <= 100
    ? Math.round(data.score) : null;
  return { issues, summary: asString(data.summary).trim(),
    ...(stopped ? { stopped } : {}),
    ...(fixed.length ? { fixed } : {}), ...(checklist ? { checklist } : {}), ...(closed.length ? { closed } : {}),
    ...(verdictWord ? { verdict: verdictWord } : {}), ...(score !== null ? { score } : {}),
    ...(openBefore !== null ? { openBefore } : {}),
    ...(data.ownText === true ? { ownText: true } : {}) };
}

function normalizeIssueList(list, withStatus = false) {
  const out = [];
  for (const it of Array.isArray(list) ? list : []) {
    if (!it || typeof it !== 'object') continue;
    const issue = {
      severity: normalizeSeverity(it.severity),
      title: asString(it.title).trim(),
      detail: asString(it.detail).trim(),
      location: asString(it.location).trim(),
    };
    const status = asString(it.status).trim().toLowerCase();
    if (typeof it.comment === 'string' && it.comment.trim()) issue.comment = it.comment;
    out.push(withStatus && CLOSED_STATUSES.has(status) ? { ...issue, status } : issue);
  }
  return out;
}

export async function readReview(jsonPath) {
  let text;
  try {
    text = await readRegularText(jsonPath);
  } catch {
    return { issues: [], summary: '' };
  }
  return normalizeReview(safeParseJson(text));
}
