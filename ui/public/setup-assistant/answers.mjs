import { ROLE_LABELS, MODEL_ROLES, ROLE_HARNESSES, isCliDecides, decidesLabel } from '../../../src/shared/model-roles.mjs';
import { CHAT_ENGINE_NAMES, engineLabel } from '../../../src/shared/engine-switch.mjs';
import { GHE_COM_ACCOUNT_TYPE, normalizeGheHost, copilotBlockHost } from '../../../src/shared/ghe-host.mjs';
import { runsOn } from '../../../src/shared/connections.mjs';
import { engineSetup } from '../../../src/shared/engine-setup.mjs';
import { findingText, sideText } from '../../../src/shared/cli-finding.mjs';
import { LEVEL_INFO } from '../ui-level.mjs';
import { EXEC_ENV_CHOICES } from './step-preferences.mjs';
import { isObj } from '../../../src/shared/is.mjs';

export const GUIDE_STEPS = Object.freeze([
  Object.freeze({ id: 'welcome', label: 'Welcome' }),
  Object.freeze({ id: 'network', label: 'Network' }),
  Object.freeze({ id: 'harness', label: 'Harness' }),
  Object.freeze({ id: 'models', label: 'Models' }),
  Object.freeze({ id: 'roles', label: 'Roles' }),
  Object.freeze({ id: 'prefs', label: 'Preferences' }),
  Object.freeze({ id: 'review', label: 'Review' }),
]);
const OLD_STEP = Object.freeze({ check: 'welcome', access: 'models', work: 'prefs' });
const SCREENS = Object.freeze(['apply', 'ready']);
export function stepId(s) {
  if (typeof s !== 'string') return 'welcome';
  if (Object.hasOwn(OLD_STEP, s)) return OLD_STEP[s];
  return GUIDE_STEPS.some((g) => g.id === s) || SCREENS.includes(s) ? s : 'welcome';
}

export const TEST_PASS_MS = 9 * 60_000;
const WORK_KEYS = Object.freeze(['uiLevel', 'pipelineCostLimitUsd', 'totalCostLimitUsd', 'costLimitResetPeriod', 'autoGeneratePrDescription', 'smartNaming', 'runEngine',
  'hideBuiltinModels', 'sync', 'networkWait', 'execEnv']);
const PREF_KEYS = Object.freeze(WORK_KEYS.filter((k) => k !== 'runEngine'));
const MAX_IMPORTS = 200;
export const TEAM_MATCHES_LINE = "Your setup already matches your team's recommendation.";
export const TEAM_GONE_LINE = "Your team's setup is no longer available.";
export const NO_CHANGES_LINE = 'No changes to apply. Your current setup is kept.';
export const TEAM_SEEN_KEY = 'worca-cc.teamSetupSeen';
export function teamNotice(homes = [], seen = {}) {
  for (const h of Array.isArray(homes) ? homes : []) {
    if (!h?.home || !h.hash || !Array.isArray(h.keys) || !h.keys.length || seen?.[h.home] === h.hash) continue;
    return { home: h.home, hash: h.hash, label: seen?.[h.home] ? 'Your team updated the recommended setup' : 'Your team has a recommended setup' };
  }
  return null;
}
export const LOGIN_RETRY_STEPS = Object.freeze(['proxy-swap', 'proxy-login']);

export function safeHttpUrl(v) {
  try { const u = new URL(String(v ?? '')); return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null; }
  catch { return null; }
}

export function proxyKey(n) {
  const host = String(n.host || '').trim(); const auth = n.auth || 'auto';
  return JSON.stringify({ upstream: host ? `http://${host}:${String(n.port || '').trim() || '8080'}` : null, auth, noProxy: String(n.noProxy || '').trim() || null,
    account: auth === 'auto' ? `${String(n.domain || '').trim()}\\${String(n.user || '').trim()}` : null });
}
function typedLogin(n) {
  return n.mode === 'proxy' && n.auth === 'auto' && n.password ? { domain: n.domain.trim(), user: n.user.trim(), password: n.password } : null;
}
export function networkSavedLine(n) { return n.mode === 'proxy' ? 'The corporate proxy is saved and on.' : 'Direct connection saved.'; }

function same(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return (a ?? null) === (b ?? null);
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a).filter((k) => a[k] != null); const kb = Object.keys(b).filter((k) => b[k] != null);
  return ka.length === kb.length && ka.every((k) => same(a[k], b[k]));
}
const clone = (v) => (v === undefined ? undefined : structuredClone(v));
const checkOf = (detect, id) => (detect?.checks || []).find((c) => c?.id === id);
const uniq = (list) => [...new Set(list)];
const capped = (list) => uniq((Array.isArray(list) ? list : []).filter((x) => typeof x === 'string' && x)).slice(0, MAX_IMPORTS);

export const HARNESS_NAMES = Object.freeze({ copilot: 'GitHub Copilot CLI' });
export function harnessName(h) { return Object.hasOwn(HARNESS_NAMES, h) ? HARNESS_NAMES[h] : engineLabel(h); }
export function runHarness(answers) { return answers?.work?.runEngine || 'claude'; }
function claudeCardBlocks(answers, saved) {
  const a = answers?.access;
  if (!a) return false;
  if (a.copilot && !saved?.providers?.broker?.enabled && (!copilotAnswerHost(a) || copilotHostMove(saved, answers))) return true;
  if (a.copilot && !a.copilotConnected) return true;
  return !!a.openai && !String(a.openaiUrl || '').trim();
}
export function modelsTab(answers, tab = null, { saved = null, copilotAsked = false, kept = false } = {}) {
  const picked = answers?.harness?.picked || [];
  const run = runHarness(answers);
  const tabs = picked.length ? [...picked] : [run];
  const a = answers?.access;
  const cardOpen = !!(a?.copilot || a?.openai || a?.anthropic);
  const added = !tabs.includes('claude') && (claudeCardBlocks(answers, saved) || (!!a?.copilot && copilotAsked) || (kept && cardOpen));
  if (added) tabs.unshift('claude');
  return { tabs, tab: tabs.includes(tab) ? tab : added ? 'claude' : tabs.includes(run) ? run : tabs[0], added };
}
export function signInCommand(name) {
  if (Object.hasOwn(CLI_ONLY, name)) return CLI_ONLY[name].signIn;
  return engineSetup(name)?.signIn?.commands?.[0] || null;
}
const CLI_ONLY = Object.freeze({
  cursor: Object.freeze({ install: 'Install the Cursor CLI (cursor-agent).', signIn: 'cursor-agent login' }),
  gemini: Object.freeze({ install: 'Install the Antigravity CLI (agy).', signIn: 'agy login' }),
});
const GATED_HARNESSES = Object.freeze(['claude', 'codex', 'copilot']);

