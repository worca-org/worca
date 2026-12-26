import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { ASK_LIMITS } from '../shared/forms/catalog.mjs';
import { resolveAnswerSchema } from '../shared/forms/schema.mjs';
import { checkAskData, autoAnswer, collectAnswer, fileRefs } from '../shared/forms/answer.mjs';
import { FORM_SURFACES, MAX_JSON_DEPTH, nestsDeeperThan } from '../shared/forms/form-def.mjs';
import { walkLayout } from '../shared/forms/layout.mjs';
import { isObj } from '../shared/is.mjs';
import { snapshotAskFiles } from './ask-files.mjs';
import { readAskFile } from './protocol.mjs';

export const ASK_FILES_DIR = 'ask-files';

export function askIdToken(id) {
  const token = String(id ?? '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 96);
  return token || 'ask';
}

export async function prepareFormAsk({ agentMeta, payload, cwd, pipelineDir, askId, env = process.env }) {
  const forms = agentMeta?.ask?.forms || {};
  const id = typeof payload?.form === 'string' ? payload.form.trim() : '';
  const def = Object.hasOwn(forms, id) ? forms[id] : null;
  if (!def) {
    const known = Object.keys(forms);
    return { ok: false, errors: [{ path: 'form', code: 'unknown-field',
      message: `unknown form "${id}"; this agent declares ${known.length ? known.join(', ') : 'none'}` }] };
  }
  const data = payload?.data === undefined ? {} : payload.data;
  if (!isObj(def.data) || !isObj(def.answer)) {
    return { ok: false, errors: [{ path: 'form', code: 'unknown-field',
      message: `form "${id}" has no data or answer schema` }] };
  }

  if (nestsDeeperThan(data, MAX_JSON_DEPTH)) {
    return { ok: false, errors: [{ path: 'data', code: 'too-big',
      message: `data is nested deeper than ${MAX_JSON_DEPTH} levels` }] };
  }
  let bytes;
  try {
    bytes = Buffer.byteLength(JSON.stringify(data ?? null) ?? 'null', 'utf8');
  } catch {
    return { ok: false, errors: [{ path: 'data', code: 'type', message: 'data must be JSON-serializable' }] };
  }
  if (bytes > ASK_LIMITS.dataBytes) {
    return { ok: false, errors: [{ path: 'data', code: 'too-big',
      message: `data is ${bytes} bytes; the limit is ${ASK_LIMITS.dataBytes}` }] };
  }

  const shape = checkAskData(def, data);
  if (!shape.ok) return { ok: false, errors: shape.errors };

  const token = askIdToken(askId);
  const refs = fileRefs(def.data, data);
  const { files, errors } = await snapshotAskFiles({
    refs,
    roots: [cwd, pipelineDir].filter(Boolean),
    destDir: join(pipelineDir, ASK_FILES_DIR, token),
  });
  if (errors.length) return { ok: false, errors };

  const ask = {
    kind: 'form',
    askId: token,
    form: id,
    version: Number.isInteger(def.version) ? def.version : 1,
    title: typeof def.title === 'string' && def.title.trim() ? def.title.trim() : id,
    surface: FORM_SURFACES.includes(def.surface) ? def.surface : 'any',
    data,
    layout: Array.isArray(def.layout) ? def.layout : [],
    answerSchema: resolveAnswerSchema(def.answer, data),
    fileRefs: refs.map((r) => ({ path: r.path, rel: r.rel })),
    files,
  };
  const autoValues = autoAnswer(def, data);
  const secrets = applyEnvDefaults(ask, autoValues, env);
  return { ok: true, ask, autoValues, secrets };
}

export function applyEnvDefaults(ask, autoValues, env = process.env) {
  const secrets = {};
  ask.layout = JSON.parse(JSON.stringify(ask.layout));
  walkLayout(ask.layout, (raw) => {
    if (!raw || raw.widget !== 'text' || typeof raw.envDefault !== 'string' || typeof raw.field !== 'string') return;
    const value = typeof env?.[raw.envDefault] === 'string' ? env[raw.envDefault] : '';
    if (raw.secret === true) {
      raw.envSet = value !== '';
      secrets[raw.field] = { env: raw.envDefault, value };
      return;
    }
    const prop = ask.answerSchema?.properties?.[raw.field];
    if (value !== '' && prop && prop.default === undefined) {
      prop.default = value;
      autoValues[raw.field] = value;
    }
  });
  return secrets;
}

export function splitSecretAnswers(values, secrets) {
  const out = { ...(values || {}) };
  const held = {};
  for (const [field, { env, value }] of Object.entries(secrets || {})) {
    const typed = typeof out[field] === 'string' ? out[field] : '';
    const effective = typed || value;
    if (effective) held[env] = effective;
    out[field] = typed ? '[typed]' : (value ? `[env:${env}]` : '');
  }
  return { values: out, held };
}

export function formAnswerValidator(ask) {
  const def = { layout: Array.isArray(ask?.layout) ? ask.layout : [] };
  const schema = ask?.answerSchema || { type: 'object', properties: {} };
  const form = ask?.form;
  const version = ask?.version;
  return (payload) => {
    const raw = payload && typeof payload === 'object' && !Array.isArray(payload)
      && payload.values && typeof payload.values === 'object' && !Array.isArray(payload.values)
      ? payload.values
      : null;
    if (!raw) {
      return { ok: false, errors: [{ path: '', code: 'type', message: 'an answer is { values: { … } }' }] };
    }
    if (nestsDeeperThan(raw, MAX_JSON_DEPTH)) {
      return { ok: false, errors: [{ path: '', code: 'too-big', message: `values are nested deeper than ${MAX_JSON_DEPTH} levels` }] };
    }
    const { values, errors } = collectAnswer(def, schema, raw);
    if (errors.length) return { ok: false, errors };
    return { ok: true, payload: { form, version, values } };
  };
}

export function downgradeQuestion({ form, title }) {
  const text = typeof title === 'string' && title.trim() ? title.trim() : String(form || 'form');
  return { id: `form-${askIdToken(form)}`, question: text, options: [], allowFreeText: true };
}

export async function prepareFormWithRepair({ meta, payload, cwd, pipelineDir, askId, file, respawn, report }) {
  let current = payload;
  for (let attempt = 1; ; attempt++) {
    const { form, data } = current;
    const prepared = await prepareFormAsk({ agentMeta: meta, payload: { form, data }, cwd, pipelineDir, askId });
    if (prepared.ok) return { ask: prepared.ask, autoValues: prepared.autoValues, secrets: prepared.secrets || {}, questions: [] };
    await report({ kind: 'refused', form, why: prepared.errors.map((e) => `${e.path ? `${e.path}: ` : ''}${e.message}`).join('; ') });
    const declared = meta?.ask?.forms?.[form];
    if (attempt === 2) {
      await report({ kind: 'downgraded', form });
      return { ask: null, autoValues: null, secrets: {}, questions: [downgradeQuestion({ form, title: declared?.title || '' })] };
    }
    await rm(file, { force: true }).catch(() => {});
    await respawn({ form, errors: prepared.errors, schema: declared?.data || null, file });
    const retry = await readAskFile(file);
    if (retry.kind !== 'form') return { ask: null, autoValues: null, secrets: {}, questions: retry.kind === 'questions' ? retry.questions : [] };
    current = retry;
  }
}

export function formRepairBlock(ctx) {
  const r = ctx && ctx.formRepair;
  if (!r) return '';
  const lines = (Array.isArray(r.errors) ? r.errors : [])
    .map((e) => `- ${e && e.path ? `${e.path}: ` : ''}${(e && e.message) || 'invalid'}`)
    .join('\n');
  return (
    '\n\n## Your form ask was refused\n\n' +
    `Form \`${r.form}\`:\n${lines || '- invalid'}\n\n` +
    (r.schema ? 'data schema:\n```json\n' + JSON.stringify(r.schema, null, 2) + '\n```\n\n' : '') +
    `Write a corrected {"form","data"} to: ${r.file}\n`
  );
}
