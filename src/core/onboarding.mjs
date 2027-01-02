import { getDb } from './db.mjs';
import { countProjects } from './projects.mjs';
import { countWorkspaces } from './workspaces.mjs';
import { listScopes } from './metrics/read.mjs';
import { metricsEvents } from './metrics/sync.mjs';
import { listPolicyScopes } from './policy/sync.mjs';
import { probeClaudeAuth } from './preflight.mjs';
import { cliReady, configuredClaudeBin } from './cli-resolve.mjs';
import { CLAUDE_CLI } from './engines/cli-specs.mjs';
import { onboardingPrefs, setOnboardingPrefs } from './settings.mjs';
import { anyProviderSignedIn } from './provider-signin.mjs';
import { REAL_RUN_SQL } from './real-run.mjs';
import { NO_PROJECT_KEY } from '../shared/no-project.mjs';
import { CLI_COMMANDS } from '../shared/cli-finding.mjs';

export const ONBOARDING_STEPS = Object.freeze([
  'claude', 'project', 'run', 'ask', 'realRun', 'workflows', 'workspace', 'teamMetrics', 'teamPolicy',
]);

export { configuredClaudeBin };

export function claudeReady(bin = configuredClaudeBin(), opts = {}) {
  return cliReady(String(bin || 'claude').trim() || 'claude', CLAUDE_CLI, opts);
}

export async function detectClaude({ recheck = false, ready = claudeReady, probe = probeClaudeAuth } = {}) {
  const claude = ready();
  const answer = claude.ready ? await probe({ bin: configuredClaudeBin(), force: recheck }) : null;
  const auth = answer ? answer.state : null;
  return { ready: claude.ready, bin: claude.bin, hint: claude.hint, auth, connected: claude.ready && auth !== 'signed-out', configDirectory: answer?.configDirectory || null };
}

export async function onboardingStatus({ recheck = false, detect = detectClaude, signedIn = anyProviderSignedIn } = {}) {
  const db = getDb();
  const count = (sql, ...params) => { const row = db.prepare(sql).get(...params); return row ? Number(row.n) : 0; };
  const realRunCount = (excludeKey = null) => count(
    `SELECT COUNT(*) AS n FROM pipelines p WHERE ${REAL_RUN_SQL('p')} AND (? IS NULL OR p.project_key != ?)`, excludeKey, excludeKey);
  const claude = await detect({ recheck });
  const providerSignedIn = (await signedIn({ claudeConnected: claude.connected })).signedIn;
  const teamMetrics = await teamMetricsEnabled();
  let teamPolicy = false;
  try { teamPolicy = !!(await listPolicyScopes()).anyEnabled; } catch {}
  const steps = {
    claude: claude.connected || providerSignedIn,
    project: countProjects() > 0,
    run: realRunCount() > 0,
    realRun: realRunCount(NO_PROJECT_KEY) > 0,
    ask: count("SELECT COUNT(*) AS n FROM ask_messages WHERE role = 'assistant' AND status = 'done'") > 0,
    workflows: count("SELECT COUNT(*) AS n FROM project_config WHERE active_workflow_id IS NOT NULL AND TRIM(active_workflow_id) != ''") > 0,
    workspace: countWorkspaces() > 0,
    teamMetrics,
    teamPolicy,
  };
  const done = ONBOARDING_STEPS.filter((id) => steps[id]).length;
  return { steps, done, total: ONBOARDING_STEPS.length, providerSignedIn, claude: { bin: CLI_COMMANDS.claude, hint: claude.hint, auth: claude.auth, configDirectory: claude.configDirectory }, ...onboardingPrefs() };
}

const TEAM_METRICS_TTL_MS = 60_000;
let teamMetricsMemo = null;
metricsEvents.on('changed', () => { teamMetricsMemo = null; });

export function teamMetricsEnabled({ list = listScopes, now = Date.now } = {}) {
  if (teamMetricsMemo && now() - teamMetricsMemo.at < TEAM_METRICS_TTL_MS) return teamMetricsMemo.promise;
  const memo = { at: now(), promise: null };
  memo.promise = Promise.resolve().then(() => list()).then((s) => !!s?.anyEnabled, () => {
    if (teamMetricsMemo === memo) teamMetricsMemo = null;
    return false;
  });
  teamMetricsMemo = memo;
  return memo.promise;
}

export async function resetWorkspaceGuideIfNoWorkspaces() {
  if (countWorkspaces() > 0) return false;
  if (!onboardingPrefs().workspaceGuideSeen) return false;
  await setOnboardingPrefs({ workspaceGuideSeen: false, guidesSeen: { workspaces: true } });
  return true;
}

export async function ensureSetupMarker({ isFresh }) {
  if (onboardingPrefs().setupChecked) return 'unchanged';
  await setOnboardingPrefs({ setupChecked: true, setupFinished: onboardingPrefs().setupFinished || !isFresh });
  return 'written';
}
