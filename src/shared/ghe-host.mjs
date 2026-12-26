export const GHE_COM_ACCOUNT_TYPE = 'ghe-com';

const HOST_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ghe\.com$/;

export function normalizeGheHost(input) {
  if (typeof input !== 'string') return null;
  let s = input.trim().toLowerCase();
  if (s.startsWith('https://')) s = s.slice('https://'.length);
  if (s.endsWith('/')) s = s.slice(0, -1);
  return HOST_RE.test(s) ? s : null;
}

export function copilotBlockHost(block) {
  if (!block || typeof block !== 'object' || block.accountType !== GHE_COM_ACCOUNT_TYPE) return 'github.com';
  return normalizeGheHost(block.enterpriseHost);
}
