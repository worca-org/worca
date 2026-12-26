import { actorOf } from '../../../src/core/identity.mjs';
import { MAX_SESSIONS as TERMINAL_MAX_SESSIONS } from '../../../src/core/terminal/manager.mjs';
import { countBlocks as countTerminalBlocks, getBlock as getTerminalBlock, getSession as getTerminalSession, listAudit as listTerminalAudit, listBlocks as listTerminalBlocks } from '../../../src/core/terminal/store.mjs';

export function register(app, ctx) {

app.get('/api/terminal', (req, res) => {
  const enabled = ctx.terminalSameOrigin(req) && ctx.terminalEnabledHere(req);
  res.json({ enabled, pty: ctx.terminals.ptyStatus(), maxSessions: TERMINAL_MAX_SESSIONS, sessions: enabled ? ctx.terminals.list() : [] });
});

const terminalSessionOf = (id) => ctx.terminals.get(id) || getTerminalSession(id);

app.get('/api/terminal/sessions/:id', (req, res) => {
  if (!ctx.requireTerminal(req, res)) return;
  const session = terminalSessionOf(req.params.id);
  if (!session) return res.status(404).json({ error: 'terminal not found' });
  const afterSeq = Number(req.query.after) || 0;
  res.json({ session, blocks: listTerminalBlocks({ sessionId: session.id, afterSeq, newest: true }),
    totalBlocks: countTerminalBlocks(session.id, afterSeq) });
});

app.get('/api/terminal/sessions/:id/blocks/:seq', (req, res) => {
  if (!ctx.requireTerminal(req, res)) return;
  const block = getTerminalBlock(req.params.id, Number(req.params.seq));
  if (!block) return res.status(404).json({ error: 'block not found' });
  res.json(block);
});

app.get('/api/terminal/audit', (req, res) => {
  if (!ctx.requireTerminal(req, res)) return;
  const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId : null;
  const runId = typeof req.query.runId === 'string' ? req.query.runId : null;
  res.json({ audit: listTerminalAudit({ sessionId, runId, limit: Number(req.query.limit) || 200 }) });
});

app.post('/api/terminal/sessions/:id/stop', (req, res) => {
  if (!ctx.terminalCallerOk(req, res)) return;
  const r = ctx.terminals.interrupt(req.params.id, actorOf(req));
  if (!r) return res.status(404).json({ error: 'No running terminal with that id.' });
  res.json({ ok: true, blockSeq: r.blockSeq });
});

app.delete('/api/terminal/sessions/:id', async (req, res) => {
  if (!ctx.terminalCallerOk(req, res)) return;
  const ok = await ctx.terminals.close(req.params.id, actorOf(req), 'closed in the pane');
  if (!ok) return res.status(404).json({ error: 'No running terminal with that id.' });
  res.json({ ok: true });
});
}
