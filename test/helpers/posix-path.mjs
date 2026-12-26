export function posix(p) {
  return typeof p === 'string' ? p.replace(/\\/g, '/') : p;
}
