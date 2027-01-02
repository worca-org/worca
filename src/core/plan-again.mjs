import { collectRunAnswers, renderRunAnswers } from './run-answers.mjs';
import { readStepQuestions } from './runs/run-record.mjs';

function openPointLines(index) {
  if (!index?.ok) return [];
  const titles = new Map(index.plans.map((p) => [p.id, p.title]));
  return [...index.sweep.open, ...index.sweep.assumed]
    .map((n) => `- ${titles.has(n.plan) ? `${titles.get(n.plan)}: ` : ''}${n.what}`);
}

export function earlierPlanningBlock(runs, lastIndex) {
  const entries = runs.flatMap((run) => collectRunAnswers(readStepQuestions(run), {
    labelOf: (r) => `Planning run ${run}, ${r.agentKey || r.nodeId || 'a step'}`,
  }).map((e) => ({ ...e, nodeId: `${run}:${e.nodeId}` })));
  const open = openPointLines(lastIndex);
  let out = '';
  if (entries.length) {
    out += '\n\n# Answered in earlier planning runs\n\n'
      + 'This task was planned before, and these questions were answered then. They are settled, unless one is marked as not answered: build on them and do not ask '
      + 'them again, not even in other words, also where the text above still calls one undecided. Where two answers '
      + 'disagree, the later one counts. A form settles only what it was shown for: an approval of the earlier plans does not '
      + 'approve new ones, so still ask for it.\n' + renderRunAnswers(entries);
  }
  if (open.length) {
    out += '\n\n# Left open by the last planning run\n\n'
      + 'Nobody had answered these when it ended: skip one that an answer above settles. Where one still matters and you may ask the person, ask about it before anything else.\n\n'
      + `${open.join('\n')}\n`;
  }
  return out;
}
