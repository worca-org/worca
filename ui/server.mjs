// ui/server.mjs
// Express static server + REST API + WebSocket bridge that drives the
// deterministic orchestrator core. Only non-builtin deps: express + ws.
//
// Run:  node ui/server.mjs   (or `npm start`)
// Env:  PORT (default 4317), WORCA_MOCK / ORCH_MOCK (truthy = every run and Claude job is a
//       mock, whatever body.mock says; the UI shows a MOCK pill and locks its Mock switch on)
// Flag: --scratch (`npm start --scratch`) = a temp WORCA_HOME and a free port; see scratch-start.mjs

import '../src/core/scratch-start.mjs'; // first: sets env before any module reads it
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
import { reapAgentGroupsAtBoot } from '../src/core/engines/index.mjs';
import { reconcileStaleRunning, listNetworkWaitRuns } from '../src/core/runs/run-ownership.mjs';
import { countPipelines } from '../src/core/runs/run-history.mjs';
import { runRootSweepLookups, legacySweepLookups, readPipelineStateById } from '../src/core/runs/run-lookup.mjs';
import { appendAuditById } from '../src/core/runs/run-record.mjs';
import { listProjects, normalizeProjectPath, countProjects, worcaHome } from '../src/core/projects.mjs';
import { projectDirForKey, resumeTargetDirs } from '../src/core/run-resume.mjs';
import { renderIndexHtml, INDEX_THEME_ANCHOR, FLAG_GATES_ANCHOR, SHELL_CSP } from '../src/core/index-html.mjs';
import { gitState, gitAvailable, currentGitState, onGitChange, GIT_MISSING } from '../src/core/git-available.mjs';
import { allFlags, flagEvents, flagEnabled, requireFlag } from '../src/core/flags.mjs';
import { createKeepAwake, countWorking } from '../src/core/keep-awake.mjs';
import {
  runRootMode, updateCheckEnabled, theme as storedTheme, uiLevel as storedUiLevel, setUiLevel, defaultUiLevel, nightModeSettings, nightModeToggle,
  nightModeHereSince, actionsSettings, effectiveNetworkWait, networkProxySettings, migrateCorporateProxyFlag, tightenSettingsFileMode,
  keepAwakeEnabled, migrateKeepAwakeFlag, migrateSecretVaultFlag, readSettings, onboardingPrefs,
} from '../src/core/settings.mjs';
import { sweepAllBackends } from '../src/core/exec-env/sweep.mjs';
import { markServerProcess } from '../src/core/exec-env/build.mjs';
import { extrasUploadName, uniqueExtrasNames } from '../src/shared/extras-names.mjs';
import { resolveNightConfig } from '../src/core/night/config.mjs';
import { effectiveNightConfig } from '../src/core/night/effective.mjs';
import { nightAnsweredSince } from '../src/core/night/store.mjs';
import { createAwayHoursWatch } from '../src/core/night/hours-watch.mjs';
import {
  ASK_ID_RE, getThread as askGetThread, updateThread as askUpdateThread, sweepEmptyThreads, sweepStreamingMessages, sweepCloningCards,
  sweepDesignRoundCards, sweepRunQuestionCards, sweepStartingCards, appendMessage as askAppendMessage, listMessages as askListMessages,
  findCard as askFindCard, newAskId, supersedeRefusal as askSupersedeRefusal,
} from '../src/core/ask/store.mjs';
import { ASK_LIMITS } from '../src/core/ask/limits.mjs';
import { sweepAskWorktrees } from '../src/core/ask/worktrees.mjs';
import { proseHead } from '../src/core/ask/redact.mjs';
import { mockEnabled } from '../src/core/claude-runner.mjs';
import { startTeamMetricsBackground, metricsEvents } from '../src/core/metrics/sync.mjs';
import { policyEvents, resolveProjectPolicy, listPolicyScopes, startTeamPolicyBackground } from '../src/core/policy/sync.mjs';
import { SETS_API_NOUNS } from '../src/core/mcp/definitions.mjs';
import { reconcileMcpStore } from '../src/core/mcp/catalog.mjs';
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
import { reapOrphans } from '../src/core/actions/registry.mjs';
import { markInterruptedSessions } from '../src/core/terminal/store.mjs';
import { sweepBranchWorktrees } from '../src/core/terminal/worktrees.mjs';
import { pidAlive, terminalReapOptions } from '../src/core/terminal/pty.mjs';
import { createPageCapture } from '../src/core/page-capture.mjs';
import { markInterruptedSetups, enforceCheckoutCap, releaseKeptCheckouts, withRunLock } from '../src/core/checkout.mjs';
import { finishCutShortArchives } from '../src/core/run-retention.mjs';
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
import {
  DEFAULT_UI_PORT, UI_TOKEN_HEADER, newUiToken, writeUiInstance, removeUiInstance, uiUrl, keepIdleConnections,
} from '../src/core/ui-instance.mjs';
import { widgetCardFlipped } from '../src/core/chat-widgets/holds.mjs';
import { listActiveConversations } from '../src/core/chat/conversations.mjs';
import { sweepV1Runs } from '../src/core/db.mjs';
import {
  registerRequirementsRoutes, requirementsChangeNotifier, REQUIREMENTS_UPLOAD_ROUTES, REQUIREMENTS_UPLOAD_JSON_LIMIT, requirementsUploadSlots,
} from '../src/core/requirements/routes.mjs';
import { recoverTestsAtBoot, sweepTestCopiesAtBoot } from '../src/core/workflow-tests/start.mjs';
import { createRunEventHook, createRunSummary } from '../src/core/requirements/start.mjs';
import { recoverInterrupted as recoverRequirements } from '../src/core/requirements/interview.mjs';
import { recoverBriefs } from '../src/core/requirements/brief-job.mjs';
import { recoverAttachmentReads, sweepReadFolders, sweepTempBodies } from '../src/core/requirements/attachment-job.mjs';
import { createDesignBuilds } from '../src/core/design/registry.mjs';
import { designCaps } from '../src/core/design/limits.mjs';
import { registerDesignRoutes } from '../src/core/design/routes.mjs';
import { createThumbs } from '../src/core/design/thumb.mjs';
import { recoverDesignBuilds } from '../src/core/design/recover.mjs';
import { createPreviewGate, designPreviewInline, registerPreviewTokenRoute } from '../src/core/design/preview-gate.mjs';
import { previewGrants } from '../src/core/design/preview-grants.mjs';
import { renderPreviewDoc } from '../src/core/design/preview-doc.mjs';
import { getDesign, getBuild, updateDesign } from '../src/core/design/store.mjs';
import { createRoundReceipts, ROUND_STATE_OF } from '../src/core/design/round-receipts.mjs';
import { createDesignChatActions } from '../src/core/design/chat-actions.mjs';
import { cardStart, createSoundCards } from '../src/core/design/sound-cards.mjs';
import { stageDesignKit } from '../src/core/design/kit.mjs';
import { designWorkDir } from '../src/core/design/paths.mjs';
import { designIdForThread } from '../src/core/design/chat-thread.mjs';
import { listVersions, restoreVersion, snapshotVersion } from '../src/core/design/versions.mjs';
import { drainTimeoutMs } from '../src/core/drain.mjs';
import { sweepRunRoots, sweepLegacyWorktreesAll } from '../src/core/worktree.mjs';
import { scrubGitText } from '../src/core/git-sync.mjs';
import { draftReleasesOnMerge } from '../src/core/draft-release.mjs';
import { projectSyncEvents, startProjectSyncBackground } from '../src/core/project-sync.mjs';
import { watchReadiness } from '../src/core/repo-readiness/projects.mjs';
import { runSyncOpts, syncPrecheck } from '../src/core/sync-before-run.mjs';   // Sync before run: per-member options and the start's precheck
import { graduateAutomations, verifyGithubSignature, recordDelivery } from '../src/core/automations.mjs';
import { azureWebhookItems } from '../src/core/automation-azure.mjs';
import { createPrAutoFinisher, setPrAutoFinisher } from '../src/core/pr-auto-finish.mjs';
import { roundOrigin, nextRound } from '../src/core/run-rounds.mjs';
import { createNetworkWatch, NETWORK_ACTOR } from '../src/core/network-wait.mjs';
import { probeReachable, hostOf } from '../src/core/upstream-probe.mjs';
import { PROJECT_KEY_RE } from '../src/core/store.mjs';
import { startTeamMemoryBackground, teamMemoryEvents } from '../src/core/memory-team.mjs';
import { ensureSetupMarker } from '../src/core/onboarding.mjs';
import { sweepBenchDirs, benchRoot } from '../src/core/script-bench.mjs';
import { seedBuiltinMarketplace } from '../src/core/marketplaces.mjs';
import { readPluginConfig } from '../src/core/plugin-config.mjs';
import { TokenBucket } from '../src/core/chat/rate-limiter.mjs';
import { resumeTicketsFor } from '../src/core/scheduler.mjs';
import { onNotification } from '../src/core/notifications.mjs';
import { withheldProxyNotice } from '../src/core/plugin-shim.mjs';
import { sweepRepoLooks } from '../src/core/auto/repo-look.mjs';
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
import { runBootStep, startQuietly } from '../src/core/boot-steps.mjs';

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
import { createToolPanel } from './server/tool-panel.mjs';
import { createWorkspaceScans } from './server/workspace-scans.mjs';
import { brandIconFiles, resolveBrandIconsDir, resolveHljsAssets, sendVendorFile, vendorFiles } from './server/vendor-files.mjs';
import { badRequest, errorResponse, sendError } from './routes/http.mjs';
import { noteStoreCheck, startSecretsProbe } from './routes/settings/secrets.mjs';
import { askCardRoute } from './routes/chat/thread-cards.mjs';

// ── node:sqlite runtime guard + warning filter ──────────────────────────────────
// Drop ONLY the one-time ExperimentalWarning emitted by node:sqlite (the module is
// stable enough for our use but still flagged experimental). Everything else (deprec-
// ations, etc.) is re-printed unchanged. Belt-and-suspenders with the npm scripts'
// --disable-warning=ExperimentalWarning (the primary suppressor): this filter is the
// direct-bin fallback. We removeAllListeners('warning') FIRST so Node's default
// printer no longer fires (a bare listener would NOT suppress the warning and would
// double-print every OTHER warning), then attach our single filtering listener.
// The credential broker's secret leaves process.env before anything can spawn: no child inherits it.
sealBrokerSecret(); sealEgressSecret(); sealGithubAppKey();   // and the egress sidecar's, and the GitHub App key's (read once)
process.removeAllListeners('warning');
process.on('warning', (w) => {
  if (w && w.name === 'ExperimentalWarning' && /SQLite/i.test(w.message)) return;
  process.stderr.write(`${w?.stack || w?.message || w}\n`);
});
// Fail fast on an unsupported Node / missing node:sqlite BEFORE any DB is opened.
preflightNode();
// Backstop for `npm start` / `node ui/server.mjs`, which bypass the CLI's check:
// refuse to start on stale dependencies rather than fail mid-run on a lazy import.
// (express, ws and htmlparser2 are imported statically above, so a missing one of
// those still fails at load, before this line.)
preflightDeps();
// This process is the worca server: the only one that may build project environments (it holds the backend
// keys; plans/e2b-execution-design.md §18). A test that imports this module acts as the server.
markServerProcess();
// CONTRACT §0: one git answer before anything can spawn git — at import, so every process that loads this module has it:
// `npm start` / `worca ui`, and the CDP proofs and screenshot tools (tools/verify-*-cdp.mjs) that import the server and call
// listen themselves. WORCA_GIT=0|1 answers without a probe (the suite runs with 1).
await gitState();

// What the routes (ui/routes) and the server's own modules (ui/server) read: each name is put on it beside its definition.
const ctx = createServerContext();
const { runs, sockets, askBus, broadcast, emitChanged } = ctx;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(__dirname, 'public');
// The developer kit (/kit, ?jig=1): null unless WORCA_KIT is on and tools/kit exists (it is not published). Read once, here.
const devKit = await loadDevKit({ kitDir: path.join(__dirname, '..', 'tools', 'kit'), deps: { express, readStyleParts: () => stylePartsOf(PUBLIC_DIR) } });
const AGENTS_DIR = path.join(PROJECT_ROOT, 'agents');
const SKILLS_DIR = path.join(PROJECT_ROOT, 'skills');
const require = createRequire(import.meta.url);
const PKG = require('../package.json');
const PKG_VERSION = PKG.version;
// Settings ▸ About identity, fixed at module load. repository.url is normalised
// from npm's git forms (git+https, ssh://git@, git://, scp-style git@host:path)
// to a browsable https URL; releaseUrl points at the tag the release workflow
// publishes from (.github/workflows/release-npm-app.yml: worca-app-v<version>).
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
  // package.json bugs.url, via run-report.mjs so the Settings links and the
  // prefilled issue URL can never disagree. Falls back to <repo>/issues.
  bugsUrl: BUGS_URL || (APP_REPO_URL ? `${APP_REPO_URL}/issues` : ''),
});
// Settings ▸ About "is this the latest Worca?" (issue #841). Read-only: an npm dist-tags read,
// cached in memory (src/core/update-check.mjs). Never at boot, never under mock or node:test:
// the default fetcher refuses without any I/O there. WORCA_UPDATE_CHECK_LATEST=<version> stands
// in for npm (a demo / manual-review aid; never the network). Tests swap the fetcher via _testing.
// A source checkout (`.git` in PROJECT_ROOT) asks nothing and reports status 'source', unless that
// override is set (demos run from source).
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
// PORT=0 is a real value (the OS picks a free port; `--scratch` uses it), not "unset".
const PORT = process.env.PORT === '0' ? 0 : Number(process.env.PORT) || DEFAULT_UI_PORT;
// Bind to loopback by default (S1). WORCA_HOST=0.0.0.0 (the worca image) still
// answers only callers on this machine: local mode needs a loopback Host AND a
// loopback TCP peer (or Docker's gateway, in the image), so a network caller
// sending `Host: localhost` gets a 403 (G4, createPeerGuard). Anything wider
// goes through remote access below.
const HOST = process.env.WORCA_HOST || '127.0.0.1';

