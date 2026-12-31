export const ENGINES = Object.freeze({
  claude: Object.freeze({ label: 'Claude Code', models: true, cost: true, subagents: true, helpers: true, beta: false, signin: false, chat: Object.freeze({ images: true, pdfs: true }), sandbox: true }),
  codex: Object.freeze({ label: 'OpenAI Codex', models: true, cost: true, subagents: true, helpers: true, beta: true, signin: false, chat: Object.freeze({ images: true, pdfs: false }), sandbox: true }),
  copilot: Object.freeze({ label: 'GitHub Copilot', models: true, cost: false, subagents: true, helpers: true, beta: true, signin: false, chat: Object.freeze({ images: true, pdfs: true }), sandbox: true }),
  cursor: Object.freeze({ label: 'Cursor', models: true, cost: false, subagents: false, helpers: false, beta: true, signin: true, chat: Object.freeze({ images: false, pdfs: false, verified: false }), sandbox: true }),
  gemini: Object.freeze({ label: 'Antigravity (AGY)', models: true, cost: false, subagents: false, helpers: false, beta: true, signin: true, chat: Object.freeze({ images: true, pdfs: false, verified: false }), sandbox: false }),
  goose: Object.freeze({ label: 'Goose', models: true, cost: true, subagents: false, helpers: false, beta: true, signin: true, chat: Object.freeze({ images: true, pdfs: false }), sandbox: false }),
  opencode: Object.freeze({ label: 'OpenCode', models: true, cost: true, subagents: true, helpers: false, beta: true, signin: true, chat: Object.freeze({ images: true, pdfs: true }), sandbox: false }),
  qwen: Object.freeze({ label: 'Qwen Code', models: true, cost: false, subagents: false, helpers: false, beta: true, signin: true, chat: Object.freeze({ images: true, pdfs: true }), sandbox: false }),
});

export const ENGINE_NAMES = Object.freeze(Object.keys(ENGINES));
export const MODEL_ENGINE_NAMES = Object.freeze(ENGINE_NAMES.filter((e) => ENGINES[e].models));
export const SWITCH_ENGINES = MODEL_ENGINE_NAMES;

export const SIGN_IN_ENGINE_NAMES = Object.freeze(ENGINE_NAMES.filter((e) => ENGINES[e].signin));
export const HELPER_ENGINES = Object.freeze(['claude', 'codex']);

export const CHAT_ENGINE_NAMES = Object.freeze(ENGINE_NAMES.filter((e) => ENGINES[e].chat && ENGINES[e].chat.verified !== false));

export function chatAttachRefusal({ engine, kind, pdf = false }) {
  const c = Object.hasOwn(ENGINES, engine || 'claude') ? ENGINES[engine || 'claude'].chat : null;
  if (!c || c.verified === false || kind === 'text') return null;
  const label = engineLabel(engine);
  if (!c.images && !c.pdfs) return `${withArticle(label)} chat cannot view images or PDFs (${chatEnginesTaking('images', 'pdfs')} chats view both)`;
  if (pdf && !c.pdfs) return `${withArticle(label)} chat cannot view PDFs (${chatEnginesTaking('pdfs')} chats can)`;
  if (!pdf && kind === 'image' && !c.images) return `${withArticle(label)} chat cannot view images (${chatEnginesTaking('images')} chats can)`;
  return null;
}

export function modelImageNotice({ label, names }) {
  if (!Array.isArray(names) || !names.length) return null;
  return `${label} cannot view ${names.join(', ')}: it gets only the name${names.length > 1 ? 's' : ''}.`;
}

export function chatEnginesTaking(...what) {
  const names = CHAT_ENGINE_NAMES.filter((e) => what.every((w) => ENGINES[e].chat[w] === true)).map((e) => ENGINES[e].label);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}` : names.join('');
}

export function chatSwitchChanges(from, to) {
  if (!CHAT_ENGINE_NAMES.includes(from) || !CHAT_ENGINE_NAMES.includes(to) || from === to) return [];
  const a = ENGINES[from].chat;
  const b = ENGINES[to].chat;
  const L = engineLabel(to);
  const out = [];
  if (from === 'claude') out.push({ key: 'tools', text: `${L} has no file tools or sub-agents of its own: it reads through worca's read_file, grep and glob, and stops if it calls any other tool.` });
  else if (to === 'claude') out.push({ key: 'tools', text: 'Claude reads with its own Read, Grep and Glob tools and may start sub-agents.' });
  if (a.images && !b.images) out.push({ key: 'images', text: `${L} cannot view images.` });
  if (a.pdfs && !b.pdfs) out.push({ key: 'pdfs', text: `${L} cannot view PDFs.` });
  if (ENGINES[from].cost && !ENGINES[to].cost) out.push({ key: 'cost', text: `${L} reports no cost: worca prices its replies from the model's price on the Models page, and a per-turn cost cap refuses a model with none.` });
  return out;
}

