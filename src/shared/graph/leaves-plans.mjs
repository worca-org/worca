export function workflowLeavesPlans(template, { outputFilesOf, fileName } = {}) {
  const nodes = template && typeof template === 'object' ? template.nodes : null;
  if (!Array.isArray(nodes) || typeof outputFilesOf !== 'function' || typeof fileName !== 'string' || !fileName) return false;
  return nodes.some((node) => {
    if (!node || typeof node !== 'object') return false;
    let files = null;
    try { files = outputFilesOf(node); } catch { files = null; }
    return Array.isArray(files) && files.includes(fileName);
  });
}
