// ui/public/shape/role-icons.mjs — the role icons the Shaper's own files still draw (plan 08, 08-4: moved out of the
// deleted composer role picker; this file goes with the folder in 08-12a).
/** One icon per lead, in the order of the leads. None is a Chat home pin's. */
export const ROLE_ICONS = Object.freeze({
  product: 'briefcase', architect: 'terminal', ux: 'design', qa: 'eye', security: 'shield', devops: 'cloud', compliance: 'scale',
});
export const NO_ROLE_ICON = 'person';