// Remote access behind an identity proxy (src/core/remote-access.mjs): opt-in
// via WORCA_ALLOWED_HOSTS + WORCA_CF_ACCESS_* (or WORCA_IDENTITY_ISSUER). Unset = the localhost-only
// contract above, unchanged. A config error stops the server at boot (isMain)
// and, should the app be imported anyway, refuses every non-local request.
const REMOTE_ACCESS = readRemoteAccessConfig(process.env);
const REMOTE_MODE = isRemoteMode(REMOTE_ACCESS);
// local | container | hosted (src/core/deployment.mjs): what Ask Worca is told about where it runs.
const DEPLOYMENT = detectDeployment(process.env, { remoteMode: REMOTE_MODE });
// In the image, a published port reaches worca from the container's gateway (G4).
const PEER_GATEWAYS = DEPLOYMENT === 'container' ? readRouteGateways() : [];
const REMOTE_ACCESS_CHECK = checkRemoteAccessConfig(REMOTE_ACCESS, { bindHost: HOST, gateways: PEER_GATEWAYS });
const isTrustedPeer = createPeerGuard(REMOTE_ACCESS, { gateways: PEER_GATEWAYS,
  relays: watchRelayPeers(DEPLOYMENT === 'container' && !REMOTE_MODE ? process.env : {}) });   // the hardened box's UI relay
const hostGuard = createHostGuard(REMOTE_ACCESS.allowedHosts);
const isLocalRequest = (req) => isTrustedPeer(req) && hostGuard(req);
// X1: WORCA_IDENTITY_HEADER names a person (Ask thread owner, broker bill-to, startedBy) only when the identity
// proxy sent it, from WORCA_IDENTITY_TRUSTED_PROXIES, as on the broker's key page (trusted-proxies.mjs). From any
// other peer it is dropped before anything reads it. Read per request: tests flip the env between requests.
let idHeaderTrust = null;
function dropUntrustedIdentityHeader(req) {
  const key = `${process.env.WORCA_IDENTITY_HEADER || ''}\0${process.env.WORCA_IDENTITY_TRUSTED_PROXIES || ''}`;
  if (idHeaderTrust?.key !== key) idHeaderTrust = { key, ...identityHeaderTrust(process.env) };
  if (idHeaderTrust.header && !idHeaderTrust.trusted(req)) delete req.headers[idHeaderTrust.header];
}
const identityCheck = REMOTE_ACCESS_CHECK.errors.length ? null : createIdentityCheck(REMOTE_ACCESS);
// Keep awake, the account menu's switch (keepAwake setting, default on locally): one OS child holds off idle
// system sleep while any pipeline run has agents working. syncKeepAwake() is cheap and idempotent: call it
// wherever a run's status or pendingQuestion changes, and when the setting changes.
const keepAwake = createKeepAwake({ deployment: DEPLOYMENT, log: (line) => console.warn(line) });
let designChatActions = null;   // a design chat's hand-off to the engine (Design P5), assigned below designRoundReceipts
const designBuilds = createDesignBuilds({ broadcast: (f) => { broadcast(f); designRoundReceipts.onFrame(f); }, caps: designCaps({ deployment: DEPLOYMENT }),
  personOf: (by) => (by && by !== 'local' && (identityCheck || process.env.WORCA_IDENTITY_HEADER) ? by : null), draining: () => DRAIN.on, onLiveChange: () => syncKeepAwake(), deps: { snapshotVersion } });   // Design P8: one build per person behind a shared sign-in (askSharedOwner's rule)
provide(ctx, { designBuilds });
const designThumbs = createThumbs({ notify: broadcast, held: (id) => designBuilds.restoring(id) || designBuilds.starting(id) });   // Design P6: lazy Library thumbnails (`design-thumb` frames); none drawn while a restore or a hand-off rewrites work/
const designRoundReceipts = createRoundReceipts({ threadOfDesign: (id) => getDesign(id)?.threadId || null, listMessages: askListMessages, flipCard: (...a) => flipCard(...a), versionOf: (id) => getDesign(id)?.version ?? 0 });
function appendDesignCardRow(threadId, block) { const message = askAppendMessage(threadId, { role: 'assistant', text: '', status: 'done', blocks: [{ kind: 'card', ...block }] }); broadcast({ type: 'ask-message', threadId, message }); }   // a design card as a chat row of its own: the round's receipt, a sound card
const soundCards = createSoundCards({ getDesign, updateDesign, soundState, listVoices, saveKey: async (apiKey) => { await patchSound({ apiKey }); emitChanged('settings-changed'); }, appendCardRow: appendDesignCardRow, flipCard: (...a) => flipCard(...a), findCard: (threadId, cardId) => askFindCard(threadId, cardId)?.block ?? null, listCards: (threadId) => askListMessages(threadId).flatMap((m) => (Array.isArray(m.blocks) ? m.blocks.filter((b) => b && b.kind === 'card') : [])), newCardId: () => newAskId('card'), start: cardStart({ getActions: () => designChatActions, postNotice: (...a) => postAskSystemNotice(...a), log: (name) => console.error(`[worca-design] a sound card could not start its round: ${name}`) }), log: (name) => console.error(`[worca-design] a sound card failed: ${name}`) });   // Design sound: the chat's two sound cards (no chat model turn; the key never leaves the server)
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

// Browser extension pairings (docs/browser-extension.md). The path resolves per use.
const extensionPairing = createExtensionPairing({ file: () => path.join(worcaHome(), 'extension-pairings.json') });

/**
 * Who is asking: `{ local: true }` for an in-container caller or when no
 * identity check applies, `{ email, sub }` for a valid proxy token (an issuer's
 * also carries name, org, inst, teams and exp), null when refused. Rejects when the identity provider cannot be reached (-> 503).
 */
async function requestIdentity(req) {
  // A caller on this box skips the identity check. Under agent isolation that caller may be the agent, which is
  // safe only because G1 (admitThisBoxCaller, the same isThisBox test) then demands the per-boot token.
  if (isInContainer(req)) return { local: true };
  if (REMOTE_ACCESS_CHECK.errors.length) return null;
  if (!identityCheck) return { local: true };
  return identityCheck(req);
}

// Ids of runs genuinely live in THIS process (non-terminal entries in the runs Map).
// Passed to reconcileStaleRunning so a same-process run is never relabeled. Both the
// short pipelineId (matches pipelines.id) and the runs-Map UUID id are pushed; the UUID
// simply never matches a pipelines.id, so including it is harmless.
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

// `stepgraphify` (§7.3) was emitted by the orchestrator and handled by the client
// but missing here, so the graphify badge only appeared after a reload (via the
// persisted column) and never live. It rides the same pass-through as `stepskills`.
// `exec` and `token` are the graph engine's (§5.7). `phase` stays for the v1
// engine AND for the v2 shim until the graph cut-over retires it.
// `artifact-gone` is this branch's: an indexed artifact whose file the run later
// removed, so the client can drop the row instead of leaving one that 404s.
const EVENT_NAMES = ['exec', 'token', 'log', 'question', 'artifact', 'artifact-gone', 'state', 'done', 'error', 'subagent', 'stepskills', 'stepgraphify', 'title', 'night-decision', 'recovery-auto', 'sessionHost'];
const FINISHED_RUN_CAP = 20;   // finished (done / stopped / error) pipeline entries kept in the runs Map and `hello`

// ---------------------------------------------------------------------------
// WebSocket plumbing
// ---------------------------------------------------------------------------
const app = express();
const server = keepIdleConnections(http.createServer(app));

// Settings › About manual update (issue #841). The version list (npm packument, cached 12 h like the
// check above), who may update, and the handoff record's last result. Never at boot, never under mock
// or node:test (the default fetcher and probe refuse without I/O). Tests swap them via _testing.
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
  return (npmProbePromise ||= probeNpmGlobal({ packageRoot: PROJECT_ROOT }));   // once per process: the install cannot move under us
}
const updateDeployment = () => updateDeploymentOverride ?? DEPLOYMENT;
// Read per call (tests flip it); the value must be our direct parent's pid, never an inherited copy.
const updateSupervised = () => !!uiControl.token && typeof uiControl.onShutdown === 'function' && supervisorMatches(process.env);
const RUNNING_VERSION = canonicalVersion(PKG_VERSION);
let updateRequested = false;

async function currentUpdateEligibility(req = null) {
  if (req && agentMayBeCaller(req)) return { canUpdate: false, reason: 'agent', message: UPDATE_MESSAGES.agent, dryRun: false };
  const deployment = updateDeployment();
  const sourceBuild = sourceBuildOverride ?? isSourceBuild(PROJECT_ROOT);
  const supervised = updateSupervised();
  // Spawn `npm root -g` only when its answer can change the verdict (never on a shared install).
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
// Refuse during the upgrade (before any replay is sent): the Host/Origin guard
// first, then the identity check when remote access is on. The 'connection'
// handler below re-checks the host guard as a second line.
/** An extension socket's pairing (from the worca-ext subprotocol), 'refuse', or null = not ours (S1 path decides). */
function extensionSocketAuth(req) {
  const origin = extensionOrigin(req.headers.origin);
  if (!origin || REMOTE_MODE) return null;
  if (!LOCAL_HOSTNAMES.has(String(hostnameOf(req.headers.host) || '').toLowerCase())) return null;
  const offered = String(req.headers['sec-websocket-protocol'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!offered.includes(EXTENSION_WS_PROTOCOL)) return 'refuse';
  return extensionPairing.verify(origin, offered.find((p) => p.startsWith(TOKEN_PREFIX)) || null) || 'refuse';
}

// noServer: one 'upgrade' listener below routes /ws here and /preview/ to the Browser tab's proxy (issue 1064); with
// `server`, ws answered every other upgrade path with 400 itself.
const wss = new WebSocketServer({
  noServer: true,
  path: '/ws',
  verifyClient: (info, done) => {
    if (!isTrustedPeer(info.req)) return done(false, 403);   // G4: before the extension gate, as for HTTP
    dropUntrustedIdentityHeader(info.req);
    const ext = extensionSocketAuth(info.req);
    if (ext === 'refuse') return done(false, 401);
    if (ext) { info.req.worcaExtension = ext; return done(true); }
    if (!isLocalRequest(info.req)) return done(false, 403);
    requestIdentity(info.req).then(
      // Keep who this is on the upgrade request: the connection handler reads it to scope
      // per-thread Ask frames to their owner (askViewer).
      (who) => {
        if (!who) return done(false, 401);
        info.req.worcaUser = who;
        return admitThisBoxCaller(info.req, { ws: true }) ? done(true) : done(false, 403);   // G1
      },
      () => done(false, 503),
    );
  },
  // The browser extension offers [worca-ext, wex_<token>]: select the name, never echo the token. Other clients offer
  // no subprotocol, so this is never called for them.
  handleProtocols: (protocols) => (protocols.has(EXTENSION_WS_PROTOCOL) ? EXTENSION_WS_PROTOCOL : false),
});
// ws re-emits the http server's 'error' on the WebSocketServer. With no listener
// here, an EADDRINUSE on listen() became an unhandled 'error' event and a full
// stack trace; the http server's own handler (isMain below) is the one that
// reports it, so this side of the pair only has to not throw.
wss.on('error', () => {});
server.on('upgrade', (req, socket, head) => {
  // Node takes the http server's 'error' listener off an upgraded socket; ws's handleUpgrade adds its own, the 400 below
  // and a gate's refusal in upgradePreview would not: a client that resets mid-answer (EPIPE) would end Worca.
  socket.on('error', () => socket.destroy());
  const path = String(req.url || '').split('?')[0];
  if (path === '/ws') { wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req)); return; }
  // No unhandledRejection handler here (F29): a throw inside the upgrade path must end only this socket.
  if (path.startsWith('/preview/')) { upgradePreview(req, socket, head).catch(() => socket.destroy()); return; }
  socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n', () => socket.destroy());
});

/** This process's id, sent in `hello`: a client that sees it change knows event seqs restarted. */
const BOOT_ID = randomUUID();

// Heartbeat. A proxy in front of worca (Cloudflare closes an idle WebSocket after ~100 s)
// drops a socket that carries no frames — a run parked on an open Auto proposal is silent
// for minutes — and every reconnect re-subscribes and replays. A ping every 30 s keeps the
// socket busy; one that has not answered the previous ping is dead and is terminated.
const HEARTBEAT_MS = 30_000;
function trackHeartbeat(ws) {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
}
function heartbeatTick(set = sockets) {
  for (const ws of set) {
    if (ws.isAlive === false) {
      try { ws.terminate(); } catch { /* already gone */ }
      set.delete(ws);
      continue;
    }
    ws.isAlive = false;
    try { ws.ping(); } catch { /* closing */ }
  }
}
const heartbeat = setInterval(() => heartbeatTick(), HEARTBEAT_MS);
heartbeat.unref();

