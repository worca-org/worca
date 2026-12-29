import { isAbsolute } from 'node:path';
import { readScopeHolds, readScopeOver } from './file-read-guard.mjs';

// Why: The user source loads nothing the checkout commits, so the person's own settings may stay.
export const CHECKOUT_FREE_KEEPS_USER = true;

export const loadsUserSettings = (sources) => sources === null || (Array.isArray(sources) && sources.includes('user'));

const settingsLeft = (sources) => (CHECKOUT_FREE_KEEPS_USER && loadsUserSettings(sources) ? { settingSources: ['user'] } : { noSettingSources: true });

export function helperSpawnOpts(host) {
  const mentions = host.guardrails?.confineReads === true ? { mentionsAsText: true } : {};
  if (!host.noCheckoutSettings) return mentions;
  return { ...mentions, ...settingsLeft(host._claudeSettingSources()), strictMcpConfig: true, disableSlashCommands: true };
}

export function classifierIsolation(host) {
  const confined = host.guardrails?.confineReads === true && host.runCwd;
  return { ...helperSpawnOpts(host), ...(confined ? { readDirs: [host.runCwd, ...(host._autoWorkspaceInput().addDirs || [])] } : {}) };
}

export const isolationOf = (host) => ({
  ...(host.guardrails?.confineReads === true ? { confineReads: true } : {}),
  ...(host.noCheckoutSettings ? { noCheckoutSettings: true } : {}),
});

export const heldTools = (claudeOpts, tools) => (claudeOpts?.confineReads === true ? tools.filter(readScopeHolds) : tools);

export function confinedReadGuard(ctx, folders) {
  if (ctx.claudeOpts?.confineReads !== true) return {};
  const attached = (Array.isArray(ctx.extras) ? ctx.extras : []).map((e) => e?.path).filter((p) => typeof p === 'string' && isAbsolute(p));
  return { readGuard: readScopeOver([ctx.projectDir, ...folders, ...attached]) };
}

export function withoutCheckoutSettings(opts, ctx) {
  if (ctx.noCheckoutSettings !== true) return opts;
  const engine = ctx.node?.engine || 'claude';
  if (engine !== 'claude') {
    throw new Error(`This run keeps the checkout's settings out of its agents, which only works on Claude. Node "${ctx.node?.key}" runs on ${engine}: pick Claude for it.`);
  }
  const { settingSources, ...rest } = opts;
  const noSkill = (tools) => tools.filter((t) => t !== 'Skill');
  return {
    ...rest, ...settingsLeft(ctx.claudeSettingSources), strictMcpConfig: true, disableSlashCommands: true, pluginDirs: undefined,
    allowedTools: noSkill(opts.allowedTools), tools: noSkill(opts.tools), noCheckoutSettings: true,
  };
}
