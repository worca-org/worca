import * as m_history_history from './history.mjs';
import * as m_history_sync from './sync.mjs';
import * as m_history_pull_requests from './pull-requests.mjs';
import * as m_history_branches_and_push from './branches-and-push.mjs';
export const SEGMENTS = Object.freeze([
  Object.freeze([m_history_history, m_history_sync]),
  Object.freeze([m_history_pull_requests, m_history_branches_and_push]),
  Object.freeze([]),
  Object.freeze([]),
  Object.freeze([]),
]);
