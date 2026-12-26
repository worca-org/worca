const STATUS_LABEL = { looking: 'Doing the code look', thinking: 'Interview running', your_turn: 'Interview running', done: 'Interview done', archived: 'Archived' };
const none = '_None yet._';
const bullets = (list) => (list.length ? list.map((s) => `- ${s}`).join('\n') : none);
const from = (x) => (x.source ? ` (from ${x.source})` : '');
const numbered = (list) => (list.length ? list.map((s, i) => `${i + 1}. ${s}`).join('\n') : none);

export function renderSpecMarkdown(f, { targetName = null } = {}) {
  const s = f.spec;
  const target = `**${f.scopeType === 'workspace' ? 'Workspace' : 'Project'}:** ${targetName || f.scopeKey || ''}`;
  const goal = s.goal.text ? `${s.goal.text}${s.goal.measure ? `\n\n**Success measure:** ${s.goal.measure}` : ''}` : none;
  return [
    `# ${f.id}: ${f.title}`,
    `${target} · **Status:** ${STATUS_LABEL[f.status] || f.status}`,
    '## Goal', goal,
    '## Actors', bullets(s.actors),
    '## Main flow', numbered(s.flow),
    '## Edge cases', bullets(s.edgeCases),
    '## Business rules', bullets(s.rules),
    '## Out of scope', bullets(s.outOfScope),
    '## Acceptance criteria', s.criteria.length ? s.criteria.map((c) => `- **${c.id}** ${c.text}${from(c)}`).join('\n') : none,
    '## Assumptions', s.assumptions.length ? s.assumptions.map((a) => `- **${a.id}** (${a.status}) ${a.text}${from(a)}`).join('\n') : none,
    '## Open questions', bullets(s.openQuestions),
    '## Description, as first given', f.description.split(/\r?\n/).map((l) => `> ${l}`).join('\n'),
  ].join('\n\n') + '\n';
}

export const TASK_PREAMBLE = 'Build this feature. The acceptance criteria `R-po-<n>` are the definition of done; keep their ids in the plan '
  + 'and the review. Confirmed assumptions are decisions; open ones are guesses the product owner accepted when starting. '
  + 'Rejected assumptions are not to be built.';

export const NOTE_PRECEDENCE = 'Where these instructions conflict with the spec above, follow these instructions for this run.';

export function renderTaskMarkdown(feature, { spec = feature.spec, targetName = null, version = 1, note = null } = {}) {
  const lines = renderSpecMarkdown({ ...feature, spec }, { targetName }).split('\n');
  lines[0] = `# ${feature.id} v${version}: ${feature.title}`;
  const task = `${TASK_PREAMBLE}\n\n${lines.join('\n')}`;
  if (typeof note !== 'string' || !note.trim()) return task;
  return `${task}\n## Extra instructions for this run\n\n${note}\n\n${NOTE_PRECEDENCE}\n`;
}

export const criterionLine = (c, ownKey = null) => `${c.id} ${c.text}${ownKey && c.source === ownKey ? '' : from(c)}`;

export function renderTicketMarkdown(f, { reason = null, exportedOn, criteriaInDescription = true, mentionedFiles = [], ownKey = null } = {}) {
  const s = f.spec;
  const out = [];
  const section = (title, body) => { if (body) out.push(`## ${title}`, body); };
  if (reason) out.push(`Exported before Ready: ${reason}`);
  section('Goal', [s.goal.text, s.goal.measure ? `Measure: ${s.goal.measure}` : ''].filter(Boolean).join('\n\n'));
  section('Actors', s.actors.join(' · '));
  section('Main flow', s.flow.length ? numbered(s.flow) : '');
  section('Business rules', s.rules.length ? bullets(s.rules) : '');
  section('Edge cases', s.edgeCases.length ? bullets(s.edgeCases) : '');
  section('Out of scope', s.outOfScope.length ? bullets(s.outOfScope) : '');
  if (criteriaInDescription) section('Acceptance criteria', s.criteria.length ? bullets(s.criteria.map((c) => criterionLine(c, ownKey))) : '');
  const confirmed = s.assumptions.filter((a) => a.status === 'confirmed');
  section('Confirmed assumptions', confirmed.length ? bullets(confirmed.map((a) => `${a.id} ${a.text}${from(a)}`)) : '');
  section('Files the spec mentions', mentionedFiles.length ? bullets(mentionedFiles) : '');
  out.push(`From Worca ${f.id} · exported ${exportedOn}`);
  return `${out.join('\n\n')}\n`;
}