export function harnessCards(detect, { catalog = [], picked = [] } = {}) {
  const engines = checkOf(detect, 'harnesses')?.facts?.engines || [];
  const claudeRow = checkOf(detect, 'claude');
  const out = { ready: [], notReady: [], missing: [] };
  for (const name of ROLE_HARNESSES) {
    const label = harnessName(name);
    const e = engines.find((x) => x?.name === name);
    const isClaude = name === 'claude';
    const builtIn = builtInModels(catalog, name).length;
    let state;
    const broken = e?.finding?.state === 'cli' || e?.finding?.state === 'missing' ? e.finding.state : null;
    if (!detect) state = isClaude ? 'ready' : 'missing';
    else if (broken) state = broken === 'cli' ? 'not-ready' : 'missing';
    else if (e?.ready) state = 'ready';
    else if (isClaude && (claudeRow?.facts?.installed === true || claudeRow?.state === 'ok')) state = 'ready';
    else if (isClaude && !e && !claudeRow) state = 'ready';
    else if (e?.cause === 'missing' || (isClaude && claudeRow?.facts?.installed === false) || (!e && !isClaude)) state = 'missing';
    else state = 'not-ready';
    if (state === 'ready') {
      const auth = claudeRow?.facts?.auth;
      const signedIn = isClaude ? (claudeRow?.state === 'ok' || auth === 'signed-in' ? true : auth === 'signed-out' ? false : null) : (e?.ready ? true : null);
      out.ready.push({ name, label, builtIn, signedIn });
      continue;
    }
    const line = e?.cause === 'signin' ? `Not signed in. ${label} runs only on its own sign-in.`
      : e?.broker ? e.line : 'Installed, but it did not start when Worca checked it.';
    if (picked.includes(name)) {
      out.ready.push({ name, label, builtIn, signedIn: e?.cause === 'signin' ? false : null, notReady: true, line, command: signInCommand(name) });
      continue;
    }
    if (state === 'missing') {
      const install = engineSetup(name)?.install?.[0] || null;
      out.missing.push(Object.hasOwn(CLI_ONLY, name) ? { name, label, install: null, text: CLI_ONLY[name].install } : { name, label, install });
    } else out.notReady.push({ name, label, line, command: signInCommand(name) });
  }
  return out;
}
const pickableHarnesses = (detect) => harnessCards(detect).ready.map((c) => c.name);

export function builtInModels(catalog, h, { hidden = false } = {}) {
  return (Array.isArray(catalog) ? catalog : []).filter((m) => m && m.custom === false && (m.engine || 'claude') === h && (hidden || !m.hidden));
}

export function featuredModels(catalog, h, roleDefaults) {
  const all = builtInModels(catalog, h, { hidden: true });
  const out = [];
  for (const r of MODEL_ROLES) {
    const row = all.find((m) => m.id === roleDefaults?.[h]?.[r]?.model);
    if (row && !out.includes(row)) out.push(row);
  }
  for (const row of builtInModels(catalog, h)) { if (out.length >= 3) break; if (!out.includes(row)) out.push(row); }
  return out.slice(0, 3);
}

function builtInsUsable(h, answers, detect) {
  if (h !== 'claude') return pickableHarnesses(detect).includes(h);
  const c = checkOf(detect, 'claude'); const a = answers?.access || {};
  return !c || c.state === 'ok' || checkOf(detect, 'apiKey')?.state === 'ok' || !!(a.anthropic && String(a.anthropicUrl || '').trim());
}
const SOURCES = Object.freeze(['copilot', 'openai', 'anthropic']);

export function harnessModels(h, answers, { saved, detect = null, catalog, copilotModels = [], openaiModels = [] } = {}, { hidden = false } = {}) {
  const rows = Array.isArray(catalog) ? catalog : saved?.catalog || [];
  const a = answers?.access || {};
  const out = [];
  const add = (m) => { if (!out.some((x) => x.id === m.id)) out.push(m); };
  if (builtInsUsable(h, answers, detect)) for (const m of builtInModels(rows, h, { hidden })) add({ id: m.id, label: m.label || m.id, source: 'built-in', pending: false });
  for (const m of rows) {
    if (!m || m.custom === false || !runsOn(m, h)) continue;
    add({ id: m.id, label: m.label || m.id, source: SOURCES.includes(m.bridged) ? m.bridged : 'other', pending: false });
  }
  if (h === 'claude') {
    if (a.copilot) {
      const pending = pendingCopilotModels(copilotModels);
      for (const x of a.importModels || []) {
        const id = `copilot-${x}`;
        add({ id, label: pending.find((p) => p.id === id)?.label || x, source: 'copilot', pending: true });
      }
    }
    if (a.openai) {
      for (const x of a.openaiImportModels || []) {
        const row = (openaiModels || []).find((m) => m?.id === x);
        add({ id: row?.catalogId || x, label: row?.name || x, source: 'openai', pending: true });
      }
    }
  }
  return out;
}
export function harnessModelCount(h, answers, ctx, opts) { return harnessModels(h, answers, ctx, opts).length; }

