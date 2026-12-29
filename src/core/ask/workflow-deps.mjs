import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { loadAgentRegistry } from '../agent-registry.mjs';
import { loadScriptRegistry } from '../script-registry.mjs';
import { listProjects, worcaHome } from '../projects.mjs';
import { readWorkspace, workspaceMembers } from '../workspaces.mjs';
import { listModels, resolveRunConfig } from '../config.mjs';
import { mockEnabled } from '../claude-runner.mjs';
import { assembleShape, ShapeError, cleanText, normalizeShape } from '../../shared/graph/assemble.mjs';
import { fingerprintProject, fingerprintWorkspace } from '../auto/fingerprint.mjs';
import { classifyTask, checkShapeModels, ClassifierError, AUTO_SKIPPED_AGENTS } from '../auto/classify.mjs';
import { autoCandidates, findEquivalentWorkflow } from '../auto/match.mjs';
import { openRepoLook, openWorkspaceRepoLook } from '../auto/repo-look.mjs';
import { buildProposal, remapTunables } from '../auto/proposal.mjs';
import { resolveAutoModel } from '../auto/model.mjs';
import { ASK_LIMITS } from './limits.mjs';
import { modelForJob, JobModelRefusal } from '../model-roles.mjs';
import { runsOn } from '../../shared/connections.mjs';
import { lockedChatEngine } from '../model-env.mjs';
import { chatDescriptor } from '../engines/chat.mjs';
import { textJobsOff } from '../helper-call/profiles.mjs';
import { engineLabel } from '../../shared/engine-switch.mjs';
import { chatModelRates } from './chat-price.mjs';
import { quotable } from './card-event-text.mjs';

const TUNABLE_KEYS = ['model', 'effort', 'fanOut', 'askQuestions'];
const flat = (v, max) => cleanText(v, max);

export async function projectByKey(key) {
  if (typeof key !== 'string' || !key) return null;
  const rows = await listProjects();
  const p = rows.find((x) => x && x.key === key);
  return p ? { key: p.key, name: p.name || '', path: p.path } : null;
}

export async function workspaceTarget(id) {
  if (typeof id !== 'string' || !id) return null;
  const ws = await readWorkspace(id);
  if (!ws) return null;
  const members = ((await workspaceMembers(id)) || [])
    .map((m) => ({ projectKey: m.projectKey, projectName: m.name, projectDir: m.projectDir }))
    .sort((a, b) => (a.projectKey < b.projectKey ? -1 : a.projectKey > b.projectKey ? 1 : 0));
  return { id: ws.id, name: ws.name || ws.id, description: ws.description || '', members };
}

export function proposalSummary(proposal) {
  const nodes = proposal?.manifest?.graph?.nodes || [];
  const wires = proposal?.manifest?.graph?.wires || [];
  const labelOf = (id) => nodes.find((n) => n.id === id)?.label || id;
  const stages = (proposal?.order || []).map((id) => {
    const n = proposal.nodes?.[id] || {};
    const tune = [n.model, n.effort].filter(Boolean).join(' · ');
    return `${n.label || labelOf(id)}${tune ? ` (${tune})` : ''}${n.fanOut ? ' ⤴' : ''}`;
  });
  const loops = wires.filter((w) => w.loop && Number.isInteger(w.maxCycles)).map((w) => `${labelOf(w.from.node)} → ${labelOf(w.to.node)} (max ${w.maxCycles} cycles)`);
  return `stages: ${stages.join(' → ')}${loops.length ? `; loops: ${loops.join(', ')}` : ''}`;
}

export function applyTunables(template, tunables = {}) {
  return {
    ...template,
    nodes: (template.nodes || []).map((n) => {
      const t = tunables && tunables[n.id];
      if (!t || n.kind !== 'agent') return n;
      const config = { ...(n.config || {}) };
      for (const k of TUNABLE_KEYS) {
        if (t[k] === undefined) continue;
        if (t[k] === '') delete config[k]; else config[k] = t[k];
      }
      return { ...n, config };
    }),
  };
}

function dropUnknownModels(shape, models) {
  const issues = checkShapeModels(shape, models);
  if (!issues.length) return [];
  const warnings = [];
  const units = (s) => (Array.isArray(s.parallel) ? s.parallel : [s]);
  for (const st of shape.stages.flatMap(units)) {
    const hit = issues.filter((i) => i.stageId === st.id);
    if (!hit.length) continue;
    const t = st.tunables || st;
    delete t.model; delete t.effort;
    warnings.push(`stage ${st.id}: ${hit.map((i) => i.message.replace(/^stage "[^"]*": /, '')).join('; ')} — dropped`);
  }
  return warnings;
}

