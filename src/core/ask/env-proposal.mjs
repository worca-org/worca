import { normalizeEnvSpec } from '../exec-env/env-spec.mjs';
import { listExecBackends, getExecBackend } from '../exec-env/registry.mjs';
import { readProjectExecEnv } from '../config.mjs';
import { listProjects } from '../projects.mjs';
import { setProjectEnvSpec, clearProjectEnvSpec, setProjectBackendConfig } from '../exec-env/project-env.mjs';
import { clip, cardEventPrompt, cardNoticeText } from './card-event-text.mjs';
import { isObj } from '../../shared/is.mjs';

export const ENV_CARD_TYPE = 'environment';
export const ENV_PROPOSAL_TOOLS = Object.freeze(['propose_environment_spec_change', 'propose_environment_build']);

const str = (v) => (typeof v === 'string' ? v.trim() : '');
const toolsText = (s) => (s && Array.isArray(s.tools) && s.tools.length ? s.tools.map((t) => `${t.name} ${t.version}`).join(', ') : 'none');
const aptText = (s) => (s && Array.isArray(s.apt) && s.apt.length ? s.apt.join(', ') : 'none');
const noteOf = (inp) => clip(str(inp.note), 200);

export function createEnvProposalValidators(r = {}) {
  const R = { listProjects, readProjectExecEnv, backends: listExecBackends, ...r };
  async function projectOf(inp) {
    const key = str(inp.projectKey);
    if (!key) return { error: 'projectKey is required (list_projects gives it), or pin the project as the chat\'s scope' };
    const p = (await R.listProjects()).find((x) => x && x.key === key);
    if (!p) return { error: `unknown project "${key}"` };
    if (p.vcs && p.vcs !== 'git') return { error: `${p.name || key} is a Folder project: a sandbox takes git projects only, so it has no sandbox environment` };
    let rec;
    try { rec = R.readProjectExecEnv(key); } catch (err) { return { error: String(err && err.message ? err.message : err) }; }
    return { project: p, rec };
  }
  const backendOf = (name, { build = false } = {}) => {
    const all = R.backends();
    const b = name ? all.find((x) => x.name === name) : (build ? all.find((x) => x.capabilities.buildEnvironment) : null);
    if (!b) return { error: name ? `unknown backend "${name}"; one of ${all.map((x) => x.name).join(', ')}` : 'backend is required; one of ' + all.map((x) => x.name).join(', ') };
    return { backend: b };
  };
  const target = (p) => ({ projectKey: p.key, projectName: p.name || p.key });

  async function validateSpecChange(input) {
    const inp = isObj(input) ? input : {};
    const { project, rec, error } = await projectOf(inp);
    if (error) return { ok: false, errors: [error] };
    const before = rec.spec || null;
    if (inp.clear !== undefined && typeof inp.clear !== 'boolean') return { ok: false, errors: ['clear must be true or false'] };
    if (inp.clear === true) {
      if (inp.tools !== undefined || inp.apt !== undefined) return { ok: false, errors: ['clear takes no tools or apt: it removes the whole spec'] };
      if (!before) return { ok: false, errors: [`${project.name || project.key} has no environment spec to clear`] };
      return { ok: true, card: { type: ENV_CARD_TYPE, kind: 'spec', ...target(project), summary: `Clear the environment spec of ${clip(project.name || project.key, 80)}`,
        change: { clear: true, expect: before.hash ?? null }, changes: [{ label: 'Tools', before: toolsText(before), after: 'none' }, { label: 'Apt packages', before: aptText(before), after: 'none' }],
        ...(noteOf(inp) ? { note: noteOf(inp) } : {}) } };
    }
    if (inp.tools === undefined && inp.apt === undefined) return { ok: false, errors: ['give tools and/or apt (the whole new list of each), or clear: true'] };
    let spec;
    try { spec = normalizeEnvSpec({ tools: inp.tools !== undefined ? inp.tools : (before ? before.tools : []), apt: inp.apt !== undefined ? inp.apt : (before ? before.apt : []) }); }
    catch (err) { return { ok: false, errors: [String(err && err.message ? err.message : err)] }; }
    if (before && before.hash === spec.hash) return { ok: false, errors: ['the spec already holds exactly these tools and packages'] };
    const { hash, ...body } = spec;
    return { ok: true, card: { type: ENV_CARD_TYPE, kind: 'spec', ...target(project), summary: `Set the environment spec of ${clip(project.name || project.key, 80)}`,
      change: { clear: false, spec: body, expect: before?.hash ?? null }, changes: [{ label: 'Tools', before: toolsText(before), after: toolsText(spec) }, { label: 'Apt packages', before: aptText(before), after: aptText(spec) }],
      rebuildNote: 'A saved spec changes nothing until its template or image is built again (propose_environment_build).',
      ...(noteOf(inp) ? { note: noteOf(inp) } : {}) } };
  }

  async function validateBuild(input) {
    const inp = isObj(input) ? input : {};
    const { project, rec, error } = await projectOf(inp);
    if (error) return { ok: false, errors: [error] };
    const { backend: b, error: berr } = backendOf(str(inp.backend), { build: true });
    if (berr) return { ok: false, errors: [berr] };
    if (!b.capabilities.buildEnvironment) return { ok: false, errors: [`${b.label} cannot build project environments`] };
    if (!rec.spec) return { ok: false, errors: [`${project.name || project.key} has no environment spec yet: set one first (propose_environment_spec_change)`] };
    const name = typeof b.environmentName === 'function' ? b.environmentName(project.key) : null;
    const build = rec.builds && rec.builds[b.name];
    return { ok: true, card: { type: ENV_CARD_TYPE, kind: 'build', ...target(project), backend: b.name, backendLabel: b.label, noun: b.environmentNoun,
      summary: `Build the ${b.environmentNoun} of ${clip(project.name || project.key, 80)} on ${b.label}`,
      change: { backend: b.name },
      changes: [{ label: `${b.environmentNoun[0].toUpperCase()}${b.environmentNoun.slice(1)}`, before: build && build.name ? build.name : 'none built yet', after: name || 'a new build' },
        { label: 'Tools', before: '', after: toolsText(rec.spec) }, { label: 'Apt packages', before: '', after: aptText(rec.spec) }],
      buildNote: `The build runs on this Worca server, in the background, and uses ${b.title} credit. Runs keep the previous ${b.environmentNoun} until it succeeds.`,
      ...(noteOf(inp) ? { note: noteOf(inp) } : {}) } };
  }

  async function validateSandboxConfig(input) {
    const inp = isObj(input) ? input : {};
    const { project, rec, error } = await projectOf(inp);
    if (error) return { ok: false, errors: [error] };
    const { backend: b, error: berr } = backendOf(str(inp.backend));
    if (berr) return { ok: false, errors: [berr] };
    const fields = new Map((b.projectFields || []).map((f) => [f.key, f]));
    const values = {};
    const asked = { network: 'egress', template: 'template', image: 'image' };
    for (const [k, key] of Object.entries(asked)) {
      if (inp[k] === undefined) continue;
      if (!fields.has(key)) return { ok: false, errors: [`${b.label} has no ${k} setting${fields.size ? ` (it has ${[...fields.keys()].map((x) => (x === 'egress' ? 'network' : x)).join(', ')})` : ''}`] };
      const v = inp[k] === null ? null : str(inp[k]);
      if (v && !fields.get(key).validate(v)) return { ok: false, errors: [`${k}: must be ${fields.get(key).hint}`] };
      values[key] = v || null;
    }
    if (!Object.keys(values).length) return { ok: false, errors: ['give network ("open" | "allow"), and/or the template or image field the backend has'] };
    const cur = (rec.config && rec.config[b.name]) || {};
    const word = (key, v) => (key === 'egress' ? (v === 'allow' ? 'Allow listed hosts only' : 'Open') : v || 'default');
    const changes = Object.entries(values).map(([key, v]) => ({ label: fields.get(key).label, before: word(key, cur[key] ?? null), after: word(key, v) }))
      .filter((c) => c.before !== c.after);
    if (!changes.length) return { ok: false, errors: ['the project already has these sandbox settings'] };
    return { ok: true, card: { type: ENV_CARD_TYPE, kind: 'config', ...target(project), backend: b.name, backendLabel: b.label,
      summary: `Change the ${b.label} settings of ${clip(project.name || project.key, 80)}`, change: { backend: b.name, values }, changes,
      ...(values.egress === 'allow' ? { networkNote: 'Allow reaches only the hosts the operator listed (WORCA_EGRESS_ALLOW); the model relay still works.' } : {}),
      ...(noteOf(inp) ? { note: noteOf(inp) } : {}) } };
  }

  const specHash = (key) => R.readProjectExecEnv(key).spec?.hash ?? null;

  return { validateSpecChange, validateBuild, validateSandboxConfig, specHash };
}