export function initialAnswers({ saved, detect = null, entry = 'first', step = null, team = undefined, savedKeys = null }) {
  const a = answersFrom(saved, detect, entry, stepId(step));
  a.found.team = [];
  const roles = team?.values?.models?.modelRoles || {};
  for (const [harness, picks] of Object.entries(roles)) {
    for (const [role, pick] of Object.entries(picks || {})) {
      const blank = !a.models.modelRoles?.[harness]?.[role]?.model;
      if (entry === 'team' || (entry === 'first' && blank)) { ((a.models.modelRoles[harness] ||= {})[role]) = { ...pick }; a.found.team.push(`models.modelRoles.${harness}.${role}`); }
    }
  }
  for (const [k, v] of Object.entries(team?.values?.work || {})) {
    if (!WORK_KEYS.includes(k)) continue;
    const blank = Array.isArray(savedKeys) ? !savedKeys.includes(k) : a.work[k] == null;
    if (entry !== 'team' && !(entry === 'first' && blank)) continue;
    a.work[k] = isObj(v) && isObj(a.work[k]) ? { ...a.work[k], ...structuredClone(v) } : structuredClone(v);
    a.found.team.push(`work.${k}`);
  }
  a.found.defaults = [];
  const st = saved.settings || {};
  for (const [harness, picks] of Object.entries(isObj(st.roleDefaults) ? st.roleDefaults : {})) {
    if (harness === 'claude' && st.claudeAuth === 'signed-out') continue;
    for (const [role, pick] of Object.entries(picks || {})) {
      const cur = a.models.modelRoles?.[harness]?.[role];
      if (!pick?.model || (cur && (cur.model || isCliDecides(cur)))) continue;
      ((a.models.modelRoles[harness] ||= {})[role]) = { model: pick.model };
      a.found.defaults.push(`models.modelRoles.${harness}.${role}`);
    }
  }
  a.found.unmapped = Array.isArray(team?.unmapped) ? team.unmapped : [];
  a.found.teamGone = entry === 'team' && team === null;
  a.harness = { picked: pickedHarnesses(a.work.runEngine, st.modelRoles, detect) };
  return a;
}
function pickedHarnesses(runEngine, savedRoles, detect) {
  const pickable = pickableHarnesses(detect);
  const first = runEngine || (pickable.includes('claude') ? 'claude' : pickable[0]);
  const hasRole = (h) => Object.values(isObj(savedRoles?.[h]) ? savedRoles[h] : {}).some((v) => v && (v.model || isCliDecides(v)));
  const picked = new Set(first ? [first] : []);
  for (const h of pickable) if (hasRole(h)) picked.add(h);
  return ROLE_HARNESSES.filter((h) => picked.has(h)).concat([...picked].filter((h) => !ROLE_HARNESSES.includes(h)));
}
const copilotConnectedIn = (pv) => !!pv?.copilot?.connected || pv?.broker?.providers?.copilot?.state === 'set';

export { normalizeGheHost };
export function copilotHostOf(accountType, host) {
  return copilotBlockHost({ accountType, enterpriseHost: host });
}
const copilotAnswerHost = (a) => copilotHostOf(a.copilotAccount, a.copilotHost);
const savedCopilotAnswers = (pv) => ({ copilotAccount: pv?.copilot?.accountType || 'individual', copilotHost: pv?.copilot?.enterpriseHost || '' });
export const GHE_HOST_LINE = 'Enter your GHE.com tenant, like acme.ghe.com';
export const COPILOT_MOVE_LINE = 'Switch and sign in, or cancel the switch, to continue';
export function copilotHostMove(saved, answers) {
  const pv = saved?.providers || {}; const a = answers?.access;
  if (pv.broker?.enabled || !a?.copilot || !a.copilotConnected) return null;
  const from = pv.copilot?.githubHost || (pv.copilot?.accountType === 'ghe-com' ? null : 'github.com');
  const to = copilotHostOf(a.copilotAccount, a.copilotHost);
  return to !== from ? { from, to } : null;
}
function answersFrom(saved, detect, entry, step) {
  const s = saved.settings || {}; const p = saved.proxy?.settings || {}; const pv = saved.providers || {};
  let host = ''; let port = '';
  if (p.upstream) { try { const u = new URL(p.upstream); host = u.hostname; port = u.port || '80'; } catch {} }
  let mode = p.enabled === true ? 'proxy' : 'direct'; let found = null;
  if (entry === 'first' && !p.enabled) {
    const envHost = checkOf(detect, 'proxyEnv')?.facts?.host;
    if (envHost) { const [h, pt] = String(envHost).split(':'); host ||= h; port ||= pt || ''; mode = 'proxy'; found = `${host}:${port || '8080'}`; }
    else if (checkOf(detect, 'direct')?.state === 'no') mode = 'proxy';
  }
  const cpConnected = copilotConnectedIn(pv);
  return {
    network: { mode, host, port, auth: p.auth || 'auto', noProxy: Array.isArray(p.noProxy) ? p.noProxy.join(', ') : (p.noProxy || ''),
      domain: saved.proxy?.login?.domain || '', user: saved.proxy?.login?.user || '', password: '', fixedPort: p.fixedPort ? String(p.fixedPort) : '', timeouts: p.timeouts || {} },
    access: {
      copilot: cpConnected || (entry === 'fix' && step === 'models'),
      ...savedCopilotAnswers(pv), copilotConnected: cpConnected, copilotLogin: pv.copilot?.login || '',
      openai: !!pv.openai?.configured, openaiUrl: pv.openai?.baseUrl || '', openaiKey: '',
      anthropic: !!pv.anthropic?.configured, anthropicUrl: pv.anthropic?.baseUrl || '', anthropicKey: '',
      importModels: [], pickedImports: [], openaiImportModels: [],
    },
    models: { modelRoles: structuredClone(s.modelRoles || {}), askModel: structuredClone(s.askModels?.[askEngineOf(s)] ?? null), testRoles: true },
    work: Object.fromEntries(WORK_KEYS.map((k) => [k, structuredClone(s[k] ?? null)])),
    flags: { smartRunNaming: s.flags?.smartRunNaming === true },
    found: { proxy: found, claude: entry === 'first' && checkOf(detect, 'claude')?.state === 'ok' },
  };
}