export function modelsOfEngine(all, engine) {
  const want = engine || 'claude';
  return (Array.isArray(all) ? all : []).filter((m) => m && runsOn(m, want));
}

export async function revalidateWorkflowProposal({ shape, projectKey = null, workspaceId = null, warnings = [], costUsd = 0, fingerprint = '', models = null, registry = null, engine = null }) {
  const reg = registry || loadAgentRegistry();
  const scripts = loadScriptRegistry({ agentKeys: Object.keys(reg) });
  const catalog = models || modelsOfEngine(await listModels(''), engine);
  const built = assembleShape(shape, { registry: reg, scripts, humanInLoop: true });
  const match = findEquivalentWorkflow(built.template, await autoCandidates());
  const ws = workspaceId ? await workspaceTarget(workspaceId) : null;
  const project = ws ? null : await projectByKey(projectKey);
  const overridesDir = ws ? (ws.members[0] && ws.members[0].projectDir) : (project && project.path);
  let template = built.template;
  let tunables = built.tunables;
  let ignoredProjectOverrides = false;
  if (match) {
    tunables = remapTunables(tunables, match.nodeMap);
    template = match.candidate;
    if (overridesDir) {
      try {
        const rc = await resolveRunConfig(overridesDir, match.candidate.id);
        ignoredProjectOverrides = Object.keys(rc?.nodes || {}).length > 0 || Object.keys(rc?.wires || {}).length > 0;
      } catch { ignoredProjectOverrides = false; }
    }
  }
  const proposal = buildProposal({
    round: 1, shape: built.shape, template,
    match: match ? { id: match.candidate.id, name: match.candidate.name } : null,
    tunables, registry: reg, scripts, models: catalog,
    warnings: [...(warnings || []), ...built.warnings], costUsd, fingerprint, ignoredProjectOverrides,
    isWorkspace: !!ws, members: ws ? ws.members.map((m) => m.projectName) : [],
  });
  return {
    proposal, template, match: proposal.match, tunables, shape: built.shape, summary: proposalSummary(proposal), project,
    workspace: ws ? { id: ws.id, name: ws.name, members: ws.members.map((m) => m.projectName) } : null,
  };
}

const eventName = (name) => quotable(flat(name, 60));
export function workflowEventPrompt({ cardId, state, workflowId = null, name = '', thenRun = false, projectKey = '', workspaceId = '' }) {
  const tgt = workspaceId ? `workspace=${flat(workspaceId, 120)}` : projectKey ? `project=${flat(projectKey, 120)}` : 'no target';
  if (state === 'declined') return `[worca event] workflow card ${cardId} declined; ${tgt}`;
  return `[worca event] workflow card ${cardId} saved as ${flat(workflowId, 120)} "${eventName(name)}"; thenRun=${thenRun ? 'true' : 'false'}; ${tgt}`;
}

export function workflowNoticeText({ state, name = '', matched = false, thenRun = false }) {
  const n = flat(name, 60);
  if (state === 'declined') return `Workflow "${n}" declined`;
  const head = matched ? `Using your saved workflow "${n}"` : `Workflow "${n}" saved`;
  return thenRun ? `${head} · Auto will propose a run next` : head;
}

