import { criterionIds } from './coverage.mjs';
import { genericRoleBrief } from '../graph/role-review-step.mjs';

export const COVERAGE_ROLE = Object.freeze({ key: 'requirements', label: 'Requirements' });

const CODE_ROLES = Object.freeze([
  Object.freeze({ key: 'correctness', label: 'Correctness' }),
  Object.freeze({ key: 'security', label: 'Security' }),
  Object.freeze({ key: 'fit', label: 'Project fit' }),
]);

export const uncoveredTitle = (id) => `${id} · not covered by the diff`;

const ROLES = Object.freeze([...CODE_ROLES, COVERAGE_ROLE]);

function coverageBrief() {
  return genericRoleBrief(COVERAGE_ROLE, 'diff') +
    '## Requirements coverage\n\n' +
    'Read your bound `requirements` input: it lists the agreed criteria (`R-…` ids) this change must deliver. Judge ' +
    'each one against the diff only. Add `"checklist": [{ "id": "R-…", "status": "met" | "unmet" | "na", "evidence": "…" }]`, ' +
    'one entry per criterion id. File every id the diff does not deliver as a `major` issue titled exactly ' +
    `\`${uncoveredTitle('R-x-n')}\` (with the real id) and \`section\` set to the id.\n\n`;
}

export const REQUIREMENTS_COVERAGE_CHECKLIST = Object.freeze({
  roles: () => ROLES.map(({ key, label }) => ({ key, label })),
  normalizePicked: () => ROLES.map((r) => r.key),
  items: (key, planText, requirementsText) => (key === COVERAGE_ROLE.key ? criterionIds(requirementsText) : []),
  brief(key) {
    if (key === COVERAGE_ROLE.key) return coverageBrief();
    return genericRoleBrief({ key, label: ROLES.find((r) => r.key === key)?.label || key }, 'diff');
  },
  wantsHouseBrief: () => false,
  feedsPlanChecklist: (key) => key !== COVERAGE_ROLE.key,
});
