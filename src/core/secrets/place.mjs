const on = (v) => /^(1|true|yes|on)$/i.test(String(v ?? '').trim());
const set = (v) => typeof v === 'string' && v.trim() !== '';

export const CONTAINER_TEXT = 'Not available in a container: a container has no OS key store. '
  + 'Use the credential broker to keep keys out of the box (docs/credential-broker.md).';

export const DOCTOR_CONTAINER_LINE = 'secrets: not available in a container (the credential broker keeps keys out of the box)';

export function vaultUnavailableHere(env = process.env) {
  if (!env || typeof env !== 'object') return null;
  if (on(env.WORCA_CONTAINER) || set(env.WORCA_DATA_DIR) || set(env.WORCA_BOX)
    || set(env.WORCA_EGRESS_API_URL) || set(env.WORCA_EGRESS_DATA_DIR)) return 'container';
  return null;
}
