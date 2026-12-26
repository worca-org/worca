// src/core/run-code-graph.mjs — the code graph of a live run's checkouts: built beside the first steps, told to the
// agents only once it is complete, and ended with the run.
//
// Each function is a method of the run harness (`host`), which keeps the state and one line per method; they call each
// other through it, so a method replaced on a harness is the one that runs.
import { join, resolve, dirname, basename } from 'node:path';
import { existsSync } from 'node:fs';
import { appendAudit } from './runs/run-record.mjs';
import { writeFileAtomic } from './fs-atomic.mjs';
import { inRealFolder } from './real-folder.mjs';
import { worktreeGraphInstruction, detectToolsPerProject, runGraphifyUpdate } from './preflight.mjs';
import { mapWithCap } from './fanout.mjs';
import { errDetail, errStreamAttr } from './run-text.mjs';

// Why: A killed build leaves half a graph in graphify-out/: only this stamp says that it is whole.
const GRAPH_DONE = join('graphify-out', '.worca-built');

/**
 * Build a graphify AST graph INSIDE the worktree so agents (which run with
 * cwd=workDir) can query it. graphify-out/ ignores itself (runGraphifyUpdate's
 * .gitignore sentinel), so it never reaches the reviewer diff or the kept-branch
 * commit, and it does not survive teardown.
 *
 * The build runs in the BACKGROUND (process audit §8a: a cold build of a large repo
 * takes minutes): this returns at once, and the graph instruction reaches only the
 * agents spawned after the build finished (_execCtx reads host.toolInstruction per
 * spawn). Teardown stops a build still running (_stopGraphBuild). A resumed run whose
 * checkout already holds a finished graph (GRAPH_DONE) reuses it without a rebuild.
 *
 * Fail-safe — never throws. Skipped when: mock mode (keeps `npm run smoke`
 * offline); the workflow opts out (codeGraph: false); no worktree was created; or
 * the graphify binary is not on PATH. On build failure/timeout the run carries on
 * with no graph instruction.
 */
export async function buildWorktreeGraph(host) {
  if (host.workMode !== 'git') { host.toolInstruction = ''; return; }
  if (host.claude.mock) return; // mock runs never use the graph (intentionally silent)
  if (host._skipCodeGraph()) { host.toolInstruction = ''; return; }
  if (host.workDir === host.projectDir) {
    host._log('graph', 'debug', 'No worktree (workDir===projectDir); skipping in-worktree graph build.');
    return; // building "in the worktree" would write into main
  }
  if (host._execBackend) {
    // A remote run's agents work in the sandbox's clone: _buildSandboxGraph builds the graph there, once it starts.
    host.toolInstruction = '';
    host._log('graph', 'info', 'the graphify graph is built in the sandbox once it starts');
    return;
  }
  if (host.state.tools?.kind !== 'cli') {
    host.toolInstruction = '';
    host._log('graph', 'info', 'graphify not found on PATH; skipping in-worktree graph build');
    return;
  }
  if (existsSync(join(host.workDir, GRAPH_DONE))) {
    host.toolInstruction = worktreeGraphInstruction();
    host._log('graph', 'info', 'graphify graph already built in this worktree; reusing it.');
    return;
  }
  host.toolInstruction = '';   // until the build finishes: the detect-time text promises a graph that is not there yet
  host._log('graph', 'info', 'Building graphify graph in worktree in the background (AST-only, no LLM); agents started after it finishes get it.');
  host._startGraphBuild([{ key: null, dir: host.workDir }]);
}

/**
 * A remote run's graph (docs/e2b.md "How a run works"): built in its sandbox after the code is in, so the host
 * builds nothing and uploads no graphify-out/. Same guards and fail-safe as _buildWorktreeGraph; a reconnected
 * sandbox keeps its graph and the resume point's instruction, so only a fresh sandbox calls this.
 */
export async function buildSandboxGraph(host) {
  if (host.claude.mock || !host.execEnv?.buildCodeGraph) return;
  if (host._skipCodeGraph()) { host.toolInstruction = ''; return; }
  if (host.workDir === host.projectDir) return;
  const res = await host.execEnv.buildCodeGraph({ timeoutMs: host.graphBuildTimeoutMs });
  if (res.ok) {
    host.toolInstruction = worktreeGraphInstruction();
    host._log('graph', 'info', `graphify graph built in the sandbox in ${(res.ms / 1000).toFixed(1)} s.`);
    await appendAudit(host.pipeline.dir, 'Preflight: built graphify graph in the sandbox worktree (AST-only).');
  } else {
    host.toolInstruction = '';
    host._log('graph', 'warn', `graphify build in the sandbox failed (${res.error}); proceeding without graph grounding`);
  }
}

