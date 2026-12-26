#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { createAskTools } from './tools.mjs';
import { allToolFamilies } from './tool-families.mjs';
import { createRpcServer } from './rpc-server.mjs';
import { defaultToolDeps } from './tool-deps.mjs';
import { defaultRunInspectDeps } from './run-inspect-deps.mjs';
import { defaultWorktreeDeps } from './worktree-deps.mjs';
import { defaultShowFilesDeps } from './show-files-deps.mjs';
import { defaultMemoryDeps } from './memory-deps.mjs';
import { defaultScriptDeps } from './script-deps.mjs';
import { defaultCommentDeps } from './comment-deps.mjs';
import { defaultWorkflowDeps } from './workflow-deps.mjs';
import { defaultMetricsDeps } from './metrics-deps.mjs';
import { defaultPolicyDeps } from './policy-deps.mjs';
import { defaultAwayDeps } from './away-deps.mjs';
import { defaultScheduleDeps } from './schedule-deps.mjs';
import { defaultSourceDeps } from './source-deps.mjs';
import { defaultModelDeps } from './model-deps.mjs';
import { defaultCloneDeps } from './clone-deps.mjs';
import { defaultProjectDeps } from './project-deps.mjs';
import { defaultWorkspaceDeps } from './workspace-deps.mjs';
import { defaultActionsDeps } from './actions-deps.mjs';
import { defaultMcpServerDeps } from './mcp-deps.mjs';
import { defaultProxyDeps } from './proxy-deps.mjs';
import { defaultSecurityDeps } from './security-deps.mjs';
import { defaultSequenceDeps } from './sequence-deps.mjs';
import { defaultTabDeps } from './tab-deps.mjs';
import { defaultWebDeps } from './web-deps.mjs';
import { defaultFileDeps } from './file-deps.mjs';
import { defaultCommandDeps } from './command-deps.mjs';
import { defaultBranchDeps } from './branch-deps.mjs';
import { SURFACES } from './surfaces.mjs';
import { defaultChatActionDeps } from './chat-action-deps.mjs';
import { gitAvailable, gitState } from '../git-available.mjs';
import { defaultRunChangesDeps } from './run-changes-deps.mjs';
import { defaultWidgetDeps } from './widget-deps.mjs';
import { runEventToolDeps } from './run-events.mjs';

export { createRpcServer } from './rpc-server.mjs';

export function parseArgv(argv) {
  const out = { home: null, thread: null, relay: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--home' && argv[i + 1] !== undefined) out.home = argv[++i];
    else if (argv[i] === '--thread' && argv[i + 1] !== undefined) out.thread = argv[++i];
    else if (argv[i] === '--relay' && argv[i + 1] !== undefined) out.relay = argv[++i];
  }
  return out;
}

export function turnOriginOf(v) {
  return v === 'person' || v === 'event' || v === 'run-event' ? v : 'event';
}

export function createAskToolServer({ threadId, reader = null, signal, write, log, env = process.env, extraDeps = {}, turnOrigin = null }) {
  const bundles = [
    {
      gitAvailable,
    },
    defaultToolDeps({ threadId, viewer: reader }),
    defaultRunInspectDeps(),
    defaultWorktreeDeps({ threadId }),
    defaultShowFilesDeps({ threadId }),
    defaultMemoryDeps({ threadId }),
    // Why: Without the signal a script test goes on running after the turn has ended or was stopped.
    defaultScriptDeps({ threadId, signal }),
    defaultCommentDeps(),
    defaultWorkflowDeps({ threadId, signal, env }),
    defaultMetricsDeps({ threadId }),
    defaultPolicyDeps({ threadId }),
    defaultAwayDeps(),
    defaultScheduleDeps({ threadId, reader }),
    defaultSourceDeps(),
    defaultModelDeps({ threadId }),
    defaultCloneDeps(),
    defaultProjectDeps(),
    defaultWorkspaceDeps(),
    defaultActionsDeps(),
    defaultMcpServerDeps(),
    defaultProxyDeps({ env }),
    defaultSecurityDeps({ env }),
    defaultSequenceDeps(),
    defaultWidgetDeps({ threadId, env, viewer: reader }),
    defaultBranchDeps(),
    defaultWebDeps({ threadId, signal, env }),
    defaultFileDeps({ threadId, env, signal }),
    defaultCommandDeps({ env }),
    defaultTabDeps({ env }),
    ...SURFACES.map((surface) => surface.tools({ threadId })),
    defaultChatActionDeps(),
    defaultRunChangesDeps({ threadId }),
    extraDeps,
  ];
  const deps = Object.assign({}, ...bundles);
  deps.toolFamilies = allToolFamilies(bundles.flatMap((b) => (b && Array.isArray(b.toolFamilies) ? b.toolFamilies : [])));
  deps.turnOrigin = turnOriginOf(turnOrigin ?? env.WORCA_ASK_TURN);
  Object.assign(deps, runEventToolDeps());
  return createRpcServer({
    tools: createAskTools(deps),
    write,
    ...(log ? { log } : {}),
  });
}

// Why: Sent together, the calls of one turn reach the server in any order: a write can overtake the one before it.
async function relayMain({ url, token, stdin, stdout, fetchImpl = globalThis.fetch }) {
  const rl = createInterface({ input: stdin });
  let chain = Promise.resolve();
  rl.on('line', (line) => {
    if (!String(line).trim()) return;
    chain = chain.then(async () => {
      try {
        const res = await fetchImpl(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-worca-relay': token },
          body: JSON.stringify({ line }),
        });
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
        for (const out of j.out || []) stdout.write(out.endsWith('\n') ? out : `${out}\n`);
      } catch (err) {
        let id = null;
        try { id = JSON.parse(line).id ?? null; } catch {}
        if (id !== null) stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32603, message: `worca is not reachable: ${err.message}` } })}\n`);
      }
    });
  });
  await new Promise((resolve) => rl.on('close', resolve));
  await chain;
  await new Promise((resolve) => stdout.write('', resolve));
}

export async function resolveChildGit(env = process.env) { if (env.WORCA_GIT === undefined) await gitState(); }

export async function main({ argv = process.argv.slice(2), env = process.env, stdin = process.stdin, stdout = process.stdout } = {}) {
  for (const e of new Set([process.env, env])) for (const k of Object.keys(e)) if (/^MCPSECRET_/i.test(k)) delete e[k];
  const { home, thread, relay } = parseArgv(argv);
  if (relay) {
    return relayMain({ url: relay, token: String(env.WORCA_ASK_RELAY_TOKEN || ''), stdin, stdout });
  }
  if (home) env.WORCA_HOME = home;
  const threadId = thread || env.WORCA_ASK_THREAD_ID || null;
  // Why: Clients ask for the tool list once: before this check ends it would lack the git tools.
  await resolveChildGit(env);
  const life = new AbortController();
  const server = createAskToolServer({
    threadId, reader: process.env.WORCA_ASK_READER || null, signal: life.signal, env,
    write: (s) => stdout.write(s),
  });
  const rl = createInterface({ input: stdin });
  rl.on('line', (line) => { server.feed(line); });
  await new Promise((resolve) => rl.on('close', resolve));
  // Why: Without this the child lives on after the chat until its classifier or script run ends.
  life.abort();
  await server.idle();
  // Why: process.exit drops what a macOS pipe has not taken yet, so the last answer would be cut short.
  await new Promise((resolve) => stdout.write('', resolve));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    () => process.exit(0),
    (err) => { process.stderr.write(`[ask-mcp] fatal: ${err && err.stack ? err.stack : err}\n`); process.exit(1); },
  );
}
