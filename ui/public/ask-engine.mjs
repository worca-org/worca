import { isBetaEngine, engineLabel, CHAT_ENGINE_NAMES, SIGN_IN_ENGINE_NAMES, chatAttachRefusal } from '../../src/shared/engine-switch.mjs';
export const ASK_CHAT_ENGINES = CHAT_ENGINE_NAMES;
import { runsOn } from '../../src/shared/connections.mjs';
export const engineOfEntry = (m) => (m && m.engine) || 'claude';
export const chatSpawnsAgents = (mode, engine) => !mode && engine === 'claude';
export function chatEngineOf(rows, model, catalog, serverEngine = null) {
  if (!Array.isArray(rows) || !rows.some((r) => r && r.role === 'assistant')) return null;
  if (ASK_CHAT_ENGINES.includes(serverEngine)) return serverEngine;
  const hit = catalog && Array.isArray(catalog.models) ? catalog.models.find((m) => m && m.id === model) : null;
  return engineOfEntry(hit);
}
export function pickerEngineLabel(engine, { beta = false } = {}) {
  const name = engine === 'copilot' ? 'GitHub Copilot CLI' : engineLabel(engine);
  return beta && isBetaEngine(engine) ? `${name} (beta)` : name;
}
export function engineNotReady(catalog, engine) {
  const why = catalog && catalog.notReady && typeof catalog.notReady === 'object' ? catalog.notReady[engine] : null;
  return typeof why === 'string' && why ? why : null;
}
export function engineRefusalText(catalog, engine) {
  const r = catalog && catalog.refusals && typeof catalog.refusals === 'object' ? catalog.refusals[engine] : null;
  return r && typeof r.message === 'string' && r.message ? r.message : null;
}
export function unavailableModels(catalog, engine) {
  const list = catalog && Array.isArray(catalog.unavailable) ? catalog.unavailable : [];
  return list.filter((m) => m && typeof m.id === 'string' && m.engine === engine);
}
export const SET_UP_HARNESS = 'Set up a harness';
export function needsHarness(catalog, models, opts = {}) {
  return !!(catalog && catalog.notReady) && !pickerGroups(models, { ...opts, notReady: catalog.notReady }).length;
}
export function pickerGroups(models, { lock = null, active = null, notReady = null, current = null } = {}) {
  const out = [];
  for (const engine of ASK_CHAT_ENGINES) {
    if (lock && lock !== engine) continue;
    const why = engineNotReady({ notReady }, engine);
    if (why && engine !== active && engine !== lock) continue;
    let own = (Array.isArray(models) ? models : []).filter((m) => m && runsOn(m, engine));
    if (why) own = own.filter((m) => m.id === current);
    const name = pickerEngineLabel(engine, { beta: true });
    const label = engine === active ? `${name} · this chat` : name;
    if (own.length) out.push({ engine, label, models: own, ...(why ? { notReady: why } : {}) });
  }
  return out;
}
export function moreHarnesses(models, notReady = null) {
  const list = Array.isArray(models) ? models : [];
  return ASK_CHAT_ENGINES.filter((engine) => SIGN_IN_ENGINE_NAMES.includes(engine) && !list.some((m) => m && runsOn(m, engine))
    && !engineNotReady({ notReady }, engine))
    .map((engine) => ({ engine, label: pickerEngineLabel(engine, { beta: true }) }));
}
export function notInstalledHarnesses(catalog, shown = []) {
  const docs = catalog && catalog.setupDocs && typeof catalog.setupDocs === 'object' ? catalog.setupDocs : {};
  return ASK_CHAT_ENGINES.filter((engine) => !shown.includes(engine) && engineNotReady(catalog, engine))
    .map((engine) => ({
      engine, label: pickerEngineLabel(engine, { beta: true }), reason: engineNotReady(catalog, engine),
      docsUrl: typeof docs[engine] === 'string' && docs[engine] ? docs[engine] : null,
    }));
}
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
export function attachRefusal({ ext, engine }) {
  const pdf = ext === '.pdf';
  if (!pdf && !IMAGE_EXT.has(ext)) return null;
  return chatAttachRefusal({ engine, kind: pdf ? 'binary' : 'image', pdf });
}
export function isEngineSetupNotice(b) {
  return !!b && ASK_CHAT_ENGINES.some((e) => e !== 'claude' && b[`${e}Setup`] === true);
}