/** The run's workflow opted out of the code graph (`codeGraph: false` on the template, frozen
 *  into the manifest, so a resume decides the same). Logs once per build site. */
export function skipCodeGraph(host) {
  if (host.state.stepper?.codeGraph !== false) return false;
  host._log('graph', 'info', 'The workflow does not use a code graph; skipping the graphify build.');
  return true;
}

/**
 * Workspace graph builds (D4): build a graphify graph inside EACH member worktree
 * in the background (cap 4), storing host.toolInstructions[projectKey] as each one
 * finishes. Fail-safe per §5.8: a member whose detectTools.kind !== 'cli' or whose
 * build fails/times out degrades to '' (source-reading) WITHOUT affecting the others.
 * Skipped wholesale in mock mode (keeps `npm run smoke` offline + deterministic),
 * matching the single-project _buildWorktreeGraph mock guard.
 */
export async function buildWorktreeGraphAll(host) {
  if (host.claude.mock) return; // mock runs never use the graph (intentionally silent)
  if (host._skipCodeGraph()) { for (const m of host.members) host.toolInstructions.set(m.projectKey, ''); return; }
  const dirs = host.members.map((m) => resolve(m.projectDir));
  const toolsByDir = await detectToolsPerProject(dirs); // never throws
  const builds = [];
  for (const m of host.members) {
    host.toolInstructions.set(m.projectKey, '');
    if (host._memberWorkMode(m.projectKey) !== 'git') {
      host._log('graph', 'info', `graphify skipped for ${m.projectKey} (Folder project).`);
      continue;
    }
    const workDir = host.workDirs.get(m.projectKey);
    if (!workDir || workDir === resolve(m.projectDir)) continue;
    if (toolsByDir.get(resolve(m.projectDir))?.kind !== 'cli') {
      host._log('graph', 'info', `graphify not found on PATH for ${m.projectKey}; skipping graph build`);
      continue;
    }
    if (existsSync(join(workDir, GRAPH_DONE))) {
      host.toolInstructions.set(m.projectKey, worktreeGraphInstruction());
      continue;
    }
    builds.push({ key: m.projectKey, dir: workDir });
  }
  if (builds.length) {
    host._log('graph', 'info', `Building graphify graphs in the background for ${builds.map((b) => b.key).join(', ')}; agents started after each one finishes get it.`);
    host._startGraphBuild(builds);
  }
}

/**
 * Start the background graph builds (cap 4). Each finished build publishes its
 * instruction (host.toolInstruction for key null, else toolInstructions[key]) and
 * stamps GRAPH_DONE in the checkout so a resume reuses it. A build stopped by
 * _stopGraphBuild publishes nothing.
 * @param {Array<{key:string|null, dir:string}>} builds
 */
export function startGraphBuild(host, builds) {
  const abort = new AbortController();
  const started = Date.now();
  const one = async ({ key, dir }) => {
    const res = await runGraphifyUpdate({ dir, cwd: dir, timeoutMs: host.graphBuildTimeoutMs, signal: abort.signal });
    if (abort.signal.aborted) return;
    const who = key ? ` for ${key}` : '';
    if (res.ok) {
      // Why: Where the repository tracks graphify-out/ nothing hides the stamp: its branch would commit it.
      if (existsSync(join(dir, 'graphify-out', '.gitignore'))) {
        await inRealFolder(dir, join(dir, dirname(GRAPH_DONE)), (out) => writeFileAtomic(out.at(basename(GRAPH_DONE)), ''), { create: false }).catch(() => {});
      }
      if (key) host.toolInstructions.set(key, worktreeGraphInstruction()); else host.toolInstruction = worktreeGraphInstruction();
      const secs = Math.round((Date.now() - started) / 1000);
      host._log('graph', 'info', `graphify graph built${who} in worktree after ${secs} s; agents started from now on get it.`);
      await appendAudit(host.pipeline.dir, `Preflight: built graphify graph${who} in worktree (AST-only, ${secs} s, in the background).`);
    } else {
      host._log('graph', 'warn',
        `graphify build${who} ${res.timedOut ? 'timed out' : 'failed'}; proceeding without graph grounding` + errDetail(res),
        errStreamAttr(res?.stderr));
    }
  };
  const done = mapWithCap(builds, 4, (b) => one(b).catch(() => {})).catch(() => {});
  host._graphBuild = { abort, done };
}

/** Stop a background graph build still running and wait for its process to go (before teardown removes
 *  the checkout it writes into). A no-op when none runs. */
export async function stopGraphBuild(host) {
  const b = host._graphBuild;
  if (!b) return;
  host._graphBuild = null;
  b.abort.abort();
  // Why: Teardown deletes this checkout next: a build that still writes there would make that fail.
  await b.done;
}