// server.close() only calls back once every connection is gone, and Node's
// closeAllConnections() skips UPGRADED sockets — a WebSocket whose close
// handshake has not completed (a client that vanished, or a test tearing down
// right after ws.close()) keeps the callback from ever firing; under load that
// is a hang. Terminate the lingering clients first so close() is deterministic
// on every OS; the per-socket 'close' handlers below drop them from `sockets`.
{
  const httpClose = server.close.bind(server);
  server.close = (cb) => {
    for (const ws of sockets) { try { ws.terminate(); } catch { /* already gone */ } }
    closePreviewSockets();   // proxied dev-server WebSockets are upgraded sockets too (issue 1064)
    void pageCapture.close();   // the headless Chrome of the tab tools (issue 1064 slice 3)
    return httpClose(cb);
  };
}

// W7: a socket opened with an issuer's identity token closes when that token expires. The client
// reconnects at once through the gate in front, which checks the session again and hands over a
// fresh token, so access that ended (a removed member, a revoked session) ends for open tabs too.
// Cloudflare Access tokens are not short-lived per request, so those sockets stay as they were.
export const WS_TOKEN_EXPIRED = 4001;
const MAX_TIMER_MS = 2 ** 31 - 1;
function closeAtTokenExpiry(ws, who, now = Date.now()) {
  if (who?.provider !== 'issuer' || typeof who.exp !== 'number') return null;
  const ms = Math.min(Math.max(0, who.exp * 1000 - now), MAX_TIMER_MS);
  const timer = setTimeout(() => {
    try { ws.close(WS_TOKEN_EXPIRED, 'sign-in token expired'); } catch { /* already closing */ }
  }, ms);
  timer.unref?.();
  ws.once('close', () => clearTimeout(timer));
  return timer;
}

/** A paired extension's socket: Ask frames only, no runs, no terminals, no other subscriptions. */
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
    // askSocketSees refuses composer threads for extension sockets, so a running composer turn is never replayed.
    if (threadId && askJobs.has(threadId) && askSocketSees(ws, threadId)) replayAskJob(ws, askJobs.get(threadId));
  });
}

wss.on('connection', (ws, req) => {
  if (req.worcaExtension) { acceptExtensionSocket(ws, req); return; }
  // S1: WS upgrades bypass the express middleware chain, so re-apply the
  // loopback guard here (same DNS-rebinding protection as the HTTP routes).
  if (!isLocalRequest(req)) {
    try { ws.close(1008, 'forbidden'); } catch { /* already closing */ }
    return;
  }
  // A paused run this server holds may have been stopped from a terminal since: settle its entry
  // before this tab's hello (and, through the frames, in every open tab), so a reload reads it stopped.
  settleStaleParkedEntries();
  sockets.add(ws); app.emit('page-sockets-changed');
  trackHeartbeat(ws);
  closeAtTokenExpiry(ws, req.worcaUser);
  // Whose Ask threads this socket may see (a shared sign-in's name, else null = all).
  ws.worcaViewer = askViewer(req);
  // Terminal (#573, D13): whether this socket may see and drive terminals, and who its keystrokes belong to.
  ws.terminalAllowed = terminalSameOrigin(req) && terminalEnabledHere(req);
  ws.terminalActor = actorOf(req);
  ws.termAttached = new Set();
  // Optional ?runId=... (or ?genId=/?benchId=) -> replay that entry's buffered
  // events so a reconnecting client immediately sees the full state. Agentgen and
  // bench entries live in the SAME runs Map keyed by genId/benchId, so a single id
  // lookup serves all families.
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
    // Clients may ask to (re)subscribe / replay an entry's history. An agent
    // generation's {type:'subscribe', genId} (or a bench's benchId) is accepted
    // identically to a run's runId.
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
    } catch {
      /* ignore individual socket failures */
    }
  }
}

// After replaying an entry's buffered events, push a CURRENT state snapshot so a
// late-joining socket always has the latest stepper + subAgents even if the run's
// initial 'state' frame was evicted from the ring buffer (MAX_BUFFER = 5000). For a
// RUN this re-seeds the stepper, and is idempotent with any replayed 'state' frame
// (onState merges). An entry whose orch has no `.state` property has no stepper to
// seed, so the `orch.state &&` guard below skips it on purpose.
// getState() returns a clone with an `id` key (not `runId`) and no `type` key, so the
// explicit { runId, type } below are not clobbered by the spread.
function sendStateSnapshot(ws, entry) {
  const orch = entry && entry.orch;
  if (orch && orch.state && typeof orch.getState === 'function') {
    send(ws, { runId: entry.id, type: 'state', ...orch.getState() });
  }
}

// Replay a run/scan/gen entry's buffered events to a (re)connecting socket, then
// push a current state snapshot. A buffered `question` event lingers in the ring
// buffer forever, but is replayed ONLY while it is still the active pending
// question (entry.pendingQuestion, the single source of truth that also seeds
// hello). Once answered — or superseded by a newer question — replaying it would
// resurrect a clarify/gate card on refresh: a zombie that paints a false "paused"
// state over an already-running pipeline and routes its answer to a no-longer-
// pending id ("answer() ignored"). So a question whose id no longer matches the
// active pending question is skipped on replay; every other event passes through.
function replayEntry(ws, entry) {
  const pendingId = (entry.pendingQuestion && entry.pendingQuestion.id) || null;
  for (const ev of entry.events) {
    if (ev.type === 'question' && ev.id !== pendingId) continue;
    send(ws, ev);
  }
  sendStateSnapshot(ws, entry);
}

function broadcastDesignAttached(threadId) { broadcast({ type: 'design-attached', threadId, designId: designIdForThread(threadId) }); }   // ids only, never a title
// CONTRACT §0: a git flip (installed / removed) reaches every open tab as one `git` frame.
onGitChange((s) => broadcast({ type: 'git', git: { available: s.available, version: s.version } }));

/** Requirements (A2 D9): the one run-event hook wireRun calls for every run; it notifies through the same
 *  `requirements-changed` notifier the routes use (silent while the flag is off). */
const requirementsRunEvent = createRunEventHook({ notify: requirementsChangeNotifier(broadcast) });

provide(ctx, { send, broadcastDesignAttached, requirementsRunEvent });

metricsEvents.on('changed', (e) => emitChanged('team-metrics-changed', e && e.action ? e.action : null));
policyEvents.on('changed', (e) => emitChanged('team-policy-changed', e && e.action ? e.action : null));
projectSyncEvents.on('changed', (e) => emitChanged('project-sync-changed', e && e.projectKey ? e.projectKey : null));
watchReadiness({ projectSyncEvents, policyEvents, emitChanged, broadcast });
// D6: every open tab rewrites <html data-flags> and #flag-gates, without a reload.
flagEvents.on('changed', (flags) => broadcast({ type: 'flags', flags }));

// ---------------------------------------------------------------------------
// The server's parts (ui/server). Each is made once, with the context; what it gives goes on the context, for the routes
// and the other parts, and what this file uses itself is named here. A part reads the others when it is asked something,
// not while it is made: the few that read one at once come after it.
// ---------------------------------------------------------------------------
const runEvents = createRunEvents(ctx);
const runSequences = createRunSequences(ctx);
provide(ctx, { runEvents, runSequences, ...createSequencePr(ctx), serverMockMode });   // serverMockMode: declared below, and read while routes register
const {
  emitDiffCommentsChanged, resolvePending, SETTLED_RUN, liveRunEntry, memoryScopeKey, liveDefragRun, summarizeRuns, wireRun,
} = provide(ctx, createLiveRuns(ctx));
const { answerRun, stopRun, STOPS_IN_FLIGHT, stopPausedPipeline, settleStaleParkedEntries } = provide(ctx, createRunControl(ctx));
const { resumeRun } = provide(ctx, createResume(ctx));
provide(ctx, createAgentJobs(ctx));
const {
  SCHEDULER_TICK_MS, validateResumeTarget, maybeScheduleLimitResume, fireResumeTicket, fireTicket,
  liveProbe, afterRunSettled, schedulerTick, sweepRunRetention, scheduleRunRetention, startScheduler,
} = provide(ctx, createSchedules(ctx));
const {
  chatActions, enqueueChatWork, handleChatInbound, chatBridge, watchChatThread, channelHost, chatNotifier,
} = provide(ctx, createChatChannels(ctx));
const { releasesPass, pickPrRemotes, openMemberPr } = provide(ctx, createPullRequests(ctx));
const { askFilesRunDir } = provide(ctx, createRunFiles(ctx));
provide(ctx, createComments(ctx));
const { actionsPidFileNow, actions, setupJobs, builtins, busyActionRunIds, stopCheckoutServices } = provide(ctx, createActions(ctx));
const {
  liveRunOnBranch, terminalResolveOnBranch, prWatchMergeBase, prWatchOrigin, prWatchFrame, prWatcherDeps, prWatcher,
} = provide(ctx, createPrWatch(ctx));
const { automationAzureRepos, automationDraftPr, automations } = provide(ctx, createServerAutomations(ctx));
const { terminalPidFileNow, terminals, terminalSameOrigin, terminalEnabledHere, handleTerminalMessage } = provide(ctx, createTerminals(ctx));
const { askCommandsEnabled, chatAgentModeFor, askCommands } = provide(ctx, createToolPanel(ctx));
const {
  isPreviewPath, previewHostOk, previewTokens, previewProxy, handlePreview, upgradePreview, closePreviewSockets, toolTabs, tabTools,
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
  askDeleting, askDeferred, postAskSystemNotice, switchThreadScope, drainAskDeferred, askInFlight, askHello, askSocketSees, replayAskJob,
  askWorktreesEnvelope, emitAskWorktrees, askRefResolver, deleteAskThreadFully,
} = provide(ctx, createAskThreads(ctx));
const { askWebAccessFor, askSystemPromptFor, resolveAskContext } = provide(ctx, createAskContext(ctx));
const { chatActorReq, chatTurnIdentity, startAskTurn } = provide(ctx, createAskTurns(ctx));
const {
  askChangesAction, flipCard, autoStarter, startTerminalEventTurn, cardEventTexts, startCardEventTurn, startScopeEventTurn, followCloneCard,
} = provide(ctx, createAskEvents(ctx));
const { namingPick } = provide(ctx, createNaming(ctx));
const { MARKET_JOBS, pruneMarketJobs, marketJobFailure } = provide(ctx, createMarketJobs(ctx));
provide(ctx, createRunMounts(ctx));
const { applyProjectSettingsPatch, SETTINGS_PATCH_ROWS, applySettingsPatch } = provide(ctx, createSettings(ctx));
provide(ctx, createPresets(ctx));
const { DRAIN, DRAIN_REFUSAL, drainServer, bootResumePicks, autoResumeOnBoot } = provide(ctx, createDrain(ctx));
provide(ctx, createTeamErrors(ctx));

// ---------------------------------------------------------------------------
// Teams ingress (chat-connectivity-design.md §4.7) — the ONE deliberate,
// auditable exemption from the loopback guard below: Bot Framework can only
// deliver inbound Teams activities to a public HTTPS endpoint (via a
// user-supplied tunnel), so this route is mounted BEFORE express.json and
// BEFORE the guard. Hardening: capability-URL token (per-channel ingressToken
// secret, timingSafeEqual, uniform 404 on ANY mismatch), 256 KB raw body cap,
// 60 req/min bucket, worker-down 503, 10 s forward timeout 504. The worker
// validates the Bot Framework JWT (issuer/audience/exp/serviceUrl) — bodies
// and Authorization headers are NEVER logged host-side. Everything outside
// /api/ingress stays loopback-guarded even through the tunnel.
// ---------------------------------------------------------------------------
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

// ---------------------------------------------------------------------------
// GitHub webhook ingress (#711, docs/git-automations.md): the second exemption from the loopback guard, mounted
// here for the same reason as Teams'. It answers 404 to everything unless a secret is
// set (WORCA_GH_WEBHOOK_SECRET) and the body's HMAC-SHA256 matches X-Hub-Signature-256 — so a probe cannot tell it
// exists. Bodies are never logged. A repeated X-GitHub-Delivery is acknowledged and dropped. The event is handled
// after the answer: GitHub waits 10 s at most.
// ---------------------------------------------------------------------------
let automationsHeld = false;   // true after a failed graduateAutomations step: runner stopped, webhooks shut (this process)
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

// Azure DevOps service hooks (#711): the same posture as the GitHub route above. Service hooks cannot sign a body, so
// the hook sends Basic authentication whose password is WORCA_ADO_WEBHOOK_SECRET (any user name), compared in
// constant time; anything else is 404. A repeated notification (its `id`) is acknowledged and dropped.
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

// ---------------------------------------------------------------------------
// Express middleware + static
// ---------------------------------------------------------------------------