function networkPatch(n) {
  if (n.mode === 'direct') return { enabled: false };
  const k = JSON.parse(proxyKey(n));
  return { enabled: true, upstream: k.upstream, auth: k.auth, noProxy: k.noProxy,
    ...(n.fixedPort ? { fixedPort: Number(n.fixedPort) } : {}), ...(Object.keys(n.timeouts || {}).length ? { timeouts: n.timeouts } : {}) };
}
function savedNetworkPatch(saved) {
  const p = saved.proxy?.settings || {};
  if (p.enabled !== true) return { enabled: false };
  return { enabled: true, upstream: p.upstream || null, auth: p.auth || 'auto', noProxy: (Array.isArray(p.noProxy) ? p.noProxy.join(', ') : p.noProxy) || null,
    ...(p.fixedPort ? { fixedPort: p.fixedPort } : {}), ...(p.timeouts && Object.keys(p.timeouts).length ? { timeouts: p.timeouts } : {}) };
}

export function askEngineOf(settings = {}) { return CHAT_ENGINE_NAMES.includes(settings?.askEngine) ? settings.askEngine : 'claude'; }
const chatFallback = (engine) => (ROLE_HARNESSES.includes(engine) ? 'same as Everyday tasks' : `${engineLabel(engine)}'s default model`);

export function rolePatch(saved = {}, now = {}) {
  const patch = {};
  for (const h of new Set([...Object.keys(saved || {}), ...Object.keys(now || {})])) {
    for (const r of MODEL_ROLES) {
      const a = now?.[h]?.[r] ?? null; const b = saved?.[h]?.[r] ?? null;
      if (!same(a, b)) (patch[h] ||= {})[r] = a;
    }
  }
  return patch;
}

export function buildApplyBody(saved, answers) {
  const body = {};
  const net = networkPatch(answers.network);
  if (!same(net, savedNetworkPatch(saved))) (body.network ||= {}).networkProxy = net;
  const login = typedLogin(answers.network);
  if (login) (body.network ||= {}).login = login;
  const a = answers.access; const pv = saved.providers || {};
  const cpSaved = copilotConnectedIn(pv);
  if (pv.broker?.enabled) {
    if (a.copilot && a.importModels.length) body.access = { ...body.access, copilot: { importModels: a.importModels } };
  } else if (a.copilot) {
    const savedType = pv.copilot?.accountType || 'individual';
    const moves = copilotAnswerHost(a) !== copilotBlockHost(pv.copilot);
    const account = moves && (cpSaved || a.copilotConnected || savedType === GHE_COM_ACCOUNT_TYPE) ? {} : {
      ...(a.copilotAccount !== savedType ? { accountType: a.copilotAccount } : {}),
      ...(moves && a.copilotAccount === GHE_COM_ACCOUNT_TYPE ? { enterpriseHost: normalizeGheHost(a.copilotHost) || a.copilotHost.trim() } : {}),
    };
    if ((a.copilotConnected && !cpSaved) || Object.keys(account).length || a.importModels.length) {
      body.access = { ...body.access, copilot: { ...account, signIn: true, ...(a.importModels.length ? { importModels: a.importModels } : {}) } };
    }
  }
  for (const name of ['openai', 'anthropic']) {
    if (!a[name]) continue;
    const url = a[`${name}Url`].trim(); const key = a[`${name}Key`].trim();
    const imports = name === 'openai' ? capped(a.openaiImportModels) : [];
    const patch = { ...(url !== (pv[name]?.baseUrl || '') ? { baseUrl: url } : {}), ...(key ? { apiKey: key } : {}), ...(imports.length ? { importModels: imports } : {}) };
    if (Object.keys(patch).length) body.access = { ...body.access, [name]: patch };
  }
  if (a.vault === 'move') body.access = { ...body.access, vault: 'move' };
  const models = {};
  const roles = rolePatch(saved.settings?.modelRoles || {}, answers.models.modelRoles);
  if (Object.keys(roles).length) Object.assign(models, { modelRoles: roles, testRoles: answers.models.testRoles });
  const chatEngine = askEngineOf(saved.settings);
  const chat = answers.models.askModel ?? null;
  if (!same(chat, saved.settings?.askModels?.[chatEngine] ?? null)) models.askModels = { [chatEngine]: chat };
  if (Object.keys(models).length) body.models = models;
  for (const k of WORK_KEYS) {
    if (!same(answers.work[k], saved.settings?.[k] ?? null)) (body.work ||= {})[k] = answers.work[k];
  }
  const flagOn = answers.flags?.smartRunNaming === true;
  if (flagOn !== (saved.settings?.flags?.smartRunNaming === true)) body.flags = { smartRunNaming: flagOn };
  return body;
}

export function smartNamesOn(answers) {
  const naming = answers.work?.smartNaming || {};
  return answers.flags?.smartRunNaming === true && naming.suggestTitle !== false && naming.suggestBranch !== false;
}
export function smartNamingLock(saved) {
  return (saved?.flags || []).find((f) => f.key === 'smartRunNaming')?.locked ? 'Locked by WORCA_FLAGS' : null;
}

export const harnessShort = (h) => (h === 'codex' ? 'Codex' : h === 'copilot' ? 'Copilot' : engineLabel(h).replace(/ \(.*\)$/, ''));
export function hasWorcaPicks(h, saved) {
  const d = saved?.settings?.roleDefaults?.[h];
  return MODEL_ROLES.every((r) => !!d?.[r]?.model);
}
export const picksNeedSignIn = (h, saved) => h === 'claude' && saved?.settings?.claudeAuth === 'signed-out';
export function rolesMode(answers, saved, h = runHarness(answers)) {
  const now = MODEL_ROLES.map((r) => answers?.models?.modelRoles?.[h]?.[r] || null);
  const picks = hasWorcaPicks(h, saved);
  const asWorca = (v, r) => !v || (picks ? same(v, { model: saved.settings.roleDefaults[h][r].model }) : isCliDecides(v));
  if (now.every((v, i) => asWorca(v, MODEL_ROLES[i]))) return 'worca';
  if (now.every((v) => v?.model && same(v, now[0]))) return 'one';
  return 'each';
}
export function worcaRoles(h, saved) {
  if (!hasWorcaPicks(h, saved) || picksNeedSignIn(h, saved)) return {};
  return Object.fromEntries(MODEL_ROLES.map((r) => [r, { model: saved.settings.roleDefaults[h][r].model }]));
}

