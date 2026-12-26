import { NIGHT_ACTOR } from './night/config.mjs';
import { readStepQuestions } from './runs/run-record.mjs';
import { renderAnswers } from './phases.mjs';

export function collectRunAnswers(rows, { nodeId, labelOf } = {}) {
  return (rows || [])
    .filter((r) => r.nodeId !== nodeId && (r.answers?.length || r.formAnswer))
    .map((r) => ({
      nodeId: r.nodeId || '',
      label: labelOf?.(r) || r.agentKey || r.nodeId || 'an earlier step',
      answers: r.answers || [],
      form: r.formAnswer || null,
      auto: r.answeredBy === NIGHT_ACTOR || (!!r.night && typeof r.night === 'object'),
    }));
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
  let out = '\n\n## Answered at other steps of this run — DO NOT ask these again\n\n'
    + 'These are settled. Build on them; do not ask them again, not even in other words.\n';
  let group = null;
  for (const e of entries) {
    if (e.nodeId !== group) out += `\n### ${e.label}\n\n`;
    group = e.nodeId;
    const mark = e.auto ? ' _(chosen automatically by Away mode)_' : '';
    if (e.form) {
      const { form, version, values } = e.form;
      out += `Form \`${form}\` (version ${version})${mark}\n\`\`\`json\n${JSON.stringify(values, null, 2)}\n\`\`\`\n`;
    } else {
      out += e.answers.map((a) => renderAnswers([a]).trimEnd() + mark + '\n').join('');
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
