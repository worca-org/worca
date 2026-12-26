import { CREDENTIAL_SHAPES } from '../shared/workspace-map/redact.mjs';
import { ASK_EXTRA_PATTERNS } from './ask/redact.mjs';
import { CHAT_TOKEN_SHAPES } from './chat/redact.mjs';
import { BROKER_TOKEN_RE } from './redact.mjs';

export const SECRET_SCAN_MAX_CHARS = 1024 * 1024;

const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?';
const ANY_INTERNAL = '(?:internal|intranet|intra|corp|lan|local|localdomain|home\\.arpa)';
const STRONG_INTERNAL = '(?:internal|intranet|intra|corp|localdomain|home\\.arpa)';
const NAME_END = '(?![\\w-]|\\.[A-Za-z0-9])';

const UPPER_WORDS = /^[A-Z]+(?:_[A-Z0-9]+)*$/;
const SNAKE_WORDS = /^[a-z]+(?:_[a-z]+)+$/;
const PLACEHOLDER_WORDS = /^(?:(?:your|my|example|sample|dummy|fake|replace(?:[-_]?me)?|change[-_]?me)[A-Za-z]*(?:[-_.][A-Za-z]+)*|(?:[A-Za-z0-9]{1,8}[-_])?x{3,}|pass(?:word|wd)?|secret|token|api[-_]?key|redacted|(?:test(?:ing)?|dev|local|demo)[a-z]*(?:[-_.][a-z]+)*|undefined|null|none|nil|invalid|expired|revoked|missing|unset|empty|bogus|wrong|garbage)$/i;
const TEMPLATE = /^(?:<[^>]*>|\$\{?[\w.]+\}?|\*+|\.{3}|…)$/;
const ELIDED = /^[^\s.…]{0,16}(?:\.{3}|…)$|^\W*redacted\W*$/i;
const placeholderValue = (v) => UPPER_WORDS.test(v) || SNAKE_WORDS.test(v) || PLACEHOLDER_WORDS.test(v) || TEMPLATE.test(v) || ELIDED.test(v);
const ENV_REF = /^(?:process\.env|import\.meta\.env|os\.environ|os\.getenv|env)\b/i;
// Why: A password can hold a bracket: a looser pattern takes it for a call and lets it out to the team.
const CODE_VALUE = /^[A-Za-z_][\w.]*(?:::[A-Za-z_][\w.]*)*(?:<[\w:, ]{1,64}>)?(?:\((?:["'`\w)$]|$)|\[)/;
const notACredential = (v) => /^(.)\1*$/.test(v) || /^\d+$/.test(v) || CODE_VALUE.test(v) || ENV_REF.test(v) || placeholderValue(v);
const looksLikeSecret = (v) => (v.length >= 8 && /\d/.test(v) && /[A-Za-z]/.test(v)) || (v.length >= 20 && /[a-z]/.test(v) && /[A-Z]/.test(v));
const PASSWORD_NAME = /^(?:pass(?:word|wd)|pwd)$/i;
const passwordLiteral = (raw) => {
  const v = raw.replace(/[;,.]+$/, '');
  return v.length >= 6 && !notACredential(v) && !/^[A-Za-z_][\w.]*<[\w:, <>[\]]{1,64}>\??$/.test(v) && !(/^[A-Za-z][a-z]*$/.test(v) && v.length < 16);
};
const passwordAllowed = (pw) => !pw || /^\$/.test(pw) || placeholderValue(pw);
const queryValue = (m) => m[0].slice(m[0].indexOf('=') + 1).split(/[&#,;]/)[0].replace(/[`'"]+$/, '');

const ALLOW = {
  'url-credentials': (m) => { const u = m[0].slice(m[1].length, -1); return passwordAllowed(u.slice(u.indexOf(':') + 1)); },
  'url-token': (m) => passwordAllowed(m[0].slice(m[1].length, -1)),
  'dsn-credentials': (m) => passwordAllowed(m[0].slice(m[1].length, m[2] ? m[0].length - m[2].length : -1)),
  'query-credential': (m) => { const v = queryValue(m); const named = m[2] !== undefined; return v.length < (named ? 8 : 16) || (!named && /^[\w.-]+(?:\/[\w.-]+)+$/.test(v)) || /^[$<{*]/.test(v) || v.includes('...') || /[()[\]]/.test(v) || ENV_REF.test(v) || placeholderValue(v); },
  'slack-app-token': (m) => m[0].length < 20,
  'cli-credentials': (m) => { const pw = m[0].slice(m[1].length); return /^\d+$/.test(pw) || passwordAllowed(pw); },
  'auth-header': (m) => { const v = m[0].slice(m[1].length).trim(); return placeholderValue(v) || /^[a-z]+(?:\/[A-Za-z]+\d?)+[.,;:]?$/.test(v); },
  'basic-credentials': (m) => passwordAllowed(m[0].slice(m[1].length, -1)),
  'auth-scheme': (m) => { const v = m[0].slice(m[1].length + m[2].length).trim(); return notACredential(v) || !looksLikeSecret(v); },
};

const QUOTE = '["\'`]?';
const value = (min) => `((?![$<{])[^\\s"'\`]{${min},256})`;
const FLAG = '(?<![\\w.-])(?:--?|-[DP])?';
const ENV_TAIL = '(?:_(?:PROD|PRODUCTION|STAGING|STAGE|DEV|TEST|QA|UAT|LIVE|LOCAL|CI|V?\\d{1,3}))?';
const ENV_NAME = `${FLAG}((?:[A-Z][A-Z0-9_]{0,127})?(?:PASSWORD|PASSWD|PASSPHRASE|SECRET|TOKEN|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|AUTH_?KEY|MASTER_?KEY|ENCRYPTION_?KEY|SIGNING_?KEY|(?<![A-Z0-9])(?:PASS|AUTH))(?:_(?:KEY(?:_BASE)?|VALUE|B64|BASE64|STR))?${ENV_TAIL})`;
const LOOSE_NAME = /(?:^|_)PASS(?:_|$)|_(?:PROD|PRODUCTION|STAGING|STAGE|DEV|TEST|QA|UAT|LIVE|LOCAL|CI|V?\d{1,3})$/;
const AUTH_NAME = /(?<![a-z0-9])auth(?:[_-]?(?:prod|production|staging|stage|dev|test|qa|uat|live|local|ci|v?\d{1,3}))?$/i;
const authValue = (v) => /^[A-Za-z0-9+/]{16,}={0,2}$/.test(v) || /^[^:\s]{1,64}:\S{6,}$/.test(v);
const envAllowed = ([, name, sep, v]) => (name === 'PASS' && sep === ':') || notACredential(v)
  || (AUTH_NAME.test(name) ? !authValue(v) : (sep === ':' || LOOSE_NAME.test(name)) && !looksLikeSecret(v));
const KV_NAME = `${FLAG}${QUOTE}((?:[A-Za-z_][\\w.-]{0,127}?)?(?:pass(?:word|wd|phrase)|(?<![a-z0-9])pass|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|auth[_-]?key|account[_-]?key|master[_-]?key|encryption[_-]?key|signing[_-]?key|signature|(?<![a-z0-9])auth)(?:[_-]?(?:key(?:[_-]?base)?|value|b64|base64|str))?(?:[_-]?(?:prod|production|staging|stage|dev|test|qa|uat|live|local|ci|v?\\d{1,3}))?)${QUOTE}`;
const SEP = '(?:\\*{1,2})?\\s{0,32}(:=|\\?=|[=:])(?:\\*{1,2})?\\s{0,32}';
const kvAllowed = (m) => {
  const [, name, sep, raw] = m;
  const inQuery = /[?&]/.test(m.input[m.index - 1] || '');
  // Why: A password can hold a comma, & or ;. Cut there with no next name= after it, the
  // short rest passes as harmless and the password goes to the team.
  const v = inQuery ? raw.split(/[&#,;]/)[0] : raw.split(/[&,;](?=[\w.-]{1,64}=)/)[0];
  // Why: Scan on after the first separator, # too in a query: a second
  // secret behind an allowed value would leave unseen.
  const cut = raw.search(inQuery ? /[&#,;]/ : /[&,;]/);
  if (cut >= 0) m.resume = m.index + m[0].length - raw.length + cut + 1;
  return (name === 'PASS' && sep === ':') || (/signature/i.test(name) && !inQuery)
    || /:secretsmanager:[\w-]*:\d{12}:$/.test(m.input.slice(Math.max(0, m.index - 80), m.index))
    || notACredential(v) || /^--[a-z]/.test(v)
    || /^(?:\/|\.\/|~\/)/.test(v) || /^[a-z0-9_.-]+(?:\/[a-z0-9_.*-]+)+$/.test(v) || v.includes('://') || /^[A-Za-z_$]+(?:\.[A-Za-z_$]+)+$/.test(v)
    || (PASSWORD_NAME.test(name) ? !passwordLiteral(v) : AUTH_NAME.test(name) ? !authValue(v) : !looksLikeSecret(v));
};
const PROSE_WORD = '(?<![A-Za-z0-9])(pass(?:word|wd|phrase)|pwd|secret|token|(?:api|access|private|signing|encryption|master|hmac)[ _-]?key)(?:[ _-]?(?:access[ _-]?)?key)?(?![A-Za-z0-9])';
const PROSE_SEP = '(?:\\s{0,4}(?:\\*{1,2})?\\s{0,4}(:|=|->|=>|→|—|–|\\|)(?:\\*{1,2})?\\s{0,32}|\\s{1,4}(is|was|equals)\\s{1,32})';
const PROSE_VALUE = '((?![$<{])[^\\s"\'`|]{6,256})';
const strongSecret = (v) => (v.length >= 10 && /\d/.test(v) && /[A-Za-z]/.test(v) && ((/[a-z]/.test(v) && /[A-Z]/.test(v)) || v.length >= 16))
  || (v.length >= 20 && /[a-z]/.test(v) && /[A-Z]/.test(v));
const proseAllowed = (m, name, sep, raw) => {
  const k = Object.assign([m[0], name, sep === ':' || sep === '=' ? sep : '=', raw], { index: m.index, input: m.input });
  const allowed = kvAllowed(k);
  if (k.resume) m.resume = k.resume;
  const v = raw.replace(/[;,.]+$/, '');
  return allowed || (sep !== ':' && sep !== '=' && !PASSWORD_NAME.test(name.replace(/[ _-]?(?:access[ _-]?)?key$/i, '')) && !strongSecret(v));
};
// Why: Not the whole line: a long one would block the server for seconds, and
// a far word such as "commit" would clear a real key.
const around = (m, n) => m.input.slice(Math.max(0, m.index - n), m.index + m[0].length + n);
const EMAIL_OK = /^(?:noreply|no-reply|git|this|super)@|@(?:(?:[\w-]+\.)*example\.(?:com|org|net)|users\.noreply\.github\.com|(?:[\w-]+\.)*gserviceaccount\.com|(?:[\w-]+\.)*(?:test|example|invalid|localhost))$/i;
const LOGIN_BEFORE = /(?::\/\/|(?:^|[\s`(])(?:ssh|scp|sftp|rsync|mosh)\s+(?:(?:-\S*|\S*[./]\S*|\d+)\s+){0,6})$/;
const HOME_OK = /^(?:Shared|Public|Default|user|username|you|your[\w-]*|me|runner|runneradmin|RUNNER|name|example|someone|USER|USERNAME|node|ubuntu|ec2-user|vscode|codespace|app|circleci|linuxbrew|pi|azureuser|vsts|VssAdministrator|jenkins|gitlab-runner|gitpod|coder|pwuser|ContainerAdministrator|ContainerUser)$/;
const GENERIC_HOST = /^(?:(?:host|gateway|kubernetes)\.docker\.internal|metadata\.google\.internal|(?:host|gateway)\.(?:containers|minikube|lima|testcontainers|k3d)\.internal)$/i;
const CODE_ROOT = /^(?:this|self|module|exports|window|document|globalThis|global|process|props|state|ctx|req|res)\./;
const CODE_DECL = /^\s*(?:[-*]\s+)?`?(?:package|import|namespace|using|module)\s+$/;
// Why: "from" counts as code only with an import after it: a line that starts
// "from db.prod.internal" is prose with a real host.
const codeDecl = (m) => CODE_DECL.test(m.input.slice(0, m.index))
  || (/^\s*(?:[-*]\s+)?`?from\s+$/.test(m.input.slice(0, m.index)) && /^\s+import\b/.test(m.input.slice(m.index + m[0].length)));
const GENERIC_IP = new Set(['169.254.169.254', '169.254.170.2', '172.17.0.1', '10.0.2.2', '10.0.2.3', '10.0.2.15', '10.96.0.1', '10.96.0.10', '192.168.49.2', '100.100.100.100']);
const wideRange = (m) => { const t = /^\/(\d{1,2})(?!\d)/.exec(m.input.slice(m.index + m[0].length)); return !!t && Number(t[1]) <= 16; };

const RULES = [
  ...CREDENTIAL_SHAPES.map(([rule, label, re]) => ({ rule, kind: 'secret', label, re, allow: ALLOW[rule] || null })),
  ...ASK_EXTRA_PATTERNS.filter(([re]) => !re.source.includes('PRIVATE KEY')).map(([re]) => ({ rule: 'api-token', kind: 'secret', label: 'an API token', re })),
  ...CHAT_TOKEN_SHAPES.map(([rule, label, re]) => ({ rule, kind: 'secret', label, re, allow: ALLOW[rule] || null })),
  { rule: 'telegram-bot-token', kind: 'secret', label: 'a Telegram bot token', re: /bot\d{6,}:[A-Za-z0-9_-]{30,}/ },
  { rule: 'broker-token', kind: 'secret', label: 'a worca broker token', re: BROKER_TOKEN_RE },
  { rule: 'env-credential', kind: 'secret', label: 'a credential assigned to a variable', allow: envAllowed,
    re: new RegExp(`${ENV_NAME}${SEP}${QUOTE}${value(6)}`) },
  { rule: 'kv-credential', kind: 'secret', label: 'a credential in a key/value pair', allow: kvAllowed,
    re: new RegExp(`${KV_NAME}${SEP}${QUOTE}${value(6)}`, 'i') },
  { rule: 'prose-credential', kind: 'secret', label: 'a credential named in prose', allow: (m) => proseAllowed(m, m[1], m[2] ?? m[3], m[4]),
    re: new RegExp(`${PROSE_WORD}(?:\\s{1,4}[A-Za-z][\\w-]{0,19}){0,2}${PROSE_SEP}${QUOTE}${PROSE_VALUE}`, 'i') },
  { rule: 'prose-credential', kind: 'secret', label: 'a credential named in prose',
    allow: (m) => { const v = m[2]; return notACredential(v) || (PASSWORD_NAME.test(m[3]) ? !passwordLiteral(v) : !strongSecret(v)); },
    re: new RegExp(`([\`'"])((?![$<{])[^\\s"'\`]{6,256})\\1\\s{1,4}as\\s{1,4}(?:(?:the|a|an|our|my|your)\\s{1,4})?(?:[A-Za-z][\\w-]{0,19}\\s{1,4}){0,2}${PROSE_WORD}`, 'i') },
  { rule: 'netrc-credential', kind: 'secret', label: 'a password in a .netrc entry', allow: (m) => !passwordLiteral(m[1]),
    re: new RegExp(`(?:(?<![\\w-])machine\\s{1,32}\\S{1,253}\\s{1,32}|(?<![\\w-])login\\s{1,32}\\S{1,256}\\s{1,32}|^\\s{0,32})password\\s{1,32}${value(6)}`) },
  { rule: 'cli-password', kind: 'secret', label: 'a password given on the command line',
    allow: (m) => notACredential(m[1]) || !looksLikeSecret(m[1]) || !/mysql|mariadb|sshpass|(?<![\w-])-u\s?\S/i.test(around(m, 200)),
    re: new RegExp(`(?<![\\w-])-p${QUOTE}${value(6)}`) },
  { rule: 'aws-secret-key', kind: 'secret', label: 'an AWS secret access key',
    allow: (m) => !(/[a-z]/.test(m[0]) && /[A-Z]/.test(m[0]) && /[\d/+]/.test(m[0])) || !/aws|secret/i.test(around(m, 120)),
    re: /(?<![\w/+=.:-])[A-Za-z0-9/+]{40}(?![\w/+=.-])/ },
  { rule: 'hex-key', kind: 'secret', label: 'a hex signing key',
    allow: (m) => !/(?<![a-z])(?:key|secret)s?(?![a-z])/i.test(m.input.slice(Math.max(0, m.index - 80), m.index)) || /\bsha(?:-?\d{1,3})?\b|hash|digest|checksum|integrity|fingerprint|commit/i.test(around(m, 80)),
    re: /(?<![A-Za-z0-9])(?:[0-9a-f]{64}|[0-9A-F]{64})(?![A-Za-z0-9])/ },
  { rule: 'api-token', kind: 'secret', label: 'an API token', re: /(?<![A-Za-z0-9])do[opr]_v1_[a-f0-9]{64}(?![A-Za-z0-9])|(?<![A-Za-z0-9])SK[0-9a-f]{32}(?![A-Za-z0-9])/ },
  // Why: PRIVATE KEY has three base64 spellings, by its offset: with one
  // alone, many encoded private keys go out unseen.
  { rule: 'private-key', kind: 'secret', label: 'a private key block', re: /-----BEGIN [A-Z0-9 ]{0,64}PRIVATE KEY(?: BLOCK)?-----|LS0tLS1CRUdJTi[A-Za-z0-9+/]{0,40}?(?:UFJJVkFURSBLRV|QUklWQVRFIEtFW|BSSVZBVEUgS0VZ)/ },
  { rule: 'email', kind: 'personal', label: 'an email address',
    allow: (m) => { if (EMAIL_OK.test(m[0]) || m.input[m.index - 1] === '$') return true; const before = m.input.slice(Math.max(0, m.index - 300), m.index); return /:\/\/[^\s/@]*:$/.test(before) || LOGIN_BEFORE.test(before); },
    re: /(?<![\w.%+-])[A-Za-z0-9][A-Za-z0-9._%+-]{0,63}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.){1,8}[A-Za-z]{2,24}(?![\w-]|\.[A-Za-z0-9])/ },
  { rule: 'private-ip', kind: 'internal', label: 'a private network address', allow: (m) => GENERIC_IP.has(m[0]) || /^172\.17\.0\.\d$/.test(m[0]) || wideRange(m),
    re: new RegExp(`(?<![\\d.])(?:10\\.${OCTET}|172\\.(?:1[6-9]|2\\d|3[01])|192\\.168|169\\.254|100\\.(?:6[4-9]|[7-9]\\d|1[01]\\d|12[0-7]))\\.${OCTET}\\.${OCTET}(?!\\d|\\.\\d)`) },
  { rule: 'private-ip', kind: 'internal', label: 'a private network address', allow: wideRange,
    re: /(?<![\w:.])f[cd][0-9a-f]{2}:(?:[0-9a-f]{0,4}:){1,6}[0-9a-f]{0,4}(?![\w:])/i },
  { rule: 'internal-host', kind: 'internal', label: 'an internal host name',
    allow: (m) => { const h = m[0].replace(/^(?:\/\/|@)/, '').replace(/:\d+$/, ''); return GENERIC_HOST.test(h) || CODE_ROOT.test(h) || /(?:^|\.)example\.(?:com|org|net)$/i.test(h)
      || (!/^(?:\/\/|@)|:\d+$/.test(m[0]) && codeDecl(m)); },
    re: new RegExp(`(?:\\/\\/|@)(?:${LABEL}\\.){1,8}${ANY_INTERNAL}${NAME_END}|\\/\\/(?:${LABEL}\\.){1,6}${STRONG_INTERNAL}\\.(?:${LABEL}\\.){0,4}[a-z]{2,24}${NAME_END}|(?<![\\w.-])(?:${LABEL}\\.){1,8}${ANY_INTERNAL}:\\d{1,5}(?!\\d)|(?<![\\w.-])(?:${LABEL}\\.){2,8}${STRONG_INTERNAL}${NAME_END}`, 'i') },
  { rule: 'home-path', kind: 'machine', label: 'a home-directory path', allow: (m) => HOME_OK.test(m[1].replace(/\.+$/, '')),
    re: /(?:(?<![\w.~)\]}-])(?:\/(?:mnt\/)?[a-z]|\/host_mnt)?\/Users\/|(?<![\w.~)\]}-])\/home\/|\b[A-Za-z]:\\{1,2}[Uu]sers\\{1,2})([A-Za-z0-9][A-Za-z0-9._-]{0,63})/ },
].map((r) => ({ ...r, re: new RegExp(r.re.source, r.re.flags.includes('g') ? r.re.flags : `${r.re.flags}g`) }));

export function scanSecrets(text) {
  const s = typeof text === 'string' ? text : String(text ?? '');
  if (s.length > SECRET_SCAN_MAX_CHARS) return [{ rule: 'too-large', kind: 'secret', label: `text over ${SECRET_SCAN_MAX_CHARS} characters (too large to check)`, line: 0 }];
  const out = [];
  const lines = s.split(/\r?\n/);
  for (let i = 0; i < lines.length && out.length < 50; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const seen = new Set();
    for (const r of RULES) {
      const slot = r.kind === 'secret' ? 'secret' : r.rule;
      if (seen.has(slot)) continue;
      r.re.lastIndex = 0;
      for (let m = r.re.exec(line); m; m = r.re.exec(line)) {
        if (!m[0]) { r.re.lastIndex++; continue; }
        if (r.allow && r.allow(m)) { if (m.resume) r.re.lastIndex = m.resume; continue; }
        out.push({ rule: r.rule, kind: r.kind, label: r.label, line: i + 1 });
        seen.add(slot);
        break;
      }
    }
  }
  return out;
}

export function describeFindings(findings) {
  const list = Array.isArray(findings) ? findings : [];
  const where = (f) => (f.field && f.field !== 'body' ? `the ${f.field}` : f.line ? `line ${f.line}` : 'the note');
  const parts = list.slice(0, 3).map((f) => `${where(f)}: ${f.label}`);
  return parts.length ? `${parts.join('; ')}${list.length > 3 ? `; +${list.length - 3} more` : ''}` : '';
}
