import '../src/core/scratch-start.mjs';
import express from 'express';
import { WebSocketServer } from 'ws';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import process from 'node:process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID, timingSafeEqual } from 'node:crypto';

import { preflightNode } from '../src/core/preflight-node.mjs';
import { preflightDeps } from '../src/core/preflight-deps.mjs';
import { runFolderHosting } from '../src/core/preflight-host.mjs';
import {
  createUpdateChecker, fetchNpmLatest, isSourceBuild, parseVersion, createVersionLister, fetchNpmVersions, fakeVersionList, canonicalVersion,
} from '../src/core/update-check.mjs';
import { UPDATE_EXIT_CODE, supervisorMatches, readUpdateRecord, writeUpdateRecord } from '../src/core/ui-update.mjs';
import { isSharedInstall, updateEligibility, probeNpmGlobal, UPDATE_MESSAGES } from '../src/core/update-eligibility.mjs';
import { listNetworkWaitRuns } from '../src/core/runs/run-ownership.mjs';
import { countPipelines } from '../src/core/runs/run-history.mjs';
import { readPipelineStateById } from '../src/core/runs/run-lookup.mjs';
import { appendAuditById } from '../src/core/runs/run-record.mjs';
import { getProjectByFolder, listProjects, normalizeProjectPath, countProjects, worcaHome } from '../src/core/projects.mjs';
import { resumeTargetDirs } from '../src/core/run-resume.mjs';
import { renderIndexHtml, INDEX_THEME_ANCHOR, FLAG_GATES_ANCHOR, SHELL_CSP } from '../src/core/index-html.mjs';
import { lateModules } from '../src/core/page-modules.mjs';
import { gitState, gitAvailable, currentGitState, onGitChange, GIT_MISSING } from '../src/core/git-available.mjs';
import { allFlags, flagEvents, flagEnabled, requireFlag } from '../src/core/flags.mjs';
import { createKeepAwake, countWorking } from '../src/core/keep-awake.mjs';
import {
  updateCheckEnabled, theme as storedTheme, uiLevel as storedUiLevel, setUiLevel, defaultUiLevel, nightModeSettings, nightModeToggle,
  nightModeHereSince, effectiveNetworkWait, networkProxySettings, migrateCorporateProxyFlag, tightenSettingsFileMode, keepAwakeEnabled,
  migrateKeepAwakeFlag, migrateSecretVaultFlag, settingsToChange, onboardingPrefs, settingsProblem, warnSettingsProblem,
} from '../src/core/settings.mjs';
import { markServerProcess } from '../src/core/exec-env/build.mjs';
import { extrasUploadName, uniqueExtrasNames } from '../src/shared/extras-names.mjs';
import { resolveNightConfig } from '../src/core/night/config.mjs';
import { effectiveNightConfig } from '../src/core/night/effective.mjs';
import { nightAnsweredSince } from '../src/core/night/store.mjs';
import { createAwayHoursWatch } from '../src/core/night/hours-watch.mjs';
import {
  ASK_ID_RE, getThread as askGetThread, updateThread as askUpdateThread, appendMessage as askAppendMessage,
  listMessages as askListMessages, findCard as askFindCard, newAskId, supersedeRefusal as askSupersedeRefusal,
} from '../src/core/ask/store.mjs';
import { ASK_LIMITS } from '../src/core/ask/limits.mjs';
import { proseHead } from '../src/core/ask/redact.mjs';
import { mockEnabled } from '../src/core/claude-runner.mjs';
import { startTeamMetricsBackground, metricsEvents } from '../src/core/metrics/sync.mjs';
import { policyEvents, resolveProjectPolicy, listPolicyScopes, startTeamPolicyBackground } from '../src/core/policy/sync.mjs';
import { SETS_API_NOUNS } from '../src/core/mcp/definitions.mjs';
import { seedPolicyMarketplaces } from '../src/core/policy/local.mjs';
import {
  readRemoteAccessConfig, checkRemoteAccessConfig, isRemoteMode, createHostGuard, createIdentityCheck, isInContainer,
  isThisBox, LOCAL_HOSTNAMES, hostnameOf, createPeerGuard, readRouteGateways, watchRelayPeers,
} from '../src/core/remote-access.mjs';
import { identityHeaderTrust } from '../src/core/trusted-proxies.mjs';
import {
  createExtensionPairing, decideExtensionRequest, extensionOrigin, EXTENSION_WS_PROTOCOL, TOKEN_PREFIX,
} from '../src/core/extension-pairing.mjs';
import { detectDeployment } from '../src/core/deployment.mjs';
import { resolveIdentity, sharedNameOf, actorOf, byActor } from '../src/core/identity.mjs';
import { withBillTo } from '../src/core/billing.mjs';
import { agentIdentity } from '../src/core/agent-user.mjs';
import { createPageCapture } from '../src/core/page-capture.mjs';
import { releaseKeptCheckouts } from '../src/core/checkout.mjs';
import { sealBrokerSecret, brokerEnabled, brokerInfo, personSlots } from '../src/core/broker-client.mjs';
import {
  startPlatformHeartbeat, buildHeartbeatBody, dbPipelineCounts, todayCounts, nextScheduledAt, dbWritable, diskNearlyFull,
  HEARTBEAT_INTERVAL_MS,
} from '../src/core/platform-heartbeat.mjs';
import { checkBrokerAtBoot } from '../src/core/broker-boot.mjs';
import { secretFileRefusals } from '../src/core/secret-files.mjs';
import { sealGithubAppKey } from '../src/core/github-app.mjs';
import { modelSlot, missingCredentials, describeMissing } from '../src/core/broker-routing.mjs';
import { syncPluginSlots } from '../src/core/plugin-broker-slots.mjs';
import { isMockEnv } from '../src/core/model-env.mjs';
import { startBridge } from '../src/core/bridge/server.mjs';
import { patchSound } from '../src/core/bridge/provider-ops.mjs';
import { listVoices, soundState } from '../src/core/sound.mjs';
import { speechAssetStore } from '../src/core/speech-assets.mjs';
import { sendStream } from '../src/core/stream-handle.mjs';
import {
  DEFAULT_UI_PORT, UI_TOKEN_HEADER, newUiToken, writeUiInstance, removeUiInstance, uiUrl, keepIdleConnections,
} from '../src/core/ui-instance.mjs';
import { listActiveConversations } from '../src/core/chat/conversations.mjs';
import {
  registerRequirementsRoutes, requirementsChangeNotifier, REQUIREMENTS_UPLOAD_ROUTES, REQUIREMENTS_UPLOAD_JSON_LIMIT, requirementsUploadSlots,
} from '../src/core/requirements/routes.mjs';
import { createRunEventHook, createRunSummary } from '../src/core/requirements/start.mjs';
import { createDesignBuilds } from '../src/core/design/registry.mjs';
import { designCaps } from '../src/core/design/limits.mjs';
import { registerDesignRoutes } from '../src/core/design/routes.mjs';
import { createThumbs } from '../src/core/design/thumb.mjs';
import { createPreviewGate, designPreviewInline, registerPreviewTokenRoute } from '../src/core/design/preview-gate.mjs';
import { previewGrants } from '../src/core/design/preview-grants.mjs';
import { renderPreviewDoc } from '../src/core/design/preview-doc.mjs';
import { getDesign, updateDesign } from '../src/core/design/store.mjs';
import { createRoundReceipts } from '../src/core/design/round-receipts.mjs';
import { createDesignChatActions } from '../src/core/design/chat-actions.mjs';
import { cardStart, createSoundCards } from '../src/core/design/sound-cards.mjs';
import { stageDesignKit } from '../src/core/design/kit.mjs';
import { designWorkDir } from '../src/core/design/paths.mjs';
import { designIdForThread } from '../src/core/design/chat-thread.mjs';
import { listVersions, restoreVersion, snapshotVersion } from '../src/core/design/versions.mjs';
import { drainTimeoutMs } from '../src/core/drain.mjs';
import { scrubGitText } from '../src/core/git-sync.mjs';
import { projectSyncEvents, startProjectSyncBackground } from '../src/core/project-sync.mjs';
import { watchReadiness } from '../src/core/repo-readiness/projects.mjs';
import { graduateAutomations, verifyGithubSignature, recordDelivery } from '../src/core/automations.mjs';
import { azureWebhookItems } from '../src/core/automation-azure.mjs';
import { createPrAutoFinisher, setPrAutoFinisher } from '../src/core/pr-auto-finish.mjs';
import { roundOrigin, nextRound } from '../src/core/run-rounds.mjs';
import { createNetworkWatch, NETWORK_ACTOR } from '../src/core/network-wait.mjs';
import { probeReachable, hostOf } from '../src/core/upstream-probe.mjs';
import { PROJECT_KEY_RE } from '../src/core/store.mjs';
import { startTeamMemoryBackground, teamMemoryEvents } from '../src/core/memory-team.mjs';
import { ensureSetupMarker } from '../src/core/onboarding.mjs';
import { seedBuiltinMarketplace } from '../src/core/marketplaces.mjs';
import { readPluginConfig } from '../src/core/plugin-config.mjs';
import { TokenBucket } from '../src/core/chat/rate-limiter.mjs';
import { resumeTicketsFor } from '../src/core/scheduler.mjs';
import { onNotification } from '../src/core/notifications.mjs';
import { withheldProxyNotice } from '../src/core/plugin-shim.mjs';
import { BUGS_URL } from '../src/core/run-report.mjs';
import { LIVE_SET } from '../src/shared/run-status.mjs';
import { useEnvProxy, reinstallEnvProxy, proxyNotice } from '../src/core/env-proxy.mjs';
import { startLiveEgress, egressNotice } from '../src/core/egress-policy.mjs';
import { sealEgressSecret } from '../src/core/egress-sidecar-client.mjs';
import { startSidecarBoot } from '../src/core/egress-sidecar-boot.mjs';
import { detectSystemProxy } from '../src/core/system-proxy.mjs';
import { createProxyHost } from '../src/core/proxy-host.mjs';
import { isObj } from '../src/shared/is.mjs';
import { startSecretVault } from '../src/core/secrets/flag.mjs';
import { isPublicPart, publicRelPath } from '../src/core/public-assets.mjs';
import { loadDevKit, stylePartsOf } from '../src/core/dev-kit.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';
import { readStyleCssEntry } from '../src/core/read-style-css.mjs';
import { startQuietly } from '../src/core/boot-steps.mjs';

