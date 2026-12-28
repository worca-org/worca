export function matchesWorkspace(target, ws) {
  if (!target || target.kind !== 'workspace' || !ws) return false;
  const id = typeof target.workspaceId === 'string' && target.workspaceId ? target.workspaceId : null;
  if (id && typeof ws.id === 'string' && ws.id) return id === ws.id;
  const name = typeof ws.name === 'string' ? ws.name.toLowerCase() : '';
  return !!name && String(target.workspace || '').toLowerCase() === name;
}
