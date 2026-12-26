import { memberRunNumber } from '../shared/run-sequence-words.mjs';

const SUMMARY_MAX = 600;

const FENCE = /^(?:[ \t>]|[-*+][ \t]|\d+[.)][ \t])*(`{3,}(?!.*`)|~{3,})/;
const FENCE_CLOSE = /^[ \t>]*(`{3,}|~{3,})\s*$/;

function beforeOpenFence(text) {
  let open = null;
  let at = 0;
  for (const line of text.split('\n')) {
    const mark = (open ? FENCE_CLOSE : FENCE).exec(line)?.[1];
    if (mark && !open) open = { mark, at };
    else if (mark && mark[0] === open.mark[0] && mark.length >= open.mark.length) open = null;
    at += line.length + 1;
  }
  return open ? text.slice(0, open.at) : text;
}

function cutSummary(text) {
  return beforeOpenFence(String(text || '').trim().slice(0, SUMMARY_MAX).replace(/[\uD800-\uDBFF]$/, '')).trim();
}

export function lastReviewSummary(readExtras, pipelineId) {
  try {
    const last = (readExtras(pipelineId)?.reviews || []).filter((v) => v.kind === 'impl' && v.summary).sort((a, b) => a.cycle - b.cycle).at(-1);
    return last ? last.summary : '';
  } catch { return ''; }
}

export function runSummary(readExtras, pipelineId) {
  return cutSummary(lastReviewSummary(readExtras, pipelineId));
}

export function keptForPr(branch) {
  return !!(branch && branch.feature && branch.branchKept !== false);
}

export function sequencePrHead(members, branchOf) {
  const done = [...(members || [])].filter((m) => m.state === 'done' && m.run && !m.plans).sort((a, b) => a.position - b.position);
  return [...done].reverse().find((m) => keptForPr(branchOf(m.run))) || null;
}

export function sequencePrBody(view, summaries = {}) {
  const members = [...(view.members || [])].filter((m) => !m.plans).sort((a, b) => a.position - b.position);
  const parts = [`This pull request holds the ${members.length} runs of “${view.title}”, each built on the one before.`];
  for (const m of members) {
    parts.push(`## ${memberRunNumber(view, m) ?? m.position}. ${m.title}`);
    const text = m.state === 'skipped' ? 'Skipped.' : cutSummary(summaries && summaries[m.position]);
    if (text) parts.push(text);
  }
  return parts.join('\n\n');
}
