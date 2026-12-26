// Why: Bound every run: an unbounded one takes minutes on a long minified line and hangs the reader.

const SECRET_WORDS = 'pass(?:word)?|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|auth|account[_-]?key|signature';
const KEY = `[\\w.-]{0,120}(?:${SECRET_WORDS})[\\w.-]{0,120}`;
const TOKEN_TABLE = [
  ['gh[pousr]_', '[A-Za-z0-9]{20,255}'], ['github_pat_', '[A-Za-z0-9_]{20,255}'], ['glpat-', '[A-Za-z0-9_-]{20,255}'],
  ['xox[abeposr]-', '[A-Za-z0-9-]{10,255}'], ['(?:sk|rk)_(?:live|test)_', '[A-Za-z0-9]{10,255}'], ['AIza', '[A-Za-z0-9_-]{35,255}'],
  ['whsec_', '[A-Za-z0-9]{20,255}'], ['sk-(?:proj-|ant-[a-z0-9]{2,8}-)?', '[A-Za-z0-9_-]{32,255}'], ['npm_', '[A-Za-z0-9]{36}'],
  ['pypi-', 'AgEI[A-Za-z0-9_-]{50,255}'], ['gl(?:dt|rt|ptt|cbt|imt|ft|soat|ffct|oas|agent)-', '[A-Za-z0-9_-]{20,255}'],
  ['hf_', '[A-Za-z]{30,255}'], ['dckr_pat_', '[A-Za-z0-9_-]{20,255}'], ['hv[sb]\\.', '[A-Za-z0-9_-]{24,255}'],
  ['SG\\.', '[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{43}'], ['AGE-SECRET-KEY-1', '[0-9A-Z]{58}'],
  ['shp(?:at|ca|pa|ss)_', '[a-fA-F0-9]{32}'], ['dapi', '[a-f0-9]{32}'], ['NRAK-', '[A-Z0-9]{27}'], ['lin_api_', '[A-Za-z0-9]{40}'],
];
const TOKEN_SHAPES = TOKEN_TABLE.map(([prefix, tail]) => `(${prefix})${tail}`).join('|');
const PEM_BLOCK = /-----BEGIN ([A-Z0-9 ]{1,64})-----(?:(?!-----BEGIN )[\s\S]){0,65536}?-----END \1-----/g;
const PEM_LINE = /-----(BEGIN|END) [A-Z0-9 ]{0,64}[A-Z0-9]-----/g;
// Why: Some OAuth tokens in a URL exceed 256 characters: a smaller password bound leaves them in clear.
const USERINFO = /(:\/\/)[^\s/:'"`]{0,256}:[^\s/'"`]{0,2048}@/g;
const GO_DSN = /(?<![\w.-])([\w.-]{1,64}:)[^\s@/:'"`]{1,256}(@(?:tcp|unix|udp)\()/g;
const ORACLE = /(\bjdbc:oracle:(?:thin|oci):[\w.$-]{1,64}\/)[^\s@'"`]{1,256}@/gi;
const CLI_USER = /((?:^|\s)(?:-u|--user)(?:\s{1,8}|=)["']?[^\s:'"]{1,128}:)[^\s'"]{1,256}/g;
const BASIC_ENCODED = /(\b(?:Buffer\.from|btoa|(?:urlsafe_|standard_)?b64encode|base64_encode|encodebytes|(?:strict_|urlsafe_)?encode64|encodeToString|EncodeToString|GetBytes|toBase64)\s{0,8}\(\s{0,8}(?:\[\]byte\(\s{0,8})?[bBuU]?(["'`])[^"'`\s:\\]{1,128}:)(?!\/\/)(?:\\[\s\S]|(?!\2)[^\\\n]){1,256}\2/g;
const AUTH_TUPLE = /(\b(?:auth\s{0,8}=\s{0,8}\(|\w{0,32}(?:Auth|Credentials?|Authentication)\(|Credentials\.basic\()\s{0,8}(["'])[^"'\n]{0,128}\2\s{0,8},\s{0,8})((["'])(?:\\[\s\S]|(?!\4)[^\\\n]){0,256}\4)(?:(\s{0,8},\s{0,8})((["'])(?:\\[\s\S]|(?!\7)[^\\\n]){0,256}\7))?/g;
const tupleLit = (lit) => { const v = lit.slice(1, -1); return !v || URL_START.test(v) ? lit : `${lit[0]}***${lit[0]}`; };
const QUERY_CRED = /([?&](?:sig|code|key|jwt|session(?:_?id)?|sid|ticket|subscription-key)=)[^\s"'`&#;<>]{1,4096}/gi;
const HEADER_PAIR = new RegExp(`((["'])(${KEY})\\2\\s{0,8},\\s{0,8})(["'])((?:\\\\[\\s\\S]|(?!\\4)[^\\\\]){1,4096})\\4`, 'gi');
const XML_KV = new RegExp(`(<(${KEY})>)([^<]{1,4096})(<\\/\\2>)`, 'gi');
const TOPIC_VALUE = /^[a-z0-9][a-z0-9_-]{0,63}(?:[.:](?:[a-z0-9][a-z0-9_-]{0,63}|[*#>])){1,15}$/;
const CRED_SEGMENT = /(?:pass(?:w(?:or)?d|phrase)?|pwd|secret|token|key|signature|authorization)(?:value|base|id|hash|str|string|b64|bytes|pem|data)?$/;
const CONTAINER_SEGMENT = /^(?:events?|exchanges?|topics?|queues?|channels?|streams?|bus|subjects?|reset|rotation|rotated|revoked|revocation|issued|issuer|audience|expired|changed|refreshed|created|updated|deleted|invalidated|invalidation|requested|cache|store|broker|mailer|manager)$/;
const pairNamesCredential = (k) => {
  const segs = k.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Za-z])(\d)/g, '$1_$2').toLowerCase().split(/[-_.]+/);
  // Why: Read from the end: a message word before the credential word
  // (`cache_password`) must still hide the value, or a password leaks.
  for (let i = segs.length - 1; i >= 0; i -= 1) {
    if (CRED_SEGMENT.test(segs[i])) return true;
    if (CONTAINER_SEGMENT.test(segs[i])) return false;
  }
  return false;
};
// Why: pairNamesCredential here would hide a token client's host, and the map would lose that link.
const CREDENTIAL_NAME = /(?:pass(?:word|phrase)?|pwd|secret|token|key|signature|authorization)(?:[-_.]?(?:value|base|id|hash|str|string|b64|bytes|pem|data))?$/i;
const NAME_VALUE = new RegExp(`(\\b(?:name|key)\\s{0,4}=\\s{0,4}(["'])(${KEY})\\2\\s{1,16}value\\s{0,4}=\\s{0,4})(["'])([^"'\\n]{0,4096})\\4`, 'gi');
// Why: An unclosed backtick or f" string must match here: BARE_KV stops at & , ; and leaks the rest.
const LINE_KV = new RegExp(`^(\\s{0,64}(?:export\\s{1,8}|-\\s{1,8})?(${KEY})(?:\\s{0,8}=\\s{0,8}|:\\s{1,8}))((?!["']|[fFrRbBuU]{0,2}(["'\`])(?:\\\\[\\s\\S]|(?!\\4)[^\\\\]){0,4096}\\4)[^\\s]+)`, 'i');
const LOCATOR_KEY = /(?:host(?:name)?|addr(?:ess)?|ur[li]|endpoint|port|topic|queue|domain|path|route|prefix|service|svc|server|target|destination|channel|exchange)s?["']?$/i;
const HOST_SHAPE = '[a-z0-9][a-z0-9_-]{0,62}(?:\\.[a-z0-9_-]{1,63}){0,8}(?::\\d{1,5})?';
const HOST_VALUE = new RegExp(`^${HOST_SHAPE}$`, 'i');
const LOCATOR_VALUE = new RegExp(`^(?:${HOST_SHAPE}|\\d{1,5}|\\$\\{[\\w.]{1,64}:-?${HOST_SHAPE}\\})$`, 'i');
const PATH_VALUE = /^(?:\$\{[\w.:-]{1,64}\}|\$[A-Za-z_]\w{0,63}|\{[\w.]{1,64}\}|%s)?\/[\w.{}:$/-]{0,256}$/;
const pathLike = (v) => PATH_VALUE.test(v) && !v.split('/').some((s) => /[a-z]/.test(s) && /[A-Z]/.test(s) && /\d/.test(s));
const PLAIN_CALL = /^[A-Za-z_$][\w$]{0,64}\((?=["'`]|[A-Za-z_$][\w$.]{0,64}(?:\s{0,4}=(?![=)])|\())/;
const CODE_VALUE = /^(?:(?:new|await|[{[(])$|[A-Za-z_$][\w$]{0,64}(?:\.[A-Za-z_$][\w$]{0,64}){1,8}\()/;
const plainCallKept = (raw) => { const v = keepUrl(raw); const b = /^[^"'&,;]*/.exec(v)[0]; return /[()]$/.test(b) || /^[,;"'`]/.test(v.slice(b.length)); };
const codeValue = (v) => CODE_VALUE.test(v) || (PLAIN_CALL.test(v) && plainCallKept(v));
const CODE_HOST = /^[a-z0-9][a-z0-9_-]{0,62}(?:\.[a-z0-9_-]{1,63}){0,8}(?::\d{1,5})?$/;
const WORD_DOTTED = /^[A-Za-z][a-z]{0,31}(?:[A-Z][a-z]{1,31}){0,7}(?:\.[A-Za-z][a-z]{0,31}(?:[A-Z][a-z]{1,31}){0,7}){1,8}$/;
const joinShaped = (s, strict = false) => s.includes('://') || pathLike(s) || (!strict && /[.:]/.test(s) && (CODE_HOST.test(s) || WORD_DOTTED.test(s))) || /^[A-Z][A-Z0-9]{0,63}(?:_[A-Z0-9]{1,64}){1,8}$/.test(s);
function keywordBefore(v, at) {
  let i = at - 1;
  const stop = Math.max(-1, at - 80);
  while (i > stop && (v[i] === ' ' || v[i] === '\t')) i -= 1;
  if (i <= stop || (v[i] !== '=' && v[i] !== ':')) return '';
  i -= 1;
  while (i > stop && (v[i] === ' ' || v[i] === '\t')) i -= 1;
  const end = i + 1;
  while (i > stop && /[\w$]/.test(v[i])) i -= 1;
  return v.slice(i + 1, end);
}
function codeRun(v, strict = false) {
  let out = '';
  let i = 0;
  while (i < v.length) {
    const q = v[i];
    if (q !== '"' && q !== "'" && q !== '`') { out += q; i += 1; continue; }
    let j = i + 1;
    while (j < v.length && v[j] !== q) j += v[j] === '\\' ? 2 : 1;
    if (j >= v.length) return `${out}${q}***`;
    const s = v.slice(i + 1, j);
    const kw = !s || joinShaped(s, strict) ? '' : keywordBefore(v, i);
    out += !s || joinShaped(s, strict) || (kw && LOCATOR_KEY.test(kw) && LOCATOR_VALUE.test(s)) ? v.slice(i, j + 1) : `${q}***${q}`;
    i = j + 1;
  }
  return out;
}
// Why: includes('://') here would take a password with a URL further along for a URL and leak it.
const URL_START = /^(?:\$\{[\w.]{1,64}:-?)?[a-z][\w+.:-]{0,64}:\/\//i;
// Why: Tokens can hold - and _ too: sparing long service names here would leak such a token as a URL user.
const USER_TOKEN = new RegExp(`(:\\/\\/)(?:${TOKEN_SHAPES}|(?=[A-Za-z0-9_-]{0,255}[0-9])(?=[A-Za-z0-9_-]{0,255}[A-Za-z])[A-Za-z0-9_-]{16,255})@`, 'g');
const NATS_USER = /(nats:\/\/)[^\s/:@'"`]{1,256}@/gi;
const JWT = /(?<![\w-])eyJ[\w-]{8,2048}\.eyJ[\w-]{2,2048}\.[\w-]{0,2048}/g;
const WEBHOOKS = [
  /(https?:\/\/hooks\.slack\.com\/services\/)[A-Za-z0-9_/-]{1,256}/gi,
  /(https?:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/)[A-Za-z0-9_/-]{1,256}/gi,
  /(https?:\/\/[A-Za-z0-9-]{1,63}\.webhook\.office\.com\/)[A-Za-z0-9_@/.-]{1,512}/gi,
  /(https?:\/\/api\.telegram\.org\/bot)[0-9]{1,20}:[A-Za-z0-9_-]{1,128}/gi,
];
const WEBHOOK_PATHS = [
  [/\/services\/T[A-Z0-9]{6,20}\/B[A-Z0-9]{6,20}\/[A-Za-z0-9]{16,64}/g, '/services/***'],
  [/\/api\/webhooks\/\d{5,25}\/[A-Za-z0-9_-]{20,100}/g, '/api/webhooks/***'],
  [/\/bot\d{3,15}:[A-Za-z0-9_-]{20,64}/g, '/bot***'],
  [/(\/webhook(?:b2)?\/)[A-Za-z0-9@._-]{8,160}\/IncomingWebhook\/[A-Za-z0-9._/-]{1,256}/g, '$1***'],
];
const AUTH_HEADER = /\b(Bearer|Basic|bearer)\s{1,16}(?=[A-Za-z0-9._~+/=-]{8})(?=[A-Za-z0-9._~+/=-]{0,4096}?(?:[0-9_~+/=]|[a-z][A-Z]|\.[A-Za-z0-9]))[A-Za-z0-9._~+/=-]{8,4096}/g;
const AUTH_SCHEME = /(\bAuthorization\s{0,16}[:=]\s{0,16}["']?)([A-Za-z][A-Za-z0-9_-]{0,31})\s{1,16}[A-Za-z0-9._~+/=-]{1,4096}/gi;
const TOKEN = new RegExp(`(?<![A-Za-z0-9])(?:${TOKEN_SHAPES})`, 'g');
const tokenMark = (all, ...groups) => `${groups.slice(0, TOKEN_TABLE.length).find((g) => typeof g === 'string')}***`;
const AWS_KEY = /(AKIA|ASIA)[0-9A-Z]{16}/g;
const QUOTED_KV = new RegExp(`(["'])(${KEY})\\1(\\s*:\\s*)(["'])((?:\\\\[\\s\\S]|(?!\\4)[^\\\\]){0,4096})\\4`, 'gi');
const BARE_KV = new RegExp(`(^|[^\\w.-])(${KEY})(\\s*=\\s*|:\\s+|:(?=["'\`]))(?:([fFrRbBuU]{0,2})(["'\`])((?:\\\\[\\s\\S]|(?!\\5)[^\\\\]){0,4096})\\5|((?![fFrRbBuU]{1,2}["'\`])[^\\s"'&,;]+))`, 'gi');
const PEM_OPEN = /^\s{0,64}(?:[^\s:=][^\n:=]{0,199}[:=]{1,2}\s{0,8})?(?:(?:[([]\s{0,8})?(?:@|[rRbBuU]{1,2}#{0,3})?["'`]{1,3})?-----BEGIN [A-Z0-9 ]{1,64}-----(?:\\n["'`]{0,3}(?:\s{0,8}\+)?|["'`]{1,3}\s{0,8}\+)?\s*$/;
const PEM_CLOSE = /-----END [A-Z0-9 ]{1,64}-----/;

const keep = (value, key = '', { quoted = false, whole = false } = {}) => !value
  || (whole ? URL_START.test(value) : keepUrl(value).includes('://')) || /^(Bearer|Basic|bearer)$/.test(value)
  || (quoted && pathLike(value)) || (LOCATOR_KEY.test(key) && (LOCATOR_VALUE.test(value) || pathLike(value)));
const QUERY_SECRET = new RegExp(`([?&;#]${KEY}=)[^\\s"'\`&#;]{1,4096}`, 'gi');
const keepUrl = (v) => v.replace(QUERY_SECRET, '$1***');

export function redactSecrets(text) {
  if (typeof text !== 'string' || !text) return text;
  return text
    .replace(PEM_BLOCK, '-----BEGIN ***-----')
    .replace(PEM_LINE, '-----$1 ***-----')
    .replace(USERINFO, '$1***@')
    .replace(USER_TOKEN, '$1***@')
    .replace(NATS_USER, '$1***@')
    .replace(GO_DSN, '$1***$2')
    .replace(ORACLE, '$1***@')
    .replace(CLI_USER, '$1***')
    .replace(WEBHOOKS[0], '$1***')
    .replace(WEBHOOKS[1], '$1***')
    .replace(WEBHOOKS[2], '$1***')
    .replace(WEBHOOKS[3], '$1***')
    .replace(WEBHOOK_PATHS[0][0], WEBHOOK_PATHS[0][1])
    .replace(WEBHOOK_PATHS[1][0], WEBHOOK_PATHS[1][1])
    .replace(WEBHOOK_PATHS[2][0], WEBHOOK_PATHS[2][1])
    .replace(WEBHOOK_PATHS[3][0], WEBHOOK_PATHS[3][1])
    .replace(AWS_KEY, '$1***')
    .replace(AUTH_HEADER, '$1 ***')
    .replace(AUTH_SCHEME, '$1$2 ***')
    .replace(TOKEN, tokenMark)
    .replace(JWT, 'eyJ***')
    // Why: Runs after TOKEN: a key glued in front of btoa( hides the call, and its password would stay.
    .replace(BASIC_ENCODED, '$1***$2')
    .replace(QUERY_CRED, '$1***')
    .replace(AUTH_TUPLE, (all, pre, _q, second, _q2, sep, third) => `${pre}${tupleLit(second)}${third ? `${sep}${tupleLit(third)}` : ''}`)
    .replace(HEADER_PAIR, (all, pre, q, k, q2, v) => (keep(v, k, { quoted: true }) || (TOPIC_VALUE.test(v) && !pairNamesCredential(k)) ? all : `${pre}${q2}***${q2}`))
    .replace(XML_KV, (all, open, k, v, close) => (keep(v, k) ? all : `${open}***${close}`))
    .replace(NAME_VALUE, (all, pre, q, k, q2, v) => (keep(v, k, { quoted: true }) ? all : `${pre}${q2}***${q2}`))
    .replace(LINE_KV, (all, pre, k, v, _q, offset, whole) => {
      if (keep(v, k, { whole: true }) || (/authorization$/i.test(k) && whole.startsWith(' ***', offset + all.length))) return `${pre}${keepUrl(v)}`;
      if (/\s$/.test(pre) && codeValue(v)) {
        const run = codeRun(keepUrl(v), CREDENTIAL_NAME.test(k) && !CODE_VALUE.test(v));
        if (!/["'`]\*\*\*$/.test(run)) return `${pre}${run}`;
      }
      return `${pre}***`;
    })
    .replace(QUOTED_KV, (all, q, k, sep, q2, v) => (keep(v, k, { quoted: true }) ? `${q}${k}${q}${sep}${q2}${keepUrl(v)}${q2}` : `${q}${k}${q}${sep}${q2}***${q2}`))
    .replace(BARE_KV, (all, pre, k, sep, sp, q, qv, bare, offset, whole) => {
      if (q !== undefined) return keep(qv, k, { quoted: true }) ? `${pre}${k}${sep}${sp}${q}${keepUrl(qv)}${q}` : `${pre}${k}${sep}${sp}${q}***${q}`;
      const at = offset + pre.length + k.length + sep.length;
      if (keep(bare, k) || (/\s$/.test(sep) && (CODE_VALUE.test(bare) || (PLAIN_CALL.test(whole.slice(at, at + 200)) && (/[()]$/.test(keepUrl(bare)) || /^[,;"'`]/.test(whole.slice(at + bare.length, at + bare.length + 1))))))
        || (/authorization$/i.test(k) && whole.startsWith(' ***', offset + all.length))) return `${pre}${k}${sep}${keepUrl(bare)}`;
      return `${pre}${k}${sep}***`;
    });
}

const NPM_LOGIN = /(\/\/[^\s"'`]{1,256}\/:_(?:authToken|auth|password)=(?:"(?=[\w/=.~-][\w+/=.~-]{0,4095}"))?)(?!\$|[^\s"'`]{0,4096}\*{3})[^\s"'`]{1,4096}/g;

export const CREDENTIAL_PASSES = Object.freeze([
  [AWS_KEY, '$1***'], [TOKEN, tokenMark], [JWT, 'eyJ***'], [USERINFO, '$1***@'], [USER_TOKEN, '$1***@'], [NATS_USER, '$1***@'], [NPM_LOGIN, '$1***'],
]);

export function redactCredentialShapes(text) {
  if (typeof text !== 'string' || !text) return text;
  return CREDENTIAL_PASSES.reduce((s, [re, rep]) => s.replace(re, rep), text);
}

export const MARK_TAG = '#[0-9a-f]{8}';
// Why: With the g flag a reused .test() misses every second mask, and that mask is then stored over the credential.
export const CREDENTIAL_MASK_RE = new RegExp(`(?:${TOKEN_TABLE.map(([prefix]) => prefix).join('|')}|AKIA|ASIA|eyJ)\\*{3}(?:${MARK_TAG})?|:\\/\\/\\*{3}(?:${MARK_TAG})?@|\\/:_(?:authToken|auth|password)="?\\*{3}(?:${MARK_TAG})?`, 'g');

export function redactLines(lines) {
  if (!Array.isArray(lines)) return [];
  let inPem = false;
  return lines.map((raw) => {
    const line = typeof raw === 'string' ? raw : '';
    if (inPem) {
      if (!PEM_CLOSE.test(line)) return '***';
      inPem = false;
      return redactSecrets(line);
    }
    if (PEM_OPEN.test(line)) inPem = true;
    return redactSecrets(line);
  });
}

// Why: Shared /g patterns, like CREDENTIAL_MASK_RE: a bare .test() starts at lastIndex and misses a secret.
export const CREDENTIAL_SHAPES = Object.freeze([
  ['api-token', 'an API token', TOKEN],
  ['aws-key', 'an AWS access key id', AWS_KEY],
  ['jwt', 'a JWT', JWT],
  ['url-credentials', 'credentials in a URL', USERINFO],
  ['url-token', 'a token in a URL', USER_TOKEN],
  ['url-token', 'a token in a URL', NATS_USER],
  ['auth-header', 'an Authorization credential', AUTH_HEADER],
  ['auth-scheme', 'an Authorization credential', AUTH_SCHEME],
  ...WEBHOOKS.map((re) => ['webhook-url', 'a webhook URL with its secret', re]),
  ...WEBHOOK_PATHS.map(([re]) => ['webhook-url', 'a webhook URL with its secret', re]),
  ['query-credential', 'a credential in a URL query', QUERY_CRED],
  ['dsn-credentials', 'credentials in a connection string', GO_DSN],
  ['dsn-credentials', 'credentials in a connection string', ORACLE],
  ['cli-credentials', 'a password on a command line', CLI_USER],
  ['basic-credentials', 'credentials encoded for a Basic header', BASIC_ENCODED],
]);
