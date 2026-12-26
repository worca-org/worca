export function workflowTakesPlan(template) {
  const nodes = template && typeof template === 'object' ? template.nodes : null;
  if (!Array.isArray(nodes)) return false;
  return nodes.some((n) => !!n && n.kind === 'task' && !!n.config && n.config.planStoreSeed === true);
}

export function acceptsPlan(template) {
  return !!template && typeof template === 'object' && (template.auto === true || workflowTakesPlan(template));
}
