import { WORK_GUIDES } from './guides/work.mjs';
import { BUILD_GUIDES } from './guides/build.mjs';
import { MANAGE_GUIDES } from './guides/manage.mjs';
import { WORKSPACE_GUIDE_STEPS } from '../workspace-guide.mjs';

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

const WORKSPACES_GUIDE = {
  title: 'How workspaces work',
  tour: 'workspace',
  steps: WORKSPACE_GUIDE_STEPS,
  controls: [],
};

export const AREA_GUIDES = deepFreeze({
  ...WORK_GUIDES,
  ...BUILD_GUIDES,
  ...MANAGE_GUIDES,
  workspaces: WORKSPACES_GUIDE,
});

const RUNS_ROUTES = new Set(['running', 'history', 'feature', 'group']);

export function guideFor(areaId) {
  return Object.hasOwn(AREA_GUIDES, areaId) ? AREA_GUIDES[areaId] : null;
}

export function areaOfRoute(name) {
  if (RUNS_ROUTES.has(name)) return 'runs';
  return Object.hasOwn(AREA_GUIDES, name) ? name : null;
}
