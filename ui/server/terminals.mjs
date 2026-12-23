// ui/server/terminals.mjs — the shells in the page's side pane: who may use one, and their frames on the socket.
import { worcaHome } from '../../src/core/projects.mjs';
import { projectDirForKey } from '../../src/core/run-resume.mjs';
import { actionsSettings } from '../../src/core/settings.mjs';
import { TerminalManager } from '../../src/core/terminal/manager.mjs';
import { terminalPidFile, zshDotDir } from '../../src/core/terminal/paths.mjs';
import { releaseBranchWorktree } from '../../src/core/terminal/worktrees.mjs';
import { createTerminalFanout } from '../../src/core/terminal/fanout.mjs';
import { envOptIn } from '../../src/core/model-env.mjs';
import { scrubGitText } from '../../src/core/git-sync.mjs';
import { sendMapped } from '../routes/http.mjs';

export function createTerminals(ctx) {
// ---------------------------------------------------------------------------
// Terminal (issue #573): worca-owned shells in the right-side pane. Sessions live in a TerminalManager;
// their output rides /ws as term-* frames to the sockets that attached (D1). Gated like Actions:
// local, or a hosted worca that set WORCA_TERMINAL_REMOTE; never a possible agent; and only for
// pages served by this server (D13).
// ---------------------------------------------------------------------------
const terminalPidFileNow = () => terminalPidFile(worcaHome());
const terminals = new TerminalManager({ runLive: (id) => ctx.isLiveRun(id) });
Object.defineProperty(terminals, 'pidFile', { get: terminalPidFileNow, set: () => {} });
Object.defineProperty(terminals, 'zshDir', { get: () => zshDotDir(worcaHome()), set: () => {} });

// D13: the terminal runs commands, so a browser Origin must name this server exactly. Since G10
// isLocalRequest already refuses a page on another localhost port (a dev server, an Action service
// running agent-written code); this stays stricter where the host guard admits an allowlisted public
// Origin behind a Host-rewriting proxy. No Origin = not a browser page (the agent gate applies).
function terminalSameOrigin(req) {
  const origin = req?.headers?.origin;
  if (!origin) return true;
  try { return new URL(origin).host.toLowerCase() === String(req.headers.host || '').toLowerCase(); } catch { return false; }
}
function terminalOriginOk(req, res) {
  if (terminalSameOrigin(req)) return true;
  res.status(403).json({ error: 'The terminal only answers pages served by this Worca.', code: 'TERMINAL_CROSS_ORIGIN' });
  return false;
}
const terminalEnabledHere = (req = null) =>
  !ctx.agentMayBeCaller(req) && (!ctx.REMOTE_MODE || envOptIn('WORCA_TERMINAL_REMOTE'));
/** Same origin and not a possible agent: what even Stop and Close need (they skip only the hosted gate). */
function terminalCallerOk(req, res) {
  if (!terminalOriginOk(req, res)) return false;
  if (!ctx.agentMayBeCaller(req)) return true;
  res.status(403).json({ error: 'The terminal cannot be used from inside the container while agent isolation is on. Open Worca through its published address.', code: 'TERMINAL_AGENT_BLOCKED' });
  return false;
}
function requireTerminal(req, res) {
  if (!terminalCallerOk(req, res)) return false;
  if (terminalEnabledHere(req)) return true;
  res.status(403).json({ error: 'The terminal is turned off on this hosted deployment. An administrator can enable it with WORCA_TERMINAL_REMOTE=1.', code: 'TERMINAL_DISABLED' });
  return false;
}
const TERMINAL_RAW_FIELDS = ['cwd', 'dir', 'path', 'shell', 'env', 'args', 'command', 'cmd'];
function rejectRawTerminalFields(req, res) {
  const bad = TERMINAL_RAW_FIELDS.find((k) => req.body && Object.hasOwn(req.body, k));
  if (!bad) return true;
  res.status(400).json({ error: `A terminal opens in the folder Worca picks; "${bad}" cannot be sent.`, code: 'RAW_FIELD' });
  return false;
}
const TERMINAL_ERROR_STATUS = { TOO_MANY_SESSIONS: 409, NO_FOLDER: 409, WORKTREE_FAILED: 409, BAD_BRANCH: 400, BAD_PROJECT: 400, NO_BRANCH: 404 };
function terminalError(res, e) {
  const status = TERMINAL_ERROR_STATUS[e?.code];
  if (status) return sendMapped(res, e, status, { code: e.code });
  console.error(`[worca-ui] terminal: ${e?.message || e}`);
  return res.status(500).json({ error: scrubGitText(e?.message || '') || 'terminal failed' });
}

/** Archiving or deleting a chat closes its shells: its agent-mode ones (askCommands) and the ones its tabs opened. */
function closeChatTerminals(threadId, reason) {
  return Promise.allSettled([
    ctx.askCommands.closeThread(threadId),
    terminals.closeWhere((s) => s.chatId === threadId, 'system', reason),
  ]);
}

// Frames go out through the fan-out (fanout.mjs): a socket that falls behind skips term-data and gets one
// term-replay once its send buffer drains, so a `yes` in a terminal never grows this server's memory.
function terminalReplayFrame(sessionId) {
  const r = terminals.replay(sessionId);
  return r ? { type: 'term-replay', sessionId, data: r.data, seq: r.seq, segments: r.segments, snapshot: terminals.get(sessionId) } : null;
}
const terminalFanout = createTerminalFanout({ sockets: ctx.sockets, replayFrame: terminalReplayFrame });
terminals.on('data', (f) => terminalFanout.toAttached(f.sessionId, { type: 'term-data', ...f }));
terminals.on('block', (block) => terminalFanout.toAttached(block.sessionId, { type: 'term-block', sessionId: block.sessionId, block }));
terminals.on('status', (snapshot) => {
  terminalFanout.toAllowed({ type: 'term-status', snapshot });
  if (snapshot.status !== 'running' && snapshot.scope === 'branch') {
    // busyDirs as a getter: git work runs async, and a terminal may reopen the folder meanwhile.
    releaseBranchWorktree(snapshot.cwd, { keep: actionsSettings().keep, busyDirs: () => terminals.busyDirs(), projectDirOf: projectDirForKey })
      .catch((e) => console.warn(`[worca-ui] terminal: could not release ${snapshot.cwd}: ${e?.message || e}`));
  }
});

function handleTerminalMessage(ws, msg) {
  if (!ws.terminalAllowed) return;
  const id = typeof msg.sessionId === 'string' ? msg.sessionId : '';
  if (!terminals.get(id)) return;
  if (msg.type === 'term-attach') {
    ws.termAttached.add(id);
    ws.termLagging?.delete(id);                    // a fresh replay supersedes any pending resync
    const frame = terminalReplayFrame(id);
    if (frame) ctx.send(ws, frame);
    return;
  }
  if (msg.type === 'term-detach') { ws.termAttached.delete(id); return; }
  if (!ws.termAttached.has(id)) return;
  if (msg.type === 'term-input' && typeof msg.data === 'string') terminals.write(id, msg.data, ws.terminalActor);
  else if (msg.type === 'term-resize') terminals.resize(id, msg.cols, msg.rows);
}

return {
  terminalPidFileNow, terminals, terminalSameOrigin, terminalEnabledHere, terminalCallerOk, requireTerminal, rejectRawTerminalFields, terminalError,
  closeChatTerminals, handleTerminalMessage,
};
}
