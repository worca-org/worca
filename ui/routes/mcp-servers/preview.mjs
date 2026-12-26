import { skipMessage, skipReasonText } from '../../../src/core/mcp/registry.mjs';
import { homeConfigsAllowed } from '../../../src/core/mcp/discover.mjs';
import { agyUserMcpStatus } from '../../../src/core/mcpjson-approval.mjs';
import { mcpDeviations, skillDeviations } from '../../../src/core/policy/effective.mjs';
import { skillLayerText, skillSkipMessage, skillSkipReasonText } from '../../../src/core/skills-registry/texts.mjs';
import { ENGINE_NAMES } from '../../../src/shared/engine-switch.mjs';
import { badRequest } from '../http.mjs';

export function register(app, ctx) {

app.post('/api/mcp/preview', async (req, res) => {
  const b = req.body || {};
  const opt = ctx.parseMcpOptOut(b.mcpOptOut);
  if (opt.error) return badRequest(res, opt.error);
  if (b.models != null && (!Array.isArray(b.models) || b.models.length > 100 || !b.models.every((m) => typeof m === 'string'))) {
    return badRequest(res, 'models must be an array of model ids');
  }
  if (b.engine != null && !ENGINE_NAMES.includes(b.engine)) return badRequest(res, `engine must be one of ${ENGINE_NAMES.join(', ')}`);
  const target = await ctx.mcpTargetOf(b.target);
  if (target === undefined) return badRequest(res, 'target must be { projectKey } or { workspaceId }');
  if (!target) return res.status(404).json({ error: 'target not found' });
  const { result, catalog, team } = await ctx.mcpRunPreview(target, { optOut: opt.list, models: b.models || [] });
  const why = (sk) => skipReasonText(sk, catalog);
  const sr = await ctx.skillRunPreview(target, { optOut: opt.list, engine: b.engine || 'claude' }).catch(() => null);
  const count = (v) => (Array.isArray(v) ? v.length : Number(v) || 0);
  const skillSets = new Map((sr?.result.sets || []).map((s) => [s.id, s]));
  const sets = result.sets.map((s) => ({ ...s, skills: count(skillSets.get(s.id)?.skills), startedSkills: sr?.blocked ? 0 : count(skillSets.get(s.id)?.started) }));
  const skillWhy = (s) => skillSkipReasonText(s);
  const agyUserMcp = b.engine === 'gemini' && homeConfigsAllowed() ? agyUserMcpStatus() : null;
  const engineUserMcp = agyUserMcp && (agyUserMcp.servers.length || agyUserMcp.error)
    ? { engine: 'gemini', source: '~/.gemini/config/mcp_config.json', servers: agyUserMcp.servers, ...(agyUserMcp.error ? { error: agyUserMcp.error } : {}) }
    : null;
  res.json({
    sets,
    copies: result.copies,
    skipped: result.skipped.map((sk) => ({ ...sk, message: skipMessage(sk, catalog), why: why(sk) })),
    skippedTools: result.skippedTools,
    started: result.copies.length,
    newer: !!result.newer,
    deviations: [
      ...mcpDeviations(team ? { 'mcp.required': { value: team.required } } : {}, result, why),
      ...(sr ? skillDeviations(sr.team ? { 'skills.required': { value: sr.team.required } } : {}, sr.result, skillWhy) : []),
    ],
    skills: sr && {
      mounted: sr.result.mounted.map(({ dir, ...m }) => (sr.agentNames ? { ...m, agentName: sr.agentNames[m.qualifiedName] } : m)),
      plugins: sr.result.plugins,
      skipped: sr.result.skipped.map((s) => ({ ...s, message: skillSkipMessage(s), why: skillWhy(s) })),
      started: sr.blocked ? 0 : sr.result.mounted.length,
      layer: { blocked: sr.blocked, text: sr.blocked ? skillLayerText(sr.blocked) : null },
      newer: !!sr.result.newer,
    },
    ...(engineUserMcp ? { engineUserMcp } : {}),
  });
});
}
