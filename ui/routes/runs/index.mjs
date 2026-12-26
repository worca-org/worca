import * as m_runs_control from './control.mjs';
import * as m_runs_run_groups from './run-groups.mjs';
import * as m_runs_run_sequences from './run-sequences.mjs';
import * as m_runs_runs from './runs.mjs';
import * as m_runs_artifacts from './artifacts.mjs';
import * as m_runs_run_tasks from './run-tasks.mjs';
import * as m_runs_labels_and_tags from './labels-and-tags.mjs';
import * as m_runs_folder_apply from './folder-apply.mjs';
import * as m_runs_checkout_and_actions from './checkout-and-actions.mjs';
import * as m_runs_publish from './publish.mjs';
import * as m_runs_drain_and_budget from './drain-and-budget.mjs';
import * as m_runs_naming from './naming.mjs';
import * as m_runs_report from './report.mjs';
import * as m_runs_rerun from './rerun.mjs';
export const SEGMENTS = Object.freeze([
  Object.freeze([m_runs_control, m_runs_run_groups, m_runs_run_sequences, m_runs_runs, m_runs_artifacts, m_runs_run_tasks, m_runs_labels_and_tags, m_runs_folder_apply, m_runs_rerun]),
  Object.freeze([m_runs_checkout_and_actions, m_runs_publish, m_runs_drain_and_budget, m_runs_naming]),
  Object.freeze([]),
  Object.freeze([]),
  Object.freeze([m_runs_report]),
]);