export const EFFORT_LABELS = Object.freeze({ none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'X-high', max: 'Max', ultra: 'Ultra' });

export function limitWords(w) {
  const parts = [];
  if (w.pipelineCostLimitUsd != null) parts.push(`$${w.pipelineCostLimitUsd} per run`);
  if (w.totalCostLimitUsd != null) parts.push(`$${w.totalCostLimitUsd} ${w.costLimitResetPeriod === 'weekly' ? 'weekly' : 'monthly'}`);
  return parts.join(', ') || 'no spending limit';
}

function labeller(catalog, copilotModels) {
  const all = [...(Array.isArray(catalog) ? catalog : []), ...pendingCopilotModels(copilotModels)];
  return (id) => all.find((m) => m?.id === id)?.label || id;
}

export function diffRows(saved, answers, { detect = null, catalog, copilotModels = [], openaiModels = [] } = {}) {
  const rows = Array.isArray(catalog) ? catalog : saved.catalog || [];
  const ctx = { saved, detect, catalog: rows, copilotModels, openaiModels };
  const body = buildApplyBody(saved, answers); const n = answers.network; const a = answers.access; const w = answers.work;
  const labelOf = labeller(rows, copilotModels);
  const picked = answers.harness?.picked || [];
  const run = runHarness(answers);
  const workSent = Object.keys(body.work || {});
  const team = answers.found?.team || [];

  const claudeRow = checkOf(detect, 'claude');
  const builtIn = picked.includes('claude') && claudeRow && claudeRow.state !== 'ok' ? 'Built in (not signed in)' : 'Built in';
  const tenant = a.copilotAccount === GHE_COM_ACCOUNT_TYPE ? copilotAnswerHost(a) : null;
  const sources = [builtIn, a.copilot && (tenant ? `GitHub Copilot (${tenant})` : 'GitHub Copilot'), a.openai && 'OpenAI-compatible', a.anthropic && 'Anthropic-compatible'].filter(Boolean);

  const roles = answers.models.modelRoles[run] || {};
  const defaulted = (r) => (answers.found?.defaults || []).includes(`models.modelRoles.${run}.${r}`)
    && same(roles[r], { model: saved.settings?.roleDefaults?.[run]?.[r]?.model });
  const decides = decidesLabel(run === 'codex' ? 'Codex' : engineLabel(run));
  const pickWords = (v) => labelOf(v.model) + (v.effort ? ` at ${EFFORT_LABELS[v.effort] || v.effort}` : '');
  const roleWords = (r) => (isCliDecides(roles[r]) ? decides : roles[r]?.model ? pickWords(roles[r]) : 'No model');
  const chatFallbackText = chatFallback(askEngineOf(saved.settings));
  const chatLine = { role: 'Chat', model: answers.models.askModel?.model || null, fallback: chatFallbackText };
  const pictures = saved.providers?.images?.configured ? 'on' : 'off';

  const place = EXEC_ENV_CHOICES.find((c) => c.name === (w.execEnv || 'local'))?.label || w.execEnv;
  const mode = rolesMode(answers, saved);
  const roleValue = mode === 'worca' ? (hasWorcaPicks(run, saved) ? 'Worca’s picks' : `${harnessShort(run)} decides`)
    : mode === 'one' ? `${pickWords(roles.everyday)} for everything` : 'Chosen for each job';
  const modelCount = harnessModelCount(run, answers, ctx);
  const others = Object.keys(body.models?.modelRoles || {}).filter((h) => h !== run && picked.includes(h));
  const roleLine = [
    ...(mode === 'each' ? [MODEL_ROLES.map((r) => `${ROLE_LABELS[r]} ${roleWords(r)}`).join(', ')] : []),
    ...(others.length ? [`Also sets ${others.map(harnessName).join(', ')}`] : []),
    `Chat ${chatLine.model ? labelOf(chatLine.model) : chatFallbackText}, Pictures ${pictures}`,
  ].join(' · ');
  return [
    { step: 'network', group: 'network', label: 'Network', changed: !!body.network, team: false,
      value: n.mode === 'proxy' ? `Corporate proxy, ${n.host}:${n.port || '8080'}` : 'Direct', line: '' },
    { step: 'harness', group: 'work', label: 'Harness', changed: workSent.includes('runEngine'), team: team.includes('work.runEngine'),
      value: picked.length > 1 ? `${picked.length} in use, runs start on ${harnessName(run)}` : picked.length ? harnessName(picked[0]) : 'None', line: '' },
    { step: 'models', group: 'access', label: 'Models', changed: !!body.access, team: false,
      value: modelCount || run === 'claude' ? `${modelCount} ${modelCount === 1 ? 'model' : 'models'} in ${harnessName(run)}` : 'Picks its own models',
      line: (run === 'claude' || body.access ? sources.join(', ') : '') + (a.vault === 'move' ? ' · keys move into the vault' : '') },
    { step: 'roles', group: 'models', label: 'Roles', changed: !!body.models, team: team.some((k) => k.startsWith('models.')),
      value: roleValue, line: roleLine,
      lines: [...MODEL_ROLES.map((r) => ({ role: ROLE_LABELS[r], model: roles[r]?.model || null, ...(defaulted(r) ? { defaulted: true } : {}),
        ...(isCliDecides(roles[r]) ? { fallback: decides } : {}) })), chatLine] },
    { step: 'prefs', group: 'work', label: 'Preferences', changed: workSent.some((k) => k !== 'runEngine') || !!body.flags, team: team.some((k) => k.startsWith('work.') && k !== 'work.runEngine'),
      value: `${LEVEL_INFO[w.uiLevel || 'simple']?.label || 'Simple'} interface, ${limitWords(w)}`,
      line: `Agents run in ${place}, PR descriptions ${w.autoGeneratePrDescription === false ? 'off' : 'on'}, run names ${smartNamesOn(answers) ? 'on' : 'off'}` },
  ];
}

