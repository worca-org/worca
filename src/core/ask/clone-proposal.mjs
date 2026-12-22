// src/core/ask/clone-proposal.mjs
// The ONE validator behind mcp__worca__propose_clone_project, and the event/notice text of the
// clone card (docs/deploy-railway.md "First project"). Pure: the projects root, the registered
// projects and the GitHub description are injected (clone-deps.mjs binds the real ones), so the
// MCP child validates for the model's self-correction and the parent turn re-validates
// authoritatively and mints the card — the model-proposal.mjs split. Nothing here clones:
// applying the card starts ui/server.mjs's clone job, behind the user's click.
import { planClone, CloneError } from '../clone-project.mjs';
import { isAzureHost } from '../../shared/azure-remote.mjs';
import { isBitbucketHost } from '../../shared/bitbucket-remote.mjs';
import { isBitbucketServerHost } from '../bitbucket-server-credentials.mjs';
import { clip, eventText, cardEventPrompt, cardNoticeText } from './card-event-text.mjs';

const str = (v) => (typeof v === 'string' ? v.trim() : '');

/** How the clone authenticates, in words for the card. `mode` = githubMode(), `adoMode` / `bbMode` / `bbServerMode`
 *  = the Azure / Bitbucket Cloud / Bitbucket Server credential modes. */
export function hostCredentialLabel(mode, { host = 'github.com', appId = null, adoMode = 'none', bbMode = 'none', bbServerMode = 'none', asPerson = null } = {}) {
  if (isAzureHost(host)) {
    if (adoMode === 'split') return 'the Azure DevOps read token (WORCA_ADO_READ_TOKEN)';
    if (adoMode === 'single') return 'the Azure DevOps token (WORCA_ADO_TOKEN)';
    return 'none (Azure DevOps: set WORCA_ADO_TOKEN): public repositories only';
  }
  if (isBitbucketHost(host)) {
    if (bbMode === 'split') return 'the Bitbucket read token (WORCA_BB_READ_TOKEN)';
    if (bbMode === 'single') return 'the Bitbucket token (WORCA_BB_TOKEN)';
    return 'none (Bitbucket: set WORCA_BB_TOKEN): public repositories only';
  }
  if (isBitbucketServerHost(host)) {
    if (bbServerMode === 'split') return 'the Bitbucket Server read token (WORCA_BB_SERVER_READ_TOKEN)';
    if (bbServerMode === 'single') return 'the Bitbucket Server token (WORCA_BB_SERVER_TOKEN)';
    return 'none (Bitbucket Server: set WORCA_BB_SERVER_HOSTS + WORCA_BB_SERVER_TOKEN): public repositories only';
  }
  if (host !== 'github.com') return `none (${host} is not GitHub): public repositories only`;
  // "Push as me" (WORCA_GH_AS_PERSON): the person's own GitHub when they connected it on the key page.
  if (asPerson) return `your own GitHub account if you connected it on the key page (the clone is then visible to everyone on this worca); otherwise ${hostCredentialLabel(mode, { host, appId })}`;
  if (mode === 'app') return `GitHub App${appId ? ` ${appId}` : ''} (a read-only token for this clone)`;
  if (mode === 'split') return 'the read token (WORCA_GH_READ_TOKEN)';
  if (mode === 'single') return 'the deployment token (GH_TOKEN)';
  return 'none: public repositories only';
}
/** @deprecated name kept for existing imports. */
export const githubLabel = hostCredentialLabel;

/**
 * @param {object} r
 * @param {() => string} r.projectsRoot         the effective projects folder
 * @param {() => Promise<Array>} r.listProjects registered projects ({name, path})
 * @param {object} [r.env]                      for WORCA_CLONE_ALLOW
 * @param {(host:string) => string|null} [r.github]  the card's GitHub line (null in the MCP child)
 * @param {(p:string) => boolean} [r.exists]
 */
export function createCloneValidator(r) {
  /** @returns {Promise<{ok:true, card:object}|{ok:false, errors:string[]}>} */
  return async function validateCloneProposal(input) {
    const inp = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    let plan;
    try {
      plan = planClone({ url: inp.url, branch: str(inp.branch) || null, name: str(inp.name) || null },
        { projectsRoot: r.projectsRoot(), env: r.env || process.env, ...(r.exists ? { exists: r.exists } : {}) });
    } catch (err) {
      return { ok: false, errors: [err instanceof CloneError ? err.message : String(err && err.message ? err.message : err)] };
    }
    const projects = await r.listProjects();
    if ((projects || []).some((p) => p && typeof p.name === 'string' && p.name.toLowerCase() === plan.name.toLowerCase())) {
      return { ok: false, errors: [`a project named "${plan.name}" already exists — pass another name`] };
    }
    const note = clip(str(inp.note), 200);
    const github = typeof r.github === 'function' ? r.github(plan.host) : null;
    return { ok: true, card: {
      type: 'clone', kind: 'clone',
      summary: `Clone ${plan.owner}/${plan.repo} as project ${plan.name}`,
      url: plan.url, branch: plan.branch, name: plan.name, dir: plan.dir,
      ...(github ? { github } : {}),
      ...(note ? { note } : {}),
      change: { url: plan.url, branch: plan.branch, name: plan.name },
    } };
  };
}

/** `[worca event] …` — the synthetic turn's prompt after the user acted on a clone card, or its clone ended. */
export function cloneEventPrompt(answer) {
  const p = answer.result?.project;
  const where = p ? `; project ${eventText(p.name, 100)} at ${eventText(p.path, 300)}` : '';
  return cardEventPrompt('clone', answer, { summary: 200, error: 300, code: true, applied: `: cloned and registered${where}` });
}

/** The user-row notice above the event turn. */
export const cloneNoticeText = (answer) => cardNoticeText(answer, { summary: 160, verb: 'clone', done: 'Cloned', more: (r) => r?.project?.path });
