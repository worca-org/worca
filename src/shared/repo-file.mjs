export function repoFileError(path) {
  if (typeof path !== 'string' || !path.trim()) return 'must be a repository path';
  if (path.length > 200) return 'must be at most 200 characters';
  if (path.includes('\0') || path.includes('\\')) return 'must not contain a backslash or NUL';
  if (path.startsWith('/') || path.startsWith('-')) return 'must be relative and must not start with "-"';
  if (path.split('/').some((s) => s === '' || s === '.' || s === '..')) return 'must not contain empty, "." or ".." segments';
  if (!path.endsWith('.json')) return 'must name a .json file';
  return null;
}
