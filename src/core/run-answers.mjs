import { NIGHT_ACTOR } from './night/config.mjs';
import { readStepQuestions } from './runs/run-record.mjs';
import { renderAnswers } from './phases.mjs';

const NOT_ANSWERED = ' _(not answered: the first option was used, so this is not settled)_';

function latestOnly(entries) {
  const seen = new Set();
  const first = (...parts) => {
    const key = JSON.stringify(parts);
    return !seen.has(key) && !!seen.add(key);
  };
  return entries.reverse().flatMap((e) => {
    if (e.form) return first(e.nodeId, 'form', e.form.form) ? [e] : [];
    const answers = e.answers.filter((a) => first(e.nodeId, 'question', String(a.question || a.id || '').trim()));
    return answers.length ? [{ ...e, answers }] : [];
  }).reverse();
}

export function collectRunAnswers(rows, { nodeId, labelOf } = {}) {
  return latestOnly((rows || [])
    .filter((r) => r.nodeId !== nodeId && (r.answers?.length || r.formAnswer))
    .map((r) => ({
      nodeId: r.nodeId || '',
      label: labelOf?.(r) || r.agentKey || r.nodeId || 'an earlier step',
      answers: r.answers || [],
      form: r.formAnswer ? { ...r.formAnswer, title: r.ask?.title || '' } : null,
      auto: r.answeredBy === NIGHT_ACTOR || (!!r.night && typeof r.night === 'object'),
    })));
}

export function runAnswersPromptBlock(ctx) {
  const all = Array.isArray(ctx?.runAnswers) ? ctx.runAnswers : [];
  const prior = Array.isArray(ctx?.priorAnswers) ? ctx.priorAnswers : [];
  const text = (v) => String(v || '').trim();
  const onPort = (e) => (e.form
    ? Object.entries(e.form.values || {}).every(([field, value]) => prior.some((p) =>
      p.id === field && p.choice === (typeof value === 'string' ? value : JSON.stringify(value))))
    : e.answers.every((a) => prior.some((p) => text(p.question) === text(a.question) && text(p.choice) === text(a.choice))));
  const entries = prior.length ? all.filter((e) => !onPort(e)) : all;
  if (!entries.length) return '';
  return '\n\n## Answered at other steps of this run — DO NOT ask these again\n\n'
    + 'These are settled, unless one is marked as not answered. Build on them; do not ask them again, not even in other words. '
    + 'A form settles only what it was shown for: an approval of another step\'s work does not approve yours, so still ask for your own.\n' + renderRunAnswers(entries);
}

export function renderRunAnswers(entries) {
  let out = '';
  let group = null;
  for (const e of entries) {
    if (e.nodeId !== group) out += `\n### ${e.label}\n\n`;
    group = e.nodeId;
    const mark = e.auto ? ' _(chosen automatically by Away mode)_' : '';
    if (e.form) {
      const { form, version, values, title } = e.form;
      out += `Form \`${form}\` (version ${version})${title ? `: ${title}` : ''}${mark}\n\`\`\`json\n${JSON.stringify(values, null, 2)}\n\`\`\`\n`;
    } else {
      out += e.answers.map((a) => renderAnswers([a]).trimEnd() + (a.defaulted ? NOT_ANSWERED : mark) + '\n').join('');
    }
  }
  return out;
}

export function runAnswersFor(pipelineId, nodeId, agentsByKey) {
  return collectRunAnswers(readStepQuestions(pipelineId), {
    nodeId,
    labelOf: (r) => agentsByKey?.[r.agentKey]?.displayName,
  });
}
