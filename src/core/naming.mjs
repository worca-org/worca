import { flagEnabled } from './flags.mjs';
import { smartNaming } from './settings.mjs';
import { auxTextCall, sanitizeTitle, isRefusalTitle, capTitleWords } from './title.mjs';
import { sanitizeBranchName, suggestBranchName, deriveBranchSlug, listLocalBranches, branchWithSuffix } from './worktree.mjs';
import { renderBranch, normalizeType } from '../shared/naming/pattern.mjs';
import { modelFacts } from './model-tiers.mjs';
import { modelForJob } from './model-roles.mjs';
import { outerBraces } from './protocol.mjs';
import { redactHead } from './ask/redact.mjs';
import { listModels } from './config.mjs';

const shortOf = (id) => String(id || '').slice(0, 8) || 'run';

export function deriveBranchName({ prompt, title, pipelineId, ticket = '', projectDir } = {}, deps = {}) {
  if (!(deps.flagEnabled || flagEnabled)('smartRunNaming')) return suggestBranchName({ prompt, title, pipelineId });
  const cfg = (deps.settings || smartNaming)(projectDir ? { projectDir } : undefined);
  const slug = deriveBranchSlug({ prompt, title }) || 'feature';
  return sanitizeBranchName(renderBranch(cfg, { type: cfg.types[0], slug, ticket, id: shortOf(pipelineId) }));
}

export async function uniqueBranch(projectDir, name, pipelineId, list = listLocalBranches) {
  const have = new Set(await list(projectDir));
  return have.has(name) ? branchWithSuffix(name, shortOf(pipelineId)) : name;
}

async function defaultNamingPick() {
  try { return resolveNamingModel(await modelForJob('naming', { engine: 'claude' }), await listModels('')); } catch { return null; }
}

export function resolveNamingModel(pick, rows, _costOf) {
  if (pick?.source === 'cli-decides') return { model: null, effort: pick.effort || null, source: 'cli-decides', stale: pick.stale ?? null, refusal: null };
  const list = Array.isArray(rows) ? rows : [];
  const want = pick && typeof pick.model === 'string' ? pick.model.trim() : '';
  const fromSlot = pick?.source === 'slot' || pick?.source === 'explicit';
  const hit = want ? list.find((m) => m && typeof m.id === 'string' && m.id.toLowerCase() === want.toLowerCase()) : null;
  if (hit) {
    const effort = pick.effort && Array.isArray(hit.efforts) && hit.efforts.includes(pick.effort) ? pick.effort : null;
    return { model: hit.id, effort, source: fromSlot ? 'settings' : pick.source === 'worca-default' ? 'default' : 'role', stale: pick.stale ?? null, refusal: null };
  }
  return { model: null, effort: null, source: 'default', stale: (fromSlot && want) || pick?.stale || null, refusal: pick?.refusal ?? null };
}

export const namingRuns = (chosen) => !!chosen && (!!chosen.model || chosen.source === 'cli-decides');

const SYSTEM = (types) => [
  'You name a software task. Reply with ONE JSON object and nothing else:',
  '{"title": 2-5 words, no trailing period, "type": exactly one of ' + JSON.stringify(types) + ',',
  '"slug": 2-5 lowercase words joined by hyphens, "reason": under 15 words saying why that type}.',
  'If you are unsure of the type use ' + JSON.stringify(types[0]) + '. Never ask questions or add commentary.',
].join(' ');