// S1: worca-cc's UI/API has no auth and runs agents with permissionMode
// 'acceptEdits' — it is a single-user *localhost* tool. The server binds to
// loopback (see HOST below); this guard is the DNS-rebinding belt to that
// suspenders: reject any request whose Host (or browser Origin) is not a
// loopback name, so a malicious page resolving a name to 127.0.0.1 still can't
// drive the API. On a non-loopback bind (WORCA_HOST) the header alone proves
// nothing, so local mode also needs a trusted TCP peer (isTrustedPeer, G4).
// The one sanctioned exception is a deployment behind an identity proxy:
// WORCA_ALLOWED_HOSTS adds its hostname here, and the identity middleware
// right below then demands the proxy's token (src/core/remote-access.mjs).
//
// FIRST, ahead of the body parser (MIN-108): a refused request must be refused
// before a single byte of its body is parsed or buffered, and a malformed body
// from a non-loopback Host used to answer 400 (with a stack) where a valid one
// answered 403. The ingress webhook above is deliberately mounted EARLIER and
// stays exempt — it carries its own token check and 256 KB cap.
//
// Browser extension (docs/browser-extension.md, src/core/extension-pairing.mjs). S1 below refuses every non-loopback
// Origin; chrome-extension:// and moz-extension:// are let through HERE ONLY, in local mode, on a loopback Host: the
// pairing routes (a person approves in this UI) and the token allowlist with that extension's own token. CORS is
// answered for exactly that origin (never *, never credentials). Also ahead of the body parsers (MIN-108).
function setExtensionCors(req, res, origin) {
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin, X-Worca-Extension');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH');
  res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type, x-worca-pair-poll, x-worca-extension');
  res.setHeader('Access-Control-Max-Age', '600');
  if (req.headers['access-control-request-private-network'] === 'true') res.setHeader('Access-Control-Allow-Private-Network', 'true');
}
app.use((req, res, next) => {
  if (!isTrustedPeer(req)) return res.status(403).json({ error: HOST_FORBIDDEN });   // G4: a loopback Host from the network
  dropUntrustedIdentityHeader(req);
  const d = decideExtensionRequest(req, { remoteMode: REMOTE_MODE, verify: extensionPairing.verify });
  if (d.kind === 'pass') return next();
  if (d.origin) setExtensionCors(req, res, d.origin);   // none for an Origin / X-Worca-Extension mismatch
  if (d.kind === 'preflight') return res.status(204).end();
  if (d.kind === 'refuse') return res.status(d.status).json({ error: d.error, code: d.code });
  req.worcaExtensionRoute = true;
  req.worcaExtensionOrigin = d.origin;   // Origin, or X-Worca-Extension when Chrome sent none (extension-pairing.mjs)
  req.worcaExtension = d.extension;   // null on a pairing route
  next();
});

// Design preview: the 256-bit token in the path is the credential, as server.mjs's "NO Access-Control-Allow-Origin"
// comment requires, never an Origin: null exemption. Mounted after the peer check, before S1 and identity. The gate
// answers every request under this prefix and never calls next(), so it exempts nothing else.
app.use('/design-preview', createPreviewGate({
  grants: previewGrants,
  hostNameOk: (host) => hostGuard({ headers: { host } }),
  designFor: (id) => { const d = getDesign(id); return d ? { workDir: designWorkDir(id), kind: d.kind } : null; },
  renderDoc: renderPreviewDoc,
  enabled: () => flagEnabled('design'),
  inlineDefault: () => designPreviewInline({ remoteAccess: REMOTE_ACCESS }),   // embed every asset behind an identity proxy
}));

app.use((req, res, next) => {
  // A Browser tab's preview page runs in an opaque origin (Origin: null) by design: /preview/ requests are held to the
  // Host check here and to their per-tab token in the proxy (issue 1064). S1 itself is unchanged for every other request.
  const previewOk = isPreviewPath(req.path) && previewHostOk(req);
  if (!previewOk && !req.worcaExtensionRoute && !isLocalRequest(req)) return res.status(403).json({ error: HOST_FORBIDDEN });
  next();
});

// Remote access (src/core/remote-access.mjs): when an identity proxy fronts the
// server, every request must carry a valid token for it — the proxy stays the
// network layer, this is the identity layer, so a misconfigured proxy or an
// accidental public domain still exposes nothing. Also ahead of the body
// parser (MIN-108). /api/health stays open for the platform healthcheck and
// answers only name + version to a remote caller.
app.use((req, res, next) => {
  if (!identityCheck && !REMOTE_ACCESS_CHECK.errors.length) return next(); // local mode: no await
  if (req.method === 'GET' && req.path === '/api/health') return next();
  // B2: the platform's drain call carries the heartbeat token, not a person's sign-in (the route
  // checks the token itself; anything else here still needs a sign-in).
  if (req.method === 'POST' && req.path === '/api/drain' && process.env.WORCA_HEARTBEAT_TOKEN
    && bearerMatches(req.headers.authorization, String(process.env.WORCA_HEARTBEAT_TOKEN).trim())) return next();
  requestIdentity(req).then((who) => {
    if (!who) {
      return res.status(401).json({ error: SIGN_IN_HINT });
    }
    req.worcaUser = who;
    // One line per person per server lifetime (attribution, not an audit log): the email, and
    // the issuer's user id when there is one (W4) — an email can change, the id cannot.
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

/**
 * D4: under agent isolation a caller on this machine may be the agent itself. Identity is skipped for a
 * loopback peer + loopback Host (requestIdentity). In local mode the host guard accepts `Host: localhost`
 * from ANY peer, so a peer at one of this machine's own addresses (the container's eth0) counts too.
 * A request that carries a verified sign-in (`req.worcaUser` with an email/sub) is a person: the agent
 * holds no identity token. agentIdentity() reads process.env per call (tests flip it between requests).
 *
 * G1: such a caller is the operator only with the per-boot token (UI_TOKEN_HEADER). It lives in memory
 * and in ui.json (0600, in worca's home): the worca user reads it (the in-box `worca` CLI), an agent user
 * cannot, and it is never put in an environment, so no spawn inherits it.
 */
const UI_TOKEN = newUiToken();
const hasUiToken = (req) => {
  const got = Buffer.from(String(req?.headers?.[UI_TOKEN_HEADER] || ''));
  const want = Buffer.from(UI_TOKEN);
  return got.length === want.length && timingSafeEqual(got, want);
};
const signedInPerson = (req) => !!(req.worcaUser && (req.worcaUser.email || req.worcaUser.sub));
const thisBoxCaller = (req) => !!(req && agentIdentity() && !signedInPerson(req) && isThisBox(req));
const agentMayBeCaller = (req) => thisBoxCaller(req) && !hasUiToken(req);
// What a possible agent still reaches: the healthcheck, and routes that check their own credential
// (the per-turn Ask relay and command tokens, the shutdown bearer).
const AGENT_OPEN_ROUTES = new Set(['GET /api/health', 'POST /api/ask/relay', 'POST /api/ask/commands', 'POST /api/shutdown']);
const AGENT_CALLER_BLOCKED = 'Worca refuses callers on this machine while agent isolation is on, unless they send the instance token (the worca CLI does). Open Worca through its published address.';
/** G1 + G17 for one request (HTTP or a WebSocket upgrade): false = refuse it. A caller from this box names
 *  no person either: the configured identity header is dropped, since the agent can set it too. */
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
// The Browser tab's preview proxy (issue 1064): after the peer, host, identity and agent gates, before any body parser
// (a proxied POST streams through unread) and the static files.
app.use((req, res, next) => (isPreviewPath(req.path) ? handlePreview(req, res) : next()));

// Ask threads have an owner (ask_threads.created_by). On a shared deployment (a real per-person
// sign-in, identity.mjs#isSharedIdentity) a person reaches only their own threads and ownerless
// legacy ones: every route under /api/ask/threads/:id answers 404 for someone else's. A local or
// operator deployment is one person, so nothing changes there.
const askViewer = (req) => sharedNameOf(resolveIdentity(req));
/** Whether a thread's owner is a shared sign-in, for turns with no request (event turns after a
 *  card click): the owner of a thread on a shared deployment is recorded from a verified identity,
 *  so it is shared exactly when this deployment verifies identities. */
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

// Ask attachments ride base64 inside the message JSON (§7.3), and a binary
// attachment (#398) may legitimately be 100 MB — far past the app-wide 8mb cap
// below. Registered BEFORE the global parser on the ONE route that carries
// uploads (a body parsed here is skipped there): every other ask route reads a
// string field or nothing and keeps the 8mb window. The window is
// maxBytesPerMessage at base64's 4/3 inflation plus 1 MiB for the text and
// context, so any upload the composer lets through reaches the route's OWN
// clear 400/413, not a raw parser error.
const ASK_UPLOAD_JSON_LIMIT = Math.ceil(ASK_LIMITS.attachment.maxBytesPerMessage * 4 / 3) + 1024 * 1024;
app.post('/api/ask/threads/:id/messages', express.json({ limit: ASK_UPLOAD_JSON_LIMIT }));
// A run's extra files ride base64 in /api/run too: the chat run card sends up to a message's worth of
// attachments (ask-panel.mjs RP_EXTRAS_MAX_BYTES), and the New Pipeline form uploads its extras the same way.
app.post('/api/run', express.json({ limit: ASK_UPLOAD_JSON_LIMIT }));
// A script's saved cases are inline text: 32 cases x 256 KiB PER PORT is legal (workbench
// spec §3.2) and does not fit the global 8 MB, so the one route that saves them all gets room.
app.put('/api/scripts/:key/cases', express.json({ limit: '64mb' }));
// Requirements files (plans/requirements-a8-design.md D10) ride base64 in these bodies, up to 100 MB per request: Ask's
// window, registered BEFORE the global parser and BEHIND the flag's gate (with the flag off the gate answers 404 first,
// so nothing is parsed). One set of slots spans the five routes: at most two such requests at once, a third answers 409
// before its body is read.
const requirementsUploadSlot = requirementsUploadSlots();
for (const p of REQUIREMENTS_UPLOAD_ROUTES) {
  app.post(p, requireFlag('requirements'), requirementsUploadSlot, express.json({ limit: REQUIREMENTS_UPLOAD_JSON_LIMIT }));
}
app.use(express.json({ limit: '8mb' }), (req, _res, next) => { req.body ??= {}; next(); });   // Express 5 leaves req.body undefined when nothing was parsed; the routes read it as Express 4's {}

// Credential broker billing (src/core/billing.mjs): every claude spawn a request causes —
// a run it starts, an Ask turn, a model Test — is billed to the person behind the request.
// AFTER the body parsers: their stream callbacks would otherwise run outside this context.
app.use((req, _res, next) => withBillTo(resolveIdentity(req).name, next));

// CONTRACT §0: routes whose whole purpose is git answer 409 GIT_MISSING while git is missing. Registered before their
// handlers, so next() reaches the real route when git is there. Body-dependent refusals stay inline (terminal branch,
// skills, run start/resume, clone jobs from Ask cards).
const gitMissing = (res) => res.status(409).json({ error: GIT_MISSING.message, code: GIT_MISSING.code });
provide(ctx, { gitMissing });
const GIT_ONLY_ROUTES = Object.freeze([
  ['post', '/api/projects/clone'], ['delete', '/api/projects/:key/terminal/worktrees'],
  ['post', '/api/projects/:key/git-init'],   // Use git / Link remote: git init and git remote add
  ['post', '/api/runs/:id/checkout'], ['delete', '/api/runs/:id/checkout'], ['get', '/api/runs/:id/checkout/diff'],
  ['post', '/api/projects/:key/actions/:actionId/try'],
  ['get', '/api/pr/remotes'], ['post', '/api/pr'], ['post', '/api/pr/resolve'], ['post', '/api/runs/:id/publish'],
  ['post', '/api/push'], ['post', '/api/chains/:id/ship'],
  ['get', '/api/run-groups/:id/combine'], ['post', '/api/run-groups/:id/ship'],
  ['post', '/api/sync'], ['post', '/api/projects/:key/sync'], ['post', '/api/sync/all'], ['post', '/api/workspaces/:id/sync'],
  ['post', '/api/runs/:id/base-check'], ['post', '/api/runs/:id/update-branch'],
  ['post', '/api/runs/:id/resolve-pipeline'], ['post', '/api/runs/:id/resolve-terminal'],
  ['post', '/api/runs/:id/apply-retained'], ['post', '/api/runs/:id/discard-worktree'],
  ['post', '/api/workspaces/import-candidates'],   // the wizard's Add… / paste box: `git rev-parse` on every path
]);
for (const [method, route] of GIT_ONLY_ROUTES) app[method](route, (_req, res, next) => (gitAvailable() ? next() : gitMissing(res)));

// The packages' browser files, out of node_modules (server/vendor-files.mjs): a route per row.
for (const row of vendorFiles()) app.get(row.path, sendVendorFile(row));

// The in-browser speech engines (docs/speech.md): pinned runtime + model files,
// downloaded once into ~/.worca-cc/speech-cache and served same-origin.
// src/core/speech-assets.mjs owns the allow-lists; anything else is a 404.
// Models are no-store: the worker keeps no copy either (speech-worker.mjs), so the disk
// holds ONE copy — worca's — and "Remove speech models" really frees the space.
// The runtime (~25 MB) may sit in the HTTP cache: pinned bytes that never change.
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
  body.on('error', () => res.destroy());
  body.pipe(res);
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
// The brand marks of the Models page: a lowercase slug that is a file of the package's icons/, else the /vendor 404 below.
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

// src/shared/** is the ONE source of the graph model for server + browser
// (no build step). ui modules import it by relative path that walks above
// ui/public; the browser clamps that URL at '/', so it must be served here at
// exactly the repo-relative path. The 404 tail keeps a typo'd path from
// falling through to the SPA index.html (which Chrome reports as a MIME error).
const SHARED_DIR = path.join(PROJECT_ROOT, 'src', 'shared');
app.use('/src/shared', express.static(SHARED_DIR, {
  index: false,
  setHeaders: (res) => res.set('X-Content-Type-Options', 'nosniff'),
}));
app.use('/src/shared', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.status(404).type('text/plain').send('Not found');
});

// The shell is rendered, not static: the stored theme mode goes into
// <html data-theme> so the first paint is already dark or light (dark-mode
// design §5.2). Read per request (100 KB, local) so an index.html edit is live
// without a restart, exactly like static serving was. no-store: a theme change
// must never be served from the browser cache.
// Interface mode (docs/ui-levels.md): the stored choice, else the install's default. "Fresh" =
// the welcome dialog was never dismissed and the store holds no project and no run; anything
// else is an install that predates the mode (or has outgrown it) and keeps the full UI.
/** A fresh install: welcome not seen, no project, no run (D18). Derived on every call, never stored. */
function isFreshInstall() {
  try { return !onboardingPrefs().welcomeSeen && countProjects() === 0 && countPipelines() === 0; }
  catch { return false; }
}
function effectiveUiLevel() {
  const stored = storedUiLevel();
  if (stored) return stored;
  return defaultUiLevel({ fresh: isFreshInstall() });
}
// "Fresh" is derived from state the user changes (welcomeSeen, the first project), so a new user's
// mode would jump from simple to expert the moment they act. Each of those writes pins the derived
// value first; a stored choice is never overwritten.
async function pinUiLevel() {
  if (!storedUiLevel()) await setUiLevel(effectiveUiLevel());
}
provide(ctx, { isFreshInstall, effectiveUiLevel, pinUiLevel });
{
  const shell = readIndexHtml(PUBLIC_DIR);
  if (!shell.includes(INDEX_THEME_ANCHOR)) throw new Error(`ui/public/index.html lost its theme anchor ${INDEX_THEME_ANCHOR}`);
  if (!shell.includes(FLAG_GATES_ANCHOR)) throw new Error(`ui/public/index.html lost its flag-gates anchor ${FLAG_GATES_ANCHOR}`);
}
function sendIndex(res) {
  let html;
  try { html = renderIndexHtml(readIndexHtml(PUBLIC_DIR), storedTheme(), effectiveUiLevel(), allFlags(), { git: gitAvailable() }); }
  catch (err) { return res.status(500).json({ error: scrubGitText(err?.message || '') || 'shell unavailable' }); }
  res.set('Content-Type', 'text/html; charset=utf-8');
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  // Nothing frames the shell. A framed shell lets a third party (an extension, any page) put a decoy over a
  // security prompt it can trigger, e.g. the browser-extension pairing Approve. Scripts come only from
  // this origin (SHELL_CSP).
  res.set('Content-Security-Policy', SHELL_CSP);
  res.set('X-Frame-Options', 'DENY');
  return res.send(devKit && res.req.query.jig === '1' ? devKit.withJig(html) : html);
}
// `/index` (express.static's `extensions:['html']`) and `/Index.html` on a case-insensitive
// file system would otherwise reach the raw file: route every spelling here.
app.use((req, res, next) => {
  if (req.method !== 'GET') return next();
  if (req.path === '/' || /^\/index(\.html)?$/i.test(req.path)) return sendIndex(res);
  return next();
});

// /style.css is assembled from its parts (#919). It matches every spelling express.static served it under
// (//style.css, /%73tyle.css, and any case on a case-insensitive file system), and nothing else.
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
  return res.send(Buffer.from(entry.text));    // a Buffer keeps the Content-Type set above; ETag and 304 via res.send / req.fresh
});
if (devKit) app.use('/kit', devKit.router);   // after every host, origin and session gate above
const serveStatic = express.static(PUBLIC_DIR, { extensions: ['html'] });
app.use(function servePublic(req, res, next) {
  let part = false;
  // A broken parts.json must not take every static file down with it: log once and serve static.
  try { part = isPublicPart(req.path, PUBLIC_DIR); } catch (err) { warnAssetOnce('ui/public/parts.json', err); }
  return part ? next() : serveStatic(req, res, next);
});

// Single source of truth for path normalization lives in the core registry.
function resolveProjectDir(input) {
  return normalizeProjectPath(input);
}

/** The registered project whose path is `dir` (sync writes are limited to registered projects), or null. */
async function registeredProjectForDir(dir) {
  if (!dir) return null;
  const want = path.resolve(dir);
  return (await listProjects()).find((p) => path.resolve(p.path) === want) || null;
}
const syncMode = (m) => (m === 'fetch' || m === 'ff' ? m : null);
provide(ctx, { resolveProjectDir, registeredProjectForDir, syncMode });

const requirementsRunSummary = createRunSummary({ liveRunEntry, readPipelineStateById, settled: SETTLED_RUN });
// The run start (ui/server/run-start.mjs) and the starts the server makes itself.
const { startRun, invokeStartRun } = provide(ctx, createRunStart(ctx, { requirementsRunSummary, brokerRefusalFor }));

/** Freeform chat: the cards route for an in-process caller acting as a bound worca identity (D2). */
async function invokeAskCard({ threadId, cardId, body, actor }) {
  let out = { status: 200, body: null };
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(p) { out = { status: this.statusCode, body: p }; return this; } };
  await askCardRoute({ ...chatActorReq(actor), params: { id: threadId, cardId }, body, _chatOrigin: true }, res);
  return out;
}