import { ROUTE_SEGMENTS } from './routes/index.mjs';
import { createServerContext, provide } from './server/context.mjs';
import { createActions } from './server/actions.mjs';
import { createAgentJobs } from './server/agent-jobs.mjs';
import { createAskContext } from './server/ask-context.mjs';
import { createAskEvents } from './server/ask-events.mjs';
import { createAskFollowers } from './server/ask-followers.mjs';
import { createAskThreads } from './server/ask-threads.mjs';
import { createAskTools } from './server/ask-tools.mjs';
import { createAskTurns } from './server/ask-turns.mjs';
import { createBootMaintenance } from './server/boot-maintenance.mjs';
import { createChatChannels } from './server/chat-channels.mjs';
import { createCloneJobs } from './server/clone-jobs.mjs';
import { createComments } from './server/comments.mjs';
import { createDrain } from './server/drain.mjs';
import { createFolders } from './server/folders.mjs';
import { createLiveRuns } from './server/live-runs.mjs';
import { createMarketJobs } from './server/market-jobs.mjs';
import { createMemory } from './server/memory.mjs';
import { createNaming } from './server/naming.mjs';
import { createPrWatch } from './server/pr-watch.mjs';
import { createPresets } from './server/presets.mjs';
import { createPreviews } from './server/previews.mjs';
import { createPullRequests } from './server/pull-requests.mjs';
import { createResume } from './server/resume.mjs';
import { createRunControl } from './server/run-control.mjs';
import { createRunEvents } from './server/run-events.mjs';
import { createRunFiles } from './server/run-files.mjs';
import { createRunMounts } from './server/run-mounts.mjs';
import { createRunStart, originFrom } from './server/run-start.mjs';
import { createRunSequences } from './server/run-sequences.mjs';
import { createSchedules } from './server/schedules.mjs';
import { createSequencePr } from './server/sequence-pr.mjs';
import { createServerAutomations } from './server/automations.mjs';
import { createSettings } from './server/settings.mjs';
import { createTeamErrors } from './server/team-errors.mjs';
import { createTerminals } from './server/terminals.mjs';
import { closeAtTokenExpiry } from './server/token-expiry.mjs';
import { createToolPanel } from './server/tool-panel.mjs';
import { createWorkspaceScans } from './server/workspace-scans.mjs';
import { brandIconFiles, sendVendorFile, vendorFiles } from './server/vendor-files.mjs';
import { badRequest, errorResponse, sendError } from './routes/http.mjs';
import { noteStoreCheck, startSecretsProbe } from './routes/settings/secrets.mjs';
import { askCardRoute } from './routes/chat/thread-cards.mjs';

// Why: Removed from the environment before the first spawn, or every child process inherits them.
sealBrokerSecret(); sealEgressSecret(); sealGithubAppKey();
process.removeAllListeners('warning');
process.on('warning', (w) => {
  if (w && w.name === 'ExperimentalWarning' && /SQLite/i.test(w.message)) return;
  process.stderr.write(`${w?.stack || w?.message || w}\n`);
});
preflightNode();
preflightDeps();
markServerProcess();
// Why: Until this answers, git counts as missing: boot sweeps, checkouts and new projects would skip it.
await gitState();

const ctx = createServerContext();
const { runs, sockets, askBus, broadcast, emitChanged } = ctx;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(__dirname, 'public');
const devKit = await loadDevKit({ kitDir: path.join(__dirname, '..', 'tools', 'kit'), deps: { express, readStyleParts: () => stylePartsOf(PUBLIC_DIR) } });
const AGENTS_DIR = path.join(PROJECT_ROOT, 'agents');
const SKILLS_DIR = path.join(PROJECT_ROOT, 'skills');
const require = createRequire(import.meta.url);
const PKG = require('../package.json');
const PKG_VERSION = PKG.version;
const repoWebUrl = (raw) => String(raw || '')
  .replace(/^git\+/, '')
  .replace(/^ssh:\/\/git@/, 'https://')
  .replace(/^git:\/\//, 'https://')
  .replace(/^git@([^:/]+):/, 'https://$1/')
  .replace(/\.git$/, '');
const APP_REPO_URL = repoWebUrl(PKG.repository && PKG.repository.url);
const APP_INFO = Object.freeze({
  version: PKG_VERSION || '',
  repoUrl: APP_REPO_URL,
  releaseUrl: APP_REPO_URL && PKG_VERSION ? `${APP_REPO_URL}/releases/tag/worca-app-v${PKG_VERSION}` : '',
  bugsUrl: BUGS_URL || (APP_REPO_URL ? `${APP_REPO_URL}/issues` : ''),
});
let updateFetcherOverride = null;
let sourceBuildOverride = null;
function defaultUpdateFetcher() {
  const fake = process.env.WORCA_UPDATE_CHECK_LATEST;
  if (fake && parseVersion(fake)) return Promise.resolve(fake);
  if (serverMockMode() || process.env.NODE_TEST_CONTEXT) return Promise.reject(new Error('update check is off under mock / tests'));
  return fetchNpmLatest();
}
const updateChecker = createUpdateChecker({
  currentVersion: PKG_VERSION || '',
  enabled: () => updateCheckEnabled(),
  sourceBuild: () => sourceBuildOverride ?? isSourceBuild(PROJECT_ROOT),
  fetchLatest: () => (updateFetcherOverride || defaultUpdateFetcher)(),
});
const PORT = process.env.PORT === '0' ? 0 : Number(process.env.PORT) || DEFAULT_UI_PORT;
const HOST = process.env.WORCA_HOST || '127.0.0.1';

const REMOTE_ACCESS = readRemoteAccessConfig(process.env);
const REMOTE_MODE = isRemoteMode(REMOTE_ACCESS);
const DEPLOYMENT = detectDeployment(process.env, { remoteMode: REMOTE_MODE });
const PEER_GATEWAYS = DEPLOYMENT === 'container' ? readRouteGateways() : [];
const REMOTE_ACCESS_CHECK = checkRemoteAccessConfig(REMOTE_ACCESS, { bindHost: HOST, gateways: PEER_GATEWAYS });
const isTrustedPeer = createPeerGuard(REMOTE_ACCESS, { gateways: PEER_GATEWAYS,
  relays: watchRelayPeers(DEPLOYMENT === 'container' && !REMOTE_MODE ? process.env : {}) });
const hostGuard = createHostGuard(REMOTE_ACCESS.allowedHosts);
const isLocalRequest = (req) => isTrustedPeer(req) && hostGuard(req);
let idHeaderTrust = null;
function dropUntrustedIdentityHeader(req) {
  const key = `${process.env.WORCA_IDENTITY_HEADER || ''}\0${process.env.WORCA_IDENTITY_TRUSTED_PROXIES || ''}`;
  if (idHeaderTrust?.key !== key) idHeaderTrust = { key, ...identityHeaderTrust(process.env) };
  if (idHeaderTrust.header && !idHeaderTrust.trusted(req)) delete req.headers[idHeaderTrust.header];
}
const identityCheck = REMOTE_ACCESS_CHECK.errors.length ? null : createIdentityCheck(REMOTE_ACCESS);
const keepAwake = createKeepAwake({ deployment: DEPLOYMENT, log: (line) => console.warn(line) });
let designChatActions = null;
const designBuilds = createDesignBuilds({ broadcast: (f) => { broadcast(f); designRoundReceipts.onFrame(f); }, caps: designCaps({ deployment: DEPLOYMENT }),
  personOf: (by) => (by && by !== 'local' && (identityCheck || process.env.WORCA_IDENTITY_HEADER) ? by : null), draining: () => DRAIN.on, onLiveChange: () => syncKeepAwake(), deps: { snapshotVersion } });
provide(ctx, { designBuilds });
const designThumbs = createThumbs({ notify: broadcast, held: (id) => designBuilds.restoring(id) || designBuilds.starting(id) });
const designRoundReceipts = createRoundReceipts({ threadOfDesign: (id) => getDesign(id)?.threadId || null, listMessages: askListMessages, flipCard: (...a) => flipCard(...a), versionOf: (id) => getDesign(id)?.version ?? 0 });
function appendDesignCardRow(threadId, block) { const message = askAppendMessage(threadId, { role: 'assistant', text: '', status: 'done', blocks: [{ kind: 'card', ...block }] }); broadcast({ type: 'ask-message', threadId, message }); }
const soundCards = createSoundCards({ getDesign, updateDesign, soundState, listVoices, saveKey: async (apiKey) => { await patchSound({ apiKey }); emitChanged('settings-changed'); }, appendCardRow: appendDesignCardRow, flipCard: (...a) => flipCard(...a), findCard: (threadId, cardId) => askFindCard(threadId, cardId)?.block ?? null, listCards: (threadId) => askListMessages(threadId).flatMap((m) => (Array.isArray(m.blocks) ? m.blocks.filter((b) => b && b.kind === 'card') : [])), newCardId: () => newAskId('card'), start: cardStart({ getActions: () => designChatActions, postNotice: (...a) => postAskSystemNotice(...a), log: (name) => console.error(`[worca-design] a sound card could not start its round: ${name}`) }), log: (name) => console.error(`[worca-design] a sound card failed: ${name}`) });
designChatActions = createDesignChatActions({
  designBuilds, receipts: designRoundReceipts, flagOn: () => flagEnabled('design'),
  brokerRefusal: (thread, ids) => (mockEnabled({}) ? null : brokerRefusalFor(() => (askSharedOwner(thread) ? thread.createdBy : null), ids)),
  appendCardRow: appendDesignCardRow,
  newCardId: () => newAskId('card'), stageKit: stageDesignKit, soundCards,
});
const KEEP_AWAKE_EVENTS = new Set(['question', 'night-decision', 'done', 'error', 'exec', 'state']);
function syncKeepAwake() {
  try { keepAwake.update(keepAwakeEnabled() ? countWorking(runs.values()) + designBuilds.liveAgentCount() : 0); }
  catch (err) { console.error(`[worca-ui] keep-awake update failed: ${err && err.message ? err.message : err}`); }
}
const SEEN_SIGN_INS = new Set();
const SIGN_IN_HINT = REMOTE_ACCESS.identity?.provider === 'issuer'
  ? 'unauthorized: sign in through the identity proxy (your sign-in has expired or is missing)'
  : 'unauthorized: sign in through the identity proxy (Cloudflare Access)';
const HOST_FORBIDDEN = REMOTE_MODE
  ? 'forbidden: host not allowed (see WORCA_ALLOWED_HOSTS)'
  : 'forbidden: worca is a localhost-only tool';

const extensionPairing = createExtensionPairing({ file: () => path.join(worcaHome(), 'extension-pairings.json') });

async function requestIdentity(req) {
  if (isInContainer(req)) return { local: true };
  if (REMOTE_ACCESS_CHECK.errors.length) return null;
  if (!identityCheck) return { local: true };
  return identityCheck(req);
}

function liveRunIds() {
  const ids = [];
  for (const r of runs.values()) {
    if (r.kind === 'action') continue;
    const s = String(r.status || '').toLowerCase();
    if (LIVE_SET.has(s)) {
      if (r.pipelineId) ids.push(r.pipelineId);
      if (r.id) ids.push(r.id);
    }
  }
  return ids;
}

const EVENT_NAMES = ['exec', 'token', 'log', 'question', 'artifact', 'artifact-gone', 'state', 'done', 'error', 'subagent', 'stepskills', 'stepgraphify', 'title', 'night-decision', 'recovery-auto', 'sessionHost'];
const FINISHED_RUN_CAP = 20;

const app = express();
const server = keepIdleConnections(http.createServer(app));

let versionsFetcherOverride = null;
function defaultVersionsFetcher() {
  const fake = process.env.WORCA_UPDATE_CHECK_LATEST;
  if (fake && parseVersion(fake)) return Promise.resolve(fakeVersionList(PKG_VERSION, fake));
  if (serverMockMode() || process.env.NODE_TEST_CONTEXT) return Promise.reject(new Error('version list is off under mock / tests'));
  return fetchNpmVersions();
}
const versionLister = createVersionLister({ fetchList: () => (versionsFetcherOverride || defaultVersionsFetcher)() });

let npmProbeOverride = null; let npmProbePromise = null; let updateDeploymentOverride = null; let updateMockOverride = null;
function npmProbe() {
  if (npmProbeOverride) return Promise.resolve(npmProbeOverride());
  if (serverMockMode() || process.env.NODE_TEST_CONTEXT) return Promise.resolve(null);
  return (npmProbePromise ||= probeNpmGlobal({ packageRoot: PROJECT_ROOT }));
}
const updateDeployment = () => updateDeploymentOverride ?? DEPLOYMENT;
const updateSupervised = () => !!uiControl.token && typeof uiControl.onShutdown === 'function' && supervisorMatches(process.env);
const RUNNING_VERSION = canonicalVersion(PKG_VERSION);
let updateRequested = false;

async function currentUpdateEligibility(req = null) {
  if (req && agentMayBeCaller(req)) return { canUpdate: false, reason: 'agent', message: UPDATE_MESSAGES.agent, dryRun: false };
  const deployment = updateDeployment();
  const sourceBuild = sourceBuildOverride ?? isSourceBuild(PROJECT_ROOT);
  const supervised = updateSupervised();
  const needNpm = !isSharedInstall({ deployment, env: process.env }) && !sourceBuild && supervised;
  return updateEligibility({
    deployment, env: process.env, sourceBuild, supervised,
    npm: needNpm ? await npmProbe() : null,
    mock: updateMockOverride ?? serverMockMode(),
  });
}
const updatePort = () => Number(server.address?.()?.port) || PORT;

provide(ctx, {
  PROJECT_ROOT, AGENTS_DIR, SKILLS_DIR, PKG_VERSION, APP_REPO_URL, APP_INFO, updateChecker, PORT, HOST, REMOTE_MODE, DEPLOYMENT,
  isTrustedPeer, hostGuard, dropUntrustedIdentityHeader, get designChatActions() { return designChatActions; }, appendDesignCardRow, soundCards,
  KEEP_AWAKE_EVENTS, syncKeepAwake, extensionPairing, requestIdentity, liveRunIds, EVENT_NAMES, FINISHED_RUN_CAP, app, server, versionLister,
  RUNNING_VERSION, currentUpdateEligibility, updatePort, updateDeployment,
  get updateRequested() { return updateRequested; }, set updateRequested(v) { updateRequested = v; },
});
function extensionSocketAuth(req) {
  const origin = extensionOrigin(req.headers.origin);
  if (!origin || REMOTE_MODE) return null;
  if (!LOCAL_HOSTNAMES.has(String(hostnameOf(req.headers.host) || '').toLowerCase())) return null;
  const offered = String(req.headers['sec-websocket-protocol'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!offered.includes(EXTENSION_WS_PROTOCOL)) return 'refuse';
  return extensionPairing.verify(origin, offered.find((p) => p.startsWith(TOKEN_PREFIX)) || null) || 'refuse';
}

const wss = new WebSocketServer({
  noServer: true,
  path: '/ws',
  verifyClient: (info, done) => {
    // Why: isLocalRequest below comes too late: an extension token returns
    // first, so a network caller with one would get in.
    if (!isTrustedPeer(info.req)) return done(false, 403);
    dropUntrustedIdentityHeader(info.req);
    const ext = extensionSocketAuth(info.req);
    if (ext === 'refuse') return done(false, 401);
    if (ext) { info.req.worcaExtension = ext; return done(true); }
    if (!isLocalRequest(info.req)) return done(false, 403);
    requestIdentity(info.req).then(
      (who) => {
        if (!who) return done(false, 401);
        info.req.worcaUser = who;
        return admitThisBoxCaller(info.req, { ws: true }) ? done(true) : done(false, 403);
      },
      () => done(false, 503),
    );
  },
  handleProtocols: (protocols) => (protocols.has(EXTENSION_WS_PROTOCOL) ? EXTENSION_WS_PROTOCOL : false),
});
wss.on('error', () => {});
server.on('upgrade', (req, socket, head) => {
  // Why: Node leaves an upgraded socket without an error listener: a client reset during the answer would end Worca.
  socket.on('error', () => socket.destroy());
  const path = String(req.url || '').split('?')[0];
  if (path === '/ws') { wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req)); return; }
  // Why: Nothing handles unhandledRejection here: a rejected upgrade would end the whole server.
  if (path.startsWith('/preview/')) { upgradePreview(req, socket, head).catch(() => socket.destroy()); return; }
  socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n', () => socket.destroy());
});

