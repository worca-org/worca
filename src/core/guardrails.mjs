import { DEFAULT_SECRET_PATHS } from './secret-paths.mjs';
import { SECRET_FILE_RULE_PATHS } from './secrets/files.mjs';

export const DEFAULT_GUARDRAILS = Object.freeze({
  honorProjectSettings: true,
  envScrub: false,
  envAllowlist: Object.freeze([]),
  protectedPaths: Object.freeze([]),
  deny: Object.freeze([]),
});

export const GUARDRAIL_LEVELS = Object.freeze(['permissive', 'normal', 'secure', 'custom']);

const deepFreeze = (o) => {
  for (const v of Object.values(o)) {
    if (v && typeof v === 'object' && !Object.isFrozen(v)) deepFreeze(v);
  }
  return Object.freeze(o);
};

const NORMAL_PROTECTED = [
  ...DEFAULT_SECRET_PATHS,
  '*.p12', '*.pfx',
  '//run/secrets/**',
  '//var/run/secrets/**',
];

const WORCA_LAUNCHERS = ['worca', 'worca-cc', 'npx worca', 'npx worca-cc', 'npx @worca/app', 'npm exec worca', 'npm exec @worca/app'];

const KEYCHAIN_DENY = [
  'security find-generic-password', 'security find-internet-password', 'security find-key', 'security dump-keychain',
  'security export', 'secret-tool lookup', 'secret-tool search',
  ...['export', 'reset', 'ack', 'status --check'].flatMap((verb) => WORCA_LAUNCHERS.map((l) => `${l} secrets ${verb}`)),
  'env -u WORCA_HOST_PID', 'env --unset=WORCA_HOST_PID', 'unset WORCA_HOST_PID', 'env -i', 'env --ignore-environment',
].flatMap((c) => [`Bash(${c})`, `Bash(${c}:*)`]);

const NORMAL_DENY = [
  'Bash(git push)', 'Bash(git push:*)',
  'Bash(npm publish)', 'Bash(npm publish:*)',
  'Bash(yarn publish)', 'Bash(yarn publish:*)',
  'Bash(pnpm publish)', 'Bash(pnpm publish:*)',
  ...KEYCHAIN_DENY,
];

const WORCA_STATE_PROTECTED = [
  '//**/worca-cc.db*', '//**/worca.db*',
  '//**/.worca-cc/plugins/*/data/secrets.json',
  '//**/.worca-cc/settings.json',
  '//**/.worca-cc/mcp/**',
];

const SECRET_FILES_PROTECTED = [...SECRET_FILE_RULE_PATHS];

const SECRET_FLOOR = [...SECRET_FILE_RULE_PATHS.flatMap((p) => [`Read(${p})`, `Edit(${p})`]), ...KEYCHAIN_DENY];
const SECRET_FLOOR_RULES = Object.freeze(new Set(SECRET_FLOOR));

const WORCA_STATE_DENY = [
  'Edit(//**/.worca-cc/plugins/**)', 'Edit(//**/.worca-cc/scripts/**)',
  'Edit(//**/.worca-cc/agents/**)', 'Edit(//**/.worca-cc/workflows/**)',
  'Edit(//**/.worca-cc/policy/**)', 'Edit(//**/.worca-cc/memory/**)',
];