/** Shaper s5 (D20): a Watch PR fix run is round n+1 of the run that opened the PR. Null on bad input or a read error,
 *  and the fix run then starts as before, without a marker. */
function prFixRoundOf(r) {
  if (!r || typeof r !== 'object' || typeof r.pipelineId !== 'string' || !r.pipelineId) return null;
  try {
    const origin = roundOrigin(r.pipelineId);
    return { pipelineId: origin, round: nextRound(origin), request: proseHead(r.request || '', 200),
      by: 'watch', kinds: Array.isArray(r.kinds) ? r.kinds.map(String) : [] };
  } catch { return null; }
}
provide(ctx, { invokeAskCard, prFixRoundOf });

// Notifications written in THIS process reach open tabs at once, and chat.
onNotification((n) => {
  broadcast({ type: 'notification', notification: n });
  try { chatNotifier.notifySchedule(n); } catch { /* never break the writer */ }
});

// Away hours starting or ending by themselves (night/hours-watch.mjs): every open tab shows a toast
// ("Away mode") and its account menu's away row follows; chat hears it only when a run is answered by worca.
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
      if (e.chat) { try { chatNotifier.notifyAway(e.text); } catch { /* never break the watch */ } }
    },
  });
  watch.tick();                                   // the baseline: a restart never announces an edge
  _awayWatchTimer = setInterval(() => watch.tick(), AWAY_WATCH_TICK_MS);
  _awayWatchTimer.unref();
}

// Wait for the network (network-wait.mjs): a run that paused as recoverable/network while its
// endpoint was unreachable, or that died while it waited (a restart), is resumed here — in this
// process, keeping --yes — once that endpoint answers again, inside the max-wait window.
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
  networkWatch().tick().catch(() => {});           // the boot sweep
  _networkWatchTimer = setInterval(() => { networkWatch().tick().catch(() => {}); }, NETWORK_WATCH_TICK_MS);
  _networkWatchTimer.unref();
}

/** Chat context: the fetch the host downloads chat message files with (test seam: _testing.setChatFileFetch). */
const defaultChatFileFetch = (url, init) => fetch(url, init);
let chatFileFetch = defaultChatFileFetch;
provide(ctx, { get chatFileFetch() { return chatFileFetch; } });

/** The run ids of a group write: `pipelineIds` (1-200), or the one-run `pipelineId`; null after answering 400. */
function runGroupIds(res, body) {
  const raw = Array.isArray(body?.pipelineIds) ? body.pipelineIds : (body?.pipelineId ? [body.pipelineId] : null);
  if (!raw || !raw.length || raw.length > 200 || raw.some((x) => typeof x !== 'string' || !x)) {
    badRequest(res, 'pipelineIds must list 1 to 200 run ids');
    return null;
  }
  return [...new Set(raw)];
}
provide(ctx, { runGroupIds });

// Git event automations (#711, docs/git-automations.md): the secrets the webhook routes above the loopback guard check,
// read per call. The poll, the rules and their runs are in ui/server/automations.mjs.
const webhookSecret = () => String(process.env.WORCA_GH_WEBHOOK_SECRET || '').trim();
const adoWebhookSecret = () => String(process.env.WORCA_ADO_WEBHOOK_SECRET || '').trim();
provide(ctx, { webhookSecret, adoWebhookSecret });
// PR when a run finishes (src/core/pr-auto-finish.mjs): the server's PR paths and notices, plugged in once.
setPrAutoFinisher(createPrAutoFinisher({ openRunPrs: automationDraftPr, openMemberPr, openSequencePr: ctx.openSequencePr, noteSequenceStates: runSequences.noteSequenceStatesNow, changed: emitChanged,
  pushRemoteUrls: async (dirs) => (await Promise.all(dirs.map((dir) => pickPrRemotes({}, dir).catch(() => ({}))))).map((p) => p.pushR?.pushUrl || p.pushR?.fetchUrl).filter(Boolean) }));
for (const mod of ROUTE_SEGMENTS[0]) mod.register(app, ctx);   // feature routes (#919), segment 0 of 5: before the requirements and design routes
let pageCapture = createPageCapture();
provide(ctx, { get pageCapture() { return pageCapture; } });

// Requirements (plans/requirements-design.md): product-owner feature specs, behind the `requirements` flag.
registerRequirementsRoutes(app, { broadcast, server, deps: {
  startRun: (body, opts) => invokeStartRun(body, null, opts),   // D6: through the run handler, as PR watch does
  runSummary: requirementsRunSummary,
} });
const designApi = registerDesignRoutes(app, { broadcast, deps: { designBuilds, brokerStartRefusal, renameThread: (id, title, from) => { try { const t = askGetThread(id); if (t && (t.title == null || t.title === String(from).slice(0, 120))) askUpdateThread(id, { title: String(title).slice(0, 120) }); } catch { /* the chat went */ } }, dropGrants: (id) => previewGrants.revokeDesign(id), versions: { list: listVersions, restore: (id, n) => restoreVersion({ designId: id, n }) }, postSystemNotice: postAskSystemNotice, thumbs: designThumbs, soundCards } });
provide(ctx, { designApi });
registerPreviewTokenRoute(app, { flagGate: requireFlag('design'), grants: previewGrants, getDesign, viewerOf: askViewer });

let autoRescanOn = true; // test seam: _testing.setAutoRescan(false) skips the re-scan a member change starts
provide(ctx, { get autoRescanOn() { return autoRescanOn; } });

// ---------------------------------------------------------------------------
// Instance lifecycle (`worca ui status|stop|restart`, src/core/ui-instance.mjs)
// ---------------------------------------------------------------------------
// `uiControl` is set by the boot block below when the server owns a port. Under
// test (app imported, no bind) it stays empty: /api/health still answers, and
// /api/shutdown refuses with 503 rather than exiting the test runner.
const uiControl = { token: null, onShutdown: null, startedAt: null };
provide(ctx, { uiControl });

/**
 * Credential-broker preflight for starting work with known models (an Ask message, a run
 * started with an explicit model): refused up front, naming each missing key and the key
 * page, instead of the first spawn failing. In single mode the one set of keys is checked.
 * Never blocks on a broker that can't be asked. Mock mode is the caller's check.
 * @param {() => string|null} personOf whose keys count in multi mode (called only there); null = nobody's, so no check
 * @param {string[]} modelIds
 * @returns {Promise<string|null>} the refusal, or null to proceed
 */
