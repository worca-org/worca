import { mockEnabled } from '../../../src/core/claude-runner.mjs';
import { modelCostConfig } from '../../../src/core/config.mjs';
import { budgetStatus, recordUtilityCost } from '../../../src/core/cost-budget.mjs';
import { estimateNamingUsd, legacyBranchHint, mockSuggestion, suggestGroupName, suggestNames } from '../../../src/core/naming.mjs';
import { runNameInputs } from '../../../src/core/run-groups.mjs';
import { smartNaming } from '../../../src/core/settings.mjs';
import { badRequest } from '../http.mjs';

export function register(app, ctx) {

app.get('/api/naming/config', ctx.namingOn, async (req, res) => {
  try {
    const cfg = smartNaming(req.query.projectDir ? { projectDir: String(req.query.projectDir) } : undefined);
    const { rows, picked } = await ctx.namingCatalog();
    res.json({ ...cfg, picked, estimatedUsd: estimateNamingUsd(picked, rows, modelCostConfig) });
  } catch (err) { if (!res.headersSent) res.status(500).json({ error: 'naming config failed' }); }
});

app.post('/api/naming/suggest', ctx.namingOn, async (req, res) => {
  try {
    const b = req.body || {};
    const prompt = typeof b.prompt === 'string' ? b.prompt : '';
    if (!prompt.trim()) return badRequest(res, 'prompt is required');
    if (!ctx.namingBucket.tryConsume()) return res.status(429).json({ error: 'too many suggestions, try again in a moment' });
    const projectDir = typeof b.projectDir === 'string' && b.projectDir ? b.projectDir : undefined;
    const title = typeof b.title === 'string' ? b.title : '';
    const cfg = smartNaming(projectDir ? { projectDir } : undefined);
    if (!cfg.suggestTitle && !cfg.suggestBranch) return res.json({ source: 'off' });
    const fallback = (error) => res.json({ source: 'fallback', error, branchHint: legacyBranchHint(prompt, title) });
    if (budgetStatus().blocked) return fallback('total cost limit reached');
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    const pick = mockEnabled({}) ? null : await ctx.namingPick(projectDir ? { projectDir } : null);
    const r = mockEnabled({})
      ? mockSuggestion(prompt, cfg)
      : await suggestNames({ prompt, title, projectDir, signal: ac.signal },
        { pickModel: () => pick, onCost: (c) => { try { recordUtilityCost('naming', c); } catch {} } });
    if (r.source !== 'model') return fallback(r.error);
    res.json({ ...r, title: cfg.suggestTitle ? r.title : undefined, branch: cfg.suggestBranch ? r.branch : undefined });
  } catch (err) { if (!res.headersSent) res.status(500).json({ error: 'suggestion failed' }); }
});

app.post('/api/run-groups/suggest-name', ctx.namingOn, async (req, res) => {
  try {
    const ids = ctx.runGroupIds(res, req.body);
    if (!ids) return;
    const runs = runNameInputs(ids);
    if (!runs) return res.status(404).json({ error: 'run not found' });
    if (!ctx.namingBucket.tryConsume()) return res.status(429).json({ error: 'too many suggestions, try again in a moment' });
    if (budgetStatus().blocked) return res.json({ source: 'fallback', error: 'total cost limit reached' });
    if (mockEnabled({})) return res.json({ source: 'model', name: 'Mock group' });
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    const pick = await ctx.namingPick();
    const r = await suggestGroupName({ chats: runs, of: 'runs', signal: ac.signal },
      { pickModel: () => pick, onCost: (c) => { try { recordUtilityCost('naming', c); } catch {} } });
    res.json(r.source === 'model' ? { source: 'model', name: r.name } : { source: 'fallback', error: r.error });
  } catch (err) { if (!res.headersSent) res.status(500).json({ error: 'suggestion failed' }); }
});
}
