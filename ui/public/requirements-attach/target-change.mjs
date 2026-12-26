import { guardScopeChange } from './scope-guard.mjs';

export function createProjectChange({ store, getRunTarget, setRunTarget, getApplied, setSelect, reapply, ask }) {
  return async function changeProject(path) {
    const applied = getApplied();
    const changed = getRunTarget() !== 'project' || path !== applied;
    const outcome = await guardScopeChange({
      store,
      ask,
      skip: () => !changed,
      apply: () => {
        if (getRunTarget() !== 'project') setRunTarget('project');
        setSelect(path);
      },
      revert: () => setSelect(applied),
    });
    if (outcome === 'applied') await reapply();
    return outcome;
  };
}
