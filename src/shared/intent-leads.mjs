import { isAnswererLead } from './answerer.mjs';

export const INTENT_LEADS = Object.freeze({
  run: 'Propose a pipeline run for this task.',
  shape: 'Shape this task first: propose a run with `shape`.',
  workflow: 'Build a workflow from this description.',
  schedule: 'Propose a scheduled run for this.',
  track: 'Track this run here.',
  diff: 'Explain what this run changed.',
  script: 'Write a script for this.',
  away: 'Turn Away mode on now.',
  metrics: 'Show my team metrics.',
  model: 'Help me add this model.',
  workspace: 'Create a new workspace.',
  remember: 'Remember this.',
  tasks: 'Find tasks in my trackers.',
});
const LEADS = new Set(Object.values(INTENT_LEADS));
const WORKFLOW_LEAD = /^Propose a pipeline run of workflow \S+ \(".*"\) for this task\.$/;

export const SHAPE_ROLE_PREFIX = 'Asking as: ';
const ROLE_LINE = /^Asking as: ([a-z]+)\.$/;

export function shapeRoleLine(key) {
  if (!isAnswererLead(key)) throw new TypeError(`shapeRoleLine: not a lead key: ${String(key)}`);
  return `${SHAPE_ROLE_PREFIX}${key}.`;
}

export function parseShapeRoleLine(s) {
  const m = typeof s === 'string' ? ROLE_LINE.exec(s) : null;
  return m && isAnswererLead(m[1]) ? m[1] : null;
}

export function splitShapeRole(rest) {
  const cut = rest.indexOf('\n\n');
  const role = parseShapeRoleLine(cut === -1 ? rest : rest.slice(0, cut));
  return role ? { role, text: cut === -1 ? '' : rest.slice(cut + 2) } : null;
}

export function stripIntentLead(text) {
  const s = String(text ?? '');
  const cut = s.indexOf('\n\n');
  const first = cut === -1 ? s : s.slice(0, cut);
  if (!LEADS.has(first) && !WORKFLOW_LEAD.test(first)) return s;
  if (cut === -1) return '';
  const rest = s.slice(cut + 2);
  const role = first === INTENT_LEADS.shape ? splitShapeRole(rest) : null;
  return role ? role.text : rest;
}
