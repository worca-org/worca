export const READ_ONLY_ASK_TOOLS = Object.freeze([
  'list_projects', 'list_branches', 'list_workflows', 'list_runs', 'list_people', 'get_run', 'get_run_diff',
  'list_run_artifacts', 'read_run_artifact', 'get_run_progress', 'get_run_logs', 'get_step_transcript', 'get_run_timeline', 'list_diff_comments', 'read_attachment', 'list_worktrees',
  'get_team_metrics', 'list_team_metrics_runs', 'get_team_policy', 'get_away_mode',
  'list_memory', 'read_memory', 'list_schedules', 'get_schedule', 'list_schedule_activity', 'preview_schedule',
  'list_task_sources', 'find_tasks', 'get_task', 'list_presets',
  'list_scripts', 'get_script', 'get_canvas', 'get_agent', 'get_workflow',
  'list_models', 'get_providers', 'list_copilot_models', 'list_endpoint_models',
  'get_network_proxy', 'get_project_actions', 'get_workspace_stacks', 'get_run_checkout', 'list_running_actions',
  'list_settings', 'list_blocks',
  'web_search', 'web_fetch', 'read_file', 'grep', 'glob',
]);
const READ_ONLY_SET = new Set(READ_ONLY_ASK_TOOLS);
const READ_ONLY_CLI_TOOLS = new Set(['Read', 'Grep', 'Glob']);

export function mergeSafeBlock(block) {
  if (!block) return true;
  if (block.kind === 'agent') return false;
  if (block.kind !== 'tool') return true;
  const name = String(block.name || '');
  if (READ_ONLY_CLI_TOOLS.has(name)) return true;
  return READ_ONLY_SET.has(name.startsWith('mcp__worca__') ? name.slice('mcp__worca__'.length) : name);
}

export function supersedeSafeBlock(block) {
  return !!block && block.kind !== 'card' && mergeSafeBlock(block);
}
