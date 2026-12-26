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

export async function buildWorktreeGraph(host) {
  if (host.workMode !== 'git') { host.toolInstruction = ''; return; }
  if (host.claude.mock) return;
  if (host._skipCodeGraph()) { host.toolInstruction = ''; return; }
  if (host.workDir === host.projectDir) {
    host._log('graph', 'debug', 'No worktree (workDir===projectDir); skipping in-worktree graph build.');
    return;
  }
  if (host._execBackend) {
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
  host.toolInstruction = '';
  host._log('graph', 'info', 'Building graphify graph in worktree in the background (AST-only, no LLM); agents started after it finishes get it.');
  host._startGraphBuild([{ key: null, dir: host.workDir }]);
}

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

export function skipCodeGraph(host) {
  if (host.state.stepper?.codeGraph !== false) return false;
  host._log('graph', 'info', 'The workflow does not use a code graph; skipping the graphify build.');
  return true;
}

export async function buildWorktreeGraphAll(host) {
  if (host.claude.mock) return;
  if (host._skipCodeGraph()) { for (const m of host.members) host.toolInstructions.set(m.projectKey, ''); return; }
  const dirs = host.members.map((m) => resolve(m.projectDir));
  const toolsByDir = await detectToolsPerProject(dirs);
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

export async function stopGraphBuild(host) {
  const b = host._graphBuild;
  if (!b) return;
  host._graphBuild = null;
  b.abort.abort();
  // Why: Teardown deletes this checkout next: a build that still writes there would make that fail.
  await b.done;
}
