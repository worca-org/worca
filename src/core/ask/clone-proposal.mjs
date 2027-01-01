import { planClone, CloneError } from '../clone-project.mjs';
import { isAzureHost } from '../../shared/azure-remote.mjs';
import { isBitbucketHost } from '../../shared/bitbucket-remote.mjs';
import { FORGE_LABEL } from '../forge.mjs';
import { familyCredentialsOf } from '../gitea-family-credentials.mjs';
import { isBitbucketServerHost } from '../bitbucket-server-credentials.mjs';
import { clip, eventText, cardEventPrompt, cardNoticeText } from './card-event-text.mjs';

const str = (v) => (typeof v === 'string' ? v.trim() : '');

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
  const fam = familyCredentialsOf(host);
  if (fam) {
    const name = FORGE_LABEL[fam.forge];
    if (fam.mode === 'split') return `the ${name} read token (${fam.tokenName.replace('_TOKEN', '_READ_TOKEN')})`;
    if (fam.mode === 'single') return `the ${name} token (${fam.tokenName})`;
    return `none (${name}: set ${fam.tokenName}): public repositories only`;
  }
  if (host !== 'github.com') return `none (${host} is not GitHub): public repositories only`;
  if (asPerson) return `your own GitHub account if you connected it on the key page (the clone is then visible to everyone on this worca); otherwise ${hostCredentialLabel(mode, { host, appId })}`;
  if (mode === 'app') return `GitHub App${appId ? ` ${appId}` : ''} (a read-only token for this clone)`;
  if (mode === 'split') return 'the read token (WORCA_GH_READ_TOKEN)';
  if (mode === 'single') return 'the deployment token (GH_TOKEN)';
  return 'none: public repositories only';
}
export const githubLabel = hostCredentialLabel;

export function createCloneValidator(r) {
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

export function cloneEventPrompt(answer) {
  const p = answer.result?.project;
  const where = p ? `; project ${eventText(p.name, 100)} at ${eventText(p.path, 300)}` : '';
  return cardEventPrompt('clone', answer, { summary: 200, error: 300, code: true, applied: `: cloned and registered${where}` });
}

export const cloneNoticeText = (answer) => cardNoticeText(answer, { summary: 160, verb: 'clone', done: 'Cloned', more: (r) => r?.project?.path });