export function nextGate(step, answers, { saved, tested = null, now = Date.now(), detect = null, entry = 'first', netSaved = '', catalog, copilotModels = [], openaiModels = [] } = {}) {
  const ctx = { saved, detect, catalog: Array.isArray(catalog) ? catalog : saved?.catalog || [], copilotModels, openaiModels };
  if (step === 'network' && answers.network.mode === 'proxy' && !saved?.proxy?.managed) {
    if (!tested || tested.key !== proxyKey(answers.network) || now - tested.at >= TEST_PASS_MS) return { ok: false, reason: 'Test the connection to continue' };
  }
  if (step === 'harness' && !(answers.harness?.picked || []).length) return { ok: false, reason: 'Pick a harness to go on' };
  if (step === 'models') {
    const a = answers.access;
    if (a.copilot && !saved?.providers?.broker?.enabled) {
      if (!copilotAnswerHost(a)) return { ok: false, reason: GHE_HOST_LINE };
      if (copilotHostMove(saved, answers)) return { ok: false, reason: COPILOT_MOVE_LINE };
    }
    if (a.copilot && !a.copilotConnected) return { ok: false, reason: 'Sign in to GitHub Copilot to continue' };
    if (a.openai && !a.openaiUrl.trim()) return { ok: false, reason: 'Enter the server address' };
    const picked = answers.harness?.picked || [];
    for (const h of ROLE_HARNESSES) {
      if (!GATED_HARNESSES.includes(h) || !picked.includes(h)) continue;
      if (harnessModelCount(h, answers, ctx, { hidden: h !== 'claude' }) === 0) return { ok: false, reason: `${harnessName(h)} has no models yet. Connect a provider or sign in.` };
    }
  }
  if (step === 'models') return { ok: true, reason: noneAddedLine(answers, ctx) };
  if (step === 'review' && !diffRows(saved, answers, ctx).some((r) => r.changed)) {
    if (netSaved) return { ok: true, finish: true, reason: `${netSaved} Nothing else to change.` };
    if (entry === 'first') return { ok: true, finish: true, reason: claudeMissing(answers, ctx) ? CLAUDE_MISSING_LINE : 'Nothing to change: your current setup already works.' };
    if (entry === 'team') return { ok: true, finish: true, reason: answers.found?.teamGone ? TEAM_GONE_LINE : TEAM_MATCHES_LINE };
    if (entry === 'rerun' || entry === 'fix') return { ok: true, finish: true, reason: NO_CHANGES_LINE };
    return { ok: false, reason: 'Nothing changed.' };
  }
  return { ok: true, reason: step === 'review' && !netSaved ? NOT_SAVED_LINE : '' };
}
export const NOT_SAVED_LINE = 'Nothing is saved until you apply.';
function noneAddedLine(answers, { catalog, copilotModels, openaiModels }) {
  const a = answers.access;
  const has = (p) => catalog.some((m) => m?.bridged === p);
  const none = [
    a.copilot && a.copilotConnected && copilotModels.length && !copilotModels.some((m) => m?.inCatalog) && !has('copilot') && !a.importModels.length && 'Copilot',
    a.openai && openaiModels.length && !openaiModels.some((m) => m?.inCatalog) && !has('openai') && !a.openaiImportModels.length && 'OpenAI-compatible',
  ].filter(Boolean);
  return none.length ? `No ${none.join(' or ')} models added yet.` : '';
}

export const CLAUDE_MISSING_LINE = 'Nothing to change, but Claude Code still isn’t signed in, so only mock runs will work until you run claude, then /login, in a terminal.';
export function claudeMissing(answers, ctx = {}) {
  return (answers?.harness?.picked || []).includes('claude') && harnessModelCount('claude', answers, ctx) === 0;
}

export const OLLAMA_OPENAI_URL = 'http://127.0.0.1:11434/v1';

export function networkAnswered(answers, detect) {
  const state = (id) => checkOf(detect, id)?.state;
  return answers?.network?.mode === 'direct' && state('direct') === 'ok' && state('proxyEnv') !== 'ok';
}

export function stepOfField(field) {
  const f = String(field || '');
  const group = f.split('.')[0];
  if (group === 'work') return f === 'work.runEngine' || f.startsWith('work.runEngine.') ? 'harness' : 'prefs';
  return ({ network: 'network', access: 'models', models: 'roles', flags: 'prefs' })[group] || 'review';
}

export function setupStepForSignIn(btn) { return btn?.dataset?.provider === 'copilot' ? 'models' : null; }

export const roleNames = (answers) => new Set([
  ...Object.values(answers.models?.modelRoles || {}).flatMap((h) => Object.values(h || {}).map((v) => v?.model)),
  answers.models?.askModel?.model,
].filter(Boolean));

export function pendingCopilotModels(list) {
  const rows = (Array.isArray(list) ? list : []).filter((m) => !m.inCatalog && m.pickerEnabled !== false);
  const seen = new Map(); for (const m of rows) { const nm = m.name || m.id; seen.set(nm, (seen.get(nm) || 0) + 1); }
  return rows.map((m) => {
    const name = m.name || m.id;
    return { id: m.catalogId, label: seen.get(name) > 1 ? `${name} · ${m.id} (Copilot)` : `${name} (Copilot)`,
      upstream: { provider: 'copilot', api: m.api || null, model: m.id }, cost: { free: true } };
  });
}

