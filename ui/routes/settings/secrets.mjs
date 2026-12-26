import { worcaHome } from '../../../src/core/projects.mjs';
import { vaultUnavailableHere } from '../../../src/core/secrets/place.mjs';
import { noteLastStatus } from '../../../src/core/secrets/last-status.mjs';
import { migrateSecretsIfEnabled, vaultInUse } from '../../../src/core/secrets/flag.mjs';
import { secretVaultSettingOn, setSecretVaultEnabled, settingsToChange } from '../../../src/core/settings.mjs';
import { KEPT_IN_FILES_TEXT, totalOf } from '../../../src/shared/secret-vault-view.mjs';
import { sendError } from '../http.mjs';

let cachePromise = null;
let failedCheck = null;

export const STORE_CHECK_MESSAGE = 'the OS key store did not pass its write and read check; nothing was moved';

export function noteStoreCheck(result) {
  if (result?.state === 'skipped' && result.code) failedCheck = { state: result.reason === 'locked' ? 'locked' : 'unavailable', code: result.code };
  else if (result?.state === 'done') failedCheck = null;
}

const overlaid = (status) => (failedCheck
  ? { ...status, state: failedCheck.state, reason: 'store-check', message: STORE_CHECK_MESSAGE, code: failedCheck.code }
  : status);

function cacheFor(probe) {
  const create = () => Promise.all([import('../../../src/core/secrets/status.mjs'), import('../../../src/core/secrets/settings-vault.mjs')])
    .then(([{ createStatusCache, secretsStatus }, { settingsVaultStore }]) => createStatusCache({
      probe: probe ?? (async () => secretsStatus({ store: await settingsVaultStore() })),
    }));
  if (probe) return (cachePromise = create());
  cachePromise ??= create().catch((err) => { cachePromise = null; throw err; });
  return cachePromise;
}

const fallback = () => ({
  backend: 'none', label: 'No OS key store', state: 'unavailable', vault: 'unknown',
  reason: 'store-unavailable', message: 'no OS key store is available for the Worca vault', checkedAt: new Date().toISOString(),
});

const NOTICE_AGENT_TEXT = 'Acknowledge this message in your own browser, not from an agent.';
const NOTICE_FAILED = 'The message about moved secrets could not be read.';
const ID_RE = /^[0-9a-f]{16}$/;

const ACT_AGENT_TEXT = 'Change the secret vault in your own browser, not from an agent.';
function refuseAction(ctx, req, res, { confirm = false } = {}) {
  if (ctx.agentMayBeCaller(req)) { res.status(403).json({ error: ACT_AGENT_TEXT, code: 'VAULT_AGENT_BLOCKED' }); return true; }
  if (!ctx.teamOriginOk(req, res)) return true;
  if (!req.is('application/json')) { res.status(415).json({ error: 'send the body as application/json', code: 'JSON_REQUIRED' }); return true; }
  if (confirm && req.body?.confirm !== true) { res.status(400).json({ error: 'confirm the action first', code: 'CONFIRM_REQUIRED' }); return true; }
  if (vaultUnavailableHere(process.env)) { res.status(409).json({ error: 'The secret vault is not available in a container.', code: 'VAULT_CONTAINER' }); return true; }
  return false;
}

const VAULT_OFF_ERROR = 'The secret vault is off. Turn it on first.';

async function statusNow(ctx) {
  const enabled = secretVaultSettingOn();
  const moves = ctx.DEPLOYMENT === 'local';
  if (vaultUnavailableHere(process.env)) {
    const { containerStatus } = await import('../../../src/core/secrets/status.mjs');
    return { ...containerStatus(), enabled, moves, counts: { vault: {}, files: {} } };
  }
  const inUse = vaultInUse();
  let status;
  try {
    status = inUse ? await (await cacheFor()).refresh() : (await import('../../../src/core/secrets/status.mjs')).offStatus();
  } catch { status = fallback(); }
  let counts = { vault: {}, files: {} };
  let settingsKeys = true;
  try {
    const summary = await import('../../../src/core/secrets/summary.mjs');
    counts = summary.secretCounts({ home: worcaHome() });
    settingsKeys = summary.settingsKeysHere({ home: worcaHome() });
  } catch {}
  const shown = inUse ? overlaid(status) : status;
  noteLastStatus(shown);
  return { ...shown, enabled, moves, settingsKeys, counts };
}