export const ENGINE_PICKS_KEY = 'worca-cc.ask.enginePicks';
export function readEnginePicks(storage) {
  try {
    const v = JSON.parse(storage.getItem(ENGINE_PICKS_KEY) || 'null');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}
export function rememberEnginePick(storage, engine, pick) {
  if (!ASK_CHAT_ENGINES.includes(engine) || !pick || typeof pick.model !== 'string' || !pick.model || typeof pick.effort !== 'string') return;
  const all = readEnginePicks(storage);
  all[engine] = { model: pick.model, effort: pick.effort };
  // Why: setItem throws when browser storage is full or blocked, and then a model pick stops halfway.
  try { storage.setItem(ENGINE_PICKS_KEY, JSON.stringify(all)); } catch {}
}
export function engineLead(models, last, def) {
  const list = Array.isArray(models) ? models : [];
  const find = (id) => (typeof id === 'string' && id ? list.find((m) => m && m.id === id && !m.hidden && !m.needsSignIn) || null : null);
  return find(last && last.model) || find(def && def.model);
}
export function switchEffort(m, engine, picks, defaults) {
  const efforts = m && Array.isArray(m.efforts) ? m.efforts : [];
  const last = picks && picks[engine];
  if (last && efforts.includes(last.effort)) return last.effort;
  const d = defaults && defaults[engine];
  if (d && efforts.includes(d.effort)) return d.effort;
  return efforts.includes('medium') ? 'medium' : (efforts[0] || 'medium');
}
export function engineSwitchConfirm(plan, modelLabel, { noEffort = false } = {}) {
  const to = engineLabel(plan.to);
  const lead = `Your next message runs on ${to} with ${modelLabel}${noEffort ? '' : ` (${plan.effort})`}. This chat keeps its messages, attachments, cards and runs. ${to} starts a fresh session with the transcript as its context, and nothing from earlier turns runs again. Its tools, skills, security limits, context window and pricing can differ from ${engineLabel(plan.from)}'s.`;
  const bullets = (Array.isArray(plan.changes) ? plan.changes : []).map((c) => c.text);
  const cx = plan.context || {};
  if (Number.isFinite(cx.from) && Number.isFinite(cx.to) && cx.from !== cx.to) bullets.push(`Context window: ${tokensLabel(cx.from)} → ${tokensLabel(cx.to)} tokens.`);
  const lost = Array.isArray(plan.mcpLost) ? plan.mcpLost : [];
  if (lost.length) bullets.push(`These MCP servers will not start on ${to}: ${lost.join(', ')}.`);
  const atts = Array.isArray(plan.attachments) ? plan.attachments : [];
  if (atts.length) bullets.push(`${to} cannot view ${atts.map((a) => a.name).join(', ')}: it gets only the name${atts.length > 1 ? 's' : ''}.`);
  const t = plan.transcript || {};
  if (t.droppedTurns > 0) bullets.push(`The transcript does not fit ${to}'s context: the ${t.droppedTurns} oldest of ${t.totalTurns} turns are left out, and ${to} will not see their text.`);
  return {
    title: `Switch this chat to ${to}?`,
    message: bullets.length ? `${lead}\n\nWhat changes:\n${bullets.map((b) => `• ${b}`).join('\n')}` : lead,
    confirmLabel: `Switch to ${to}`,
    ...(t.droppedTurns > 0 ? { danger: true } : {}),
  };
}
function tokensLabel(n) {
  return n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : `${Math.round(n / 1000)}k`;
}
export function pickerEngineName(models, engine, groups = {}) {
  return pickerGroups(models, groups).length > 1 ? pickerEngineLabel(engine) : '';
}