const BOOT_ID = randomUUID();

const HEARTBEAT_MS = 30_000;
function trackHeartbeat(ws) {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
}
function heartbeatTick(set = sockets) {
  for (const ws of set) {
    if (ws.isAlive === false) {
      try { ws.terminate(); } catch {}
      set.delete(ws);
      continue;
    }
    ws.isAlive = false;
    try { ws.ping(); } catch {}
  }
}
const heartbeat = setInterval(() => heartbeatTick(), HEARTBEAT_MS);
heartbeat.unref();

// Why: close() never calls back while an upgraded WebSocket is open: Node's closeAllConnections() skips those.
{
  const httpClose = server.close.bind(server);
  server.close = (cb) => {
    for (const ws of sockets) { try { ws.terminate(); } catch {} }
    closePreviewSockets();
    void pageCapture.close();
    return httpClose(cb);
  };
}

function acceptExtensionSocket(ws, req) {
  ws.worcaExtension = req.worcaExtension;
  ws.worcaViewer = null;
  ws.terminalAllowed = false;
  ws.termAttached = new Set();
  sockets.add(ws);
  trackHeartbeat(ws);
  ws.on('close', () => sockets.delete(ws));
  ws.on('error', () => sockets.delete(ws));
  send(ws, { type: 'hello', bootId: BOOT_ID, serverMock: serverMockMode(), ask: askHello(ws) });
  ws.on('message', (raw) => {
    let msg = null;
    try { msg = JSON.parse(String(raw)); } catch { return; }
    const threadId = msg && msg.type === 'subscribe' && typeof msg.threadId === 'string' ? msg.threadId : null;
    // Why: Without askSocketSees a paired extension could replay a running workflow composer's chat.
    if (threadId && askJobs.has(threadId) && askSocketSees(ws, threadId)) replayAskJob(ws, askJobs.get(threadId));
  });
}

wss.on('connection', (ws, req) => {
  if (req.worcaExtension) { acceptExtensionSocket(ws, req); return; }
  if (!isLocalRequest(req)) {
    try { ws.close(1008, 'forbidden'); } catch {}
    return;
  }
  settleStaleParkedEntries();
  sockets.add(ws); app.emit('page-sockets-changed');
  trackHeartbeat(ws);
  closeAtTokenExpiry(ws, req.worcaUser);
  ws.worcaViewer = askViewer(req);
  ws.terminalAllowed = terminalSameOrigin(req) && terminalEnabledHere(req);
  ws.terminalActor = actorOf(req);
  ws.termAttached = new Set();
  let requestedRunId = null;
  let requestedGenId = null;
  let requestedBenchId = null;
  let requestedInstanceId = null;
  let requestedThreadId = null;
  try {
    const u = new URL(req.url, 'http://localhost');
    requestedRunId = u.searchParams.get('runId');
    requestedGenId = u.searchParams.get('genId');
    requestedBenchId = u.searchParams.get('benchId');
    requestedInstanceId = u.searchParams.get('instanceId');
    requestedThreadId = u.searchParams.get('threadId');
  } catch {
    requestedRunId = null;
    requestedGenId = null;
    requestedBenchId = null;
    requestedInstanceId = null;
    requestedThreadId = null;
  }
  const id = requestedRunId || requestedGenId || requestedBenchId || requestedInstanceId;

  send(ws, { type: 'hello', bootId: BOOT_ID, serverMock: serverMockMode(), flags: allFlags(), runs: summarizeRuns(), ask: askHello(ws),
    git: { available: gitAvailable() },
    design: (() => { try { return designBuilds.live({ viewer: ws.worcaViewer }); } catch { return []; } })(),
    extensionPairs: REMOTE_MODE ? [] : extensionPairing.pendingPublic() });

  if (id && runs.has(id)) {
    replayEntry(ws, runs.get(id));
  }

  if (requestedThreadId && askJobs.has(requestedThreadId) && askSocketSees(ws, requestedThreadId)) {
    replayAskJob(ws, askJobs.get(requestedThreadId));
  }

  ws.on('close', () => { sockets.delete(ws); app.emit('page-sockets-changed'); });
  ws.on('error', () => { sockets.delete(ws); app.emit('page-sockets-changed'); });
  ws.on('message', (data) => {
    let msg = null;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    if (msg && typeof msg.type === 'string' && msg.type.startsWith('term-')) { handleTerminalMessage(ws, msg); return; }
    const subId = msg && msg.type === 'subscribe' ? (msg.runId || msg.genId || msg.benchId || msg.instanceId) : null;
    if (subId && runs.has(subId)) {
      replayEntry(ws, runs.get(subId));
    }
    const askThreadId = msg && msg.type === 'subscribe' && typeof msg.threadId === 'string' ? msg.threadId : null;
    if (askThreadId && askJobs.has(askThreadId) && askSocketSees(ws, askThreadId)) {
      replayAskJob(ws, askJobs.get(askThreadId));
    }
    const designBuildId = msg && msg.type === 'subscribe' && typeof msg.designBuildId === 'string' ? msg.designBuildId : null;
    if (designBuildId) { try { const snap = designBuilds.snapshotFor(designBuildId, { viewer: ws.worcaViewer }); if (snap) send(ws, snap); } catch (err) { console.error(`[worca-ui] design snapshot: ${err?.message || err}`); } }
  });
});

function send(ws, obj) {
  if (ws.readyState === ws.OPEN) {
    try {
      ws.send(JSON.stringify(obj));
    } catch {}
  }
}

function sendStateSnapshot(ws, entry) {
  const orch = entry && entry.orch;
  if (orch && orch.state && typeof orch.getState === 'function') {
    send(ws, { runId: entry.id, type: 'state', ...orch.getState() });
  }
}

function replayEntry(ws, entry) {
  const pendingId = (entry.pendingQuestion && entry.pendingQuestion.id) || null;
  for (const ev of entry.events) {
    if (ev.type === 'question' && ev.id !== pendingId) continue;
    send(ws, ev);
  }
  sendStateSnapshot(ws, entry);
}

function broadcastDesignAttached(threadId) { broadcast({ type: 'design-attached', threadId, designId: designIdForThread(threadId) }); }
onGitChange((s) => broadcast({ type: 'git', git: { available: s.available, version: s.version } }));

const requirementsRunEvent = createRunEventHook({ notify: requirementsChangeNotifier(broadcast) });

provide(ctx, { send, broadcastDesignAttached, requirementsRunEvent });

metricsEvents.on('changed', (e) => emitChanged('team-metrics-changed', e && e.action ? e.action : null));
policyEvents.on('changed', (e) => emitChanged('team-policy-changed', e && e.action ? e.action : null));
projectSyncEvents.on('changed', (e) => emitChanged('project-sync-changed', e && e.projectKey ? e.projectKey : null));
watchReadiness({ projectSyncEvents, policyEvents, emitChanged, broadcast });
flagEvents.on('changed', (flags) => broadcast({ type: 'flags', flags }));

