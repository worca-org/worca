import { listModels, listModelsNow, claudeAuthForRoles, resolveModelEnv } from '../config.mjs';
import { resolveJobModel, roleUnsetMessage, roleAuthState } from '../model-roles.mjs';
import { runsOn, connectionLabel } from '../../shared/connections.mjs';
import { PROVIDER_MODE_ENV_KEYS } from '../model-env.mjs';
import { brokerEnabled } from '../broker-client.mjs';
import { readUserSignIn } from '../engines/claude-sign-in.mjs';
import { carryOverModelEnv } from '../engines/claude.mjs';
import { manifestModels } from '../broker-routing.mjs';
import { findPipelineRowById } from '../runs/run-rows.mjs';
import { getDb, prepare } from '../db.mjs';
import { testError } from './store.mjs';
import { lastJudgeModel } from './criteria-store.mjs';

const FAMILY = ['opus', 'fable', 'sonnet', 'haiku'];
const familyOf = (id) => { const i = FAMILY.findIndex((f) => String(id).toLowerCase().includes(`-${f}-`)); return i < 0 ? FAMILY.length : i; };
const plainId = (id) => String(id || '').toLowerCase().replace(/\[1m\]$/, '');

const CLOUDS = Object.freeze({ CLAUDE_CODE_USE_VERTEX: 'Google Vertex AI', CLAUDE_CODE_USE_BEDROCK: 'Amazon Bedrock', CLAUDE_CODE_USE_FOUNDRY: 'Microsoft Foundry' });
const isOn = (v) => typeof v === 'string' && ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase());
const cloudIn = (env, own = null) => { for (const k of PROVIDER_MODE_ENV_KEYS) if (env && isOn(env[k]) && !(own && k in own)) return CLOUDS[k]; return null; };
const has = (env, keys) => !!env && keys.some((k) => typeof env[k] === 'string' && env[k].trim());
const apiKeyIn = (env) => has(env, ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']);
const tokenIn = (env) => has(env, ['CLAUDE_CODE_OAUTH_TOKEN']);
const baseUrlIn = (env) => has(env, ['ANTHROPIC_BASE_URL']);
const safeModelEnv = (id) => { try { return resolveModelEnv(id); } catch { return undefined; } };
const userClaude = () => { try { const u = readUserSignIn(); return { env: (u && u.env) || {}, settings: (u && u.settings) || {} }; } catch { return { env: {}, settings: {} }; } };

export function paysFor(m, { modelEnv, processEnv = process.env, userEnv = {}, userSettings = {} } = {}) {
  if (brokerEnabled(processEnv)) return "Worca's credential broker";
  const yours = carryOverModelEnv(modelEnv) ? cloudIn(userEnv) : '';
  const own = cloudIn(modelEnv);
  if (own) return own;
  if (yours) return `${yours}, set in your Claude Code settings`;
  const label = connectionLabel(m);
  if (label !== 'Claude sign-in' || (modelEnv && 'ANTHROPIC_BASE_URL' in modelEnv)) return label === 'Claude sign-in' ? 'Custom endpoint' : label;
  const here = cloudIn(processEnv, modelEnv);
  if (here) return `${here}, set where Worca runs`;
  if (apiKeyIn(modelEnv)) return "An API key in this model's settings";
  if (tokenIn(modelEnv)) return "A Claude sign-in token in this model's settings";
  if (baseUrlIn(processEnv)) return 'Custom endpoint, set where Worca runs';
  if (apiKeyIn(processEnv)) return 'An API key set where Worca runs';
  if (tokenIn(processEnv)) return 'A Claude sign-in token set where Worca runs';
  if (baseUrlIn(userEnv)) return 'Custom endpoint, set in your Claude Code settings';
  const st = userSettings || {};
  if (has(st, ['apiKeyHelper'])) return 'An API key helper in your Claude Code settings';
  if (has(st, ['awsAuthRefresh', 'awsCredentialExport'])) return 'Amazon Bedrock, set in your Claude Code settings';
  if (apiKeyIn(userEnv)) return 'An API key set in your Claude Code settings';
  if (tokenIn(userEnv)) return 'A Claude sign-in token set in your Claude Code settings';
  return 'Claude sign-in';
}

export function claudeModels(catalog, { envOf = safeModelEnv, processEnv = process.env, userEnv, userSettings, claudeAuth = roleAuthState() } = {}) {
  const u = userEnv === undefined || userSettings === undefined ? userClaude() : null;
  const uEnv = userEnv ?? u.env;
  const uSet = userSettings ?? u.settings;
  return (Array.isArray(catalog) ? catalog : []).filter((m) => m && typeof m.id === 'string' && !m.hidden && runsOn(m, 'claude'))
    .map((m) => {
      const pays = paysFor(m, { modelEnv: envOf(m.id), processEnv, userEnv: uEnv, userSettings: uSet });
      const ready = !m.needsSignIn && !(pays === 'Claude sign-in' && claudeAuth === 'signed-out');
      return { id: m.id, label: m.label || m.id, pays, ready };
    });
}

export function suggestJudgeModel(models, writers = new Set(), { deep = null } = {}) {
  const used = new Set([...writers].map(plainId));
  const ready = models.filter((m) => m && m.ready !== false);
  const follow = (m, suggested = true) => ({ ...m, suggested, follows: true });
  const d = deep ? ready.find((m) => plainId(m.id) === plainId(deep)) : null;
  if (d && !used.has(plainId(d.id))) return follow(d);
  const plain = ready.filter((m) => !/\[1m\]$/i.test(m.id));
  const pool = (plain.length ? plain : ready).map((m, i) => ({ m, i }))
    .sort((x, y) => familyOf(x.m.id) - familyOf(y.m.id) || x.i - y.i).map((x) => x.m);
  if (!pool.length) return null;
  const free = pool.find((m) => !used.has(plainId(m.id)));
  return free ? follow(free) : follow(pool[0], false);
}

export function writerModelsOf(workflowId, { limit = 10 } = {}) {
  getDb();
  const rows = prepare(`SELECT pipeline_id FROM wf_test_tries WHERE workflow_id = ? AND status IN ('passed', 'failed') AND mock = 0
      AND pipeline_id IS NOT NULL ORDER BY id DESC LIMIT ?`).all(workflowId, limit);
  const out = new Set();
  for (const r of rows) {
    const row = findPipelineRowById(r.pipeline_id);
    let stepper = null;
    try { stepper = row && row.stepper ? JSON.parse(row.stepper) : null; } catch { stepper = null; }
    if (stepper) manifestModels(stepper, out);
  }
  return out;
}

const FOLLOWED_TTL_MS = 10_000;
const followedMemo = new Map();
export function _resetFollowedJudgeForTests() { followedMemo.clear(); }

export function followedJudge(workflowId, { catalog, writers, fresh = false } = {}) {
  const key = `${workflowId}|${roleAuthState()}`;
  const hit = followedMemo.get(key);
  if (!fresh && hit && Date.now() - hit.at < FOLLOWED_TTL_MS) return hit.value;
  const rows = catalog ?? listModelsNow();
  const pick = resolveJobModel('workflowTestJudge', { engine: 'claude' });
  const deep = pick.source === 'role' || pick.source === 'worca-default' ? pick.model : null;
  const models = claudeModels(rows);
  let w = writers;
  if (w === undefined) { try { w = writerModelsOf(workflowId); } catch { w = new Set(); } }
  const hidden = deep && !models.some((m) => plainId(m.id) === plainId(deep))
    ? claudeModels((Array.isArray(rows) ? rows : []).filter((m) => m && plainId(m.id) === plainId(deep)).map((m) => ({ ...m, hidden: false }))) : [];
  const suggested = suggestJudgeModel([...hidden, ...models], w, { deep });
  let refusal = null;
  if (!suggested) {
    const reason = pick.refusal ? (roleAuthState() === 'signed-out' ? 'signed-out' : 'no-default-here') : deep ? 'not-ready' : 'no-default-here';
    refusal = { code: 'model-role-unset', role: 'deep', message: roleUnsetMessage({ job: 'workflowTestJudge', role: 'deep', engine: 'claude', reason, model: deep }) };
  }
  const readyIds = new Set([...hidden, ...models].filter((m) => m.ready !== false).map((m) => plainId(m.id)));
  const value = { model: suggested ? suggested.id : null, suggested, refusal, readyIds };
  followedMemo.set(key, { at: Date.now(), value });
  return value;
}

export function judgeModelOfExample(ex, { last = lastJudgeModel } = {}) {
  if (!ex) return null;
  if (ex.judge && typeof ex.judge.model === 'string' && ex.judge.model) return ex.judge.model;
  const criteria = Array.isArray(ex.criteria) ? ex.criteria : [];
  if (!criteria.some((c) => String(c && typeof c === 'object' ? c.text : c || '').trim())) return null;
  const followed = followedJudge(ex.workflowId);
  let kept = null;
  if (ex.id != null) { try { kept = last(ex.workflowId, ex.id); } catch { kept = null; } }
  if (kept && followed.readyIds && followed.readyIds.has(plainId(kept))) return kept;
  return followed.model;
}

export async function judgeModelsView(workflowId, { catalog = () => listModels() } = {}) {
  try { await claudeAuthForRoles(); } catch {}
  const rows = await catalog();
  const models = claudeModels(rows);
  const f = followedJudge(workflowId, { fresh: true, catalog: rows });
  return { models, suggested: f.suggested, refusal: f.refusal };
}

export async function checkJudgeModel(model, { catalog = () => listModels() } = {}) {
  const rows = await catalog();
  if (!(Array.isArray(rows) ? rows : []).some((m) => m && m.id === model && typeof m.id === 'string' && runsOn(m, 'claude'))) {
    throw testError('pick one of the AI models in the list to check your criteria', 'BAD_REQUEST');
  }
}

export async function withJudgeModel(workflowId, fields, was = null, { catalog = () => listModels() } = {}) {
  if (fields.judge && fields.judge.model) await checkJudgeModel(fields.judge.model, { catalog });
  return fields;
}