export function defaultWorkflowDeps({ threadId = null, signal = null, classify = classifyTask, env = process.env } = {}) {
  const bundleSignal = signal;
  const chatEngine = env && lockedChatEngine(env.WORCA_ASK_ENGINE) ? env.WORCA_ASK_ENGINE : null;
  const chatModel = chatEngine && typeof env.WORCA_ASK_MODEL === 'string' ? env.WORCA_ASK_MODEL : '';
  return {
    workflow: {
      async propose({ mode, task = '', shape = null, name = '', projectKey = '', workspaceId = '', note = '', thenRun = false, signal = null }) {
        if (projectKey && workspaceId) throw new Error('give projectKey or workspaceId, not both');
        const ws = workspaceId ? await workspaceTarget(workspaceId) : null;
        if (workspaceId && !ws) throw new Error(`unknown workspace "${flat(workspaceId, 120)}" — list_projects names the workspaces`);
        const project = ws ? null : await projectByKey(projectKey);
        if (!ws && !project) throw new Error(`unknown projectKey "${flat(projectKey, 120)}" — call list_projects`);
        const target = ws
          ? { workspaceId: ws.id, workspaceName: flat(ws.name, 120), projectKey: null, projectName: null }
          : { projectKey: project.key, projectName: flat(project.name, 120), workspaceId: null, workspaceName: null };
        const registry = Object.fromEntries(Object.entries(loadAgentRegistry()).filter(([k]) => !AUTO_SKIPPED_AGENTS.has(k)));
        const all = await listModels('');
        const models = modelsOfEngine(all, chatEngine);
        const fingerprint = ws
          ? await fingerprintWorkspace(ws.members, { name: ws.name, description: ws.description })
          : await fingerprintProject(project.path);
        const warnings = [];
        let picked;
        let costUsd = 0;
        let r;
        if (mode === 'task') {
          if (chatEngine && textJobsOff(chatEngine)) throw new Error(`${engineLabel(chatEngine)} cannot classify a task into a workflow. Describe the workflow yourself, or switch engine.`);
          const cwd = join(worcaHome(), 'tmp', 'ask');
          await mkdir(cwd, { recursive: true });
          const pick = await modelForJob('classifier', { engine: chatEngine || 'claude',
            scope: ws ? { workspace: true } : project?.path ? { projectDir: project.path } : null, runModel: chatModel || null });
          const classifierModel = chatEngine ? (pick.model || undefined) : resolveAutoModel(models, { pick });
          if (!classifierModel && pick.refusal && !mockEnabled({})) throw new JobModelRefusal(pick.refusal);
          const classifierEffort = (classifierModel ? String(classifierModel).toLowerCase() === String(pick.model || '').toLowerCase()
            : pick.source === 'cli-decides') ? pick.effort : undefined;
          const look = mockEnabled({}) || chatEngine ? null : ws
            ? await openWorkspaceRepoLook(ws.members, cwd, { signal: signal || bundleSignal })
            : await openRepoLook(project.path, cwd, { signal: signal || bundleSignal });
          const input = {
            taskText: String(task).slice(0, ASK_LIMITS.workflowTaskMaxChars), extras: [], fingerprint, models, registry, domain: 'coding',
            humanInLoop: true, feedback: [], priorShape: null, model: classifierModel,
            ...(classifierEffort ? { effort: classifierEffort } : {}),
            ...(chatEngine ? { engine: chatEngine, askLockdown: true, rates: chatModelRates(chatDescriptor(chatEngine), pick.model) } : {}),
            cwd: look ? look.cwd : cwd, repoLook: !!look,
            mock: mockEnabled({}), signal: signal || bundleSignal,
            ...(ws ? { workspace: {
              name: ws.name,
              members: ws.members.map((m) => ({ projectKey: m.projectKey, projectName: m.projectName,
                checkout: look && look.members.includes(m.projectKey) ? `./repos/${m.projectKey}` : null })),
            } } : {}),
          };
          const spent = (err) => ({
            ok: false, mode, ...target,
            error: flat(err && err.message ? err.message : String(err), 300), costUsd: Math.round((costUsd + (Number(err && err.costUsd) || 0)) * 1e6) / 1e6,
          });
          try {
            let classified;
            try { classified = await classify(input); }
            catch (err) { if (err instanceof ClassifierError) return spent(err); throw err; }
            costUsd += Number(classified.costUsd) || 0;
            warnings.push(...(classified.warnings || []));
            picked = name ? { ...classified.shape, name } : classified.shape;
            try {
              r = await revalidateWorkflowProposal({ shape: picked, projectKey: target.projectKey, workspaceId: target.workspaceId, warnings, costUsd, fingerprint, models, registry });
            } catch (err) {
              if (!(err instanceof ShapeError)) throw err;
              let again;
              try {
                again = await classify({ ...input, priorShape: classified.shape,
                  feedback: [`The previous shape could not be assembled: ${err.issues.map((i) => i.message).join('; ')}. Fix it and reply with the full shape.`] });
              } catch (e2) { if (e2 instanceof ClassifierError) return spent(e2); throw e2; }
              costUsd += Number(again.costUsd) || 0;
              warnings.push(...(again.warnings || []));
              picked = name ? { ...again.shape, name } : again.shape;
              try {
                r = await revalidateWorkflowProposal({ shape: picked, projectKey: target.projectKey, workspaceId: target.workspaceId, warnings, costUsd, fingerprint, models, registry });
              } catch (e3) { if (e3 instanceof ShapeError) return spent(e3); throw e3; }
            }
          } finally {
            if (look) await look.close();
          }
        } else {
          picked = normalizeShape(name ? { ...shape, name } : shape);
          warnings.push(...dropUnknownModels(picked, models));
          r = await revalidateWorkflowProposal({ shape: picked, projectKey: target.projectKey, workspaceId: target.workspaceId, warnings, costUsd, fingerprint, models, registry });
        }
        return {
          ok: true, mode, ...target,
          name: r.proposal.name, match: r.match, warnings: r.proposal.warnings, summary: r.summary,
          shape: r.shape, costUsd: r.proposal.costUsd, fingerprint, note: flat(note, ASK_LIMITS.workflowNoteMaxChars), thenRun: thenRun === true,
        };
      },
      revalidate: revalidateWorkflowProposal,
    },
  };
}