const LEVEL_PRESETS = {
  permissive: DEFAULT_GUARDRAILS,
  normal: {
    honorProjectSettings: true,
    envScrub: false,
    envAllowlist: [],
    protectedPaths: [...NORMAL_PROTECTED, ...WORCA_STATE_PROTECTED, ...SECRET_FILES_PROTECTED],
    deny: [...NORMAL_DENY, ...WORCA_STATE_DENY],
  },
  secure: {
    honorProjectSettings: true,
    envScrub: true,
    envAllowlist: [],
    protectedPaths: [
      ...NORMAL_PROTECTED,
      ...WORCA_STATE_PROTECTED,
      ...SECRET_FILES_PROTECTED,
      '*.tfstate*',
      '*.keystore', '*.jks',
      '**/secrets/**',
      '**/.git/config',
      '~/.git-credentials',
      '~/.ssh/**', '~/.aws/**', '~/.config/gcloud/**', '~/.kube/**', '~/.config/gh/**',
      '~/.npmrc', '~/.netrc', '~/.docker/config.json',
      '~/.claude/.credentials.json', '~/.gnupg/**',
    ],
    deny: [
      ...NORMAL_DENY,
      ...WORCA_STATE_DENY,
      'Bash(curl)', 'Bash(curl:*)', 'Bash(wget)', 'Bash(wget:*)',
      'Bash(nc)', 'Bash(nc:*)', 'Bash(ncat)', 'Bash(ncat:*)', 'Bash(netcat)', 'Bash(netcat:*)',
      'Bash(telnet)', 'Bash(telnet:*)',
      'Bash(ssh)', 'Bash(ssh:*)', 'Bash(scp)', 'Bash(scp:*)', 'Bash(sftp)', 'Bash(sftp:*)',
      'Bash(rsync)', 'Bash(rsync:*)', 'Bash(ftp)', 'Bash(ftp:*)',
      'Bash(gh)', 'Bash(gh:*)',
      'Bash(docker push)', 'Bash(docker push:*)',
      'Bash(aws)', 'Bash(aws:*)', 'Bash(gcloud)', 'Bash(gcloud:*)', 'Bash(az)', 'Bash(az:*)',
      'Bash(git clone)', 'Bash(git clone:*)', 'Bash(git fetch)', 'Bash(git fetch:*)',
      'Bash(git pull)', 'Bash(git pull:*)', 'Bash(git ls-remote)', 'Bash(git ls-remote:*)',
      'Bash(git remote add)', 'Bash(git remote add:*)', 'Bash(git remote set-url)', 'Bash(git remote set-url:*)',
      'Bash(dig)', 'Bash(dig:*)', 'Bash(nslookup)', 'Bash(nslookup:*)',
      'Bash(socat)', 'Bash(socat:*)',
      'Bash(openssl s_client)', 'Bash(openssl s_client:*)',
      'Bash(aria2c)', 'Bash(aria2c:*)', 'Bash(lynx)', 'Bash(lynx:*)', 'Bash(w3m)', 'Bash(w3m:*)',
      'WebFetch', 'WebSearch',
    ],
  },
};
export const GUARDRAIL_PRESETS = deepFreeze({
  ...LEVEL_PRESETS,
  confined: { ...LEVEL_PRESETS.secure, confineReads: true },
});

const RULE_RE = /^(?:[A-Za-z*][A-Za-z0-9_*]*(?:\(.+\))?|mcp__[A-Za-z0-9_.*-]+)$/;

export function isPermissionRule(s) {
  return typeof s === 'string' && RULE_RE.test(s.trim());
}

const cleanStrings = (v) =>
  Array.isArray(v) ? v.map((s) => (typeof s === 'string' ? s.trim() : '')).filter(Boolean) : [];

export function sanitizeGuardrails(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    honorProjectSettings:
      typeof src.honorProjectSettings === 'boolean' ? src.honorProjectSettings : true,
    envScrub: src.envScrub === true,
    envAllowlist: cleanStrings(src.envAllowlist),
    protectedPaths: cleanStrings(src.protectedPaths),
    deny: cleanStrings(src.deny).filter(isPermissionRule),
    ...(src.confineReads === true ? { confineReads: true } : {}),
  };
}

export function validateGuardrails(raw) {
  const errors = [];
  if (raw === undefined || raw === null) return { ok: true, errors };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, errors: ['guardrails must be an object'] };
  for (const k of ['honorProjectSettings', 'envScrub', 'confineReads']) {
    if (k in raw && typeof raw[k] !== 'boolean') errors.push(`${k} must be a boolean`);
  }
  for (const k of ['envAllowlist', 'protectedPaths', 'deny']) {
    if (k in raw) {
      if (!Array.isArray(raw[k])) errors.push(`${k} must be an array of strings`);
      else for (const s of raw[k]) if (typeof s !== 'string' || !s.trim()) errors.push(`${k} entries must be non-empty strings`);
    }
  }
  if (Array.isArray(raw.deny)) {
    for (const r of raw.deny) {
      if (typeof r === 'string' && r.trim() && !isPermissionRule(r)) {
        errors.push(`deny rule "${r}" is not a valid permission rule (expected Tool(pattern))`);
      }
    }
  }
  const known = new Set(['honorProjectSettings', 'envScrub', 'envAllowlist', 'protectedPaths', 'deny', 'confineReads']);
  for (const k of Object.keys(raw)) if (!known.has(k)) errors.push(`unknown key "${k}"`);
  return { ok: errors.length === 0, errors };
}

const FIVE_KEYS = ['honorProjectSettings', 'envScrub', 'envAllowlist', 'protectedPaths', 'deny'];