const real = createEnvProposalValidators();
export const validateEnvSpecChange = real.validateSpecChange;
export const validateEnvBuild = real.validateBuild;
export const validateSandboxConfig = real.validateSandboxConfig;
export function validateEnvProposal(name, input, validators = real) {
  if (name === 'propose_environment_spec_change') return validators.validateSpecChange(input);
  if (name === 'propose_environment_build') return validators.validateBuild(input);
  if (name === 'propose_project_change') return validators.validateSandboxConfig(input);
  return Promise.resolve({ ok: false, errors: [`unknown environment tool ${name}`] });
}

export async function applyEnvironmentChange(card, io = {}) {
  const v = io.validators || real;
  const invalid = (r) => Object.assign(new Error((r && r.errors ? r.errors : ['invalid proposal']).join('; ')), { code: 'INVALID' });
  const ch = (card && card.change) || {};
  if (card.kind === 'spec') {
    // Why: Call this right before the write with no await between: a spec saved meanwhile would be overwritten.
    const unchanged = () => {
      if (ch.expect !== undefined && v.specHash(card.projectKey) !== ch.expect) throw Object.assign(new Error(`the environment spec of ${card.projectName || card.projectKey} changed since this card was made; ask the chat again`), { code: 'STALE' });
    };
    if (ch.clear === true) {
      unchanged();
      (io.clearSpec || clearProjectEnvSpec)(card.projectKey);
      return { ok: true, detail: 'The environment spec is cleared. Builds made from it stay until you build again.' };
    }
    const r = await v.validateSpecChange({ projectKey: card.projectKey, tools: ch.spec?.tools ?? [], apt: ch.spec?.apt ?? [] });
    if (!r.ok && !/already holds exactly/.test((r.errors || []).join(' '))) throw invalid(r);
    unchanged();
    (io.setSpec || setProjectEnvSpec)(card.projectKey, ch.spec || {});
    return { ok: true, detail: 'Saved. Build the template or image again to use it.' };
  }
  if (card.kind === 'build') {
    const r = await v.validateBuild({ projectKey: card.projectKey, backend: ch.backend });
    if (!r.ok) throw invalid(r);
    if (typeof io.startBuild !== 'function') throw new Error('environment builds run only in the worca server');
    const job = io.startBuild({ projectKey: card.projectKey, backend: ch.backend });
    return { ok: true, jobId: job && job.id ? job.id : null, detail: `The build started (${job && job.id ? job.id : 'a background job'}). The project page shows its progress.` };
  }
  if (card.kind === 'config') {
    getExecBackend(ch.backend);
    (io.setConfig || setProjectBackendConfig)(card.projectKey, ch.backend, ch.values || {});
    return { ok: true, detail: 'Saved. New runs of the project use it.' };
  }
  throw new Error(`unknown environment change kind "${card && card.kind}"`);
}

export const envEventPrompt = (answer) => cardEventPrompt('environment', answer, { summary: 160, error: 300, detail: 300, code: true });

export const envNoticeText = (answer) => cardNoticeText(answer, { summary: 120 });
