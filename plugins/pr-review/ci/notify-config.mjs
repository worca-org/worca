import { DEFAULT_CRITERIA_DIR } from './labels-config.mjs';

export const notifyPathOf = (dir = DEFAULT_CRITERIA_DIR) => `${dir}/notify.json`;
export const MAX_NOTIFY_BYTES = 16384;
export const MAX_MAINTAINERS = 10;
export const REASONS = ['approval', 'held', 'bot-author'];
export const NOBODY = { author: false, maintainers: [], maintainersFor: [] };

const KEYS = ['version', 'author', 'maintainers', 'maintainersFor'];
const LOGIN = /^(?=.{1,39}$)[A-Za-z0-9][A-Za-z0-9-]*(_[A-Za-z0-9]+)?$/;

export const isLogin = (v) => typeof v === 'string' && LOGIN.test(v);

export function parseNotifyText(text) {
  const raw = String(text ?? '');
  const bad = (what) => ({ ok: false, error: `notify.json: ${what}` });
  if (Buffer.byteLength(raw) > MAX_NOTIFY_BYTES) return bad('larger than 16 KiB');
  let o;
  try { o = JSON.parse(raw); } catch { return bad('not valid JSON'); }
  if (o === null || typeof o !== 'object' || Array.isArray(o)) return bad('must be a JSON object');
  const unknown = Object.keys(o).find((k) => !KEYS.includes(k));
  if (unknown !== undefined) return bad(`unknown key "${unknown.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 40)}"; the keys are ${KEYS.join(', ')}`);
  if (o.version !== 1) return bad('"version" must be 1');
  if (o.author !== undefined && typeof o.author !== 'boolean') return bad('"author" must be true or false');
  const { author = false, maintainers = [], maintainersFor = REASONS } = o;
  if (!Array.isArray(maintainers) || maintainers.length > MAX_MAINTAINERS || !maintainers.every(isLogin)) return bad(`"maintainers" must be a list of at most ${MAX_MAINTAINERS} GitHub logins, without @ and without teams`);
  if (new Set(maintainers.map((m) => m.toLowerCase())).size !== maintainers.length) return bad('"maintainers" names somebody twice');
  if (!Array.isArray(maintainersFor) || !maintainersFor.every((r) => REASONS.includes(r))) return bad(`"maintainersFor" must be a list of ${REASONS.join(', ')}`);
  return { ok: true, value: { author, maintainers, maintainersFor: [...new Set(maintainersFor)] } };
}