export function syncImports(answers, pending) {
  const a = answers.access;
  const list = Array.isArray(pending) ? pending : (a.importModels || []).map((id) => ({ id: `copilot-${id}` }));
  const names = roleNames(answers);
  const fromRoles = list.filter((p) => p?.id && names.has(p.id)).map((p) => p.id.replace(/^copilot-/, ''));
  a.pickedImports = capped(a.pickedImports);
  a.openaiImportModels = capped(a.openaiImportModels);
  const named = new Set(fromRoles); let room = MAX_IMPORTS - named.size;
  a.importModels = capped([...a.pickedImports.filter((id) => named.has(id) || room-- > 0), ...fromRoles]);
  return answers;
}

export function namedImports(answers, name, openaiModels = []) {
  const names = roleNames(answers); const a = answers.access;
  if (name === 'copilot') return (a.importModels || []).filter((id) => names.has(`copilot-${id}`));
  if (name !== 'openai') return [];
  const catalogIdOf = (id) => (openaiModels || []).find((m) => m?.id === id)?.catalogId || id;
  return (a.openaiImportModels || []).filter((id) => names.has(catalogIdOf(id)));
}

const sameSet = (x = [], y = []) => x.length === y.length && x.every((v) => y.includes(v));

export function stepDiffers(step, saved, answers, base, ctx = {}) {
  if (step === 'harness' && !sameSet(answers.harness?.picked, base?.harness?.picked)) return true;
  return !!diffRows(saved, answers, ctx).find((r) => r.step === step)?.changed;
}

export function resetStep(step, answers, base, { pending, openaiModels = [] } = {}) {
  if (step === 'network') answers.network = clone(base.network);
  else if (step === 'harness') { answers.work.runEngine = clone(base.work.runEngine); answers.harness = { picked: [...(base.harness?.picked || [])] }; }
  else if (step === 'models') {
    const prev = answers.access;
    const kept = namedImports(answers, 'openai', openaiModels); const keptCopilot = namedImports(answers, 'copilot');
    answers.access = clone(base.access);
    answers.access.openaiImportModels = kept;
    if (kept.length && !answers.access.openai) Object.assign(answers.access, { openai: true, openaiUrl: prev.openaiUrl, openaiKey: prev.openaiKey });
    if (keptCopilot.length) Object.assign(answers.access, { copilot: true, importModels: keptCopilot });
  } else if (step === 'roles') answers.models = clone(base.models);
  else if (step === 'prefs') { for (const k of PREF_KEYS) answers.work[k] = clone(base.work[k]); answers.flags = clone(base.flags); }
  return syncImports(answers, pending);
}

export const INSTALL_HINTS = Object.freeze({
  gh: Object.freeze({ darwin: 'brew install gh', win32: 'winget install --id GitHub.cli' }),
  git: Object.freeze({ darwin: 'brew install git', win32: 'winget install --id Git.Git' }),
  docker: Object.freeze({ darwin: 'brew install --cask docker', win32: 'winget install --id Docker.DockerDesktop' }),
});
export function installHint(tool, platform) {
  const hints = Object.hasOwn(INSTALL_HINTS, tool) ? INSTALL_HINTS[tool] : null;
  return hints && Object.hasOwn(hints, platform) ? hints[platform] : null;
}

export function welcomeFindings(detect) {
  if (!detect) return { failed: true, found: [], look: [] };
  const row = (id) => checkOf(detect, id);
  const ok = (id) => row(id)?.state === 'ok';
  const found = [];
  const add = (key, text, r, group) => found.push({ key, text, title: r?.line || '', group });
  const claudeRow = row('claude');
  const engines = row('harnesses')?.facts?.engines || [];
  for (const c of harnessCards(detect).ready) {
    if (c.name === 'claude') add('harness.claude', `${c.label}${claudeRow?.state === 'no' && claudeRow.facts?.installed ? ' not signed in' : ''}`, claudeRow || engines.find((e) => e?.name === 'claude'), 'harness');
    else add(`harness.${c.name}`, c.label, engines.find((e) => e?.name === c.name), 'harness');
  }
  if (ok('ollama')) add('ollama', 'Ollama', row('ollama'), 'provider');
  if (ok('apiKey')) add('apiKey', 'Anthropic API key', row('apiKey'), 'provider');
  if (ok('git')) add('git', 'Git', row('git'), 'tool');
  if (ok('gh')) add('gh', 'GitHub', row('gh'), 'tool');
  if (row('docker')?.facts?.state === 'up') add('docker', 'Docker', row('docker'), 'tool');
  if (ok('e2b')) add('e2b', 'E2B key', row('e2b'), 'tool');
  if (ok('proxyEnv') && row('proxyEnv').facts?.host) add('proxyEnv', `Proxy ${row('proxyEnv').facts.host}`, row('proxyEnv'), 'tool');
  const groupOf = (id) => (['claude', 'harnesses'].includes(id) ? 'harness' : ['ollama', 'apiKey'].includes(id) ? 'provider' : 'tool');
  for (const r of detect.checks || []) if (r?.timedOut) add(`timeout.${r.id}`, `${r.label} couldn’t check in time`, r, groupOf(r.id));

  const platform = detect.platform;
  const look = [];
  for (const e of engines) {
    const f = e?.finding;
    if (!e?.inUse || !f || (f.state !== 'cli' && f.state !== 'missing')) continue;
    const t = findingText(f, { label: e.label, command: e.command, surface: 'page' });
    look.push({ key: `harness.${e.name}`, title: e.label, body: '', command: null, action: 'recheck', optional: false,
      state: { word: t.word, tone: t.tone, cause: t.cause, fix: t.fix, restart: t.restart } });
  }
  const wsl = row('wsl');
  if (wsl?.state === 'warn' && wsl.facts?.worcaIn && wsl.facts.projects?.length) {
    const t = sideText(wsl.facts);
    look.push({ key: 'wsl', title: 'Projects', body: '', command: null, action: 'recheck', optional: false,
      state: { word: t.word, tone: t.tone, cause: t.cause, fix: t.fix, restart: false } });
  }
  const card = (key, title, body, { command = null, action = 'recheck', optional = false } = {}) => look.push({ key, title, body, command, action, optional });
  if (row('direct')?.state === 'no' && !ok('proxyEnv')) {
    card('direct', 'No direct connection', 'api.anthropic.com can’t be reached directly. On a company network this usually means a proxy is needed.', { action: 'network' });
  }
  const teamRow = row('teamSetup');
  if (teamRow?.state === 'warn' && !teamRow.timedOut) {
    const line = String(teamRow.line || ''); const at = line.indexOf('was not used: ');
    card('teamSetup', 'Team setup was not used', at >= 0 ? line.slice(at + 'was not used: '.length) : line, { command: teamRow.facts?.path || null });
  }
  const gh = row('gh')?.facts;
  if (gh?.installed === false) card('gh', 'GitHub CLI is not installed', 'Pull requests on GitHub need it. Everything else works without it.', { command: installHint('gh', platform) });
  else if (gh?.installed === true && gh.signedIn === false) card('gh', 'GitHub CLI is not signed in', 'Sign in once in a terminal, then check again. Pull requests on GitHub need it.', { command: 'gh auth login' });
  if (row('git')?.state === 'no') card('git', 'Git is not installed', 'Branches, commits and pull requests need it. Runs work without it.', { command: installHint('git', platform), optional: true });
  const docker = row('docker')?.facts?.state;
  if (docker === 'down') card('docker', 'Docker is not running', 'Start it to use the Local sandbox. Runs work without it.', { optional: true });
  else if (docker === 'missing') card('docker', 'Docker is not installed', 'Only the Local sandbox needs it. Runs work without it.', { command: installHint('docker', platform), optional: true });
  return { failed: false, found, look };
}

