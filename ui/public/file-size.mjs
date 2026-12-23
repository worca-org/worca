// ui/public/file-size.mjs — a file's size as a folder listing shows it (the Files tab, New run › Plan › Browse…).
export const fmtSize = (n) => {
  if (!Number.isFinite(n)) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
};