// Why: A part that reads another while it is made must come after it, or it silently gets undefined.
const runEvents = createRunEvents(ctx);
const runSequences = createRunSequences(ctx);
provide(ctx, { runEvents, runSequences, ...createSequencePr(ctx), serverMockMode });
const {
  emitDiffCommentsChanged, SETTLED_RUN, liveRunEntry, memoryScopeKey, liveDefragRun, summarizeRuns, wireRun,
} = provide(ctx, createLiveRuns(ctx));
const { answerRun, stopPausedPipeline, settleStaleParkedEntries } = provide(ctx, createRunControl(ctx));
const { resumeRun } = provide(ctx, createResume(ctx));
provide(ctx, createAgentJobs(ctx));
const {
  SCHEDULER_TICK_MS, validateResumeTarget, maybeScheduleLimitResume, fireResumeTicket, fireTicket,
  afterRunSettled, sweepRunRetention, scheduleRunRetention, startScheduler,
} = provide(ctx, createSchedules(ctx));
const {
  chatActions, enqueueChatWork, handleChatInbound, chatBridge, watchChatThread, channelHost, chatNotifier,
} = provide(ctx, createChatChannels(ctx));
const { releasesPass, pickPrRemotes, openMemberPr } = provide(ctx, createPullRequests(ctx));
const { askFilesRunDir } = provide(ctx, createRunFiles(ctx));
provide(ctx, createComments(ctx));
const { actions, setupJobs, busyActionRunIds, stopCheckoutServices } = provide(ctx, createActions(ctx));
const {
  liveRunOnBranch, terminalResolveOnBranch, prWatchMergeBase, prWatchOrigin, prWatchFrame, prWatcherDeps, prWatcher,
} = provide(ctx, createPrWatch(ctx));
const { automationAzureRepos, automationDraftPr, automations } = provide(ctx, createServerAutomations(ctx));
const { terminals, terminalSameOrigin, terminalEnabledHere, handleTerminalMessage } = provide(ctx, createTerminals(ctx));
const { askCommandsEnabled, chatAgentModeFor, askCommands } = provide(ctx, createToolPanel(ctx));
const {
  isPreviewPath, previewHostOk, previewTokens, handlePreview, upgradePreview, closePreviewSockets, toolTabs, tabTools,
} = provide(ctx, createPreviews(ctx));
const { CLONE_JOBS, startCloneJob } = provide(ctx, createCloneJobs(ctx));
const { askMemoryMutation, emitMemoryChanged } = provide(ctx, createMemory(ctx));
provide(ctx, createFolders(ctx));
const { markResumedRescan, startAutoRescan, afterMembersChanged, scanStarter } = provide(ctx, createWorkspaceScans(ctx));
const {
  askCommandTarget, askCommandBridge, askTabBridge, askChatSettings, askChatActions, askChatTurnDeps, askAgentRelay, askProxyBridge, askJobs,
} = provide(ctx, createAskTools(ctx));
const { attachAskFollower, askTrackRun, askPrFixRun, askFollowers } = provide(ctx, createAskFollowers(ctx));
const {
  askDeleting, postAskSystemNotice, switchThreadScope, drainAskDeferred, askHello, askSocketSees, replayAskJob,
  askWorktreesEnvelope, emitAskWorktrees, askRefResolver, deleteAskThreadFully,
} = provide(ctx, createAskThreads(ctx));
const { askWebAccessFor, askSystemPromptFor, resolveAskContext } = provide(ctx, createAskContext(ctx));
const { chatActorReq, chatTurnIdentity, startAskTurn } = provide(ctx, createAskTurns(ctx));
const {
  askChangesAction, flipCard, startTerminalEventTurn, startScopeEventTurn, followCloneCard,
} = provide(ctx, createAskEvents(ctx));
provide(ctx, createNaming(ctx));
const { MARKET_JOBS, pruneMarketJobs, marketJobFailure } = provide(ctx, createMarketJobs(ctx));
provide(ctx, createRunMounts(ctx));
const { applyProjectSettingsPatch, applySettingsPatch } = provide(ctx, createSettings(ctx));
provide(ctx, createPresets(ctx));
const { DRAIN, drainServer, bootResumePicks, autoResumeOnBoot } = provide(ctx, createDrain(ctx));
provide(ctx, createTeamErrors(ctx));
const { bootMaintenance } = createBootMaintenance(ctx);

// Why: The ingress routes are open to the internet: never log a path (the
// Teams one holds its token), headers or a body.
const ingressBucket = new TokenBucket(60);
const INGRESS_ID_RE = /^[a-z][a-z0-9-]{0,63}$/;

app.post('/api/ingress/teams/:plugin/:channelId/:token',
  express.raw({ type: '*/*', limit: '256kb' }),
  async (req, res) => {
    const notFound = () => res.status(404).json({ error: 'not found' });
    if (!ingressBucket.tryConsume()) return res.status(429).json({ error: 'rate limited' });
    const { plugin, channelId, token } = req.params;
    if (!INGRESS_ID_RE.test(plugin) || !INGRESS_ID_RE.test(channelId) || typeof token !== 'string' || !token) {
      return notFound();
    }
    let entry;
    try {
      entry = channelHost.list().find((e) => e.plugin === plugin && e.channelId === channelId && e.ingress === 'webhook');
    } catch { entry = null; }
    if (!entry) return notFound();
    let expected = '';
    try { expected = String(readPluginConfig(plugin, entry.configSchema).ingressToken || ''); }
    catch { return notFound(); }
    const got = Buffer.from(token);
    const want = Buffer.from(expected);
    if (!expected || got.length !== want.length || !timingSafeEqual(got, want)) return notFound();

    try {
      const out = await channelHost.handleWebhook({
        plugin,
        channelId,
        method: req.method,
        path: req.path,
        headers: req.headers,
        bodyB64: Buffer.isBuffer(req.body) ? req.body.toString('base64') : '',
        timeoutMs: 10000,
      });
      res.status(out.statusCode || 200);
      for (const [k, v] of Object.entries(out.headers || {})) res.set(k, v);
      if (out.bodyB64) return res.send(Buffer.from(out.bodyB64, 'base64'));
      return res.end();
    } catch (err) {
      if (err?.kind === 'timeout') return res.status(504).json({ error: 'worker timeout' });
      return res.status(503).json({ error: 'channel worker unavailable' });
    }
  });

// Why: Must stay above the host guard and the sign-in check: GitHub sends a public host name and no sign-in.
let automationsHeld = false;
const githubIngressBucket = new TokenBucket(120);
app.post('/api/ingress/github', express.raw({ type: '*/*', limit: '1mb' }), (req, res) => {
  const notFound = () => res.status(404).json({ error: 'not found' });
  if (automationsHeld) return notFound();
  const secret = String(process.env.WORCA_GH_WEBHOOK_SECRET || '').trim();
  if (!secret) return notFound();
  if (!githubIngressBucket.tryConsume()) return res.status(429).json({ error: 'rate limited' });
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const delivery = String(req.get('x-github-delivery') || '').slice(0, 100);
  const name = String(req.get('x-github-event') || '').slice(0, 50);
  if (!verifyGithubSignature(secret, raw, req.get('x-hub-signature-256'))) {
    console.warn(`[worca-ui] GitHub webhook refused: bad or missing signature (event ${name || '?'}, delivery ${delivery || '?'}, ${raw.length} bytes)`);
    return notFound();
  }
  if (name === 'ping') return res.status(200).json({ ok: true });
  let payload;
  try { payload = JSON.parse(raw.toString('utf8')); } catch { return res.status(400).json({ error: 'not JSON' }); }
  if (!recordDelivery(delivery)) return res.status(200).json({ ok: true, duplicate: true });
  res.status(202).json({ ok: true });
  Promise.resolve().then(() => automations.handleWebhook(name, payload))
    .catch((err) => console.warn(`[worca-ui] GitHub webhook ${name} (${delivery}): ${err?.message || err}`));
});

app.post('/api/ingress/azure', express.raw({ type: '*/*', limit: '1mb' }), (req, res) => {
  const notFound = () => res.status(404).json({ error: 'not found' });
  if (automationsHeld) return notFound();
  const secret = String(process.env.WORCA_ADO_WEBHOOK_SECRET || '').trim();
  if (!secret) return notFound();
  if (!githubIngressBucket.tryConsume()) return res.status(429).json({ error: 'rate limited' });
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const m = /^Basic\s+(\S+)$/i.exec(String(req.get('authorization') || ''));
  let password = '';
  try { const decoded = m ? Buffer.from(m[1], 'base64').toString('utf8') : ''; password = decoded.slice(decoded.indexOf(':') + 1); } catch { password = ''; }
  const got = Buffer.from(password); const want = Buffer.from(secret);
  if (!m || got.length !== want.length || !timingSafeEqual(got, want)) {
    console.warn(`[worca-ui] Azure DevOps service hook refused: bad or missing credential (${raw.length} bytes)`);
    return notFound();
  }
  let payload;
  try { payload = JSON.parse(raw.toString('utf8')); } catch { return res.status(400).json({ error: 'not JSON' }); }
  const delivery = typeof payload?.id === 'string' ? `ado:${payload.id.slice(0, 90)}` : '';
  if (delivery && !recordDelivery(delivery)) return res.status(200).json({ ok: true, duplicate: true });
  res.status(202).json({ ok: true });
  Promise.resolve().then(async () => automations.handleItems(azureWebhookItems(payload, await automationAzureRepos())))
    .catch((err) => console.warn(`[worca-ui] Azure DevOps service hook ${payload?.eventType || '?'}: ${err?.message || err}`));
});

function setExtensionCors(req, res, origin) {
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin, X-Worca-Extension');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH');
  res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type, x-worca-pair-poll, x-worca-extension');
  res.setHeader('Access-Control-Max-Age', '600');
  if (req.headers['access-control-request-private-network'] === 'true') res.setHeader('Access-Control-Allow-Private-Network', 'true');
}
app.use((req, res, next) => {
  if (!isTrustedPeer(req)) return res.status(403).json({ error: HOST_FORBIDDEN });
  dropUntrustedIdentityHeader(req);
  const d = decideExtensionRequest(req, { remoteMode: REMOTE_MODE, verify: extensionPairing.verify });
  if (d.kind === 'pass') return next();
  if (d.origin) setExtensionCors(req, res, d.origin);
  if (d.kind === 'preflight') return res.status(204).end();
  if (d.kind === 'refuse') return res.status(d.status).json({ error: d.error, code: d.code });
  req.worcaExtensionRoute = true;
  req.worcaExtensionOrigin = d.origin;
  req.worcaExtension = d.extension;
  next();
});

app.use('/design-preview', createPreviewGate({
  grants: previewGrants,
  hostNameOk: (host) => hostGuard({ headers: { host } }),
  designFor: (id) => { const d = getDesign(id); return d ? { workDir: designWorkDir(id), kind: d.kind } : null; },
  renderDoc: renderPreviewDoc,
  enabled: () => flagEnabled('design'),
  inlineDefault: () => designPreviewInline({ remoteAccess: REMOTE_ACCESS }),
}));

