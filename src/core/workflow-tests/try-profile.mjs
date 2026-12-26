// src/core/workflow-tests/try-profile.mjs — what a workflow test's try changes about a run. The run harness asks here at
// the same points of every run, and for a run that is no try each answer is "nothing": no git env, no guard, no stand-ins.
// Only a normal run has something to do of its own, noteSeenServers.
//
// Whether a run is a try is decided when it is asked, never kept from the start: a paused try is stopped by a harness
// rebuilt from its saved row, which carries none of the try's options, and its git must stay guarded all the same.
// What a try learns on the way (the paths kept out of its changes, whether its CLI reads a structured deny) stays on the
// harness, which is why every function reads and writes `host`.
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
    /** Is this run a test try? Its options say so on a fresh one; a harness rebuilt from the saved row (a paused try stopped
     *  with only `resume`) knows it from the row's persisted is_test. */
    isTry() {
      if (host.opts?.workflowTest === true) return true;
      if (host.resumeOpts?.row?.is_test) return true;
      const id = host.state?.id || host.pipeline?.id || null;
      if (!id) return false;
      if (host._testTryOf?.id !== id) {   // one row read per pipeline id: the per-step callers stay cheap
        let v = false;
        try { v = isTestPipeline(id); } catch { v = false; }
        host._testTryOf = { id, v };
      }
      return host._testTryOf.v;
    },

    /** 'pretend' | 'real' for a test try, null for every other run. */
    connectors() {
      if (!host._isTestTry()) return null;
      return host.opts.testConnectors === 'real' ? 'real' : 'pretend';
    },

    /** Every try's outward guard writes to its connector-calls.ndjson; null for every other run. */
    guard() {
      if (!host.pipeline?.dir || !host._isTestTry()) return null;
      // Why: An older Claude Code ignores the structured deny and runs the command, so only a probed version gets it.
      return { logFile: join(host.pipeline.dir, CONNECTOR_CALLS_FILE), ...(host._tryGuardStructured === true ? { structuredDeny: true } : {}) };
    },

    // Why: An older Claude Code may ignore the JSON deny, and exit 0 then lets the command run.
    readsStructuredDeny(version) { return claudeReadsStructuredDeny(version); },

    /** The env Worca's own git runs with in a try's copy (its config is written by the
     *  try's setup and agent): the outward guard (no token, no sign-in) and no hook, fsmonitor or signing program of the copy.
     *  null for every other run, so their git is unchanged. */
    gitEnv() {
      if (!host._isTestTry()) return null;
      const logFile = host.pipeline?.dir ? join(host.pipeline.dir, CONNECTOR_CALLS_FILE) : null;
      if (host._tryGitEnvOf?.logFile !== logFile) host._tryGitEnvOf = { logFile, env: tryGitEnv({ logFile }) };
      return host._tryGitEnvOf.env;
    },

    // Why: Repeats gitEnv() on purpose: a caller's own -c beats that, and git
    // before 2.31 ignores it, so a hook of the copy would run.
    gitArgs(args) { return withSafeGitArgs(args); },

    /** "Before each try, run", in the try's checkout, before any step. A failure ends the run as an
     *  error the runner reads as a setup failure (try-setup.json), never as the workflow's. */
    async setupStage() {
      const { cmd, timeoutMs } = host.opts.trySetup;
      // Only ever in the try's own checkout: never a fallback to the copy's main folder.
      const cwd = host.workDirs.get(host.members[0].projectKey) || null;
      if (!cwd) {
        throw markTerminal(Object.assign(new Error('The setup step did not run: the try\'s checkout is not known.'), { code: 'TRY_SETUP_NO_CHECKOUT' }));
      }
      host._setupStage(TRY_SETUP_STAGE);
      // The setup keeps the package-registry tokens (the person's own command, before the agent changed anything); never
      // a forge token. The checks and the agents get the full strip.
      const env = tryShellEnv({ logFile: join(host.pipeline.dir, CONNECTOR_CALLS_FILE), keepRegistryAuth: true });
      const r = await runShellStep({ command: cmd, cwd, env, timeoutMs, signal: host.abort.signal });
      // A stop during the setup is a stop, not a setup failure: it throws here, before any setup record is written.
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

    /** What a try's setup made that git would track (untracked, not ignored), folders collapsed, at most 200 paths. */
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

    /** Put a try's kept-out paths (_excludePathspecs) back on the harness. They are saved in its pipeline folder when they
     *  are set (try-excludes.mjs), and read here by a harness rebuilt from its row (a paused try stopped or resumed):
     *  without them that harness's diff, results and commit would carry Worca's own edits as the try's changes. */
    async excludes() {
      if (!host._isTestTry()) return;
      const saved = await readTryExcludes(host.pipeline?.dir);
      if (saved?.setup) host._trySetupPaths = saved.setup;
      if (saved?.plugins) host._tryPluginPaths = saved.plugins;
    },

    /** In a Pretend try's checkout, the project's Claude Code settings lose their hooks and enabled
     *  plugins; links are removed, never followed. The tracked files Worca changed or removed stay out of the try's commit and
     *  diff (_excludePathspecs). Only tracked ones are named: an ignored path in an exclude pathspec fails `git add`. A failure
     *  to write ends the try before any step: the promise of Pretend would not hold. It is Worca's own setup failing:
     *  under PLUGINS_OFF_STAGE, never the person's setup stage, and not marked terminal, so the setup site pauses it as an
     *  error and the test runner sets the try aside as Worca's ('copy') instead of judging the workflow by it. */
    async pluginsOff() {
      const cwd = host.workDirs.get(host.members[0].projectKey) || null;
      if (!cwd) return;
      host._setupStage(PLUGINS_OFF_STAGE);
      let r;
      // The harness's git (under the try's guard) lists the gitignored folders the nested search skips.
      try { r = await stripProjectClaudeSettings(cwd, { git: (args) => host._git(args, { cwd }) }); } catch (e) {
        throw Object.assign(new Error(`Worca could not switch off the project's Claude Code hooks and plugins for this try: ${e && e.message ? e.message : e}`),
          { code: 'TRY_PLUGINS_OFF_FAILED' });
      }
      // The settings env keys left out (they could undo Worca's guards) are named, never their values: a build
      // that then misses its NODE_OPTIONS or LD_LIBRARY_PATH can be traced to this.
      if (r.envKeys && r.envKeys.length) {
        host._log('worktree', 'warn', `Left the project's own settings env keys out of this try (they could undo Worca's guards): ${
          r.envKeys.map((e) => `${e.file}: ${e.keys.join(', ')}`).join('; ')}.`);
      }
      if (r.walkCapped) {   // a run warning, as a folder too deep to walk is (the effect is the same)
        await host._recordRunWarning(`Worca stopped looking for the project's nested .claude folders after ${r.walkCapped} folders; a skill, agent or command deeper in the checkout may keep its hooks in this try.`);
      }
      // A skill, agent or command Worca is not sure it fully stripped is named, once each (it was still written, as far
      // as Worca could strip it).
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

    /** A Pretend try's mounted skills and its set skills' --plugin-dir copies lose their frontmatter hooks, project or not. */
    async skillHooksOff(rc) {
      if (host._testConnectors() !== 'pretend') return;
      await stripMountedSkillHooks(rc, { warn: (t) => host._recordRunWarning(t), runRoot: host.runRoot });
      await stripSetSkillHooks(host.skillLayer, { warn: (t) => host._recordRunWarning(t) });
    },

    /** The registry layer an early engine check judges (before mcp.json exists): the resolved one, or on a Pretend try
     *  the stand-ins it will load instead: the copies with a recorded tool list, each a stdio
     *  server (connectors.mjs pretendLayer, the rule pretendServers applies; no file written). */
    layerToJudge(layer) {
      return layer && host._testConnectors() === 'pretend' ? pretendLayer(layer) : layer;
    },

    /**
     * The MCP side of one run-context assembly on a Pretend try; null for every other run.
     * `swap` puts the stand-ins in the servers' place. `narrow` then cuts the harness's own layer to what was loaded.
     * @returns {{swap: (layer: object) => Promise<object>, narrow: (mcpLayer: object) => object}|null}
     */
    mcpStandIn() {
      if (host._testConnectors() !== 'pretend') return null;
      let standIn = null;                                    // { servers, off, pretend }
      return {
        swap: async (layer) => (standIn = await pretendServers(layer, { pipelineDir: host.pipeline.dir })),
        // A pretend try's stand-ins take no env, so no registry secret (MCPSECRET_*) reaches its spawn. They are stdio
        // servers even where the real copy is http, so a scrubbed spawn keeps the launcher's keep-list. The layer
        // is narrowed to what was loaded (the copies that got a stand-in, with the stand-in's definition), so the init
        // check (_recordMcpInit) never calls a switched-off copy "blocked by managed MCP policy", the tool-name 400 warning
        // never names one, and another engine's attach check (_engineMcpRefusal) judges the stand-ins, not the real servers.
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

    /** The connectors this account loads, so the Test a version dialog can name them. The caller never asks for a try: a
     *  try loads none. */
    noteSeenServers(servers) { noteSeenServers(servers); },

    /** What a Pretend try's carry left out (a run warning) or brought along (a log line), said once per run however many
     *  spawns say it. @returns {boolean} true when this stderr line was one of those */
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

    /** A project try keeps its checkout, and so its run root, until its checks have run; the runner
     *  removes both (project-copy.mjs removeTryCheckout). */
    get keepCheckout() { return host.opts.keepCheckout === true; },
  };
}

const profiles = new WeakMap();
/** The try profile of a run harness, made the first time it is asked for. */
export function tryProfileOf(host) {
  let p = profiles.get(host);
  if (!p) profiles.set(host, p = createTryProfile(host));
  return p;
}
