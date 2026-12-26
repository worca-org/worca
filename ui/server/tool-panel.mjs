// ui/server/tool-panel.mjs — what a chat's tool panel works on: agent mode, the chat's folder, and the links of the
// runs it follows.
import fs from 'node:fs';
import process from 'node:process';
import { findPipelineRowById } from '../../src/core/runs/run-rows.mjs';
import { appendAuditById } from '../../src/core/runs/run-record.mjs';
import { listProjects, worcaHome } from '../../src/core/projects.mjs';
import { getThread as askGetThread, listRunLinks as askListRunLinks, askOutRoot } from '../../src/core/ask/store.mjs';
import { listAskWorktrees as askListWorktrees } from '../../src/core/ask/worktrees.mjs';
import { agentIdentity } from '../../src/core/agent-user.mjs';
import { terminalTargets } from '../../src/core/terminal/context.mjs';
import { getBlock as getTerminalBlock, listRecentBlocks as listRecentTerminalBlocks } from '../../src/core/terminal/store.mjs';
import { createAskCommands } from '../../src/core/ask/commands.mjs';
import { createChatLinks } from '../../src/core/chat-links.mjs';
import { membersOfRow } from '../../src/core/checkout.mjs';
import { conversationForThread } from '../../src/core/chat/conversations.mjs';
import { chatScopeOf } from '../../src/core/ask/scope.mjs';
import { designToolFolder } from '../../src/core/design/chat-thread.mjs';
import { branchExists } from '../../src/core/git-info.mjs';
import { readWorkspace } from '../../src/core/workspaces.mjs';

