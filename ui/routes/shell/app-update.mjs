import { updateCheckEnabled } from '../../../src/core/settings.mjs';
import { readUpdateRecord, startCommand, writeUpdateRecord } from '../../../src/core/ui-update.mjs';
import { agentIdentity } from '../../../src/core/agent-user.mjs';
import { writeFileAtomic } from '../../../src/core/fs-atomic.mjs';
import { inRealFolder } from '../../../src/core/real-folder.mjs';
import { agentCopies } from '../../../src/core/agent-copies.mjs';
import {
  AUTO_RESTART_MIN, annotateVersions, canAutoRestart, canonicalVersion, compareVersions, parseVersion, releaseLinks, findListedVersion,
} from '../../../src/core/update-check.mjs';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { UPDATE_MESSAGES, isSharedInstall } from '../../../src/core/update-eligibility.mjs';
import { listTickets } from '../../../src/core/scheduler.mjs';
import { autoResumeMode } from '../../../src/core/drain.mjs';
import { scrubGitText } from '../../../src/core/git-sync.mjs';
import { badRequest } from '../http.mjs';

const UPDATE_SCHEDULE_WINDOW_MS = 30 * 60_000;
const UPDATE_RESULT_TTL_MS = { failed: 24 * 3600_000, installed: 30 * 60_000 };