export function sanitizeGuardrailsConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { level: 'permissive', custom: null };
  const custom = raw.custom && typeof raw.custom === 'object' && !Array.isArray(raw.custom)
    ? sanitizeGuardrails(raw.custom)
    : null;
  if (typeof raw.level === 'string') {
    return GUARDRAIL_LEVELS.includes(raw.level)
      ? { level: raw.level, custom }
      : { level: 'permissive', custom };
  }
  if (FIVE_KEYS.some((k) => k in raw)) return { level: 'custom', custom: sanitizeGuardrails(raw) };
  return { level: 'permissive', custom: null };
}

export function validateGuardrailsConfig(raw, { hasStoredCustom = false } = {}) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['guardrails must be an object'] };
  }
  if (!GUARDRAIL_LEVELS.includes(raw.level)) {
    errors.push(`level must be one of: ${GUARDRAIL_LEVELS.join(', ')}`);
  }
  const hasCustomPayload = raw.custom !== undefined && raw.custom !== null;
  if (hasCustomPayload) {
    const v = validateGuardrails(raw.custom);
    errors.push(...v.errors);
  } else if (raw.level === 'custom' && !hasStoredCustom) {
    errors.push('custom guardrail settings required when level is "custom"');
  }
  const known = new Set(['level', 'custom']);
  for (const k of Object.keys(raw)) if (!known.has(k)) errors.push(`unknown key "${k}"`);
  return { ok: errors.length === 0, errors };
}

export function resolveGuardrails(stored) {
  const cfg = sanitizeGuardrailsConfig(stored);
  if (cfg.level === 'custom') return cfg.custom ? { ...cfg.custom, envAllowlist: [...cfg.custom.envAllowlist], protectedPaths: [...cfg.custom.protectedPaths], deny: [...cfg.custom.deny] } : sanitizeGuardrails(undefined);
  return sanitizeGuardrails(GUARDRAIL_PRESETS[cfg.level]);
}

const presetKey = (g) => {
  const s = sanitizeGuardrails(g);
  return JSON.stringify({
    honorProjectSettings: s.honorProjectSettings,
    envScrub: s.envScrub,
    envAllowlist: [...new Set(s.envAllowlist)].sort(),
    protectedPaths: [...new Set(s.protectedPaths)].sort(),
    deny: [...new Set(s.deny)].sort(),
    confineReads: s.confineReads === true,
  });
};

export function detectPreset(settings) {
  const key = presetKey(settings);
  for (const level of ['permissive', 'normal', 'secure', 'confined']) {
    if (presetKey(GUARDRAIL_PRESETS[level]) === key) return level;
  }
  return null;
}

export function guardrailsToPermissionRules(g) {
  const gg = sanitizeGuardrails(g);
  const deny = [];
  const push = (r) => { if (!deny.includes(r)) deny.push(r); };
  for (const p of gg.protectedPaths) { push(`Read(${p})`); push(`Edit(${p})`); }
  for (const r of gg.deny) push(r);
  if (deny.length) for (const r of SECRET_FLOOR) push(r);
  return deny.length ? { deny } : null;
}

export function gateRules(rules) {
  if (!rules) return null;
  const out = {};
  for (const key of ['deny', 'allow', 'ask']) {
    const arr = Array.isArray(rules[key]) ? (key === 'deny' ? rules[key].filter((r) => !SECRET_FLOOR_RULES.has(r)) : rules[key]) : [];
    if (arr.length) out[key] = arr;
  }
  return Object.keys(out).length ? out : null;
}

export function mergePermissionRules(a, b) {
  const out = {};
  for (const key of ['deny', 'allow', 'ask']) {
    const seen = new Set();
    const arr = [];
    for (const src of [a, b]) {
      for (const r of Array.isArray(src?.[key]) ? src[key] : []) {
        if (typeof r === 'string' && r.trim() && !seen.has(r)) { seen.add(r); arr.push(r); }
      }
    }
    if (arr.length) out[key] = arr;
  }
  return Object.keys(out).length ? out : null;
}

export function unionGuardrails(list) {
  const gs = (Array.isArray(list) ? list : []).map(sanitizeGuardrails);
  if (!gs.length) return sanitizeGuardrails(undefined);
  const unionList = (src, key) => {
    const seen = new Set();
    const arr = [];
    for (const g of src) for (const s of g[key]) if (!seen.has(s)) { seen.add(s); arr.push(s); }
    return arr;
  };
  const scrubbers = gs.filter((g) => g.envScrub);
  return {
    honorProjectSettings: gs.some((g) => g.honorProjectSettings),
    envScrub: scrubbers.length > 0,
    envAllowlist: unionList(scrubbers, 'envAllowlist'),
    protectedPaths: unionList(gs, 'protectedPaths'),
    deny: unionList(gs, 'deny'),
    ...(gs.some((g) => g.confineReads) ? { confineReads: true } : {}),
  };
}