export function parseSuggestion(raw, types) {
  const json = outerBraces(String(raw || ''));
  if (!json) return null;
  let o; try { o = JSON.parse(json); } catch { return null; }
  if (!o || typeof o !== 'object') return null;
  const whole = sanitizeTitle(String(o.title || ''));
  if (whole && isRefusalTitle(whole)) return null;
  const title = capTitleWords(whole);
  const slug = sanitizeBranchName(String(o.slug || '')).replace(/\//g, '-');
  if (!title && !slug) return null;
  return {
    title,
    type: normalizeType(o.type, types),
    slug,
    reason: String(o.reason || '').replace(/\s+/g, ' ').trim().slice(0, 140),
  };
}

export async function suggestNames({ prompt, title = '', projectDir, signal, mock = false }, deps = {}) {
  const cfg = (deps.settings || smartNaming)(projectDir ? { projectDir } : undefined);
  const text = String(prompt || '').trim();
  if (!text) return { source: 'fallback', error: 'empty task' };
  const chosen = (await deps.pickModel?.()) ?? (await defaultNamingPick());
  if (!namingRuns(chosen)) return { source: 'fallback', error: chosen?.refusal?.message || 'no model for run naming' };
  const model = chosen.model || undefined;
  try {
    const out = await auxTextCall({
      systemPrompt: SYSTEM(cfg.types),
      prompt: `Task:\n${text.slice(0, 2000)}${title ? `\n\nTitle the person wrote: ${title}` : ''}`,
      model,
    }, { cwd: projectDir, signal, mock, run: deps.run, onCost: deps.onCost, effortOverride: chosen?.effort || undefined });
    const s = parseSuggestion(out, cfg.types);
    if (!s) return { source: 'fallback', error: 'the model did not return a usable name' };
    const slug = s.slug || deriveBranchSlug({ prompt: text, title: s.title }) || 'feature';
    return {
      source: 'model', ...s, slug, model: model || null, types: cfg.types, pattern: cfg.pattern, addRunId: cfg.addRunId,
      branch: sanitizeBranchName(renderBranch({ ...cfg, addRunId: false }, { type: s.type, slug, id: '' })),
    };
  } catch (err) {
    return { source: 'fallback', error: err?.name === 'AbortError' ? 'cancelled' : redactHead(err?.message || err, 200) };
  }
}

export const GROUP_NAME_CHATS = 20;
export const GROUP_NAME_CHARS = 300;
const groupSystem = (of = 'chats') => [
  `You name a group of ${of === 'runs' ? 'runs' : 'chats'} by the topic they share. Reply with ONE JSON object and nothing else:`,
  '{"name": 2-5 words, no trailing period}. Never ask questions or add commentary.',
].join(' ');

export function groupNamePrompt(chats, { of = 'chats' } = {}) {
  const runs = of === 'runs';
  const one = (c, i) => {
    const title = String(c.title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const first = String(c.firstMessage || '').replace(/\s+/g, ' ').trim().slice(0, GROUP_NAME_CHARS);
    return `${i + 1}. Title: ${title || '(none)'}${first ? `\n   ${runs ? 'Prompt' : 'First message'}: ${first}` : ''}`;
  };
  return [runs ? 'Runs:' : 'Chats:', ...(chats || []).slice(0, GROUP_NAME_CHATS).map(one)].join('\n');
}

export function parseGroupName(raw) {
  const json = outerBraces(String(raw || ''));
  if (!json) return '';
  let o; try { o = JSON.parse(json); } catch { return ''; }
  const name = sanitizeTitle(String((o && o.name) || '')).slice(0, 60).trim();
  return name && !isRefusalTitle(name) ? capTitleWords(name) : '';
}

export async function suggestGroupName({ chats, of = 'chats', signal }, deps = {}) {
  if (!Array.isArray(chats) || !chats.length) return { source: 'fallback', error: 'no chats' };
  const chosen = (await deps.pickModel?.()) ?? (await defaultNamingPick());
  if (!namingRuns(chosen)) return { source: 'fallback', error: chosen?.refusal?.message || 'no model for naming' };
  const model = chosen.model || undefined;
  try {
    const out = await auxTextCall({ systemPrompt: groupSystem(of), prompt: groupNamePrompt(chats, { of }), model },
      { signal, run: deps.run, onCost: deps.onCost, effortOverride: chosen?.effort || undefined });
    const name = parseGroupName(out);
    return name ? { source: 'model', name, model: model || null } : { source: 'fallback', error: 'the model did not return a usable name' };
  } catch (err) {
    return { source: 'fallback', error: err?.name === 'AbortError' ? 'cancelled' : redactHead(err?.message || err, 200) };
  }
}

export function legacyBranchHint(prompt, title) {
  return suggestBranchName({ prompt, title }).replace(/-run$/, '');
}

export function mockSuggestion(prompt, cfg) {
  const slug = deriveBranchSlug({ prompt }) || 'feature';
  const type = cfg.types[0];
  return {
    source: 'model', title: 'Mock title', type, slug, reason: 'mock', model: null, types: cfg.types, pattern: cfg.pattern, addRunId: cfg.addRunId,
    branch: sanitizeBranchName(renderBranch({ ...cfg, addRunId: false }, { type, slug, id: '' })),
  };
}

const EST_IN = 300;
const EST_OUT = 30;
export function estimateNamingUsd(picked, rows = [], costOf = () => null) {
  if (!picked?.model) return null;
  const f = modelFacts(rows, { costOf }).find((x) => x.id === picked.model);
  if (!f?.price) return null;
  return (EST_IN * f.price.input + EST_OUT * f.price.output) / 1e6;
}
