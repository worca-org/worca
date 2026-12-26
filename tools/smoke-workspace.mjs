#!/usr/bin/env node
// Usage: npm run smoke:workspace. Started with plain node it writes its run into your own Worca home.

import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { projectKey } from '../src/core/store.mjs';
import { DIFF_PATCH_FILE } from '../src/core/results.mjs';
// Why: Until this probe has run, the process takes git for missing and every run pauses.
await (await import('../src/core/git-available.mjs')).gitState();

function die(msg) {
  console.error(`smoke:workspace FAILED — ${msg}`);
  process.exitCode = 1;
}

async function freshRepo(label) {
  const dir = await mkdtemp(join(tmpdir(), `worca-cc-smoke-ws-${label}-`));
  const g = (args) => spawnSync('git', args, { cwd: dir });
  g(['init', '-q', '-b', 'main']);
  g(['config', 'user.email', 'smoke@worca-cc']);
  g(['config', 'user.name', 'smoke']);
  await writeFile(join(dir, 'README.md'), `# ${label}\n\nThrowaway smoke member project.\n`);
  g(['add', '-A']);
  g(['commit', '-qm', 'init']);
  return dir;
}

async function main() {
  process.env.WORCA_MOCK = process.env.WORCA_MOCK || '1';
  process.env.WORCA_RUN_ROOT = 'detached';

  const repos = [];
  try {
    const a = await freshRepo('a');
    const b = await freshRepo('b');
    repos.push(a, b);

    const members = [a, b]
      .map((dir) => ({ projectDir: dir, projectKey: projectKey(dir), projectName: dir.split('/').pop() }))
      .sort((x, y) => (x.projectKey < y.projectKey ? -1 : x.projectKey > y.projectKey ? 1 : 0));

    const description = [
      '# Workspace: Smoke Workspace',
      '## Overview',
      'Two throwaway member projects for the offline workspace smoke.',
      '## Projects',
      ...members.map((m) => `- ${m.projectName} (\`${m.projectKey}\`): member project`),
      '## Interconnections',
      `- ${members[0].projectName} -> ${members[1].projectName}: REST API; smoke fixture`,
      '## Change-coordination notes',
      '## Suggested change order',
      `1. ${members[1].projectName}`,
      `2. ${members[0].projectName}`,
      '',
    ].join('\n');
    console.log(`  description: ${description.length} chars (fixed)`);

    const workspace = {
      id: 'wks-smoke-00000000', key: 'wks-smoke-00000000',
      name: 'Smoke Workspace', description,
      projects: members.map((m) => ({ ...m, branch: { source: 'main' } })),
    };
    const orch = createOrchestrator({
      workspace, prompt: 'add a small feature', auto: true, claude: { mock: true }, branch: { source: 'main' },
    });

    let seenNodes = null;
    const origResolve = orch._resolveTopology.bind(orch);
    orch._resolveTopology = async (...a) => {
      const r = await origResolve(...a);
      seenNodes = Object.values(orch.resolved.nodeCtx);
      return r;
    };

    const nodeCwds = [];
    const origExecCtx = orch._execCtx.bind(orch);
    orch._execCtx = (node, nc, args) => {
      const ctx = origExecCtx(node, nc, args);
      nodeCwds.push({ key: nc.key, cwd: ctx.projectDir });
      return ctx;
    };

    let snap = null;
    const origTeardown = orch._teardownRunRoot.bind(orch);
    orch._teardownRunRoot = async () => {
      const runRoot = orch.runRoot;
      snap = {
        runRoot,
        claudeMd: !!runRoot && existsSync(join(runRoot, 'CLAUDE.md')),
        strayAtRoot: !!runRoot && existsSync(join(runRoot, 'src')),
        members: members.map((m) => {
          const repo = join(runRoot || '', 'repos', basename(orch.workDirs.get(m.projectKey) || m.projectKey));
          return {
            key: m.projectKey,
            repo: !!runRoot && existsSync(repo),
            edited: !!runRoot && existsSync(join(repo, 'src', 'feature.mjs')) && existsSync(join(repo, 'test', 'feature.test.mjs')),
          };
        }),
      };
      return origTeardown();
    };

    const res = await orch.run();
    if (res.status !== 'done') return die(`workspace run did not complete: status=${res.status} (${JSON.stringify(res).slice(0, 300)})`);

    const keys = (seenNodes || []).filter((n) => n.kind === 'agent').map((n) => n.key);
    if (!keys.includes('workspaceReviewer')) return die(`review node was not substituted to workspaceReviewer (keys: ${keys.join(',')})`);
    if (keys.includes('reviewer')) return die('single-project reviewer node leaked into a workspace run');

    const runRoot = snap?.runRoot;
    if (!runRoot) return die('teardown never ran, so the run-root layout was never sampled');
    if (!/\/runs\/[^/]+$/.test(runRoot)) return die(`run root is not <worcaHome>/runs/<pipelineId>: ${runRoot}`);
    if (nodeCwds.length < 3) return die(`expected several dispatched nodes, saw ${nodeCwds.length}`);
    for (const n of nodeCwds) {
      if (n.cwd !== runRoot) return die(`node ${n.key} cwd is not the run root: ${n.cwd}`);
    }
    for (const m of members) {
      if (nodeCwds.some((n) => n.cwd === m.projectDir)) return die(`a node ran inside member ${m.projectKey}`);
    }
    for (const m of snap.members) {
      if (!m.repo) return die(`member checkout missing at repos/${m.key}`);
      if (!m.edited) return die(`mock edits did not land in repos/${m.key} (workspaceWriteTargets not honored)`);
    }
    if (snap.strayAtRoot) return die('the mock wrote src/ at the run root instead of the member checkouts');
    if (!snap.claudeMd) return die('generated <runRoot>/CLAUDE.md was absent during the run');
    const patch = await readFile(join(orch.getState().pipelineDir, DIFF_PATCH_FILE), 'utf8').catch(() => '');
    for (const m of members) {
      if (!patch.includes(`# ${m.projectKey}`)) return die(`diff.patch lacks the '# ${m.projectKey}' header`);
    }
    if (!/feature\.mjs/.test(patch)) return die('diff.patch carries no member edits');
    if (existsSync(runRoot)) return die(`run root survived a completed run: ${runRoot}`);
    console.log(`  layout: cwd=run root for ${nodeCwds.length} nodes, edits in ${snap.members.length} repos/<key>, ` +
      'CLAUDE.md generated, per-project patch headers, run root reaped');

    const stAll = orch.getState();
    const stepPills = (stAll.steps || []).flatMap((s) => (Array.isArray(s.skills) ? s.skills : []));
    const subPills = (stAll.subAgents || []).flatMap((s) => (Array.isArray(s.skills) ? s.skills : []));
    if (!stepPills.includes('skill:graphify')) return die(`no main-agent skill pill on any step (got ${JSON.stringify(stepPills)})`);
    if (!stepPills.includes('mcp:playwright:browser_snapshot')) return die(`no three-part MCP pill on a step (got ${JSON.stringify(stepPills)})`);
    if (!subPills.includes('mcp:playwright:browser_navigate') || !subPills.includes('mcp:playwright:browser_click')) {
      return die(`sub-agent per-tool pills missing — one server must yield one pill per tool (got ${JSON.stringify(subPills)})`);
    }
    if (!subPills.includes('skill:brainstorming')) return die(`no sub-agent skill pill (got ${JSON.stringify(subPills)})`);
    const agentIds = new Set((stAll.stepper?.steps || [])
      .filter((cell) => cell && cell.kind === 'agents')
      .flatMap((cell) => (cell.nodes || []).map((n) => n && n.id)));
    if (agentIds.size === 0) return die('the run stepper exposes no agents cells — §7.7 attribution is unverifiable');
    let pillBearing = 0;
    for (const s of stAll.steps || []) {
      if (!Array.isArray(s.skills) || !s.skills.length || s.nodeId == null) continue;
      pillBearing += 1;
      if (!agentIds.has(s.nodeId)) {
        return die(`step '${s.key}' captured pills under nodeId '${s.nodeId}', absent from the stepper 'agents' cells`);
      }
    }
    if (pillBearing < 3) return die(`expected most agents to capture pills, only ${pillBearing} steps did`);
    console.log(`  pills:  ${new Set(stepPills).size} distinct on steps (${pillBearing} pill-bearing), ` +
      `${new Set(subPills).size} on sub-agents, three-part MCP labels present, ` +
      'every pill-bearing nodeId is a stepper agent');

    const state = orch.getState();
    if (state.status !== 'done') return die(`final state not done: ${state.status}`);
    if (state.target !== 'workspace') return die(`state.target should be 'workspace', got ${state.target}`);

    console.log(`  run:  status=${res.status}, review node=workspaceReviewer, loop terminated (cycles capped)`);
    console.log('smoke:workspace OK — the workspace run injected the description, the workspaceReviewer loop terminated.');
  } finally {
    await Promise.all(repos.map((d) => rm(d, { recursive: true, force: true }).catch(() => {})));
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