app.use((req, res, next) => {
  // Why: A sandboxed preview page sends the origin "null", so only its host can be checked here.
  const previewOk = isPreviewPath(req.path) && previewHostOk(req);
  if (!previewOk && !req.worcaExtensionRoute && !isLocalRequest(req)) return res.status(403).json({ error: HOST_FORBIDDEN });
  next();
});

app.use((req, res, next) => {
  if (!identityCheck && !REMOTE_ACCESS_CHECK.errors.length) return next();
  if (req.method === 'GET' && req.path === '/api/health') return next();
  // Why: The platform's drain call has no sign-in: refused here, a deploy
  // would kill running work instead of pausing it.
  if (req.method === 'POST' && req.path === '/api/drain' && process.env.WORCA_HEARTBEAT_TOKEN
    && bearerMatches(req.headers.authorization, String(process.env.WORCA_HEARTBEAT_TOKEN).trim())) return next();
  requestIdentity(req).then((who) => {
    if (!who) {
      return res.status(401).json({ error: SIGN_IN_HINT });
    }
    req.worcaUser = who;
    const seenKey = who.sub && who.provider === 'issuer' ? `id:${who.sub}` : who.email;
    if (seenKey && !SEEN_SIGN_INS.has(seenKey)) {
      SEEN_SIGN_INS.add(seenKey);
      const idPart = who.provider === 'issuer' && who.sub ? ` (user ${who.sub})` : '';
      console.log(`[worca-ui] signed in: ${who.email || who.sub}${idPart} (first request since boot)`);
    }
    next();
  }, () => {
    res.status(503).json({ error: 'cannot verify the sign-in token right now' });
  });
});

// Why: Only the address counts here: with a Host test too, an agent sending a public Host would pass as the operator.
const UI_TOKEN = newUiToken();
const hasUiToken = (req) => {
  const got = Buffer.from(String(req?.headers?.[UI_TOKEN_HEADER] || ''));
  const want = Buffer.from(UI_TOKEN);
  return got.length === want.length && timingSafeEqual(got, want);
};
const signedInPerson = (req) => !!(req.worcaUser && (req.worcaUser.email || req.worcaUser.sub));
const thisBoxCaller = (req) => !!(req && agentIdentity() && !signedInPerson(req) && isThisBox(req));
const agentMayBeCaller = (req) => thisBoxCaller(req) && !hasUiToken(req);
// Why: An agent reaches these without the token: add only a route that checks a credential of its own.
const AGENT_OPEN_ROUTES = new Set(['GET /api/health', 'POST /api/ask/relay', 'POST /api/ask/commands', 'POST /api/shutdown']);
const AGENT_CALLER_BLOCKED = 'Worca refuses callers on this machine while agent isolation is on, unless they send the instance token (the worca CLI does). Open Worca through its published address.';
function admitThisBoxCaller(req, { ws = false } = {}) {
  if (!thisBoxCaller(req)) return true;
  const header = String(process.env.WORCA_IDENTITY_HEADER || '').trim().toLowerCase();
  if (header) delete req.headers[header];
  return hasUiToken(req) || (!ws && AGENT_OPEN_ROUTES.has(`${req.method} ${req.path}`));
}
app.use((req, res, next) => {
  if (admitThisBoxCaller(req)) return next();
  res.status(403).json({ error: AGENT_CALLER_BLOCKED, code: 'AGENT_CALLER_BLOCKED' });
});
// Why: Before the body parsers: a POST body that they have read would never reach the dev server.
app.use((req, res, next) => (isPreviewPath(req.path) ? handlePreview(req, res) : next()));

const askViewer = (req) => sharedNameOf(resolveIdentity(req));
function askSharedOwner(thread) {
  return !!(thread && thread.createdBy && thread.createdBy !== 'local' && (identityCheck || process.env.WORCA_IDENTITY_HEADER));
}
function askThreadVisible(thread, req) {
  const viewer = askViewer(req);
  return !viewer || !thread || !thread.createdBy || thread.createdBy === viewer;
}
provide(ctx, { agentMayBeCaller, admitThisBoxCaller, askViewer, askSharedOwner, askThreadVisible });
app.use('/api/ask/threads/:id', (req, res, next) => {
  const viewer = askViewer(req);
  if (!viewer || typeof req.params.id !== 'string' || !ASK_ID_RE.test(req.params.id)) return next();
  let thread = null;
  try { thread = askGetThread(req.params.id); } catch { return next(); }
  if (thread && !askThreadVisible(thread, req)) return res.status(404).json({ error: 'thread not found' });
  next();
});

const ASK_UPLOAD_JSON_LIMIT = Math.ceil(ASK_LIMITS.attachment.maxBytesPerMessage * 4 / 3) + 1024 * 1024;
app.post('/api/ask/threads/:id/messages', express.json({ limit: ASK_UPLOAD_JSON_LIMIT }));
app.post('/api/run', express.json({ limit: ASK_UPLOAD_JSON_LIMIT }));
app.put('/api/scripts/:key/cases', express.json({ limit: '64mb' }));
const requirementsUploadSlot = requirementsUploadSlots();
for (const p of REQUIREMENTS_UPLOAD_ROUTES) {
  app.post(p, requireFlag('requirements'), requirementsUploadSlot, express.json({ limit: REQUIREMENTS_UPLOAD_JSON_LIMIT }));
}
app.use(express.json({ limit: '8mb' }), (req, _res, next) => { req.body ??= {}; next(); });

app.use((req, _res, next) => withBillTo(resolveIdentity(req).name, next));

const gitMissing = (res) => res.status(409).json({ error: GIT_MISSING.message, code: GIT_MISSING.code });
provide(ctx, { gitMissing });
const GIT_ONLY_ROUTES = Object.freeze([
  ['post', '/api/projects/clone'], ['delete', '/api/projects/:key/terminal/worktrees'],
  ['post', '/api/projects/:key/git-init'],
  ['post', '/api/runs/:id/checkout'], ['delete', '/api/runs/:id/checkout'], ['get', '/api/runs/:id/checkout/diff'],
  ['post', '/api/projects/:key/actions/:actionId/try'],
  ['get', '/api/pr/remotes'], ['post', '/api/pr'], ['post', '/api/pr/resolve'], ['post', '/api/runs/:id/publish'],
  ['post', '/api/push'], ['post', '/api/chains/:id/ship'],
  ['get', '/api/run-groups/:id/combine'], ['post', '/api/run-groups/:id/ship'],
  ['post', '/api/sync'], ['post', '/api/projects/:key/sync'], ['post', '/api/sync/all'], ['post', '/api/workspaces/:id/sync'],
  ['post', '/api/runs/:id/base-check'], ['post', '/api/runs/:id/update-branch'],
  ['post', '/api/runs/:id/resolve-pipeline'], ['post', '/api/runs/:id/resolve-terminal'],
  ['post', '/api/runs/:id/apply-retained'], ['post', '/api/runs/:id/discard-worktree'],
  ['post', '/api/workspaces/import-candidates'],
]);
for (const [method, route] of GIT_ONLY_ROUTES) app[method](route, (_req, res, next) => (gitAvailable() ? next() : gitMissing(res)));

for (const row of vendorFiles()) app.get(row.path, sendVendorFile(row));

// Why: A model in the browser cache would stay on disk after "Remove speech models".
const sendSpeechAsset = (res, next, cache = 'no-store') => ({ file, type }) => {
  res.type(type);
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Cache-Control', cache);
  res.sendFile(path.basename(file), { root: path.dirname(file) }, (err) => { if (err && !res.headersSent) next(err); });
};
const streamSpeechAsset = (res) => ({ type, length, body }) => {
  res.type(type);
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Cache-Control', 'no-store');
  if (length) res.set('Content-Length', String(length));
  sendStream(body, res);
};
const speechAssetFail = (res, next) => (err) => {
  if (err && err.status === 404) return next();
  console.warn(`[worca-ui] speech asset: ${err && err.message ? err.message : err}`);
  if (!res.headersSent) res.status(502).set('Cache-Control', 'no-store').type('text/plain').send(errorResponse(err).body.error);
};
app.get('/vendor/speech/lib/:name', (req, res, next) => {
  speechAssetStore().lib(req.params.name).then(sendSpeechAsset(res, next, 'public, max-age=31536000, immutable'), speechAssetFail(res, next));
});
app.get(/^\/vendor\/speech\/hf\/([^/]+\/[^/]+)\/resolve\/[^/]+\/(.+)$/, (req, res, next) => {
  speechAssetStore().model(req.params[0], req.params[1])
    .then((r) => (r.body ? streamSpeechAsset(res)(r) : sendSpeechAsset(res, next)(r)), speechAssetFail(res, next));
});
const brandIcons = brandIconFiles();
if (brandIcons) app.get('/vendor/brand-icons/:file', sendVendorFile(brandIcons));

app.use('/vendor', (err, _req, res, next) => {
  if (res.headersSent) return next(err);
  res.set('Cache-Control', 'no-store');
  const status = err?.status === 400 ? 400 : 404;
  res.status(status).type('text/plain').send(status === 400 ? 'Bad request' : 'Not found');
});
app.use('/vendor', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.status(404).type('text/plain').send('Not found');
});

const SHARED_DIR = path.join(PROJECT_ROOT, 'src', 'shared');
app.use('/src/shared', express.static(SHARED_DIR, {
  index: false,
  setHeaders: (res) => res.set('X-Content-Type-Options', 'nosniff'),
}));
app.use('/src/shared', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.status(404).type('text/plain').send('Not found');
});

function isFreshInstall() {
  try { return !onboardingPrefs().welcomeSeen && countProjects() === 0 && countPipelines() === 0; }
  catch { return false; }
}
function effectiveUiLevel() {
  const stored = storedUiLevel();
  if (stored) return stored;
  return defaultUiLevel({ fresh: isFreshInstall() });
}
async function pinUiLevel() {
  if (!storedUiLevel() && !settingsProblem()) await setUiLevel(effectiveUiLevel());
}
provide(ctx, { isFreshInstall, effectiveUiLevel, pinUiLevel });
{
  const shell = readIndexHtml(PUBLIC_DIR);
  if (!shell.includes(INDEX_THEME_ANCHOR)) throw new Error(`ui/public/index.html lost its theme anchor ${INDEX_THEME_ANCHOR}`);
  if (!shell.includes(FLAG_GATES_ANCHOR)) throw new Error(`ui/public/index.html lost its flag-gates anchor ${FLAG_GATES_ANCHOR}`);
}
function sendIndex(res) {
  let html;
  try { html = renderIndexHtml(readIndexHtml(PUBLIC_DIR), storedTheme(), effectiveUiLevel(), allFlags(), { git: gitAvailable(), modules: REMOTE_MODE ? lateModules('/app.js', { '/src/shared/': SHARED_DIR, '/': PUBLIC_DIR }) : [] }); }
  catch (err) { return res.status(500).json({ error: scrubGitText(err?.message || '') || 'shell unavailable' }); }
  res.set('Content-Type', 'text/html; charset=utf-8');
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Content-Security-Policy', SHELL_CSP);
  res.set('X-Frame-Options', 'DENY');
  return res.send(devKit && res.req.query.jig === '1' ? devKit.withJig(html) : html);
}
app.use((req, res, next) => {
  if (req.method !== 'GET') return next();
  if (req.path === '/' || /^\/index(\.html)?$/i.test(req.path)) return sendIndex(res);
  return next();
});

