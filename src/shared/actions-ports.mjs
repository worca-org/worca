export function portProblem(v) {
  if (v === 'auto' || v === '' || v == null) return null;
  const s = String(v).trim();
  if (!/^\d+$/.test(s)) return 'a port must be "auto" or a whole number';
  const n = Number(s);
  if (n < 1024 || n > 65535) return 'a port must be between 1024 and 65535';
  return null;
}
