import { isAbsolute, relative, resolve, sep } from 'node:path';
import { realOnDisk } from '../core/fs-scope.mjs';
import { normalizeRunPlan } from '../core/run-plan.mjs';
import { RUN_PLAN_ERRORS as E } from '../shared/plan-input.mjs';

export const PLAN_FLAGS_BOTH = 'Give --plan or --plan-run, not both.';

const given = (v) => v !== undefined && v !== null && v !== false;

function inside(root, abs) {
  const rel = relative(root, abs);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return rel.split(sep).join('/');
}

export function planFromFlags(flags, { projectDir, cwd }) {
  const file = flags ? flags.plan : undefined;
  const ref = flags ? flags.planRun : undefined;
  if (given(file) && given(ref)) return { error: PLAN_FLAGS_BOTH };
  let raw = null;
  if (given(file)) {
    const abs = resolve(cwd, String(file));
    const rel = inside(resolve(projectDir), abs) ?? inside(realOnDisk(projectDir), realOnDisk(abs));
    if (rel === null) return { error: E.filePath };
    raw = { file: rel };
  } else if (given(ref)) {
    const [run, ...path] = String(ref).split(':');
    raw = { artifact: { run, path: path.join(':') } };
  } else {
    return { plan: null };
  }
  const n = normalizeRunPlan(raw);
  return n.ok ? { plan: n.plan } : { error: n.error };
}
