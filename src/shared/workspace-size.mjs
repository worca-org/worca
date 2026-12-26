export const WORKSPACE_MAX_PROJECTS = 40;

export const WORKSPACE_BIG_OVER = 10;
export const WORKSPACE_VERY_BIG_OVER = 20;

export function workspaceSizeLevel(count) {
  const n = Number(count) || 0;
  if (n > WORKSPACE_MAX_PROJECTS) return 'over';
  if (n > WORKSPACE_VERY_BIG_OVER) return 'very-big';
  if (n > WORKSPACE_BIG_OVER) return 'big';
  return 'ok';
}

export const SCAN_DESCRIPTION_BUDGETS = Object.freeze([
  Object.freeze({ upTo: 5, lines: 300 }),
  Object.freeze({ upTo: 20, lines: 500 }),
  Object.freeze({ upTo: Infinity, lines: 800 }),
]);

export function scanDescriptionBudget(count) {
  const n = Number(count) || 0;
  return SCAN_DESCRIPTION_BUDGETS.find((t) => n <= t.upTo).lines;
}