const CASE_INSENSITIVE_PUBLIC = fs.existsSync(path.join(PUBLIC_DIR, 'APP.JS'));
const assetWarned = new Set();
const warnAssetOnce = (what, err) => {
  if (assetWarned.has(what)) return;
  assetWarned.add(what);
  console.error(`[split] ${what}: ${err && err.message ? err.message : err}`);
};
app.use(function serveStyleCss(req, res, next) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const rel = publicRelPath(req.path);
  if (rel !== 'style.css' && !(CASE_INSENSITIVE_PUBLIC && rel !== null && rel.toLowerCase() === 'style.css')) return next();
  let entry;
  try { entry = readStyleCssEntry(PUBLIC_DIR); }
  catch (err) { warnAssetOnce('style.css', err); return res.status(500).type('text/plain').send('stylesheet unavailable'); }
  res.set('Content-Type', 'text/css; charset=UTF-8');
  res.set('Cache-Control', 'public, max-age=0');
  res.set('Last-Modified', new Date(entry.mtimeMs).toUTCString());
  return res.send(Buffer.from(entry.text));
});
if (devKit) app.use('/kit', devKit.router);
const serveStatic = express.static(PUBLIC_DIR, { extensions: ['html'] });
app.use(function servePublic(req, res, next) {
  let part = false;
  try { part = isPublicPart(req.path, PUBLIC_DIR); } catch (err) { warnAssetOnce('ui/public/parts.json', err); }
  return part ? next() : serveStatic(req, res, next);
});

function resolveProjectDir(input) {
  return normalizeProjectPath(input);
}

async function registeredProjectForDir(dir) {
  const row = getProjectByFolder(dir);
  return (row && (await listProjects()).find((p) => p.key === row.key)) || null;
}
const syncMode = (m) => (m === 'fetch' || m === 'ff' ? m : null);
provide(ctx, { resolveProjectDir, registeredProjectForDir, syncMode });

const requirementsRunSummary = createRunSummary({ liveRunEntry, readPipelineStateById, settled: SETTLED_RUN });
const { startRun, invokeStartRun } = provide(ctx, createRunStart(ctx, { requirementsRunSummary, brokerRefusalFor }));

async function invokeAskCard({ threadId, cardId, body, actor }) {
  let out = { status: 200, body: null };
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(p) { out = { status: this.statusCode, body: p }; return this; } };
  await askCardRoute({ ...chatActorReq(actor), params: { id: threadId, cardId }, body, _chatOrigin: true }, res);
  return out;
}

function prFixRoundOf(r) {
  if (!r || typeof r !== 'object' || typeof r.pipelineId !== 'string' || !r.pipelineId) return null;
  try {
    const origin = roundOrigin(r.pipelineId);
    return { pipelineId: origin, round: nextRound(origin), request: proseHead(r.request || '', 200),
      by: 'watch', kinds: Array.isArray(r.kinds) ? r.kinds.map(String) : [] };
  } catch { return null; }
}
provide(ctx, { invokeAskCard, prFixRoundOf });

onNotification((n) => {
  broadcast({ type: 'notification', notification: n });
  try { chatNotifier.notifySchedule(n); } catch {}
});

const AWAY_WATCH_TICK_MS = 30_000;
let _awayWatchTimer = null;
function startAwayHoursWatch() {
  if (_awayWatchTimer) return;
  const watch = createAwayHoursWatch({
    readStatus: () => ({ config: resolveNightConfig({ user: nightModeSettings() }).config, toggle: nightModeToggle(), hereSince: nightModeHereSince() }),
    liveRuns: () => [...runs.values()].map((e) => ({ projectDir: e.projectDir, status: e.orch?.state?.status || e.status, night: e.orch?.state?.night })),
    effective: effectiveNightConfig,
    answeredSince: nightAnsweredSince,
    onEdge: (e) => {
      broadcast({ type: 'away-hours', edge: e.edge, text: e.text });
      if (e.chat) { try { chatNotifier.notifyAway(e.text); } catch {} }
    },
  });
  watch.tick();
  _awayWatchTimer = setInterval(() => watch.tick(), AWAY_WATCH_TICK_MS);
  _awayWatchTimer.unref();
}

const NETWORK_WATCH_TICK_MS = 60_000;
let _networkProbe = (origin) => probeReachable(origin);
let _networkWatch = null;
function networkWatch() {
  return (_networkWatch ||= createNetworkWatch({
    settings: () => effectiveNetworkWait(),
    listRuns: () => listNetworkWaitRuns(),
    hasResumeTicket: (id) => resumeTicketsFor(id).length > 0,
    probe: (origin) => _networkProbe(origin),
    resume: async (r) => {
      const out = await resumeRun(r.id, {
        by: NETWORK_ACTOR, auto: r.resumePoint.runAuto === true, resumeCause: 'network',
        mock: serverMockMode(),
      });
      const since = new Date(r.resumePoint.network.since);
      appendAuditById(r.id, `Network back: ${hostOf(r.resumePoint.network.origin)} answers again. Run resumed${byActor(NETWORK_ACTOR)} (waiting since ${since.toISOString().slice(11, 16)} UTC).`, { actor: NETWORK_ACTOR });
      return out;
    },
    log: (m) => console.warn(`[worca-ui] network watch: ${m}`),
  }));
}
let _networkWatchTimer = null;
function startNetworkWatch() {
  if (_networkWatchTimer) return;
  networkWatch().tick().catch(() => {});
  _networkWatchTimer = setInterval(() => { networkWatch().tick().catch(() => {}); }, NETWORK_WATCH_TICK_MS);
  _networkWatchTimer.unref();
}

const defaultChatFileFetch = (url, init) => fetch(url, init);
let chatFileFetch = defaultChatFileFetch;
provide(ctx, { get chatFileFetch() { return chatFileFetch; } });

function runGroupIds(res, body) {
  const raw = Array.isArray(body?.pipelineIds) ? body.pipelineIds : (body?.pipelineId ? [body.pipelineId] : null);
  if (!raw || !raw.length || raw.length > 200 || raw.some((x) => typeof x !== 'string' || !x)) {
    badRequest(res, 'pipelineIds must list 1 to 200 run ids');
    return null;
  }
  return [...new Set(raw)];
}
provide(ctx, { runGroupIds });

const webhookSecret = () => String(process.env.WORCA_GH_WEBHOOK_SECRET || '').trim();
const adoWebhookSecret = () => String(process.env.WORCA_ADO_WEBHOOK_SECRET || '').trim();
provide(ctx, { webhookSecret, adoWebhookSecret });
setPrAutoFinisher(createPrAutoFinisher({ openRunPrs: automationDraftPr, openMemberPr, openSequencePr: ctx.openSequencePr, noteSequenceStates: runSequences.noteSequenceStatesNow, changed: emitChanged,
  pushRemoteUrls: async (dirs) => (await Promise.all(dirs.map((dir) => pickPrRemotes({}, dir).catch(() => ({}))))).map((p) => p.pushR?.pushUrl || p.pushR?.fetchUrl).filter(Boolean) }));
for (const mod of ROUTE_SEGMENTS[0]) mod.register(app, ctx);
let pageCapture = createPageCapture();
provide(ctx, { get pageCapture() { return pageCapture; } });

registerRequirementsRoutes(app, { broadcast, server, deps: {
  startRun: (body, opts) => invokeStartRun(body, null, opts),
  runSummary: requirementsRunSummary,
} });
const designApi = registerDesignRoutes(app, { broadcast, deps: { designBuilds, brokerStartRefusal, renameThread: (id, title, from) => { try { const t = askGetThread(id); if (t && (t.title == null || t.title === String(from).slice(0, 120))) askUpdateThread(id, { title: String(title).slice(0, 120) }); } catch {} }, dropGrants: (id) => previewGrants.revokeDesign(id), versions: { list: listVersions, restore: (id, n) => restoreVersion({ designId: id, n }) }, postSystemNotice: postAskSystemNotice, thumbs: designThumbs, soundCards } });
provide(ctx, { designApi });
registerPreviewTokenRoute(app, { flagGate: requireFlag('design'), grants: previewGrants, getDesign, viewerOf: askViewer });

let autoRescanOn = true;
provide(ctx, { get autoRescanOn() { return autoRescanOn; } });

const uiControl = { token: null, onShutdown: null, startedAt: null };
provide(ctx, { uiControl });

async function brokerRefusalFor(personOf, modelIds) {
  if (!brokerEnabled() || !modelIds || !modelIds.length) return null;
  try {
    try { await syncPluginSlots(); } catch {}
    const info = await brokerInfo();
    let person = 'local';
    if (info.mode === 'multi') {
      const name = personOf();
      if (name == null) return null;
      person = name;
    }
    const r = missingCredentials(modelIds, modelSlot, (await personSlots(person)).slots || []);
    if (!r.missing.length && !r.errors.length) return null;
    const one = r.missing.length === 1 && !r.errors.length ? r.missing[0] : null;
    const where = info.publicUrl ? ` Add it on the key page (${info.publicUrl}), then try again.` : ' Add it to the credential broker, then try again.';
    if (one) {
      return one.state === 'invalid'
        ? `Your ${one.label} was rejected by the provider.${where}`
        : `You haven't added your ${one.label} yet, and ${one.models.join(', ')} needs it.${where}`;
    }
    return `Can't start: ${describeMissing(r, info.publicUrl)}`;
  } catch {
    return null;
  }
}

async function brokerStartRefusal(req, modelIds) {
  return brokerRefusalFor(() => askViewer(req), modelIds);
}

function bearerMatches(header, expected) {
  if (!expected || typeof header !== 'string') return false;
  const m = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!m) return false;
  const a = Buffer.from(m[1]);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
provide(ctx, { brokerStartRefusal, bearerMatches });
const modelTestsInFlight = new Set();
provide(ctx, { modelTestsInFlight });

let EGRESS = null;
let EGRESS_LIVE = null;
const egressNow = () => (EGRESS_LIVE ? EGRESS_LIVE.current() : EGRESS);
const proxyHost = createProxyHost({ egress: egressNow, apply: (np) => (EGRESS_LIVE ? EGRESS_LIVE.apply(np) : null) });

const SETUP_JOBS = new Map();
let setupRunning = null;
let setupDepsOverride = {};
let setupProbesOverride = null;
provide(ctx, {
  egressNow, proxyHost, SETUP_JOBS, get setupProbesOverride() { return setupProbesOverride; }, get setupDepsOverride() { return setupDepsOverride; },
  get setupRunning() { return setupRunning; }, set setupRunning(v) { setupRunning = v; },
});

let detectSystemProxyImpl = detectSystemProxy;
provide(ctx, { get detectSystemProxyImpl() { return detectSystemProxyImpl; } });

let askSupersedePrecheck = askSupersedeRefusal;
let askTitleGenerator = null;
provide(ctx, { get askSupersedePrecheck() { return askSupersedePrecheck; }, get askTitleGenerator() { return askTitleGenerator; } });