export function register(app, ctx) {
  app.get('/api/secrets/status', async (_req, res) => {
    res.set('Cache-Control', 'no-store').json(await statusNow(ctx));
  });

  app.post('/api/secrets/check', async (req, res) => {
    try {
      if (refuseAction(ctx, req, res)) return undefined;
      if (!vaultInUse()) return res.status(409).json({ error: VAULT_OFF_ERROR, code: 'VAULT_OFF', status: await statusNow(ctx) });
      const { checkOsStore } = await import('../../../src/core/secrets/status.mjs');
      const { VAULT_MESSAGES } = await import('../../../src/core/secrets/refs.mjs');
      const r = await checkOsStore();
      if (r.ok) noteStoreCheck({ state: 'done' });
      return res.json({ ok: r.ok, label: r.label, ...(r.ok ? {} : { message: VAULT_MESSAGES[r.code] ?? STORE_CHECK_MESSAGE }), status: await statusNow(ctx) });
    } catch {
      return res.status(500).json({ error: 'The key store could not be checked.' });
    }
  });

  app.post('/api/secrets/enable', async (req, res) => {
    try {
      if (refuseAction(ctx, req, res, { confirm: true })) return undefined;
      settingsToChange();
      const { checkOsStore } = await import('../../../src/core/secrets/status.mjs');
      const check = await checkOsStore();
      if (!check.ok) {
        noteStoreCheck({ state: 'skipped', reason: check.code === 'store-locked' ? 'locked' : 'unavailable', code: 'store-check' });
        return res.status(409).json({ error: `${check.label} did not pass its write and read check, so nothing was moved.`, code: 'STORE_CHECK', status: await statusNow(ctx) });
      }
      const turnedOn = !secretVaultSettingOn();
      if (turnedOn) await setSecretVaultEnabled(true);
      const r = await migrateSecretsIfEnabled({ reason: 'ui', deployment: ctx.DEPLOYMENT, log: () => {} });
      if (r.reason === 'deployment') {
        noteStoreCheck({ state: 'done' });
        const status = await statusNow(ctx);
        const left = totalOf(status.counts.files);
        return res.json({ ok: true, moved: 0, left, ...(left ? { note: KEPT_IN_FILES_TEXT } : {}), status });
      }
      noteStoreCheck(r);
      const moved = Object.values(r.moved || {}).reduce((a, b) => a + b, 0);
      if (r.state !== 'done') {
        const why = r.state === 'busy' ? 'Another Worca process is moving the keys. Try again in a minute.' : 'The keys were not moved. They keep working from their files.';
        return res.status(409).json({ error: turnedOn ? `The vault is on for new keys. ${why}` : why, code: 'MOVE_' + String(r.state).toUpperCase(), status: await statusNow(ctx) });
      }
      return res.json({ ok: true, moved, left: r.left, status: await statusNow(ctx) });
    } catch (err) {
      if (err?.code === 'JSON_UNREADABLE') return sendError(res, err);
      return res.status(500).json({ error: 'The keys could not be moved. They keep working from their files.' });
    }
  });

  app.post('/api/secrets/reset', async (req, res) => {
    try {
      if (refuseAction(ctx, req, res, { confirm: true })) return undefined;
      if (!vaultInUse()) return res.status(409).json({ error: VAULT_OFF_ERROR, code: 'VAULT_OFF', status: await statusNow(ctx) });
      const { resetVault } = await import('../../../src/core/secrets/status.mjs');
      const r = await resetVault({ confirm: async () => true });
      if (r.outcome === 'refused') return res.status(409).json({ error: r.reason === 'readable' ? 'The vault can be read, so there is nothing to reset.' : 'The vault cannot be reset right now.', code: 'RESET_REFUSED', status: await statusNow(ctx) });
      return res.json({ ok: true, outcome: r.outcome, status: await statusNow(ctx) });
    } catch {
      return res.status(500).json({ error: 'The vault could not be reset.' });
    }
  });

  app.get('/api/secrets/notice', async (_req, res) => {
    try {
      const { readNotice } = await import('../../../src/core/secrets/notice.mjs');
      const n = readNotice({ home: worcaHome() });
      res.json({ notice: n ? { id: n.id, at: n.at, label: n.label, keys: n.keys, left: n.left } : null });
    } catch {
      res.status(500).json({ error: NOTICE_FAILED });
    }
  });

  app.post('/api/secrets/notice/ack', async (req, res) => {
    try {
      if (ctx.agentMayBeCaller(req)) return res.status(403).json({ error: NOTICE_AGENT_TEXT });
      if (!ctx.teamOriginOk(req, res)) return undefined;
      const id = req.body?.id;
      if (typeof id !== 'string' || !ID_RE.test(id)) return res.status(400).json({ error: 'send the notice id' });
      const { ackNotice } = await import('../../../src/core/secrets/notice.mjs');
      return res.json({ ok: true, cleared: await ackNotice({ home: worcaHome(), id }) });
    } catch {
      return res.status(500).json({ error: 'The message could not be acknowledged.' });
    }
  });
}

export function startSecretsProbe({ log = (m) => console.log(m), probe } = {}) {
  const say = (line) => { try { log(line); } catch {} };
  if (vaultUnavailableHere(process.env)) { say('[worca-ui] secrets: not available in a container'); return undefined; }
  if (!vaultInUse()) {
    say('[worca-ui] secrets: the vault is off');
    import('../../../src/core/secrets/status.mjs').then(({ offStatus }) => noteLastStatus(offStatus())).catch(() => {});
    return undefined;
  }
  cacheFor(probe)
    .then((c) => c.refresh())
    .then((s) => { noteLastStatus(overlaid(s)); return s; })
    .then((s) => `[worca-ui] secrets: ${s.label} (${overlaid(s).state})`, () => '[worca-ui] secrets: No OS key store (unavailable)')
    .then(say);
  return undefined;
}