export function createToolPanel(ctx) {
// ── Ask agent mode (#574) ─────────────────────────────────────────────────────────────────────────
/** Agent mode exists only where a person's terminal does, and never under agent isolation (Ask then runs as an
 *  agent user, and a server-user shell would undo that). terminalEnabledHere(null) skips its agent-caller part
 *  and keeps only the hosted gate; per-request callers (the status route) add their req checks. */
const askCommandsEnabled = () => !agentIdentity() && ctx.terminalEnabledHere();
function chatAgentModeFor(threadId, bound = !!conversationForThread(threadId)) { return !bound && askCommandsEnabled(); }

const askCommands = createAskCommands({
  terminals: ctx.terminals,
  store: { getBlock: getTerminalBlock, listRecentBlocks: listRecentTerminalBlocks },
  hostPid: process.pid,
  serverPort: () => ctx.server.address()?.port || Number(ctx.PORT) || null,
  // Why: Read at each command: Settings can move this folder, and commands must not reach the new one.
  home: () => worcaHome(),                                   // lazily: tests set WORCA_HOME after importing this module
  threadTitle: (id) => askGetThread(id)?.title || '',
  resolveTarget: (...a) => ctx.askCommandTarget(...a),
  // Why: broadcast sends an ask- frame only to the owner of the chat: a loop over the
  // sockets would show one person's command output to everybody.
  onUpdate: (threadId, command) => ctx.broadcast({ type: 'ask-command', threadId, command }),
  onOpen: (threadId, target) => {
    if (target.runId) appendAuditById(target.runId, `Terminal opened by Chat in ${target.projectName || target.projectKey}.`, { actor: `ask:${threadId}` });
  },
  onFinish: (threadId, block) => { ctx.startTerminalEventTurn(threadId, block).catch((e) => console.warn(`[worca-ui] ask: terminal event for ${threadId}: ${e?.message || e}`)); },
});

/** A chat's tool folder: its newest worktree of its pinned project that still exists, else that project's own folder.
 *  { gone } for a chat that is missing, archived or someone else's; { error, code } for a chat with no single project.
 *  `member` (a workspace chat only; project and No-project chats ignore it): the workspace member project the folder is
 *  for, checked against the workspace here on every request. */
async function chatToolFolder(threadId, req, { trusted = false, member = null } = {}) {
  const t = askGetThread(threadId);
  if (!t || t.archivedAt || (!trusted && !ctx.askThreadVisible(t, req))) return { gone: true };
  const scope = chatScopeOf(t.context);
  const folderOf = async (key) => {
    const p = (await listProjects()).find((x) => x.key === key);
    if (!p) return { error: `No project ${key}.`, code: 'NO_PROJECT' };
    const wt = askListWorktrees(threadId)
      .filter((w) => w.projectKey === p.key && w.path && fs.existsSync(w.path))
      .sort((a, z) => String(z.updatedAt).localeCompare(String(a.updatedAt)))[0] || null;
    return wt ? { dir: wt.path, label: `${p.name} · ${wt.ref}`, projectKey: p.key, worktree: true }
      : { dir: p.path, label: p.name, projectKey: p.key, worktree: false };
  };
  if (scope?.workspaceId && !scope.projectKey && typeof member === 'string' && member) {
    if (!((await readWorkspace(scope.workspaceId))?.projectKeys || []).includes(member)) return { error: `${member} is not a project of this chat's workspace.`, code: 'NOT_MEMBER' };
    const f = await folderOf(member);
    return f.error ? f : { ...f, member };
  }
  if (!scope || !scope.projectKey) return designToolFolder(threadId) || { error: 'This chat has no project. Pick one in the chat to use its tools.', code: 'NO_PROJECT' };
  return folderOf(scope.projectKey);
}

// ── Chat links (issue 1064 §1–§2): the root a chat's file links resolve against ───────────────────────────────────────
const chatLinks = createChatLinks();
const RUN_ROOT_RE = /^run:([0-9a-f]{8})$/;
/** The run a chat follows, as the root spec chatLinkRoots parses (`run:<id>`, never the bare id), or null: its newest
 *  run link with a saved, not deleted run (there is no "follows" field; D1). An archived run still counts: its
 *  branch is read (D2). */
function followedRunOf(threadId) {
  for (const l of askListRunLinks(threadId)) {
    if (typeof l.pipelineId !== 'string' || !/^[0-9a-f]{8}$/.test(l.pipelineId)) continue;
    const row = findPipelineRowById(l.pipelineId);
    if (row && !row.deleted_at) return `run:${l.pipelineId}`;
  }
  return null;
}
/** A run's link roots, one per member: its folder while it has one (worktree, checkout), else its feature branch. */
async function runLinkRoots(pid) {
  const row = findPipelineRowById(pid);
  if (!row || row.deleted_at) return { error: 'This run is gone.', code: 'ROOT_GONE' };
  const root = `run:${pid}`;
  const label = row.title || pid;
  const targets = row.archived_at ? null : terminalTargets(row, { isLive: ctx.isLiveRun });
  const roots = [];
  for (const m of membersOfRow(row)) {
    const member = row.workspace_key ? m.projectKey : null;
    const t = targets?.members.find((x) => x.projectKey === m.projectKey);
    if (t?.cwd && fs.existsSync(t.cwd)) { roots.push({ kind: 'dir', dir: t.cwd, root, member, label }); continue; }
    const feature = m.br?.feature;
    if (feature && m.projectDir && await branchExists(m.projectDir, feature)) {
      roots.push({ kind: 'branch', repoDir: m.projectDir, ref: `refs/heads/${feature}`, root, member, label });
    }
  }
  return roots.length ? { roots, root, label } : { error: "This run's files are gone: it has no folder and no branch.", code: 'ROOT_GONE' };
}
/** A chat's link roots: { roots, root, label } | { gone } | { error, code }. `spec` undefined = the default (the followed
 *  run, else the chat's folder); '' = that folder; 'run:<id>' = a run it links; 'out' = its output folder. `trusted`: the tab bridge. */
async function chatLinkRoots(threadId, req, { spec, trusted = false } = {}) {
  const t = askGetThread(threadId);
  if (!t || t.archivedAt || (!trusted && !ctx.askThreadVisible(t, req))) return { gone: true };
  if (spec === 'out') return askOutRoot(threadId);   // issue 1064 D7: no project needed (the Overview's saved files)
  const want = spec === undefined ? followedRunOf(threadId) : spec;
  if (want) {
    const pid = RUN_ROOT_RE.exec(String(want))?.[1];
    if (!pid || !askListRunLinks(threadId).some((l) => l.pipelineId === pid)) return { error: 'This chat does not follow that run.', code: 'ROOT_REFUSED' };
    const r = await runLinkRoots(pid);
    // A default root that is gone falls back to the chat's folder; an explicit one answers why.
    if (!r.error || spec !== undefined) return r;
  }
  const f = await chatToolFolder(threadId, req, { trusted });
  if (f.gone || f.error) return f;
  return { roots: [{ kind: 'dir', dir: f.dir, root: null, member: null, label: f.label }], root: null, label: f.label };
}

return { askCommandsEnabled, chatAgentModeFor, askCommands, chatToolFolder, chatLinks, followedRunOf, chatLinkRoots };
}
