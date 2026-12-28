const REQUIRED_FNS = ['preflight', 'configured', 'open', 'resolveEnvironment'];
export function assertBackend(b) {
  const bad = (why) => { throw new Error(`execution backend ${JSON.stringify(b?.name)}: ${why}`); };
  if (!b || typeof b !== 'object') bad('not an object');
  if (typeof b.name !== 'string' || !/^[a-z][a-z0-9-]{1,31}$/.test(b.name) || b.name === 'local') bad('name must be a lowercase id other than "local"');
  for (const k of ['label', 'title', 'environmentNoun']) if (typeof b[k] !== 'string' || !b[k]) bad(`${k} is required`);
  for (const k of REQUIRED_FNS) if (typeof b[k] !== 'function') bad(`${k}() is required`);
  for (const k of ['serverIdentity', 'status']) if (b[k] !== undefined && typeof b[k] !== 'function') bad(`${k} must be a function`);
  const c = b.capabilities;
  if (!c || typeof c.pause !== 'boolean' || typeof c.buildEnvironment !== 'boolean'
    || !Number.isSafeInteger(c.defaultMaxConcurrent) || c.defaultMaxConcurrent < 1
    || !Number.isSafeInteger(c.defaultMaxWaitMin) || c.defaultMaxWaitMin < 1) bad('capabilities are incomplete');
  if (!(b.secretEnv instanceof RegExp) || b.secretEnv.global || b.secretEnv.sticky) bad('secretEnv must be a RegExp without g/y');
  if (c.buildEnvironment && (typeof b.environmentName !== 'function' || typeof b.baseVersion !== 'function')) bad('buildEnvironment needs environmentName() and baseVersion()');
  for (const f of b.projectFields || []) if (!f?.key || !f.label || typeof f.validate !== 'function') bad('a project field needs key, label and validate()');
}