const MCP_REFUSED_KEYS = ['hash', 'consent', 'bases', 'seeded'];
for (const mod of ROUTE_SEGMENTS[1]) mod.register(app, ctx);

app.use('/api/mcp', (req, res, next) => {
  if (isObj(req.body)) {
    const bad = MCP_REFUSED_KEYS.find((k) => Object.hasOwn(req.body, k));
    if (bad) return badRequest(res, `"${bad}" cannot be set here`);
  }
  next();
});

function setsAliasPath(path) {
  const m = /^\/api\/sets(?:\/([^/]*))?(\/.*)?$/i.exec(path);
  if (!m) return null;
  if (!m[1]) return m[2] ? null : '/api/mcp/sets';
  return SETS_API_NOUNS.includes(m[1].toLowerCase()) ? `/api/mcp/${m[1]}${m[2] ?? ''}` : `/api/mcp/sets/${m[1]}${m[2] ?? ''}`;
}
for (const mod of ROUTE_SEGMENTS[2]) mod.register(app, ctx);
app.use((req, res, next) => {
  const to = setsAliasPath(req.path);
  if (!to) return next();
  const url = req.url;
  const q = url.indexOf('?');
  req.url = to + (q < 0 ? '' : url.slice(q));
  app.handle(req, res, (err) => { req.url = url; next(err); });
});
for (const mod of ROUTE_SEGMENTS[3]) mod.register(app, ctx);

app.use('/api/skills', (req, res, next) => {
  if (isObj(req.body)) {
    const bad = MCP_REFUSED_KEYS.find((k) => Object.hasOwn(req.body, k));
    if (bad) return badRequest(res, `"${bad}" cannot be set here`);
  }
  next();
});
async function writeExtras(runId, list, dirOverride = null, reserved = []) {
  if (!Array.isArray(list) || list.length === 0) return [];
  const dir = dirOverride || path.join(os.tmpdir(), `orchestrator-extras-${runId}`);
  await fsp.mkdir(dir, { recursive: true });
  const usable = [];
  list.forEach((item, idx) => {
    if (!item || typeof item !== 'object' || typeof item.dataBase64 !== 'string') return;
    usable.push({ name: extrasUploadName(item.name, idx), data: item.dataBase64 });
  });
  const finals = uniqueExtrasNames(usable.map((u) => u.name), reserved);
  const out = [];
  try {
    for (let k = 0; k < usable.length; k += 1) {
      const dest = path.join(dir, finals[k]);
      try {
        await fsp.writeFile(dest, Buffer.from(usable[k].data, 'base64'), { flag: 'wx' });
      } catch (e) {
        throw new Error(`Could not save the attached file "${finals[k]}" (${e && (e.code || e.message)}).`);
      }
      out.push(dest);
    }
  } catch (e) {
    for (const f of out) await fsp.rm(f, { force: true }).catch(() => {});
    await fsp.rmdir(dir).catch(() => {});
    throw e;
  }
  return out;
}

function isTruthy(v) {
  if (v === undefined || v === null) return false;
  const s = String(v).toLowerCase();
  return s === '1' || s === 'true' || s === 'yes' || s === 'on';
}
provide(ctx, { writeExtras, isTruthy });

function serverMockMode() {
  return isMockEnv();
}
for (const mod of ROUTE_SEGMENTS[4]) mod.register(app, ctx);

app.use((req, res, next) => {
  if (req.method !== 'GET') return next();
  if (req.path.startsWith('/api/') || req.path.startsWith('/ws')) return next();
  if (req.path === '/vendor' || req.path.startsWith('/vendor/')) return next();
  sendIndex(res);
});

app.use((err, _req, res, next) => {
  if (res.headersSent) return next(err);
  if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'malformed JSON body' });
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'request body too large' });
  if (err instanceof URIError && err.status === 400) err.expose = true;
  return sendError(res, err);
});

let bootMaintenanceFailed = false;
let heartbeatBrokerDown = false;
let heartbeatBrokerCheckedAt = 0;
async function collectPlatformHeartbeat({ now = Date.now() } = {}) {
  const liveRuns = summarizeRuns();
  const liveIds = liveRuns.flatMap((r) => [r.pipelineId, r.runId]).filter(Boolean);
  if (brokerEnabled() && now - heartbeatBrokerCheckedAt >= HEARTBEAT_INTERVAL_MS - 1000) {
    heartbeatBrokerCheckedAt = now;
    heartbeatBrokerDown = await brokerInfo({ force: true }).then(() => false, () => true);
  }
  const stall = 3 * SCHEDULER_TICK_MS;
  return buildHeartbeatBody({
    liveRuns: [...liveRuns, ...[...runs.values()].filter((r) => r.kind === 'scriptbench').map((r) => ({ kind: r.kind, status: r.status }))],
    dbCounts: dbPipelineCounts({ excludeIds: liveIds }),
    version: PKG_VERSION,
    nextScheduledAt: nextScheduledAt(),
    today: todayCounts({ now }),
    signals: {
      brokerDown: heartbeatBrokerDown,
      dbWriteFailed: !dbWritable(),
      diskFull: await diskNearlyFull(worcaHome()),
      bootFailed: bootMaintenanceFailed,
      schedulerStale: !!ctx._schedulerTimer && ctx._schedulerLastTickAt > 0 && now - ctx._schedulerLastTickAt > stall,
    },
    busy: {
      askTurns: [...askJobs.values()].filter((j) => j.status === 'running').length,
      terminals: terminals.live().length,
      actions: actions.running().length,
      setupJobs: setupJobs.size,
    },
  });
}

