const HEADER_NAME_RE = /^[A-Za-z0-9-]{1,64}$/;
const REFUSED_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029<>]/;

const clean = (v) => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s.length >= 1 && s.length <= 200 && !REFUSED_RE.test(s) ? s : null;
};

export const hasRefusedCharacter = (text) => REFUSED_RE.test(text);

export function resolveIdentity(req, env = process.env) {
  const verified = clean(req?.worcaUser?.email);
  if (verified) return { name: verified, source: 'access' };
  // Why: Anyone can send any header, so only one the operator names counts: a
  // built-in default would let people act under another name.
  const header = String(env.WORCA_IDENTITY_HEADER || '').trim();
  if (HEADER_NAME_RE.test(header)) {
    const v = req?.headers?.[header.toLowerCase()];
    const name = clean(Array.isArray(v) ? v[0] : v);
    if (name) return { name, source: 'header' };
  }
  const operator = clean(env.WORCA_IDENTITY_NAME);
  if (operator) return { name: operator, source: 'operator' };
  return { name: 'local', source: 'local' };
}

export function profileNameOf(req) {
  const user = req?.worcaUser;
  if (user?.provider !== 'issuer' || !clean(user.email)) return null;
  const name = clean(user.name);
  return name && !name.includes('@') ? name : null;
}

export function startedByOf(req, env = process.env) {
  return resolveIdentity(req, env).name;
}

export function actorOf(req, env = process.env) {
  return resolveIdentity(req, env).name;
}

export function actorLabel(actor) {
  const who = clean(actor);
  return who && who !== 'local' ? who : '';
}

export function byActor(actor) {
  const who = actorLabel(actor);
  return who ? ` by ${who}` : '';
}

export function isSharedIdentity(source) {
  return source === 'access' || source === 'header';
}

export function sharedNameOf(caller) {
  return isSharedIdentity(caller.source) ? caller.name : null;
}

const PLATFORM_NAMES = { slack: 'Slack', telegram: 'Telegram', discord: 'Discord', teams: 'Teams', msteams: 'Teams' };

export function chatActor({ platform, userName, userId } = {}) {
  const p = String(platform || '').trim().toLowerCase();
  const via = PLATFORM_NAMES[p] || clean(platform) || 'chat';
  const who = clean(userName) || clean(userId != null ? String(userId) : '') || 'someone';
  return clean(`${who} via ${via}`) || `someone via ${via}`;
}

const SOURCES = Object.freeze(['access', 'header', 'operator', 'local']);

export function callerStartOrigin({ caller, startedBy, startedBySource }, { internal = null, stored = {} } = {}) {
  const named = (name, source) => (typeof name === 'string' && name ? { startedBy: name, startedBySource: SOURCES.includes(source) ? source : null } : null);
  if (internal) return named(internal.runNowBy, internal.runNowBySource) || named(stored.startedBy, stored.startedBySource) || { startedBy: null, startedBySource: null };
  return named(startedBy, startedBySource) || { startedBy: caller.name, startedBySource: caller.source };
}

export function startOrigin(req, ticket = {}, env = process.env) {
  return callerStartOrigin({ caller: resolveIdentity(req, env), startedBy: req._startedBy, startedBySource: req._startedBySource }, ticket);
}
