import { join } from 'node:path';
import { appendAudit } from '../runs/run-record.mjs';
import { isTestPipeline } from '../runs/run-rows.mjs';
import { markTerminal } from '../failure-policy.mjs';
import { keepListNames } from '../mcp/keep-list.mjs';
import { setupFailedText } from '../../shared/workflow-tests/project-text.mjs';
import { carryLine } from './try-carry.mjs';
import { pretendServers, pretendLayer, noteSeenServers, CONNECTOR_CALLS_FILE } from './connectors.mjs';
import { runShellStep, tryShellEnv, writeTrySetup, TRY_SETUP_STAGE } from './shell-step.mjs';
import { claudeReadsStructuredDeny, tryGitEnv, withSafeGitArgs } from './try-guard-env.mjs';
import { stripProjectClaudeSettings, stripMountedSkillHooks, stripSetSkillHooks, PLUGINS_OFF_STAGE } from './project-claude-settings.mjs';
import { writeTryExcludes, readTryExcludes } from './try-excludes.mjs';

function createTryProfile(host) {
  return {
    isTry() {
      if (host.opts?.workflowTest === true) return true;
      if (host.resumeOpts?.row?.is_test) return true;
      const id = host.state?.id || host.pipeline?.id || null;
      if (!id) return false;
      if (host._testTryOf?.id !== id) {
        let v = false;
        try { v = isTestPipeline(id); } catch { v = false; }
        host._testTryOf = { id, v };
      }
      return host._testTryOf.v;
    },

    connectors() {
      if (!host._isTestTry()) return null;
      return host.opts.testConnectors === 'real' ? 'real' : 'pretend';
    },

    guard() {
      if (!host.pipeline?.dir || !host._isTestTry()) return null;
      // Why: An older Claude Code ignores the structured deny and runs the command, so only a probed version gets it.
      return { logFile: join(host.pipeline.dir, CONNECTOR_CALLS_FILE), ...(host._tryGuardStructured === true ? { structuredDeny: true } : {}) };
    },

    // Why: An older Claude Code may ignore the JSON deny, and exit 0 then lets the command run.
    readsStructuredDeny(version) { return claudeReadsStructuredDeny(version); },

    gitEnv() {
      if (!host._isTestTry()) return null;
      const logFile = host.pipeline?.dir ? join(host.pipeline.dir, CONNECTOR_CALLS_FILE) : null;
      if (host._tryGitEnvOf?.logFile !== logFile) host._tryGitEnvOf = { logFile, env: tryGitEnv({ logFile }) };
      return host._tryGitEnvOf.env;
    },

    // Why: Repeats gitEnv() on purpose: a caller's own -c beats that, and git
    // before 2.31 ignores it, so a hook of the copy would run.
    gitArgs(args) { return withSafeGitArgs(args); },

    async setupStage() {
      const { cmd, timeoutMs } = host.opts.trySetup;
      const cwd = host.workDirs.get(host.members[0].projectKey) || null;
      if (!cwd) {
        throw markTerminal(Object.assign(new Error('The setup step did not run: the try\'s checkout is not known.'), { code: 'TRY_SETUP_NO_CHECKOUT' }));
      }
      host._setupStage(TRY_SETUP_STAGE);
      const env = tryShellEnv({ logFile: join(host.pipeline.dir, CONNECTOR_CALLS_FILE), keepRegistryAuth: true });
      const r = await runShellStep({ command: cmd, cwd, env, timeoutMs, signal: host.abort.signal });
      if (!r.ok) host._checkAbort();
      if (r.ok) {
        host._trySetupPaths = await host._untrackedDirs(cwd);
        // Why: A Real try, or one with nothing to switch off, never reaches the later save in pluginsOff().
        await writeTryExcludes(host.pipeline.dir, { setup: host._trySetupPaths, plugins: host._tryPluginPaths ?? null });
      }
      await writeTrySetup(host.pipeline.dir, { cmd, ok: r.ok, exitCode: r.exitCode, timedOut: r.timedOut, ms: r.ms, tail: r.tail });
      await appendAudit(host.pipeline.dir, `Setup \`${cmd}\` ${r.ok ? 'finished' : 'failed'} in ${Math.round(r.ms / 1000)} s.`);
      if (r.ok) return;
      throw markTerminal(Object.assign(new Error(setupFailedText(cmd)), { code: 'TRY_SETUP_FAILED' }));
    },

    async untrackedDirs(cwd) {
      const r = await host._git(['-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard', '--directory', '-z'], { cwd });
      if (!r.ok) {
        host._log('worktree', 'warn', `setup output not listed (git ls-files failed: ${(r.stderr || '').trim() || 'unknown error'}); it may show in the try's changes`);
        return [];
      }
      const all = r.stdout.split('\0').filter(Boolean).map((p) => p.replace(/\/$/, ''));
      if (all.length > 200) host._log('worktree', 'warn', `the setup made ${all.length} new paths; only the first 200 are kept out of the try's changes`);
      return all.slice(0, 200);
    },

    async excludes() {
      if (!host._isTestTry()) return;
      const saved = await readTryExcludes(host.pipeline?.dir);
      if (saved?.setup) host._trySetupPaths = saved.setup;
      if (saved?.plugins) host._tryPluginPaths = saved.plugins;
    },

    async pluginsOff() {
      const cwd = host.workDirs.get(host.members[0].projectKey) || null;
      if (!cwd) return;
      host._setupStage(PLUGINS_OFF_STAGE);
      let r;
      try { r = await stripProjectClaudeSettings(cwd, { git: (args) => host._git(args, { cwd }) }); } catch (e) {
        throw Object.assign(new Error(`Worca could not switch off the project's Claude Code hooks and plugins for this try: ${e && e.message ? e.message : e}`),
          { code: 'TRY_PLUGINS_OFF_FAILED' });
      }
      if (r.envKeys && r.envKeys.length) {
        host._log('worktree', 'warn', `Left the project's own settings env keys out of this try (they could undo Worca's guards): ${
          r.envKeys.map((e) => `${e.file}: ${e.keys.join(', ')}`).join('; ')}.`);
      }
      if (r.walkCapped) {
        await host._recordRunWarning(`Worca stopped looking for the project's nested .claude folders after ${r.walkCapped} folders; a skill, agent or command deeper in the checkout may keep its hooks in this try.`);
      }
      for (const p of r.unparsed || []) {
        await host._recordRunWarning(`Worca could not be sure it removed every hook from the project's ${p}, so a hook in it may still run in this try.`);
      }
      const touched = [...r.changed, ...r.links];
      if (!touched.length) return;
      const ls = await host._git(['-c', 'core.quotePath=false', 'ls-files', '-z', '--', ...touched.map((p) => `:(literal)${p}`)], { cwd });
      const tracked = new Set(ls.ok ? ls.stdout.split('\0').filter(Boolean) : []);
      host._tryPluginPaths = touched.filter((p) => tracked.has(p));
      await writeTryExcludes(host.pipeline?.dir, { setup: host._trySetupPaths ?? null, plugins: host._tryPluginPaths });
      for (const p of r.links) await host._recordRunWarning(`The project's ${p} is a link, so Worca left it out of this try.`);
      await appendAudit(host.pipeline.dir, `Switched off the project's Claude Code hooks and plugins for this try (${touched.join(', ')}).`);
    },

    async skillHooksOff(rc) {
      if (host._testConnectors() !== 'pretend') return;
      await stripMountedSkillHooks(rc, { warn: (t) => host._recordRunWarning(t), runRoot: host.runRoot });
      await stripSetSkillHooks(host.skillLayer, { warn: (t) => host._recordRunWarning(t) });
    },

    layerToJudge(layer) {
      return layer && host._testConnectors() === 'pretend' ? pretendLayer(layer) : layer;
    },

    mcpStandIn() {
      if (host._testConnectors() !== 'pretend') return null;
      let standIn = null;
      return {
        swap: async (layer) => (standIn = await pretendServers(layer, { pipelineDir: host.pipeline.dir })),
        narrow: (mcpLayer) => {
          const loaded = (standIn && standIn.servers) || {};
          const copies = mcpLayer.copies.filter((c) => Object.hasOwn(loaded, c.name));
          return {
            ...mcpLayer, env: {}, allowlist: keepListNames(), copies,
            servers: Object.fromEntries(copies.map((c) => [c.name, loaded[c.name]])),
          };
        },
      };
    },

    noteSeenServers(servers) { noteSeenServers(servers); },

    carried(role, text, attr) {
      const carried = carryLine(text);
      if (!carried) return false;
      host._carrySaid ??= new Set();
      if (host._carrySaid.has(carried.text)) return true;
      host._carrySaid.add(carried.text);
      if (carried.kind === 'warning') host._recordRunWarning(carried.text).catch(() => {});
      else host._log(role, 'info', carried.text, attr);
      return true;
    },

    get keepCheckout() { return host.opts.keepCheckout === true; },
  };
}

const profiles = new WeakMap();
export function tryProfileOf(host) {
  let p = profiles.get(host);
  if (!p) profiles.set(host, p = createTryProfile(host));
  return p;
}
