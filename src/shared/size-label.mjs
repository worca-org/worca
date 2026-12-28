export function sizeLabel(bytes) {
  const units = ['B', 'kB', 'MB', 'GB'];
  let v = Math.max(0, Number(bytes) || 0); let i = 0;
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i++; }
  const n = v < 10 ? String(Number(v.toFixed(1))) : String(Math.round(v));
  return `${n} ${units[i]}`;
}