export const TYPE_MODEL_ID = '__other__';
export function picturesBody(form = {}, savedRow = {}) {
  const body = {};
  const original = String(savedRow?.keyRef || savedRow?.keyMasked || '');
  for (const [field, raw] of Object.entries(form || {})) {
    const v = String(raw ?? '').trim();
    if (field === 'apiKey') { if (v !== original) body.apiKey = v; continue; }
    if (field === 'model' && v === TYPE_MODEL_ID) { body.model = ''; continue; }
    if (field === 'price') { const num = Number(v); body.price = v === '' ? '' : Number.isFinite(num) ? num : v; continue; }
    body[field] = v;
  }
  return body;
}

const resultRows = (results) => (results instanceof Map ? [...results.values()] : Array.isArray(results) ? results : []).filter(Boolean);
const isRoleTest = (r) => String(r?.id || '').startsWith('role-test.');
export function onlyRoleTestsFailed(results) {
  const failed = resultRows(results).filter((r) => r.state === 'failed');
  return failed.length > 0 && failed.every(isRoleTest);
}
export function readyState({ job = null, testRoles = true, missing = [] } = {}) {
  if (Array.isArray(missing) && missing.includes('provider')) return { title: 'Setup saved', sub: 'Sign in to a model provider to start running.' };
  const tests = resultRows(job?.results).filter(isRoleTest);
  const failed = tests.filter((r) => r.state === 'failed').length;
  if (failed) return { title: 'Almost ready', sub: failed === 1 ? 'One model did not answer its test call.' : `${failed} models did not answer their test calls.` };
  if (!testRoles || !tests.some((r) => r.state === 'ok')) return { title: 'Worca is ready', sub: 'Your setup is saved. The models were not tested.' };
  return { title: 'Worca is ready', sub: 'Every model answered a test call.' };
}

const getPath = (o, path) => path.split('.').reduce((v, k) => (v == null ? undefined : v[k]), o);
function setPath(o, path, value) {
  const keys = path.split('.'); const last = keys.pop();
  let cur = o;
  for (const k of keys) { if (!isObj(cur[k])) cur[k] = {}; cur = cur[k]; }
  if (value === undefined) delete cur[last]; else cur[last] = clone(value);
}
export function teamSwitch(answers, on, off, use) {
  const from = use ? off : on; const to = use ? on : off;
  for (const key of on?.found?.team || []) {
    if (same(getPath(answers, key), getPath(from, key))) setPath(answers, key, getPath(to, key));
  }
  if (sameSet(answers.harness?.picked, from?.harness?.picked)) answers.harness = { picked: [...(to?.harness?.picked || [])] };
  answers.found = { ...answers.found, team: [...(to?.found?.team || [])], defaults: [...(to?.found?.defaults || [])] };
  return answers;
}

export function setupSummary(saved) {
  const a = initialAnswers({ saved, entry: 'rerun' });
  const run = runHarness(a); const n = a.network;
  const catalog = Array.isArray(saved.catalog) ? saved.catalog : [];
  const labelOf = labeller(catalog, []);
  const roles = a.models.modelRoles?.[run] || {};
  const decides = decidesLabel(run === 'codex' ? 'Codex' : engineLabel(run));
  const job = (r) => {
    const v = roles[r]; const base = { key: r, label: ROLE_LABELS[r] };
    if (isCliDecides(v)) return { ...base, value: decides, name: decides, model: null, effort: '' };
    if (!v?.model) return { ...base, value: 'No model', name: 'No model', model: null, effort: '' };
    const name = labelOf(v.model); const effort = v.effort ? EFFORT_LABELS[v.effort] || v.effort : '';
    return { ...base, value: name + (effort ? ` at ${effort}` : ''), name, effort, model: catalog.find((m) => m?.id === v.model) || { id: v.model } };
  };
  const proxy = n.mode === 'proxy' && !!n.host;
  return [
    { key: 'harness', label: 'Runs start on', value: harnessName(run), harness: run },
    { key: 'network', label: 'Network', value: proxy ? `Corporate proxy, ${n.host}:${n.port || '8080'}` : 'Direct', mode: proxy ? 'proxy' : 'direct' },
    ...MODEL_ROLES.map(job),
  ];
}
