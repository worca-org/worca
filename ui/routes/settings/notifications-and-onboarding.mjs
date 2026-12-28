import { engineReadiness, engineSetupStatus, engineCheckAgain } from '../../../src/core/engines/readiness.mjs';
import { buildJobLog } from '../../../src/core/exec-env/build.mjs';
import { execEnvStatuses } from '../../../src/core/exec-env/status.mjs';
import { resolveNightConfig } from '../../../src/core/night/config.mjs';
import { nightLayers } from '../../../src/core/night/effective.mjs';
import { getDb } from '../../../src/core/db.mjs';
import { listNotifications, markAllRead, markRead, resolveNotificationById, resolveNotificationsByIds, unreadCount } from '../../../src/core/notifications.mjs';
import { onboardingStatus } from '../../../src/core/onboarding.mjs';
import { askEngineSetting, assertOnboardingPrefsInput, isSeenOnlyPatch, nightModeHereSince, nightModeHereSinceFor, nightModeSettings, nightModeToggle, nightModeToggleFor, onboardingPrefs, runEngineSetting, setOnboardingPrefs } from '../../../src/core/settings.mjs';
import { errText } from '../../../src/shared/error-text.mjs';
import { badRequest, errorResponse } from '../http.mjs';

export function register(app, ctx) {
app.get('/api/notifications', (req, res) => {
  const scope = typeof req.query.scope === 'string' && req.query.scope ? req.query.scope : 'schedule';
  const flag = (v) => v === '1' || v === 'true';
  res.json({
    notifications: listNotifications({ scope, unread: flag(req.query.unread), problems: flag(req.query.problems), reader: ctx.notifReader(req) }),
    unread: unreadCount(scope, { reader: ctx.notifReader(req) }),
  });
});

app.post('/api/notifications/read-all', (req, res) => {
  const scope = req.body && typeof req.body.scope === 'string' && req.body.scope ? req.body.scope : 'schedule';
  markAllRead(scope, { reader: ctx.notifReader(req) });
  ctx.emitChanged('notifications-changed');
  res.json({ unread: unreadCount(scope, { reader: ctx.notifReader(req) }) });
});

app.post('/api/notifications/:id/read', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id)) return badRequest(res, 'invalid notification id');
  const read = !(req.body && req.body.read === false);
  if (!markRead(id, { read, reader: ctx.notifReader(req) })) return res.status(404).json({ error: 'notification not found' });
  ctx.emitChanged('notifications-changed');
  res.json({ unread: unreadCount('schedule', { reader: ctx.notifReader(req) }) });
});

const RESOLVE_IDS_MAX = 500;
app.post('/api/notifications/resolve', (req, res) => {
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null;
  const ids = body && body.ids;
  if (!body || Object.keys(body).some((k) => k !== 'ids') || !Array.isArray(ids) || !ids.length || ids.length > RESOLVE_IDS_MAX
    || !ids.every((id) => Number.isSafeInteger(id))) return badRequest(res, 'invalid ids');
  const resolved = resolveNotificationsByIds(ids);
  const reader = ctx.notifReader(req);
  if (reader) for (const id of new Set(ids)) markRead(id, { reader });
  ctx.emitChanged('notifications-changed');
  res.json({ ok: true, resolved });
});

app.post('/api/notifications/:id/resolve', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id)) return badRequest(res, 'invalid notification id');
  if (!getDb().prepare('SELECT 1 FROM notifications WHERE id = ?').get(id)) return res.status(404).json({ error: 'No such notice.' });
  const resolved = resolveNotificationById(id);
  const reader = ctx.notifReader(req);
  if (reader) markRead(id, { reader });
  ctx.emitChanged('notifications-changed');
  res.json({ ok: true, resolved });
});

app.get('/api/engines', async (req, res) => {
  res.json({ engines: await engineReadiness({ force: req.query.recheck === '1' }), runEngine: runEngineSetting() || 'claude', chatEngine: askEngineSetting() || 'claude' });
});
app.get('/api/engines/:name/setup', async (req, res) => {
  const status = await engineSetupStatus(req.params.name, { force: req.query.recheck === '1', remoteMode: ctx.REMOTE_MODE });
  if (!status) return res.status(404).json({ error: 'not a chat engine', code: 'NOT_FOUND' });
  res.json(status);
});
app.post('/api/engines/:name/setup', async (req, res) => {
  if (!ctx.terminalSameOrigin(req)) return res.status(403).json({ error: 'Check again only answers pages served by this Worca.', code: 'ENGINE_CHECK_CROSS_ORIGIN' });
  if (ctx.agentMayBeCaller(req)) return res.status(403).json({ error: 'An agent cannot run Check again. Open Worca in your browser.', code: 'ENGINE_CHECK_AGENT_BLOCKED' });
  const status = await engineCheckAgain(req.params.name, { remoteMode: ctx.REMOTE_MODE });
  if (!status) return res.status(404).json({ error: 'not a chat engine', code: 'NOT_FOUND' });
  res.json(status);
});
app.get('/api/exec-envs/status', async (_req, res) => { res.json({ execEnvs: await execEnvStatuses({ mock: ctx.serverMockMode() }) }); });

app.get('/api/away-mode', (req, res) => {
  const raw = typeof req.query.projectDir === 'string' && req.query.projectDir ? req.query.projectDir : null;
  const projectDir = raw ? ctx.resolveProjectDir(raw) : null;
  const user = nightModeSettings() || {};
  const person = ctx.awayPersonOf(req);
  const live = {
    toggle: nightModeToggleFor(person), hereSince: nightModeHereSinceFor(person),
    ...(person ? { perPerson: person, instanceToggle: nightModeToggle(), instanceHereSince: nightModeHereSince() } : {}),
  };
  if (!projectDir) {
    const { config, sources } = resolveNightConfig({ user });
    return res.json({ config, sources, inherited: resolveNightConfig({}), ...live, user, project: null });
  }
  const L = nightLayers(projectDir);
  const { config, sources } = resolveNightConfig(L);
  res.json({ config, sources, inherited: resolveNightConfig({ user: L.user, team: L.team }), ...live, user, project: L.project || {} });
});

app.get('/api/onboarding', async (req, res) => {
  res.json({ ...(await onboardingStatus({ recheck: ctx.isTruthy(req.query.recheck) })), fresh: ctx.isFreshInstall() });
});
const SETUP_FLAG_ERROR = { error: 'setupFinished can only be set to true', code: 'ONBOARDING_BAD_FLAG' };
app.post('/api/onboarding', async (req, res) => {
  const body = req.body || {};
  if ('setupChecked' in body || ('setupFinished' in body && body.setupFinished !== true)) return res.status(400).json(SETUP_FLAG_ERROR);
  try {
    assertOnboardingPrefsInput(body);
    if (!isSeenOnlyPatch(body)) await ctx.pinUiLevel();
    await setOnboardingPrefs(body);
  }
  catch (err) { return badRequest(res, errText(err)); }
  ctx.emitChanged('onboarding-changed');
  try { res.json({ ...(await onboardingStatus()), fresh: ctx.isFreshInstall() }); }
  catch (err) { res.status(500).json({ ...errorResponse(err).body, ...onboardingPrefs() }); }
});
app.get('/api/exec-env/builds/:id', (req, res) => {
  const r = buildJobLog(req.params.id, Number(req.query.since) || 0);
  if (!r) return res.status(404).json({ error: 'build job not found (finished jobs are kept for an hour)', code: 'NOT_FOUND' });
  res.json(r);
});
}