const SHUTDOWN_STEPS_MS = 8_000;
async function settleShutdownSteps(steps, { timeoutMs = SHUTDOWN_STEPS_MS, log = console.warn } = {}) {
  const pending = new Set(Object.keys(steps));
  const run = Object.entries(steps).map(([name, fn]) => Promise.resolve().then(fn).catch(() => {}).finally(() => pending.delete(name)));
  let timer;
  await Promise.race([Promise.allSettled(run), new Promise((r) => { timer = setTimeout(r, timeoutMs); })]);
  clearTimeout(timer);
  if (pending.size) log(`[worca-ui] shutdown: ${[...pending].join(', ')} did not stop within ${Math.round(timeoutMs / 1000)} s; exiting anyway`);
  return [...pending];
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const hostingRun = runFolderHosting(PROJECT_ROOT, worcaHome());
  if (hostingRun) {
    console.error(`[worca-ui] Worca is started from a run's folder (${hostingRun}), which Worca deletes when that run is discarded or archived. Start Worca from your own clone or another worktree, or run \`npm start --scratch\` for a throwaway home and port. Not starting.`);
    process.exit(1);
  }

  tightenSettingsFileMode(); warnSettingsProblem(); await migrateCorporateProxyFlag();
  await migrateKeepAwakeFlag();
  await migrateSecretVaultFlag();
  try { graduateAutomations({ settings: settingsToChange }); } catch (err) { automationsHeld = true; console.warn(`[worca-ui] automations upgrade: ${err?.code === 'JSON_UNREADABLE' ? 'automations and their webhooks wait until settings.json is corrected and Worca is started again' : err?.message || err}`); }
  // Why: The proxy login, channels and plugin models read vaulted secrets
  // once at start: not awaited, they read as empty.
  noteStoreCheck(await startSecretVault({ reason: 'start', deployment: DEPLOYMENT }));
  let fetchProxy = null;
  try {
    // Why: An agent or a fetch started before this would escape the outbound network policy.
    EGRESS_LIVE = await startLiveEgress({
      vaultSettled: true,
      log: (l) => console.log(`[worca-ui] egress: ${l}`),
      onEnvChange: () => { fetchProxy = reinstallEnvProxy(fetchProxy); },
    });
    const egressLine = egressNotice(EGRESS_LIVE.current());
    if (egressLine) console[egressLine.level === 'warn' ? 'warn' : 'log'](`[worca-ui] ${egressLine.text}`);
    startSidecarBoot({ networkProxy: networkProxySettings, log: (lv, t) => console[lv === 'warn' ? 'warn' : 'log'](`[worca-ui] ${t}`) });
  } catch (err) {
    console.error(`[worca-ui] outbound network policy: the policy proxy could not start (${err && err.message ? err.message : err}). Not starting.`);
    process.exit(78);
  }

  // Why: Before the broker check: that call needs the proxy too, or Worca behind one refuses to start.
  fetchProxy = useEnvProxy();
  const proxyLine = proxyNotice(fetchProxy);
  if (proxyLine) console[proxyLine.level === 'warn' ? 'warn' : 'log'](`[worca-ui] ${proxyLine.text}`);
  const withheldLine = withheldProxyNotice();
  if (withheldLine) console.warn(`[worca-ui] ${withheldLine}`);

  if (REMOTE_ACCESS_CHECK.errors.length) {
    for (const e of REMOTE_ACCESS_CHECK.errors) console.error(`[worca-ui] remote access: ${e}`);
    console.error('[worca-ui] not starting. See docs/remote-access.md.');
    process.exit(1);
  }
  for (const w of REMOTE_ACCESS_CHECK.warnings) console.warn(`[worca-ui] remote access: ${w}`);
  {
    const { errors } = identityHeaderTrust(process.env);
    if (errors.length) {
      for (const e of errors) console.error(`[worca-ui] identity header: ${e}`);
      console.error('[worca-ui] not starting. See docs/remote-access.md.');
      process.exit(1);
    }
  }

  const badSecretFiles = secretFileRefusals({ names: ['WORCA_EGRESS_SECRET_FILE', 'WORCA_GH_APP_KEY_FILE'] });
  if (badSecretFiles.length) { for (const e of badSecretFiles) console.error(`[worca-ui] secrets: ${e}`); console.error('[worca-ui] not starting.'); process.exit(78); }

  {
    const shared = !!identityCheck || !!String(process.env.WORCA_IDENTITY_HEADER || '').trim();
    const b = await checkBrokerAtBoot({ shared, log: (l) => console.log(l) });
    for (const w of b.warnings) console.warn(`[worca-ui] credentials: ${w}`);
    if (b.fatal.length) {
      for (const e of b.fatal) console.error(e.startsWith('worca:') ? e : `[worca-ui] credentials: ${e}`);
      console.error('[worca-ui] not starting.');
      process.exit(78);
    }
    if (b.on) {
      const slots = (b.info?.slots || []).map((s) => s.id).join(', ');
      console.log(`[worca-ui] credentials: broker ${b.info?.mode}${b.info?.publicUrl ? `, key page ${b.info.publicUrl}` : ''}, slots ${slots}`);
    }
  }

  {
    const g = currentGitState();
    console.log(g.available ? `[worca-ui] git ${g.version || '(WORCA_GIT=1)'}${g.path ? ` at ${g.path}` : ''}`
      : `[worca-ui] git: not available (${g.reason}); git features are hidden`);
  }

  try {
    seedBuiltinMarketplace();
  } catch (err) {
    console.error(`[worca-ui] builtin marketplace seed skipped: ${err && err.message ? err.message : err}`);
  }

  bootMaintenance().then((summary) => {
    autoResumeOnBoot({ interruptedIds: summary?.reconciledIds || [] })
      .then((boot) => {
        try {
          const rec = readUpdateRecord();
          if (rec && rec.resumed == null && ((rec.state === 'installed' && rec.to === RUNNING_VERSION) || (rec.state === 'failed' && rec.from === RUNNING_VERSION))) {
            writeUpdateRecord({ ...rec, resumed: boot?.resumed?.length ?? 0 });
          } else if (rec && (rec.state === 'requested' || rec.state === 'installing') && rec.pid !== process.pid) {
            writeUpdateRecord({ ...rec, state: 'failed', reason: 'Worca restarted before the update ran. Update from a terminal instead.', output: '', finishedAt: new Date().toISOString() });
          }
        } catch {}
        return boot;
      })
      .catch((err) => console.error(`[worca-ui] auto-resume failed: ${err && err.message ? err.message : err}`));
  }, (err) => {
    bootMaintenanceFailed = true;
    console.error(`[worca-ui] boot maintenance failed: ${err && err.message ? err.message : err}`);
  });

  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.error(`[worca-ui] port ${PORT} is already in use; is the UI already running?`);
      console.error(`[worca-ui] check with \`worca ui status\`, restart with \`worca ui restart\`, or pick a port: \`worca ui --port <n>\``);
      process.exit(1);
    }
    console.error(`[worca-ui] server error: ${err && err.message ? err.message : err}`);
  });

  let shuttingDown = false;
  let wroteInstanceFile = false;
  const exitCodeFor = (signal) => (signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : signal === 'update' ? UPDATE_EXIT_CODE : 0);
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[worca-ui] stopping (${signal})`);
    const hardExit = setTimeout(() => {
      console.error('[worca-ui] shutdown did not finish in time; exiting anyway');
      process.exit(exitCodeFor(signal));
    }, drainTimeoutMs() + SHUTDOWN_STEPS_MS + 5_000);
    drainServer({ reason: signal })
      .then(() => settleShutdownSteps({ chat: () => channelHost.stop(), actions: () => actions.stopAll(), terminals: () => terminals.closeAll(), prWatch: () => prWatcher.runner.stop(), automations: () => automations.runner.stop() }))
      .finally(() => { clearTimeout(hardExit); keepAwake.stop(); process.exit(exitCodeFor(signal)); });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  // Why: Another server on this home may own the file by now: without ifPid this exit would delete its token.
  process.on('exit', () => { if (wroteInstanceFile) removeUiInstance({ ifPid: process.pid }); });

  server.listen(PORT, HOST, () => {
    const port = server.address().port;
    const url = uiUrl({ host: HOST, port });
    console.log(`[worca-ui] listening on ${url} (bound to ${HOST})`);
    if (REMOTE_MODE) {
      const id = REMOTE_ACCESS.identity;
      const who = identityCheck ? `identity: ${id.provider} (${id.provider === 'issuer' ? id.issuer : id.teamDomain})` : 'identity: NOT CHECKED';
      console.log(`[worca-ui] remote access on for ${REMOTE_ACCESS.allowedHosts.join(', ')}; ${who}`);
    }
    uiControl.token = UI_TOKEN;
    uiControl.onShutdown = shutdown;
    uiControl.startedAt = new Date().toISOString();
    writeUiInstance({
      pid: process.pid, host: HOST, port, token: uiControl.token,
      version: PKG_VERSION, startedAt: uiControl.startedAt,
    }).then(() => { wroteInstanceFile = true; }, (err) => {
      console.error(`[worca-ui] could not write the instance file (\`worca ui stop\` cannot stop this server; use Ctrl+C): ${err && err.message ? err.message : err}`);
    });
    ensureSetupMarker({ isFresh: isFreshInstall() }).catch((err) => { if (err?.code !== 'JSON_UNREADABLE') console.error(`[worca-ui] setup marker at boot failed: ${err && err.message ? err.message : err}`); });
    startQuietly('chat channel host failed to start', () => { channelHost.start(); }, { log: console.error });
    startQuietly('chat reconcile at boot failed', () => {
      for (const c of listActiveConversations()) { watchChatThread(c.askThreadId); enqueueChatWork(`${c.platform}:${c.chatId}`, () => chatBridge.reconcile(c)); }
    }, { log: console.error });
    startQuietly('secrets probe', () => startSecretsProbe({ log: (m) => console.log(m) }), { log: null });
    startQuietly('team metrics background', () => startTeamMetricsBackground({ log: (m) => console.warn(m) }));
    startQuietly('team memory background', () => {
      startTeamMemoryBackground({ log: (m) => console.warn(m) });
      teamMemoryEvents.on('changed', ({ projectKey: key, action }) => {
        try {
          broadcast({ type: 'memory-team-changed', projectKey: key, action });
          if (action === 'available' || action === 'available-dismissed') emitChanged('projects-changed', 'updated');
          if (action === 'followed' && PROJECT_KEY_RE.test(key)) emitMemoryChanged(`projects/${key}`);
        } catch {}
      });
    });
    startQuietly('project sync background', () => startProjectSyncBackground({ log: (m) => console.warn(m) }));
    startQuietly('PR watch', () => prWatcher.runner.start());
    startQuietly('automations', () => { if (!automationsHeld) automations.runner.start(); });
    startQuietly('model bridge', () => startBridge({ log: (m) => console.warn(m) }));
    startQuietly('team policy background', () => startTeamPolicyBackground({
      log: (m) => console.warn(m),
      onTick: async () => {
        const scopes = await listPolicyScopes();
        const docs = [];
        for (const s of scopes.projects) if (s.home && !docs.some((d) => d.slug === s.home)) {
          const r = await resolveProjectPolicy(s.path, { discover: false }).catch(() => null);
          if (r?.ok) docs.push({ slug: r.home, doc: r.doc });
        }
        const seeded = await seedPolicyMarketplaces(docs);
        for (const s of seeded) if (s.added) { console.warn(`[worca-ui] team policy: added marketplace ${s.url} (asked for by ${s.homes.join(', ')})`); emitChanged('plugins-changed', 'marketplace-seeded'); }
      },
    }));
    startQuietly('scheduler', () => startScheduler());
    scheduleRunRetention(60_000);
    if (startPlatformHeartbeat({ collect: collectPlatformHeartbeat, log: (m) => console.warn(m) })) {
      console.log('[worca-ui] heartbeat: reporting to WORCA_HEARTBEAT_URL every 60 s');
    }
    startAwayHoursWatch();
    startQuietly('network watch', () => startNetworkWatch());
    const keptTimer = setInterval(() => {
      releaseKeptCheckouts({ busy: busyActionRunIds(), stopServices: stopCheckoutServices })
        .then(({ released }) => { if (released.length) emitChanged('pipelines-changed', 'updated'); })
        .catch(() => {});
      void releasesPass();
    }, 3_600_000);
    keptTimer.unref();
  });
}

export { app, server };
export const _testing = {
  ctx,
  toolTabs, tabTools, askTabBridge, previewTokens, setPageCapture: (c) => { pageCapture = c || createPageCapture(); },
  chatBridge, invokeAskCard, askBus, watchChatThread, chatAgentModeFor, chatTurnIdentity, settleStaleParkedEntries,
  setChatFileFetch: (fn) => { chatFileFetch = typeof fn === 'function' ? fn : defaultChatFileFetch; },
  setSupersedePrecheck: (fn) => { askSupersedePrecheck = typeof fn === 'function' ? fn : askSupersedeRefusal; },
  setTitleGenerator: (fn) => { askTitleGenerator = typeof fn === 'function' ? fn : null; },
  setEgress: (e) => { EGRESS = e; },
  setLiveEgress: (l) => { EGRESS_LIVE = l; },
  setSystemProxyDetect: (fn) => { detectSystemProxyImpl = fn || detectSystemProxy; },
  setSetupDeps: (o) => { setupDepsOverride = o || {}; },
  setSetupProbes: (p) => { setupProbesOverride = p || null; },
  resetSetup: () => { setupDepsOverride = {}; setupProbesOverride = null; setupRunning = null; SETUP_JOBS.clear(); },
  setUpdateFetcher: (fn) => { updateFetcherOverride = typeof fn === 'function' ? fn : null; updateChecker.clear(); },
  setSourceBuild: (v) => { sourceBuildOverride = typeof v === 'boolean' ? v : null; updateChecker.clear(); },
  setVersionsFetcher: (fn) => { versionsFetcherOverride = typeof fn === 'function' ? fn : null; versionLister.clear(); },
  setNpmProbe: (fn) => { npmProbeOverride = typeof fn === 'function' ? fn : null; },
  setUpdateDeployment: (d) => { updateDeploymentOverride = d || null; },
  setUpdateMockOverride: (v) => { updateMockOverride = typeof v === 'boolean' ? v : null; },
  resetUpdateRequest: () => { updateRequested = false; },
  pkgVersion: RUNNING_VERSION,
  wireRun, summarizeRuns, fireTicket, afterMembersChanged, markResumedRescan,
  chatActions, channelHost, handleChatInbound, enqueueChatWork, answerRun,
  chatNotifier, resumeRun, askJobs, startAskTurn, askAgentRelay, askFollowers, askDeleting, resolveAskContext, flipCard, askWebAccessFor, switchThreadScope,
  startCloneJob, followCloneCard, CLONE_JOBS, GIT_ONLY_ROUTES, MARKET_JOBS, pruneMarketJobs, marketJobFailure,
  emitDiffCommentsChanged, emitAskWorktrees, askWorktreesEnvelope, deleteAskThreadFully,
  askTrackRun, attachAskFollower, liveRunEntry, liveDefragRun, askRefResolver, requirementsRunSummary, invokeStartRun, memoryScopeKey, askSystemPromptFor, askMemoryMutation,
  uiControl, bearerMatches, uiToken: () => UI_TOKEN,
  broadcast, sockets, askFilesRunDir,
  validateResumeTarget, resumeTargetDirs, maybeScheduleLimitResume, fireResumeTicket, stopPausedPipeline,
  trackHeartbeat, heartbeatTick, autoResumeOnBoot, bootResumePicks, collectPlatformHeartbeat, settleShutdownSteps,
  askCommandBridge, askProxyBridge, askCommands, askCommandsEnabled, askCommandTarget, drainAskDeferred, startScopeEventTurn, startTerminalEventTurn, terminals, prWatcher, automations, automationDraftPr, liveRunOnBranch, terminalResolveOnBranch, prWatchMergeBase, prWatchOrigin, prWatchFrame,
  prWatcherDeps, askPrFixRun, prFixRoundOf,
  applySettingsPatch, applyProjectSettingsPatch, askChatActions, askChatSettings, askChatTurnDeps, askChangesAction,
  afterRunSettled,
  startAutoRescan, sweepRunRetention,
  networkWatchTick: () => networkWatch().tick(),
  setNetworkProbe(fn) { _networkProbe = fn; },
  setAutoRescan(on) { autoRescanOn = on !== false; },
  startRunHandler: async (req, res) => { const { status, body } = await startRun(req.body, originFrom(resolveIdentity(req), req)); return res.status(status).json(body); },
  scanRequest: async (req, res, target) => { const { status, body } = await scanStarter.start(target, { mock: req.body?.mock === true, starter: req }); return res.status(status).json(body); },
};
