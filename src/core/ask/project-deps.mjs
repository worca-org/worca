import { createProject, addProjectFolder, ProjectAddError } from '../project-create.mjs';
import { createProjectChangeValidator } from './project-proposal.mjs';
import { isHardenedBox } from '../security-posture.mjs';
import { validateSandboxConfig } from './env-proposal.mjs';

export const validateProjectProposal = createProjectChangeValidator({
  createProject: (i) => createProject(i),
  addProjectFolder: (i) => addProjectFolder(i),
  hardened: () => isHardenedBox(),
  sandbox: (i) => validateSandboxConfig(i),
});

export async function applyProjectChange(card, io = {}) {
  const ch = (card && card.change) || {};
  const useGit = ch.useGit === true;
  if (ch.kind === 'create') {
    const { project } = await (io.createProject || createProject)({ name: ch.name, useGit });
    return { ok: true, project };
  }
  if (ch.kind === 'add') {
    const { project } = await (io.addProjectFolder || addProjectFolder)({ name: ch.name, path: ch.path, useGit });
    return { ok: true, project };
  }
  throw new ProjectAddError('INVALID', 'kind must be "create" or "add"');
}

export function defaultProjectDeps() {
  return {
    projectChanges: {
      validateChange: createProjectChangeValidator({ createProject: (i) => createProject(i), addProjectFolder: (i) => addProjectFolder(i),
        hardened: () => isHardenedBox(), sandbox: (i) => validateSandboxConfig(i) }),
    },
  };
}
