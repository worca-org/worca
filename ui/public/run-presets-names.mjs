import { ENGINES } from '../../src/shared/engine-switch.mjs';
import { HINDSIGHT_NAME, HINDSIGHT_WORKFLOW_ID } from '../../src/shared/hindsight.mjs';
import { AUTO_WORKFLOW_ID, DEFAULT_WORKFLOW_ID, DEFAULT_WORKFLOW_NAME } from '../../src/shared/workflow-capabilities.mjs';

export const AUTO_WORKFLOW_LABEL = 'Auto workflow';
export const WORKFLOW_REMOVED_LABEL = 'Workflow removed';
export const UNKNOWN_ENGINE_LABEL = 'Unknown engine';
const BUILTIN_WORKFLOW_NAMES = Object.freeze({ [DEFAULT_WORKFLOW_ID]: DEFAULT_WORKFLOW_NAME, [HINDSIGHT_WORKFLOW_ID]: HINDSIGHT_NAME });

export function workflowNamesFrom(list) {
  if (!Array.isArray(list)) return null;
  const names = {};
  for (const w of list) if (w && w.id) names[w.id] = String(w.name || '').trim() || 'Untitled workflow';
  return names;
}

export function presetWorkflowName(workflowId, names) {
  const id = workflowId || DEFAULT_WORKFLOW_ID;
  if (id === AUTO_WORKFLOW_ID) return { text: AUTO_WORKFLOW_LABEL, removed: false };
  if (names && Object.hasOwn(names, id)) return { text: names[id], removed: false };
  if (Object.hasOwn(BUILTIN_WORKFLOW_NAMES, id)) return { text: BUILTIN_WORKFLOW_NAMES[id], removed: false };
  return names ? { text: WORKFLOW_REMOVED_LABEL, removed: true } : null;
}

export function presetEngineName(engine) {
  const e = engine || 'claude';
  return Object.hasOwn(ENGINES, e) ? ENGINES[e].label : UNKNOWN_ENGINE_LABEL;
}

export function presetSetupSummary(setup, names) {
  const workflow = presetWorkflowName(setup && setup.workflowId, names);
  const engine = presetEngineName(setup && setup.engine);
  return { workflow, engine, text: workflow ? `${workflow.text} · ${engine}` : engine };
}

export function presetSavedNote(setup, names, { projectDefault = false } = {}) {
  const { workflow, engine } = presetSetupSummary(setup, names);
  const wf = workflow ? `${workflow.text}${projectDefault ? " (this project's default)" : ''} · ` : '';
  return `Saved: ${wf}${engine}, guardrails, agents, loops, branches, Away mark, opt-outs. Never saved: title, prompt, Markdown, extra files, new branch name.`;
}
