import { basename } from 'node:path';
import { listProjects, worcaHome } from '../projects.mjs';
import { readProjectActions, writeProjectActions, readActionsMeta } from '../config.mjs';
import { readWorkspace, listWorkspaces, readWorkspaceStacks, updateWorkspaceStacks, workspaceMembers } from '../workspaces.mjs';
import { normalizeStacks, memberAliases } from '../actions/model.mjs';
import { readActionsState, actionsStateFile } from '../actions/registry.mjs';
import { membersOfRow, checkoutPathFor } from '../checkout.mjs';
import { checkoutRecordsFor, retainedWorkFor } from '../runs/run-state.mjs';
import { findPipelineRowById } from '../runs/run-rows.mjs';
import { projectKey as projectKeyOf } from '../store.mjs';
import { gitAvailable, GIT_MISSING } from '../git-available.mjs';
import { defDigest } from '../mcp/definitions.mjs';
import { createActionsChangeValidator } from './actions-proposal.mjs';
import { redactAskText } from './redact.mjs';
import { ENDED_SET } from '../../shared/run-status.mjs';

const ACTIVE = new Set(['starting', 'running', 'ready']);

async function registeredProject(key) {
  return ((await listProjects()) || []).find((p) => p && p.key === key) || null;
}

async function stacksUsing(key) {
  const out = [];
  for (const ws of await listWorkspaces()) {
    if (!(ws.projectPaths || []).some((p) => projectKeyOf(p) === key)) continue;
    for (const s of readWorkspaceStacks(ws.id)) {
      const ids = s.steps.filter((st) => st.member === key).map((st) => st.action);
      if (ids.length) out.push({ workspaceId: ws.id, workspaceName: ws.name, stackId: s.id, label: s.label, actions: [...new Set(ids)] });
    }
  }
  return out;
}

export const validateActionsChange = createActionsChangeValidator({
  listProjects,
  readProjectActions,
  readWorkspace,
  workspaceMembers,
  readWorkspaceStacks,
  stacksUsing,
  redact: redactAskText,
});

function stateInstances() {
  return readActionsState(actionsStateFile(worcaHome()));
}

async function projectActions(key) {
  const p = await registeredProject(key);
  if (!p) return null;
  const cfg = readProjectActions(key);
  return { projectKey: key, projectName: p.name || basename(p.path), ...cfg,
    lastSetupMs: readActionsMeta(key).lastSetupMs || null, stacksUsingIt: await stacksUsing(key) };
}

async function workspaceStacks(id) {
  const ws = await readWorkspace(id);
  const members = ws ? await workspaceMembers(id) : null;
  if (!ws || !members) return null;
  const aliases = memberAliases(members);
  return { workspaceId: ws.id, workspaceName: ws.name, stacks: readWorkspaceStacks(id),
    members: members.map((m) => ({ projectKey: m.projectKey, name: m.name, alias: aliases[m.projectKey],
      actions: readProjectActions(m.projectKey).actions.map(({ id: aid, label, kind }) => ({ id: aid, label, kind })) })) };
}

export function checkoutBlocked(row) {
  if (!gitAvailable()) return GIT_MISSING.message;
  if (row.archived_at) return 'the run is archived';
  if (!ENDED_SET.has(row.status)) return 'Check out is available once the run has finished';
  if (retainedWorkFor(row)) return 'the run kept uncommitted work in its worktree; recover or discard it first';
  return null;
}

function runCheckout(row) {
  const rec = checkoutRecordsFor(row);
  const { serverRunning, instances } = stateInstances();
  const members = membersOfRow(row).map((m) => {
    const cfg = readProjectActions(m.projectKey);
    const c = rec?.members.find((x) => x.projectKey === m.projectKey) || null;
    return {
      projectKey: m.projectKey, projectName: m.projectName, branch: m.br?.feature || null,
      state: !m.br?.feature ? 'no-branch' : c ? 'checked-out' : 'not-checked-out',
      worktreeDir: c ? c.worktreeDir : (m.projectDir ? checkoutPathFor(row, m) : null),
      checkout: c ? { at: c.at, policy: c.policy, setup: c.setup } : null,
      setup: cfg.setup,
      actions: cfg.actions.map(({ id, label, kind, openUrl }) => ({ id, label, kind, openUrl })),
    };
  });
  const ws = row.target === 'workspace' && row.workspace_key ? String(row.workspace_key).replace(/^workspaces\//, '') : null;
  return {
    runId: row.id, runStatus: row.status, checkoutBlocked: checkoutBlocked(row),
    members, stacks: ws ? readWorkspaceStacks(ws) : [],
    serverRunning, instances: instances.filter((s) => s.runId === row.id),
  };
}

function runningActions() {
  const { serverRunning, instances } = stateInstances();
  const titles = new Map();
  return {
    serverRunning,
    instances: instances.filter((s) => ACTIVE.has(s.status)).map((s) => {
      if (!titles.has(s.runId)) titles.set(s.runId, findPipelineRowById(s.runId) || null);
      const row = titles.get(s.runId);
      return { ...s, runTitle: row?.title || null, projectKey: row && row.target !== 'workspace' ? row.project_key : null,
        workspaceId: row && row.target === 'workspace' && row.workspace_key ? String(row.workspace_key).replace(/^workspaces\//, '') : null };
    }),
  };
}

export async function applyActionsChange(card, io = {}) {
  const c = card.change || {};
  // Why: Await nothing between this check and the write: a change saved meanwhile would be undone.
  const unchanged = (stored, what) => {
    if (c.expect !== undefined && defDigest(stored) !== c.expect) throw Object.assign(new Error(`${what} changed since this card was made; ask the chat again`), { code: 'STALE' });
  };
  if (card.kind === 'project') {
    unchanged(readProjectActions(c.projectKey), `the actions of ${card.projectName || c.projectKey}`);
    const next = (io.writeProject ?? writeProjectActions)(c.projectKey, c.config || {});
    const n = next.actions.length;
    return { ok: true, projectKey: c.projectKey, detail: `${n} action${n === 1 ? '' : 's'}${next.setup ? ' and a setup command' : ''} saved` };
  }
  if (card.kind === 'stacks') {
    const members = await (io.members ?? workspaceMembers)(c.workspaceId);
    if (!members) throw Object.assign(new Error('workspace not found'), { code: 'NOT_FOUND' });
    const memberActions = Object.fromEntries(members.map((m) => [m.projectKey, readProjectActions(m.projectKey).actions.map(({ id, kind }) => ({ id, kind }))]));
    const { stacks } = normalizeStacks({ stacks: c.stacks || [] }, { memberActions });
    unchanged(readWorkspaceStacks(c.workspaceId), `the stacks of ${card.workspaceName || c.workspaceId}`);
    const saved = await (io.writeStacks ?? updateWorkspaceStacks)(c.workspaceId, stacks);
    return { ok: true, workspaceId: c.workspaceId, detail: `${saved.length} stack${saved.length === 1 ? '' : 's'} saved` };
  }
  throw new Error(`unknown actions change kind "${card.kind}"`);
}

export function defaultActionsDeps() {
  return { actions: { projectActions, workspaceStacks, runCheckout, runningActions, validateChange: validateActionsChange } };
}