export function register(app, ctx) {
const versionPayload = (s) => ({ ...s, links: releaseLinks(s, ctx.APP_INFO.repoUrl) });

function lastUpdateResult() {
  let rec; try { rec = readUpdateRecord(); } catch { return null; }
  if (!rec || !(rec.state in UPDATE_RESULT_TTL_MS)) return null;
  const at = Date.parse(rec.finishedAt || '');
  if (!Number.isFinite(at) || Date.now() - at > UPDATE_RESULT_TTL_MS[rec.state]) return null;
  if (rec.state === 'installed' && rec.to !== ctx.RUNNING_VERSION) return null;
  if (rec.state === 'failed' && rec.from && rec.from !== ctx.RUNNING_VERSION) return null;
  return { state: rec.state, from: rec.from || null, to: rec.to || null, reason: rec.reason || '', output: rec.output || '',
    finishedAt: rec.finishedAt, resumed: Number.isInteger(rec.resumed) ? rec.resumed : null };
}

function updateCallerOk(req, res) {
  if (!ctx.terminalSameOrigin(req)) { res.status(403).json({ error: 'Updates only answer pages served by this Worca.', code: 'UPDATE_CROSS_ORIGIN' }); return false; }
  if (ctx.agentMayBeCaller(req)) { res.status(403).json({ error: UPDATE_MESSAGES.agent, code: 'UPDATE_AGENT_BLOCKED' }); return false; }
  if (isSharedInstall({ deployment: ctx.updateDeployment(), env: process.env })) { res.status(403).json({ error: UPDATE_MESSAGES.shared, code: 'UPDATE_DISABLED' }); return false; }
  return true;
}

function updatePreview() {
  const runsNow = ctx.drainActiveEntries().map((e) => ({ id: e.pipelineId || e.id, title: e.title || e.pipelineId || e.id }));
  const soon = Date.now() + UPDATE_SCHEDULE_WINDOW_MS;
  let scheduled = [];
  try {
    scheduled = listTickets().filter((t) => t.status === 'scheduled' && !t.after && Date.parse(t.runAt) <= soon)
      .map((t) => ({ id: t.id, title: t.title || '', runAt: t.runAt }));
  } catch {}
  return { runs: runsNow, scheduled, autoResume: autoResumeMode(process.env) !== 'off' };
}

app.post('/api/install', async (req, res) => {
  const projectDir = ctx.resolveProjectDir((req.body || {}).projectDir);
  if (!projectDir) return badRequest(res, 'projectDir is required');
  if (!(await ctx.requireFsAllowed(req, res, [projectDir]))) return;
  try { res.json(await installAgents(projectDir)); }
  catch (err) {
    if (err?.code !== 'ENOTDIR') throw err;
    res.status(409).json({ error: `${err.message}. Worca installs into real folders of the project only.`, code: 'INSTALL_LINKED' });
  }
});

app.get('/api/app/version', async (req, res) => {
  res.set('Cache-Control', 'no-store').json(versionPayload(await ctx.updateChecker.status()));
});
app.post('/api/app/version/check', async (req, res) => {
  res.set('Cache-Control', 'no-store').json(versionPayload(await ctx.updateChecker.status({ force: true })));
});

app.get('/api/app/update', async (req, res) => {
  const elig = await ctx.currentUpdateEligibility(req);
  const list = updateCheckEnabled() ? await ctx.versionLister.get() : ctx.versionLister.peek();
  const rc = list?.distTags?.rc || null;
  res.set('Cache-Control', 'no-store').json({
    ...elig, current: ctx.RUNNING_VERSION, distTags: list?.distTags || null,
    rcNewer: !!(rc && parseVersion(ctx.PKG_VERSION) && compareVersions(parseVersion(rc), parseVersion(ctx.PKG_VERSION)) > 0),
    autoRestartMin: AUTO_RESTART_MIN, startCommand: startCommand(ctx.updatePort()), lastResult: lastUpdateResult(),
  });
});
app.get('/api/app/update/versions', async (req, res) => {
  const list = await ctx.versionLister.get({ force: req.query.refresh === '1' });
  if (!list) return res.status(502).json({ error: 'Could not load the version list from npm. Try again in a moment.', code: 'VERSIONS_UNAVAILABLE' });
  res.set('Cache-Control', 'no-store').json({ current: ctx.RUNNING_VERSION, distTags: list.distTags, versions: annotateVersions(list, ctx.PKG_VERSION) });
});
app.get('/api/app/update/preview', async (req, res) => {
  if (!ctx.terminalSameOrigin(req) || ctx.agentMayBeCaller(req)) return res.status(403).json({ error: 'Updates only answer pages served by this Worca.', code: 'UPDATE_CROSS_ORIGIN' });
  const target = canonicalVersion(req.query.version);
  if (!target) return res.status(400).json({ error: 'Pick a version from the list.', code: 'UPDATE_BAD_VERSION' });
  res.set('Cache-Control', 'no-store').json({ target, autoRestart: canAutoRestart(target), startCommand: startCommand(ctx.updatePort()), ...updatePreview() });
});
app.post('/api/app/update', async (req, res) => {
  if (!updateCallerOk(req, res)) return;
  if (ctx.updateRequested || ctx.DRAIN.on) return res.status(503).json({ error: 'Worca is already stopping.', code: 'UPDATE_IN_PROGRESS' });
  const target = canonicalVersion(req.body?.version);
  if (!target) return res.status(400).json({ error: 'Pick a version from the list.', code: 'UPDATE_BAD_VERSION' });
  if (target === ctx.RUNNING_VERSION) return res.status(400).json({ error: `Worca ${target} is already running.`, code: 'UPDATE_SAME_VERSION' });
  const elig = await ctx.currentUpdateEligibility(req);
  if (!elig.canUpdate) return res.status(409).json({ error: elig.message, code: 'UPDATE_UNAVAILABLE', reason: elig.reason });
  const list = await ctx.versionLister.get();
  if (!list) return res.status(502).json({ error: 'Could not reach the npm registry. Try again in a moment.', code: 'VERSIONS_UNAVAILABLE' });
  if (!findListedVersion(list, target)) return res.status(400).json({ error: `@worca/app@${target} is not on npm.`, code: 'UPDATE_BAD_VERSION' });
  if (ctx.updateRequested || ctx.DRAIN.on) return res.status(503).json({ error: 'Worca is already stopping.', code: 'UPDATE_IN_PROGRESS' });
  const autoRestart = canAutoRestart(target); const port = ctx.updatePort();
  ctx.updateRequested = true;
  try {
    writeUpdateRecord({ state: 'requested', from: ctx.RUNNING_VERSION, to: target, autoRestart, port, requestedAt: new Date().toISOString(), pid: process.pid });
  } catch (err) {
    ctx.updateRequested = false;
    return res.status(500).json({ error: `Could not record the update request: ${scrubGitText(err.message)}`, code: 'UPDATE_RECORD_FAILED' });
  }
  console.log(`[worca] update to ${target} requested; draining and handing over to worca ui`);
  res.status(202).json({ ok: true, target, autoRestart, startCommand: startCommand(port) });
  setImmediate(() => ctx.uiControl.onShutdown('update'));
});
app.get('/api/app/update/changes', async (req, res) => {
  const target = canonicalVersion(req.query.version);
  if (!target) return res.status(400).json({ error: 'Pick a version from the list.', code: 'UPDATE_BAD_VERSION' });
  res.set('Cache-Control', 'no-store').json(await ctx.changelogChanges(target));
});
app.post('/api/app/update/dismiss', (req, res) => {
  if (!ctx.terminalSameOrigin(req) || ctx.agentMayBeCaller(req)) return res.status(403).json({ error: 'Not from here.', code: 'UPDATE_CROSS_ORIGIN' });
  const rec = readUpdateRecord();
  if (rec && (rec.state === 'failed' || rec.state === 'installed')) writeUpdateRecord({ ...rec, state: 'dismissed' });
  res.json({ ok: true });
});

async function installAgents(projectDir) {
  const claudeDir = path.join(projectDir, '.claude');
  const agentsTarget = path.join(claudeDir, 'agents');
  const skillTarget = path.join(claudeDir, 'skills', 'worca');
  const copied = [];

  await inInstallFolder(projectDir, agentsTarget, async (folder) => {
    if (!fs.existsSync(ctx.AGENTS_DIR)) return;
    for (const { name, text } of await agentCopies(ctx.AGENTS_DIR)) {
      await writeFileAtomic(folder.at(name), text);
      copied.push(path.relative(projectDir, path.join(agentsTarget, name)));
    }
  });

  const skillSrc = path.join(ctx.SKILLS_DIR, 'worca');
  await inInstallFolder(projectDir, skillTarget, async () => {});
  if (fs.existsSync(skillSrc)) await copyDir(skillSrc, skillTarget, projectDir, copied);

  return {
    ok: true,
    target: claudeDir,
    copied,
    hint: 'Open Claude Code in this folder and run: /worca <prompt>',
  };
}

async function inInstallFolder(projectDir, dir, fn) {
  if (agentIdentity()) {
    const root = await fsp.realpath(projectDir);
    return inRealFolder(root, path.join(root, path.relative(projectDir, dir)), fn);
  }
  await fsp.mkdir(dir, { recursive: true });
  const real = await fsp.realpath(dir);
  return inRealFolder(real, real, fn);
}

async function copyDir(srcDir, destDir, projectDir, copiedOut, top = true) {
  const entries = await fsp.readdir(srcDir, { withFileTypes: true });
  await inInstallFolder(projectDir, destDir, async (folder) => {
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      const bytes = await fsp.readFile(path.join(srcDir, ent.name));
      const text = top && ent.name === 'SKILL.md' ? bytes.toString('utf8').split('<WORCA_REPO>').join(ctx.PROJECT_ROOT) : bytes;
      await writeFileAtomic(folder.at(ent.name), text);
      copiedOut.push(path.relative(projectDir, path.join(destDir, ent.name)));
    }
  });
  for (const ent of entries) if (ent.isDirectory()) await copyDir(path.join(srcDir, ent.name), path.join(destDir, ent.name), projectDir, copiedOut, false);
}
}