async function brokerRefusalFor(personOf, modelIds) {
  if (!brokerEnabled() || !modelIds || !modelIds.length) return null;
  try {
    try { await syncPluginSlots(); } catch { /* the spawn says why */ }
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

/** brokerRefusalFor for a request (a chat message, a design's build): the person is the request's shared sign-in. A hand-off
 *  from an event turn has no request and names the thread's owner instead (designChatActions). */
async function brokerStartRefusal(req, modelIds) {
  return brokerRefusalFor(() => askViewer(req), modelIds);
}

/** Constant-time bearer check; `expected` is the boot-time token from ui.json. */
function bearerMatches(header, expected) {
  if (!expected || typeof header !== 'string') return false;
  const m = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!m) return false;
  const a = Buffer.from(m[1]);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
provide(ctx, { brokerStartRefusal, bearerMatches });
// Live connectivity check for a catalog model — the Models-view Test button.
// Explicit user action only (one real, tiny API call against wherever the
// model routes). Caller mistakes get an HTTP status; the test OUTCOME rides a
// 200 envelope, same convention as POST /api/chat/test. Ids resolve global
// first, then plugin — resolveModelEnv's precedence.
const modelTestsInFlight = new Set();
provide(ctx, { modelTestsInFlight });

// No worcaHome() call here: the login file path resolves per call (project rule server-import-time-worcahome).
/** A startEgressPolicy() result set by tests (_testing.setEgress). */
let EGRESS = null;
/** startLiveEgress() once the boot block ran (null in tests that import the app). */
let EGRESS_LIVE = null;
const egressNow = () => (EGRESS_LIVE ? EGRESS_LIVE.current() : EGRESS);
/** The proxy's shared logic (src/core/proxy-host.mjs): the routes, the chat bridge and the proxy card all use it. */
const proxyHost = createProxyHost({ egress: egressNow, apply: (np) => (EGRESS_LIVE ? EGRESS_LIVE.apply(np) : null) });

// Setup assistant (docs/setup-assistant.md): the state its routes (ui/routes/setup-assistant) share, held here because
// tests reset it.
const SETUP_JOBS = new Map();            // id -> { id, state, results, ok, retry, startedAt, endedAt }
let setupRunning = null;
let setupDepsOverride = {};
let setupProbesOverride = null;
provide(ctx, {
  egressNow, proxyHost, SETUP_JOBS, get setupProbesOverride() { return setupProbesOverride; }, get setupDepsOverride() { return setupDepsOverride; },
  get setupRunning() { return setupRunning; }, set setupRunning(v) { setupRunning = v; },
});

// Auto-detect (setup assistant › Network, the Network proxy card): the proxy this machine's own settings pick for
// api.anthropic.com — a PAC file, auto-discovery or a manual proxy (src/core/system-proxy.mjs). Read-only: the
// caller fills its fields and still Tests before saving. Never a 500: an unreadable setting is a found:false line.
let detectSystemProxyImpl = detectSystemProxy;
provide(ctx, { get detectSystemProxyImpl() { return detectSystemProxyImpl; } });

/** The voice-merge pre-check startAskTurn runs (tests swap it to reach the write's own in-tx refusal). */
let askSupersedePrecheck = askSupersedeRefusal;
let askTitleGenerator = null;   // a chat turn's title helper: tests swap it (null = the real generateTitle)
provide(ctx, { get askSupersedePrecheck() { return askSupersedePrecheck; }, get askTitleGenerator() { return askTitleGenerator; } });

// ---------------------------------------------------------------------------
// /api/mcp/* — the MCP registry (docs/mcp-servers.md): the catalog, sets and their memberships,
// project assignments. The store (src/core/mcp/store.mjs) owns every rule about the files and their shapes
// and keeps user-keyed maps null-prototype; these handlers check ids and never return a secret value.
// ---------------------------------------------------------------------------
const MCP_REFUSED_KEYS = ['hash', 'consent', 'bases', 'seeded'];
for (const mod of ROUTE_SEGMENTS[1]) mod.register(app, ctx);   // feature routes (#919), segment 1 of 5: before app.use('/api/mcp', (req, res, next) => { …

// Bodies never set what only consent or the store writes (§12); `expectHash` is a precondition, not a value.
app.use('/api/mcp', (req, res, next) => {
  if (isObj(req.body)) {
    const bad = MCP_REFUSED_KEYS.find((k) => Object.hasOwn(req.body, k));
    if (bad) return badRequest(res, `"${bad}" cannot be set here`);
  }
  next();
});

// /api/sets is the Sets API's canonical prefix (skills registry §7): every /api/mcp route answers under it too, one handler
// for both paths. /api/sets/<noun>/<rest> (SETS_API_NOUNS: servers, projects, teams, preview) is /api/mcp/<noun>/<rest>;
// /api/sets and /api/sets/<set id>/<rest> are /api/mcp/sets/<set id>/<rest>; letter case is ignored, as Express routes
// ignore it. The request is dispatched again under its /api/mcp path, so routes registered anywhere in this file answer
// it (POST /api/mcp/preview sits far above); when none does, the path is restored and the routes registered under
// /api/sets itself answer it. On the second pass the body guard above runs for every route registered after it; a route
// registered above it (POST /api/mcp/preview) answers without it on both paths, as /api/mcp/preview always has.
function setsAliasPath(path) {
  const m = /^\/api\/sets(?:\/([^/]*))?(\/.*)?$/i.exec(path);
  if (!m) return null;
  if (!m[1]) return m[2] ? null : '/api/mcp/sets';
  return SETS_API_NOUNS.includes(m[1].toLowerCase()) ? `/api/mcp/${m[1]}${m[2] ?? ''}` : `/api/mcp/sets/${m[1]}${m[2] ?? ''}`;
}
for (const mod of ROUTE_SEGMENTS[2]) mod.register(app, ctx);   // feature routes (#919), segment 2 of 5: before app.use((req, res, next) => { …
app.use((req, res, next) => {
  const to = setsAliasPath(req.path);
  if (!to) return next();
  const url = req.url;
  const q = url.indexOf('?');
  req.url = to + (q < 0 ? '' : url.slice(q));
  app.handle(req, res, (err) => { req.url = url; next(err); });
});
for (const mod of ROUTE_SEGMENTS[3]) mod.register(app, ctx);   // feature routes (#919), segment 3 of 5: before app.use('/api/skills', (req, res, next) => { …

// ---------------------------------------------------------------------------
// /api/skills/* — the skill catalog and library (docs/skills.md; skills registry spec §7): what plugins ship and
// what was imported (a folder, a git URL, a pasted SKILL.md, one of ~/.claude/skills). Import is stage → preview →
// commit with consent; a library skill with an origin updates through a preview, never on its own. Set memberships
// are /api/sets/:id/skills/:skillId. Bodies never set `consent` or `hash` (MCP_REFUSED_KEYS).
// ---------------------------------------------------------------------------
app.use('/api/skills', (req, res, next) => {
  if (isObj(req.body)) {
    const bad = MCP_REFUSED_KEYS.find((k) => Object.hasOwn(req.body, k));
    if (bad) return badRequest(res, `"${bad}" cannot be set here`);
  }
  next();
});
/**
 * Decode uploaded extra files ([{ name, dataBase64 }]) to a per-run temp dir and
 * return absolute paths. Filenames are reduced to their basename to prevent
 * path traversal. Returns [] when nothing usable was provided.
 * @param {string} runId
 * @param {Array<{name?:string, dataBase64?:string}>} list
 * @returns {Promise<string[]>}
 */
async function writeExtras(runId, list, dirOverride = null, reserved = []) {
  if (!Array.isArray(list) || list.length === 0) return [];
  const dir = dirOverride || path.join(os.tmpdir(), `orchestrator-extras-${runId}`);
  await fsp.mkdir(dir, { recursive: true });
  // An item with a string dataBase64 ('' included) is a file; anything else is ignored and claims no name.
  const usable = [];
  list.forEach((item, idx) => {
    if (!item || typeof item !== 'object' || typeof item.dataBase64 !== 'string') return;
    // Sanitize to a bare filename; fall back to a generated name.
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

/** The server's mock mode (WORCA_MOCK, else ORCH_MOCK): it forces EVERY run and Claude job to
 *  mock, whatever the request says. The WS hello carries it as `serverMock` so the UI locks its
 *  Mock switch on and shows the MOCK pill — the one reading both sides use, so they never disagree. */
function serverMockMode() {
  return isMockEnv();
}
for (const mod of ROUTE_SEGMENTS[4]) mod.register(app, ctx);   // feature routes (#919), segment 4 of 5: before the SPA fallback

// SPA fallback: any unmatched GET that is not an /api or /ws path serves
// index.html. Implemented as middleware (not a route pattern) so it does not
// depend on path-to-regexp wildcard syntax, which differs between Express 4
// and Express 5.
app.use((req, res, next) => {
  if (req.method !== 'GET') return next();
  if (req.path.startsWith('/api/') || req.path.startsWith('/ws')) return next();
  if (req.path === '/vendor' || req.path.startsWith('/vendor/')) return next();
  sendIndex(res);
});

// ---------------------------------------------------------------------------
// The LAST middleware, and the only GLOBAL error handler (`/vendor` keeps its
// own path-scoped one): every failure answers { error } as JSON (MIN-108).
// Without it express's default handler renders an HTML page carrying the thrown
// stack — absolute node_modules paths included. Express 5 hands every route's
// thrown error and rejected promise here, so routes throw instead of catching and
// the scrub and the status rule live in one place (routes/http.mjs). The
// four-argument signature is what makes express treat this as an error handler,
// so `next` stays even though only the headers-sent path uses it.
// ---------------------------------------------------------------------------
app.use((err, _req, res, next) => {
  if (res.headersSent) return next(err);            // let express abort the stream
  if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'malformed JSON body' });
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'request body too large' });
  // A malformed %-escape in a path parameter: express marks its URIError 400 but not
  // exposed, and it is the caller's mistake, so it keeps its 400.
  if (err instanceof URIError && err.status === 400) err.expose = true;
  // Anything else answers one scrubbed line, no stack, never HTML. Its status counts
  // only when the error is exposed (body-parser's other 4xx are), so an upstream
  // service's 401 carried on an error never becomes this route's own answer.
  return sendError(res, err);
});

/**
 * Boot maintenance, in the PINNED order (§8.12):
 *   1. reconcileStaleRunning — stamps every stale `running` row -> `interrupted`,
 *   2. finishCutShortArchives, then sweepRunRoots — reclaims <worcaHome>/runs/* of finished/crashed runs,
 *   3. sweepLegacyWorktrees — over every REGISTERED project, prunes the
 *      <projectDir>/.worca-cc/worktrees/* the flip to detached run roots left behind.
 *
 * The order is load-bearing, not cosmetic: `interrupted` is a KEEP status for BOTH
 * sweeps, so reconciling first is what stops the very boot that made a crashed run
 * resumable from deleting the checkout it would resume. Reversed, a stale `running`
 * row is still `running` — also KEEP — and the sweeps are merely no-ops: safe but useless.
 *
 * Both sweeps' DB lookups (`runRootSweepLookups` / `legacySweepLookups`, runs/run-lookup.mjs)
 * THROW on a DB failure rather than reporting "no row", and each sweep turns that into
 * a SKIPPED candidate in `failed`. An unopenable sqlite file can therefore never be
 * read as "every run was deleted, reclaim them all".
 *
 * Exported (and returning its dispositions) so the order and the legacy sweep's
 * registry fan-out are testable without spawning a server. Fire-and-forget at boot:
 * everything up to the first `await` — including the reconcile — still runs before
 * `server.listen`, exactly as it did when this was an inline block.
 *
 * @param {{log?: (scope:'run-root'|'workflow-tests'|'legacy'|'ask-worktrees'|'repo-look', level:string, msg:string) => void}} [args]
 *        optional sink for the per-candidate lines both sweeps emit; omitted, each
 *        sweep keeps its own console default.
 */
export async function bootMaintenance({ log, onReconciled } = {}) {
  const summary = { reconciled: 0, sweptV1: 0, recoveredBriefs: 0, recoveredAttachmentReads: 0, attachmentReadFolders: null, attachmentTempBodies: null, runRoots: null, testCopies: null, legacy: null, ask: null, askWorktrees: null, repoLooks: null, requirementsRepoLooks: null, bench: null, e2b: null };
  const sink = (scope) => (typeof log === 'function' ? (level, msg) => log(scope, level, msg) : undefined);

  // Runs left 'running' by a previous process that died before writing a terminal
  // status (crash/kill/restart). At boot this process owns no live runs.
  try {
    const { reconciled, ids } = reconcileStaleRunning({ liveIds: [] });
    summary.reconciled = reconciled;
    summary.reconciledIds = ids || [];
    if (reconciled) console.log(`[worca-ui] reconciled ${reconciled} stale running record(s) -> interrupted`);
  } catch (err) {
    console.error(`[worca-ui] stale-run reconcile failed: ${err && err.message ? err.message : err}`);
  }
  if (typeof onReconciled === 'function') try { onReconciled(summary.reconciledIds || []); } catch (err) { console.error(`[worca-ui] boot resume marks failed: ${err?.message || err}`); }   // slice 5 (D6): before the first await
  // Ask (§6.2), before the first await: no turn, clone or run question of this process is open yet, so the old ones are
  // orphans. A turn, a clone or a run started meanwhile (a person, the scheduler's first tick) keeps its row and cards.
  let askEarly = null;
  try { askEarly = { interrupted: sweepStreamingMessages(), clones: sweepCloningCards() }; sweepRunQuestionCards(); const starting = [];
    sweepStartingCards({ swept: starting });   // chat flow C4: a widget button held for a swept card waits with it
    for (const { threadId, block } of starting) if (block.from) { const w = widgetCardFlipped(threadId, block); if (w.changed) broadcast({ type: 'ask-widgets', threadId, rev: w.rev }); } }
  catch (err) { console.error(`[worca-ui] ask sweep failed: ${err?.message || err}`); }

  // A DB stamped past 24 by a divergent ladder can still hold v1 resume points
  // (crash-reconciled runs keep theirs). One idempotent sweep per boot.
  // The steps up to the run-root sweep answer synchronously, so they run before the first await: never await them.
  runBootStep(summary, { key: 'sweptV1', label: 'v1-run sweep', run: () => sweepV1Runs(), report: (swept) => {
    if (swept.length) console.log(`[worca-ui] retired ${swept.length} run(s) paused on the v1 engine`);
    return swept.length;
  } });
  // Requirements: a round cut short by this restart goes back to the product owner (design §4).
  runBootStep(summary, { label: 'requirements sweep', run: () => recoverRequirements(), report: (n) => {
    if (n) console.log(`[worca-ui] requirements: ${n} interrupted round(s) handed back`);
  } });
  recoverTestsAtBoot(); runEvents.startRunEventListeners();   // workflow tests (D27, 3b M2): interrupted tests and stale Claude staging folders; a sequence's stop and end wake its chat (06-4, once per process); synchronous, never throw
  // Requirements A7 (D15): a product brief left `making` by this restart gets INTERRUPTED. This runs before the
  // first await, but boot maintenance is not awaited before listen, so recoverBriefs skips a brief whose job runs.
  runBootStep(summary, { key: 'recoveredBriefs', label: 'product brief sweep', run: () => recoverBriefs(), report: (n) => {
    if (n) console.log(`[worca-ui] requirements: ${n} interrupted product brief(s) marked`);
  } });
  runBootStep(summary, { key: 'recoveredDesignBuilds', label: 'design sweep', run: () => recoverDesignBuilds({ isLive: (id) => !!designBuilds.get(id) }) });
  // Requirements A8 (D5): a file left `reading` by this restart fails with INTERRUPTED; Try again reads it again.
  runBootStep(summary, { key: 'recoveredAttachmentReads', label: 'requirements file-read sweep', run: () => recoverAttachmentReads(), report: (n) => {
    if (n) console.log(`[worca-ui] requirements: ${n} interrupted file read(s) marked`);
  } });

  await runBootStep(summary, { key: 'runRoots', label: 'run-root sweep', run: () => finishCutShortArchives({ log: sink('run-root') }).then(() => sweepRunRoots({ worcaHome: worcaHome(), ...runRootSweepLookups(), lock: withRunLock, log: sink('run-root') })), report: (r) => {
    if (r.removed.length || r.quarantined.length) {
      console.log(`[worca-ui] run-root sweep: kept ${r.keep.length}, removed ${r.removed.length}, quarantined ${r.quarantined.length}`);
    }
    if (r.failed.length) {
      console.error(`[worca-ui] run-root sweep: ${r.failed.length} run root(s) SKIPPED; run-root lookup failed; nothing was removed`);
      for (const w of r.warnings) console.error(`[worca-ui]   ${w}`);
    }
  } });
  summary.testCopies = await sweepTestCopiesAtBoot(sink('workflow-tests'));   // workflow tests (D61): after the run-root sweep; never rejects

  // Orphan sandboxes of this instance, per backend (docs/e2b.md, sweep.mjs sweepAllBackends): before autoResumeOnBoot.
  summary.execEnvs = await sweepAllBackends();
  summary.e2b = summary.execEnvs.e2b ?? null;

  // The one-time legacy sweep (§6 Phase 7). A TOTAL no-op while the effective mode is
  // `legacy` — under legacy those paths hold every live and every paused run, so
  // sweeping them would make the documented §10 rollback self-destroying. The mode is
  // read ONCE, here, so the legacy default costs not even a DB read.
  try {
    const mode = runRootMode();
    if (mode !== 'detached') {
      summary.legacy = { skipped: true, projects: 0, keep: [], removed: [], quarantined: [], failed: [], warnings: [] };
    } else {
      const projects = await listProjects();
      const r = await sweepLegacyWorktreesAll(projects.map((p) => p.path), {
        mode, ...legacySweepLookups(), log: sink('legacy'),
      });
      summary.legacy = r;
      if (r.removed.length || r.quarantined.length) {
        console.log(`[worca-ui] legacy worktree sweep: kept ${r.keep.length}, removed ${r.removed.length}, quarantined ${r.quarantined.length} across ${r.projects} project(s)`);
      }
      if (r.failed.length) {
        console.error(`[worca-ui] legacy worktree sweep: ${r.failed.length} worktree(s) SKIPPED; pipelines-row lookup failed; nothing was removed`);
      }
      for (const w of r.warnings) console.warn(`[worca-ui]   ${w}`);
    }
  } catch (err) {
    console.error(`[worca-ui] legacy worktree sweep failed: ${err && err.message ? err.message : err}; nothing was removed`);
  }

  // Terminal (#573): kill shells a crashed server left (and the jobs under them), mark their rows
  // interrupted, and sweep the branch worktrees under the keep policy and cap. Before Actions: its keep
  // policy and checkout cap read the terminal pid file, which must not still hold the last server's rows.
  await runBootStep(summary, { key: 'terminal', label: 'terminal boot maintenance', fallback: { orphans: 0, interrupted: 0, removed: 0, evicted: 0 }, run: async () => {
    const termPidFile = terminalPidFileNow();
    // Windows checks each pid is still its recorded shell; the rows are read before reapOrphans rewrites the file.
    const orphans = await reapOrphans({ pidFile: termPidFile, ...terminalReapOptions(termPidFile) });
    // reapOrphans keeps rows stamped with this pid; a restarted container reuses the old server's pid, so
    // such rows would keep their runs "busy" for ever. Nothing is live here yet: rewrite the file.
    terminals.writePidFile();
    const interrupted = markInterruptedSessions({ isAlive: pidAlive, liveIds: new Set(terminals.live().map((t) => t.snap.id)) });
    const { keep, maxCheckouts } = actionsSettings();
    const swept = await sweepBranchWorktrees({ keep, maxCheckouts, busyDirs: () => terminals.busyDirs(), projectDirOf: projectDirForKey });
    return { orphans, interrupted, ...swept };
  }, report: (t) => { if (t.orphans) console.log(`[worca-ui] terminal: stopped ${t.orphans} orphaned shell(s) from a previous server`); } });
  summary.agentGroups = await reapAgentGroupsAtBoot({ home: worcaHome });   // #1144: agents a SIGKILLed server/CLI left running

  // Actions (issue #529): reap orphaned action processes, mark interrupted setups, release
  // until-pr checkouts whose PR closed (D11) and apply the checkout cap (D12).
  await runBootStep(summary, { key: 'actions', label: 'actions boot maintenance', fallback: { orphans: 0, interrupted: 0, released: 0, evicted: 0 }, run: async () => {
    const orphans = await reapOrphans({ pidFile: actionsPidFileNow() });
    if (orphans) console.log(`[worca-ui] actions: stopped ${orphans} orphaned process(es) from a previous server`);
    const interrupted = markInterruptedSetups();
    const { released } = await releaseKeptCheckouts({ busy: busyActionRunIds(), stopServices: stopCheckoutServices });
    void releasesPass();     // Shaper s4: a ship PR that merged while the server was down gets its draft release
    const { maxCheckouts } = actionsSettings();
    const { evicted } = maxCheckouts
      ? await enforceCheckoutCap({ max: maxCheckouts, busy: busyActionRunIds(), stopServices: stopCheckoutServices })
      : { evicted: [] };
    return { orphans, interrupted, released: released.length, evicted: evicted.length };
  } });

  // Ask Worca (§6.2): mark turns orphaned by a restart, sweep stale empty threads.
  await runBootStep(summary, { key: 'ask', label: 'ask sweep', fallback: { interrupted: 0, emptyThreads: 0 }, run: () => {
    const interrupted = askEarly ? askEarly.interrupted : 0;   // swept in the head (above)
    const emptyThreads = sweepEmptyThreads();
    // A clone job lives in this process: a clone card still `cloning` from the last one can never finish.
    const clones = askEarly ? askEarly.clones : 0;
    if (clones) console.log(`[worca-ui] ask sweep: ${clones} clone card(s) interrupted by the restart`);
    // After recoverDesignBuilds: each open receipt takes its build row's state (a build started meanwhile maps to running).
    sweepDesignRoundCards((bid) => { const row = getBuild(bid); return row ? ROUND_STATE_OF[row.status] ?? 'interrupted' : 'interrupted'; });
    return { interrupted, emptyThreads };
  }, report: ({ interrupted, emptyThreads }) => {
    if (interrupted || emptyThreads) console.log(`[worca-ui] ask sweep: ${interrupted} interrupted turn(s), ${emptyThreads} empty thread(s)`);
  } });

  // Ask worktrees (P4 §5): reconcile ask_worktrees rows vs on-disk checkouts
  // both ways. Three-state inside the sweep: a DB failure aborts with nothing
  // removed. `sink('ask-worktrees')` is undefined on a log-less boot, which is
  // exactly the sweep's own default — never call sink(...) directly.
  await runBootStep(summary, { key: 'askWorktrees', label: 'ask-worktree sweep', run: () => sweepAskWorktrees({ log: sink('ask-worktrees') }), report: (r) => {
    if (r.removedDirs || r.prunedRows) console.log(`[worca-ui] ask-worktree sweep: removed ${r.removedDirs} orphan dir(s), dropped ${r.prunedRows} stale row(s)`);
    if (r.failed) console.error(`[worca-ui] ask-worktree sweep: ${r.failed} candidate(s) skipped`);
  } });

  // Removed and failed lines of the folder sweeps below, which all answer { removed: [], failed: [] }.
  const tally = (what, removedNoun, failedNoun = removedNoun) => (r) => {
    if (r.removed.length) console.log(`[worca-ui] ${what}: removed ${r.removed.length} ${removedNoun}`);
    if (r.failed.length) console.error(`[worca-ui] ${what}: ${r.failed.length} ${failedNoun} could not be removed`);
  };
  // Chat repo looks (auto-look-*) a crashed MCP child left under <worcaHome>/tmp/ask.
  await runBootStep(summary, { key: 'repoLooks', label: 'repo-look sweep', run: () => sweepRepoLooks(path.join(worcaHome(), 'tmp', 'ask'), { log: sink('repo-look') }), report: tally('repo-look sweep', 'stale look dir(s)', 'dir(s)') });
  // Requirements code looks (plans/requirements-design.md D7) a restart cut short, under <worcaHome>/tmp/requirements.
  await runBootStep(summary, { key: 'requirementsRepoLooks', label: 'requirements repo-look sweep', run: () => sweepRepoLooks(path.join(worcaHome(), 'tmp', 'requirements'), { log: sink('repo-look') }), report: tally('requirements repo-look sweep', 'stale look dir(s)', 'dir(s)') });
  // Requirements A8 (D5, D9): read folders (att-read-*) a restart left under <worcaHome>/tmp/requirements, and temp bodies
  // a crash left between a replace's write and its rename, each older than an hour.
  await runBootStep(summary, { key: 'attachmentReadFolders', label: 'requirements read-folder sweep', run: () => sweepReadFolders(path.join(worcaHome(), 'tmp', 'requirements')), report: tally('requirements read-folder sweep', 'folder(s)') });
  await runBootStep(summary, { key: 'attachmentTempBodies', label: 'requirements temp-body sweep', run: () => sweepTempBodies(), report: tally('requirements temp-body sweep', 'file(s)') });

  // Script bench folders (workbench W11): the newest folder per script key
  // outlives its run so the output tabs can still read it; 24 h later it is
  // junk. os.tmpdir() would have been cleaned under us on macOS, hence
  // <worcaHome>/bench and this sweep.
  await runBootStep(summary, { key: 'bench', label: 'bench sweep', fallback: { removed: 0 }, run: () => sweepBenchDirs(benchRoot()), report: (removed) => {
    if (removed.length) console.log(`[worca-ui] bench sweep: removed ${removed.length} folder(s)`);
    return { removed: removed.length };
  } });

  // MCP registry (§4.4): a plugin can become honoured with no install event (a
  // host API bump, a linked plugin's edit), so persist the bases it still lacks.
  await runBootStep(summary, { label: 'MCP registry reconcile', run: () => reconcileMcpStore() });
  return summary;
}

// Heartbeat to a control plane (W3, src/core/platform-heartbeat.mjs): off unless
// WORCA_HEARTBEAT_URL and WORCA_HEARTBEAT_TOKEN are set. collect() reads only in-memory state and
// a few cheap DB counts; no titles, projects or people leave the process.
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

// The shutdown steps after the drain (chat channels, actions, terminals), each bounded: one that
// never settles is named in the log and left behind instead of holding the exit.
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

// Only bind a port when run directly (`node ui/server.mjs`). When imported by a
// test, skip listening so the test can mount `app` on its own ephemeral port.
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  // Never serve from a run's own folder: Worca deletes it when the run is discarded or
  // archived, or by the boot sweep below, and the server would lose its own code.
  const hostingRun = runFolderHosting(PROJECT_ROOT, worcaHome());
  if (hostingRun) {
    console.error(`[worca-ui] Worca is started from a run's folder (${hostingRun}), which Worca deletes when that run is discarded or archived. Start Worca from your own clone or another worktree, or run \`npm start --scratch\` for a throwaway home and port. Not starting.`);
    process.exit(1);
  }

  // A hosting platform's outbound network policy (WORCA_EGRESS_MODE, src/core/egress-policy.mjs):
  // the policy proxy starts on loopback and its address goes into process.env before anything
  // else runs, so every child and worca's own fetch() (useEnvProxy, next) go through it. It fails
  // closed: without the proxy, agents would have no restriction at all.
  // D6: the old Labs flag becomes networkProxy.enabled, once, before the proxy reads it.
  tightenSettingsFileMode(); await migrateCorporateProxyFlag();   // settings.json 0600 first, never fatal
  await migrateKeepAwakeFlag();   // the graduated flag becomes the keepAwake setting
  await migrateSecretVaultFlag();   // the graduated flag becomes secretVault.enabled, before the secret migration reads it
  try { graduateAutomations({ settings: readSettings() }); }   // the graduated gitAutomations flag: an install that had it off keeps its rules, turned off
  catch (err) { automationsHeld = true; console.warn(`[worca-ui] automations upgrade: ${err?.message || err}`); }
  // The vault's start under one deadline (never rejects): the key's prime, since the proxy login, channels, the notifier, plugin models and the
  // proxy host read vaulted secrets once at start, then the one-time move of file-stored secrets (local install). Settings shows a failed OS-store check.
  noteStoreCheck(await startSecretVault({ reason: 'start', deployment: DEPLOYMENT }));
  let fetchProxy = null;
  try {
    EGRESS_LIVE = await startLiveEgress({
      vaultSettled: true,   // startSecretVault above: no second wait on the OS key store
      log: (l) => console.log(`[worca-ui] egress: ${l}`),
      // D8: a proxy turned on at runtime: Worca's own fetch follows the new HTTPS_PROXY.
      onEnvChange: () => { fetchProxy = reinstallEnvProxy(fetchProxy); },
    });
    const egressLine = egressNotice(EGRESS_LIVE.current());
    if (egressLine) console[egressLine.level === 'warn' ? 'warn' : 'log'](`[worca-ui] ${egressLine.text}`);
    startSidecarBoot({ networkProxy: networkProxySettings, log: (lv, t) => console[lv === 'warn' ? 'warn' : 'log'](`[worca-ui] ${t}`) });
  } catch (err) {
    console.error(`[worca-ui] outbound network policy: the policy proxy could not start (${err && err.message ? err.message : err}). Not starting.`);
    process.exit(78);
  }

  // Outbound calls honor HTTP(S)_PROXY / NO_PROXY (src/core/env-proxy.mjs). First: the
  // broker check below is already one.
  fetchProxy = useEnvProxy();
  const proxyLine = proxyNotice(fetchProxy);
  if (proxyLine) console[proxyLine.level === 'warn' ? 'warn' : 'log'](`[worca-ui] ${proxyLine.text}`);
  // A proxy URL with credentials never reaches plugin code (scrubbedEnv). Said here, before
  // any plugin spawns, so the once-per-process warning is never spent unseen by a caller
  // that logs nowhere (Ask's task lookups); later spawns stay quiet.
  const withheldLine = withheldProxyNotice();
  if (withheldLine) console.warn(`[worca-ui] ${withheldLine}`);

  // Remote access fails closed: an unsafe or broken config never starts serving.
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

  // Secret files Worca read at start, with agent users on: 0600 and Worca's own (secret-files.mjs; the broker's in checkBrokerAtBoot).
  const badSecretFiles = secretFileRefusals({ names: ['WORCA_EGRESS_SECRET_FILE', 'WORCA_GH_APP_KEY_FILE'] });
  if (badSecretFiles.length) { for (const e of badSecretFiles) console.error(`[worca-ui] secrets: ${e}`); console.error('[worca-ui] not starting.'); process.exit(78); }

  // Credential broker (docs/credential-broker.md): with WORCA_BROKER_URL set, worca holds no
  // model credential. Refuse to serve while one is still reachable by agents, or while the
  // broker can't be reached.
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

  // The git answer resolved at import (the `await gitState()` after preflightDeps), logged once at boot.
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
    // B3: continue what the last stop paused (and, with WORCA_AUTO_RESUME=1, what a crash interrupted).
    autoResumeOnBoot({ interruptedIds: summary?.reconciledIds || [] })
      .then((boot) => {
        // #841: tell the About card how the update went ("N runs resumed"), and close a request
        // that a different process left behind (its parent died, or never handled the exit).
        try {
          const rec = readUpdateRecord();
          if (rec && rec.resumed == null && ((rec.state === 'installed' && rec.to === RUNNING_VERSION) || (rec.state === 'failed' && rec.from === RUNNING_VERSION))) {
            writeUpdateRecord({ ...rec, resumed: boot?.resumed?.length ?? 0 });
          } else if (rec && (rec.state === 'requested' || rec.state === 'installing') && rec.pid !== process.pid) {
            writeUpdateRecord({ ...rec, state: 'failed', reason: 'Worca restarted before the update ran. Update from a terminal instead.', output: '', finishedAt: new Date().toISOString() });
          }
        } catch { /* the record is advisory */ }
        return boot;
      })
      .catch((err) => console.error(`[worca-ui] auto-resume failed: ${err && err.message ? err.message : err}`));
  }, (err) => {
    bootMaintenanceFailed = true;
    console.error(`[worca-ui] boot maintenance failed: ${err && err.message ? err.message : err}`);
  });

  // A port that is already taken is an EXPECTED state (the UI is usually already
  // up), not a crash: one line, no stack, exit 1. `worca ui` probes the port
  // before spawning this process and prints the friendlier "already running"
  // block itself; this branch is for `node ui/server.mjs` run by hand or a race.
  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.error(`[worca-ui] port ${PORT} is already in use; is the UI already running?`);
      console.error(`[worca-ui] check with \`worca ui status\`, restart with \`worca ui restart\`, or pick a port: \`worca ui --port <n>\``);
      process.exit(1);
    }
    console.error(`[worca-ui] server error: ${err && err.message ? err.message : err}`);
  });

  // Channel workers must die with the server (design §9: persistent-process
  // hygiene). Graceful shutdown frame -> 5s grace -> SIGKILL, then exit. The
  // same path serves POST /api/shutdown (`worca ui stop`), which exits 0.
  let shuttingDown = false;
  let wroteInstanceFile = false;
  const exitCodeFor = (signal) => (signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : signal === 'update' ? UPDATE_EXIT_CODE : 0);
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[worca-ui] stopping (${signal})`);
    // Whatever happens below, the process ends: a step that never settles must not keep the
    // container alive past the platform's grace period (Railway does not always kill it).
    const hardExit = setTimeout(() => {
      console.error('[worca-ui] shutdown did not finish in time; exiting anyway');
      process.exit(exitCodeFor(signal));
    }, drainTimeoutMs() + SHUTDOWN_STEPS_MS + 5_000);
    // B2: pause the active runs first (bounded), so they come back paused with a resume point.
    drainServer({ reason: signal })
      .then(() => settleShutdownSteps({ chat: () => channelHost.stop(), actions: () => actions.stopAll(), terminals: () => terminals.closeAll(), prWatch: () => prWatcher.runner.stop(), automations: () => automations.runner.stop() }))
      .finally(() => { clearTimeout(hardExit); keepAwake.stop(); process.exit(exitCodeFor(signal)); });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  // 'exit' handlers must be synchronous; removeUiInstance is. `ifPid` keeps an
  // old server exiting late from deleting the file a newer one just wrote.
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
    uiControl.token = UI_TOKEN;   // one per-boot token: shutdown, and API calls from this box (G1)
    uiControl.onShutdown = shutdown;
    uiControl.startedAt = new Date().toISOString();
    writeUiInstance({
      pid: process.pid, host: HOST, port, token: uiControl.token,
      version: PKG_VERSION, startedAt: uiControl.startedAt,
    }).then(() => { wroteInstanceFile = true; }, (err) => {
      console.error(`[worca-ui] could not write the instance file (\`worca ui stop\` cannot stop this server; use Ctrl+C): ${err && err.message ? err.message : err}`);
    });
    ensureSetupMarker({ isFresh: isFreshInstall() }).catch((err) => console.error(`[worca-ui] setup marker at boot failed: ${err && err.message ? err.message : err}`));
    // Each loop starts on its own: one that throws or rejects is one line, and the rest still start.
    startQuietly('chat channel host failed to start', () => { channelHost.start(); }, { log: console.error });
    startQuietly('chat reconcile at boot failed', () => {
      for (const c of listActiveConversations()) { watchChatThread(c.askThreadId); enqueueChatWork(`${c.platform}:${c.chatId}`, () => chatBridge.reconcile(c)); }
    }, { log: console.error });
    // Never awaited, and silent: a hung OS key store cannot hold up the start.
    startQuietly('secrets probe', () => startSecretsProbe({ log: (m) => console.log(m) }), { log: null });
    startQuietly('team metrics background', () => startTeamMetricsBackground({ log: (m) => console.warn(m) }));
    startQuietly('team memory background', () => {
      startTeamMemoryBackground({ log: (m) => console.warn(m) });
      teamMemoryEvents.on('changed', ({ projectKey: key, action }) => {
        try {
          broadcast({ type: 'memory-team-changed', projectKey: key, action });
          // E10: the project list carries the offer (teamMemoryOffer), so its pages repaint.
          if (action === 'available' || action === 'available-dismissed') emitChanged('projects-changed', 'updated');
          if (action === 'followed' && PROJECT_KEY_RE.test(key)) emitMemoryChanged(`projects/${key}`);
        } catch { /* best effort */ }
      });
    });
    startQuietly('project sync background', () => startProjectSyncBackground({ log: (m) => console.warn(m) }));
    // Watch PR (#619): its stop is awaited by shutdown's settleShutdownSteps.
    startQuietly('PR watch', () => prWatcher.runner.start());
    // Git event automations (#711): a project with no enabled rule polls nothing; held after a failed upgrade step.
    startQuietly('automations', () => { if (!automationsHeld) automations.runner.start(); });
    // Model bridge (model-bridge-design.md §4.1): up before the first bridged
    // spawn so resolveModelEnv's synchronous start is the exception, not the rule.
    startQuietly('model bridge', () => startBridge({ log: (m) => console.warn(m) }));
    // Team policy discovery (design §9), then the marketplace seeding a policy asks for — metadata
    // only (a git archive), never an install; installs go through the setup checklist.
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
    // Scheduled runs: boot catch-up + the 30 s tick (the server IS the scheduler).
    startQuietly('scheduler', () => startScheduler());
    scheduleRunRetention(60_000);
    if (startPlatformHeartbeat({ collect: collectPlatformHeartbeat, log: (m) => console.warn(m) })) {
      console.log('[worca-ui] heartbeat: reporting to WORCA_HEARTBEAT_URL every 60 s');
    }
    startAwayHoursWatch();
    startQuietly('network watch', () => startNetworkWatch());
    // Keep policy until-pr (D11): release kept checkouts whose PR merged or closed, hourly.
    const keptTimer = setInterval(() => {
      releaseKeptCheckouts({ busy: busyActionRunIds(), stopServices: stopCheckoutServices })
        .then(({ released }) => { if (released.length) emitChanged('pipelines-changed', 'updated'); })
        .catch(() => {});
      void releasesPass();
    }, 3_600_000);
    keptTimer.unref();
  });
}

