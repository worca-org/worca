import * as m_workspace_map_team_sync from './team-sync.mjs';
import * as m_workspace_map_run_comments from './run-comments.mjs';
import * as m_workspace_map_workspaces from './workspaces.mjs';
import * as m_workspace_map_scan_and_map from './scan-and-map.mjs';
import * as m_workspace_map_runs from './runs.mjs';
import * as m_workspace_map_readiness from './readiness.mjs';
export const SEGMENTS = Object.freeze([
  Object.freeze([m_workspace_map_team_sync, m_workspace_map_run_comments]),
  Object.freeze([m_workspace_map_workspaces, m_workspace_map_scan_and_map, m_workspace_map_runs, m_workspace_map_readiness]),
  Object.freeze([]),
  Object.freeze([]),
  Object.freeze([]),
]);
