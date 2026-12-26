import { JobModelRefusal } from '../../../src/core/model-roles.mjs';
import { AGENT_KEY_RE, createAgent, deleteAgent, listAgents, readAgent, updateAgent } from '../../../src/core/agent-store.mjs';
import { MOCK_WRITER_ROLES } from '../../../src/core/claude-runner.mjs';
import { listProjects } from '../../../src/core/projects.mjs';
import { badRequest, sendError, sendMapped } from '../http.mjs';

export function register(app, ctx) {
app.get('/api/agents', async (req, res) => {
  const all = await listAgents();
  const agents = ctx.isTruthy(req.query.all) ? all : all.filter((m) => m.scope !== 'workspace-only');
  res.json({ agents, mockWriterRoles: [...MOCK_WRITER_ROLES] });
});

function sendAgentError(res, err) {
  sendMapped(res, err, ctx.agentErrorStatus(err && err.code), Array.isArray(err?.errors) && err.errors.length ? { errors: err.errors } : {});
}

app.post('/api/agents/generate', async (req, res) => {
  try {
    const body = req.body || {};
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) return badRequest(res, 'name is required');
    const userMarkdown = typeof body.userMarkdown === 'string' && body.userMarkdown.trim() ? body.userMarkdown : '';
    if (!userMarkdown && !(typeof body.purpose === 'string' && body.purpose.trim())) {
      return badRequest(res, 'purpose is required (or paste your own markdown)');
    }
    const allAgents = await listAgents();
    const byKey = Object.fromEntries(allAgents.map((m) => [m.key, m]));
    const pick = (keys) => (Array.isArray(keys) ? keys : []).map((k) => byKey[k]).filter(Boolean);
    const projectKey = typeof body.projectKey === 'string' ? body.projectKey.trim() : '';
    if (projectKey && !(await listProjects()).some((p) => p.key === projectKey)) return badRequest(res, 'unknown projectKey');
    if (await ctx.refuseSignedOutClaude(res)) return;
    const genId = await ctx.startAgentGen({
      name, purpose: String(body.purpose || ''), details: String(body.details || ''),
      expectedBefore: pick(body.expectedBefore), expectedAfter: pick(body.expectedAfter),
      userMarkdown, projectKey,
    });
    res.json({ genId });
  } catch (err) {
    if (err instanceof JobModelRefusal) return res.status(409).json({ code: err.code, error: err.message, role: err.role });
    sendError(res, err);
  }
});

app.post('/api/agents/generate/stop', (req, res) => {
  const genId = req.body && typeof req.body.genId === 'string' ? req.body.genId : '';
  const entry = genId ? ctx.runs.get(genId) : null;
  if (entry && entry.kind === 'agentgen' && entry.orch && typeof entry.orch.stop === 'function') {
    try { entry.orch.stop(); } catch {}
    entry.status = 'stopped';
  }
  res.json({ ok: true });
});

app.get('/api/agents/:key', async (req, res) => {
  const key = req.params.key;
  if (!AGENT_KEY_RE.test(key)) return res.status(404).json({ error: 'agent not found' });
  const data = await readAgent(key);
  if (!data) return res.status(404).json({ error: 'agent not found' });
  res.json(data);
});

app.post('/api/agents', async (req, res) => {
  const body = req.body || {};
  try {
    const created = await createAgent({ meta: body.meta, markdown: body.markdown });
    res.status(201).json(created);
  } catch (err) {
    sendAgentError(res, err);
  }
});

app.put('/api/agents/:key', async (req, res) => {
  const key = req.params.key;
  if (!AGENT_KEY_RE.test(key)) return res.status(404).json({ error: 'agent not found' });
  const body = req.body || {};
  try {
    res.json(await updateAgent(key, { meta: body.meta, markdown: body.markdown }));
  } catch (err) {
    sendAgentError(res, err);
  }
});

app.delete('/api/agents/:key', async (req, res) => {
  const key = req.params.key;
  if (!AGENT_KEY_RE.test(key)) return res.status(404).json({ error: 'agent not found' });
  try {
    res.json(await deleteAgent(key));
  } catch (err) {
    sendAgentError(res, err);
  }
});
}