export {
  app, server, runs, designBuilds, schedulerTick, askFollowers, sockets, autoStarter, DRAIN, DRAIN_REFUSAL, invokeStartRun, runSyncOpts, broadcast,
  askDeferred, drainServer, syncPrecheck, SETTINGS_PATCH_ROWS, namingPick, builtins, answerRun, resolvePending, attachAskFollower, cardEventTexts,
  startCardEventTurn, askInFlight, startAskTurn, liveProbe, STOPS_IN_FLIGHT, liveRunEntry, designChatActions, soundCards, designApi, previewProxy,
  stopRun, applySettingsPatch, runEvents, runSequences,
};
export const _testing = {
  toolTabs, tabTools, askTabBridge, previewTokens, setPageCapture: (c) => { pageCapture = c || createPageCapture(); },
  chatBridge, invokeAskCard, askBus, watchChatThread, chatAgentModeFor, chatTurnIdentity, settleStaleParkedEntries,
  // Chat context: tests never reach a CDN (null = the real fetch again).
  setChatFileFetch: (fn) => { chatFileFetch = typeof fn === 'function' ? fn : defaultChatFileFetch; },
  // Voice merge: swap startAskTurn's pre-check (null = the real one again) to reach the write's in-tx refusal.
  setSupersedePrecheck: (fn) => { askSupersedePrecheck = typeof fn === 'function' ? fn : askSupersedeRefusal; },
  setTitleGenerator: (fn) => { askTitleGenerator = typeof fn === 'function' ? fn : null; },   // a chat turn's title helper (null = the real one)
  // The startEgressPolicy() result the /api/proxy routes read, or a startLiveEgress() that also applies saves.
  setEgress: (e) => { EGRESS = e; },
  setLiveEgress: (l) => { EGRESS_LIVE = l; },
  setSystemProxyDetect: (fn) => { detectSystemProxyImpl = fn || detectSystemProxy; },
  // Setup assistant: swap the apply side effects / detect probes; resetSetup drops overrides, the lock and the jobs.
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
  chatNotifier, resumeRun, resolveHljsAssets, resolveBrandIconsDir, askJobs, startAskTurn, askAgentRelay, askFollowers, askDeleting, resolveAskContext, flipCard, askWebAccessFor, switchThreadScope,
  startCloneJob, followCloneCard, CLONE_JOBS, GIT_ONLY_ROUTES, MARKET_JOBS, pruneMarketJobs, marketJobFailure,
  emitDiffCommentsChanged, emitAskWorktrees, askWorktreesEnvelope, deleteAskThreadFully,
  askTrackRun, attachAskFollower, liveRunEntry, liveDefragRun, askRefResolver, requirementsRunSummary, invokeStartRun, memoryScopeKey, askSystemPromptFor, askMemoryMutation,
  uiControl, bearerMatches, uiToken: () => UI_TOKEN,
  broadcast, sockets, askFilesRunDir,
  validateResumeTarget, resumeTargetDirs, maybeScheduleLimitResume, fireResumeTicket, stopPausedPipeline,
  trackHeartbeat, heartbeatTick, autoResumeOnBoot, bootResumePicks, DRAIN, collectPlatformHeartbeat, closeAtTokenExpiry, settleShutdownSteps,
  askCommandBridge, askProxyBridge, askCommands, askCommandsEnabled, askCommandTarget, drainAskDeferred, startScopeEventTurn, startTerminalEventTurn, terminals, prWatcher, automations, automationDraftPr, liveRunOnBranch, terminalResolveOnBranch, prWatchMergeBase, prWatchOrigin, prWatchFrame,
  prWatcherDeps, askPrFixRun, prFixRoundOf,
  applySettingsPatch, applyProjectSettingsPatch, askChatActions, askChatSettings, askChatTurnDeps, askChangesAction,
  afterRunSettled, draftReleasesOnMerge,
  startAutoRescan, sweepRunRetention,
  networkWatchTick: () => networkWatch().tick(),
  setNetworkProbe(fn) { _networkProbe = fn; },
  setAutoRescan(on) { autoRescanOn = on !== false; },
  // The run start and a scan start for a made-up request: its `_x` fields are the origin's, which no route ever reads.
  startRunHandler: async (req, res) => { const { status, body } = await startRun(req.body, originFrom(resolveIdentity(req), req)); return res.status(status).json(body); },
  scanRequest: async (req, res, target) => { const { status, body } = await scanStarter.start(target, { mock: req.body?.mock === true, starter: req }); return res.status(status).json(body); },
};
