import { getProjectsRoot } from '../settings.mjs';
import { listProjects } from '../projects.mjs';
import { githubMode } from '../deployment.mjs';
import { asPersonMode } from '../github-credentials.mjs';
import { readAzureCredentials } from '../azure-credentials.mjs';
import { readBitbucketCredentials } from '../bitbucket-credentials.mjs';
import { readBitbucketServerCredentials } from '../bitbucket-server-credentials.mjs';
import { createCloneValidator, hostCredentialLabel } from './clone-proposal.mjs';

export const validateCloneProposal = createCloneValidator({
  projectsRoot: () => getProjectsRoot(),
  listProjects: () => listProjects(),
  github: (host) => hostCredentialLabel(githubMode(process.env), { host, appId: (process.env.WORCA_GH_APP_ID || '').trim() || null, adoMode: readAzureCredentials().mode, bbMode: readBitbucketCredentials().mode, bbServerMode: readBitbucketServerCredentials().mode, asPerson: asPersonMode(process.env) }),
});

export function defaultCloneDeps() {
  return {
    clones: {
      validateChange: createCloneValidator({ projectsRoot: () => getProjectsRoot(), listProjects: () => listProjects() }),
    },
  };
}