export const SUBAGENT_MODEL_ENGINES = Object.freeze(['claude']);

export function pinsSubagentModel(engine) {
  return SUBAGENT_MODEL_ENGINES.includes(engine || 'claude');
}

export const BETA_ENGINES = Object.freeze(ENGINE_NAMES.filter((e) => ENGINES[e].beta));

export function isBetaEngine(engine) {
  return BETA_ENGINES.includes(engine || 'claude');
}

export function engineChoiceLabel(engine) {
  return isBetaEngine(engine) ? `${engineLabel(engine)} (beta)` : engineLabel(engine);
}

export function engineLabel(engine) {
  const e = engine || 'claude';
  return Object.hasOwn(ENGINES, e) ? ENGINES[e].label : String(e);
}

export function withArticle(label, { capital = false } = {}) {
  const a = /^[aeiou]/i.test(label) ? 'an' : 'a';
  return `${capital ? a[0].toUpperCase() + a.slice(1) : a} ${label}`;
}

export function engineReportsCost(engine) { const e = engine || 'claude'; return !Object.hasOwn(ENGINES, e) || ENGINES[e].cost; }

export const SESSION_SUBAGENTS_VERIFIED = Object.freeze({ claude: false, codex: false, copilot: false, opencode: false });

export function sessionSupport(engine, { verified = SESSION_SUBAGENTS_VERIFIED } = {}) {
  const e = engine || 'claude';
  const capable = Object.hasOwn(ENGINES, e) && ENGINES[e].subagents === true;
  return { subagents: capable && verified?.[e] === true, shared: true, label: engineLabel(e) };
}

export function runCostKnown(runEngine, runEngines = null) {
  const list = Array.isArray(runEngines) && runEngines.length ? runEngines : [runEngine || 'claude'];
  const known = list.filter((e) => engineReportsCost(e)).length;
  return known === list.length ? 'all' : known === 0 ? 'none' : 'part';
}

export function runCostLabel(engine, costUsd, fmt, runEngines = null) {
  const n = Number(costUsd) || 0;
  const known = runCostKnown(engine, runEngines);
  if (known === 'all') return fmt(n);
  if (known === 'part') return n > 0 ? `${fmt(n)} (cost partly unknown)` : 'cost partly unknown';
  return n > 0 ? `cost unknown (worca's own calls: ${fmt(n)})` : 'cost unknown';
}

export function otherEngines(engine, ready = SWITCH_ENGINES) {
  const e = engine || 'claude';
  if (!SWITCH_ENGINES.includes(e)) return [];
  const ok = Array.isArray(ready) ? ready : SWITCH_ENGINES;
  return SWITCH_ENGINES.filter((x) => x !== e && ok.includes(x));
}

export function usageLimitSwitches({ reason = null, limitEngine = null } = {}, ready = null) {
  return reason === 'usage_limit' && limitEngine ? otherEngines(limitEngine, ready ?? SWITCH_ENGINES) : [];
}

export function engineSwitchNote(engine, { mixed = false } = {}) {
  const E = engineLabel(engine);
  return mixed
    ? `Starts the paused step fresh; every step runs on ${E} from here, steps set to another harness included; a model ${E} cannot run falls back to its default.`
    : `Starts the paused step fresh; a model ${E} cannot run falls back to its default.`;
}

export function engineRefusalFor(text, surface) {
  const s = String(text ?? '');
  if (surface !== 'ui' && surface !== 'chat') return s;
  const set = s.replace(/run it with --guardrails permissive/g, 'run it with the Permissive set');
  if (surface === 'ui') return set.replace(/pass --allow-unguarded-engine/g, 'tick Allow unguarded');
  return set.replace(/pass --allow-unguarded-engine/g, 'resume it in the Worca UI with Allow unguarded');
}

export function engineList(engines, label = engineLabel) {
  const l = engines.map(label);
  return l.length < 2 ? (l[0] || '') : `${l.slice(0, -1).join(', ')} or ${l.at(-1)}`;
}
