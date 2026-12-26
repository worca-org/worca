import { basename } from 'node:path';
import { splitLines, fact, blankComments, onePerKey, cleanUnresolved, clip } from './lib/text.mjs';
import { loadYaml, nodeAt, entries, yamlProblem, fileBudget } from './lib/yaml.mjs';
import { splitAuthority, aliasOf, internalHost } from './lib/urls.mjs';
import { hostName } from '../../../shared/workspace-map/keys.mjs';
import { LIMITS } from '../../../shared/workspace-map/limits.mjs';

const METHODS = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);
const GATE_RE = /(?:^|[{,])[ \t]*["']?(openapi|swagger)["']?[ \t]*:[ \t]*["']?[23]\./m;
const SKIP_RE = /(^|\/)(package(-lock)?\.json|tsconfig[\w.-]*\.json|composer\.(json|lock)|[\w.-]*\.lock|pnpm-lock\.yaml|yarn\.lock)$/i;
const VENDORED_RE = /(^|\/)(third[_-]?party|external|vendor[^/]*)\//i;

const namesOf = (m) => [m?.key, m?.name, m?.dir && basename(m.dir), m?.projectDir && basename(m.projectDir)]
  .filter((x) => typeof x === 'string' && x).map((x) => x.toLowerCase());

function otherMemberForHost(ctx, host) {
  const whole = hostName(host);
  if (!whole) return null;
  const label = internalHost(whole) ? aliasOf(host) : whole;
  if (!label) return null;
  const own = new Set(namesOf(ctx.member).flatMap((n) => [n, ...n.split(/[-_.]+/)]));
  if (own.has(label)) return null;
  for (const m of ctx.members || []) {
    if (m.key !== ctx.member?.key && namesOf(m).includes(label)) return m;
  }
  return null;
}

function detect({ rel, text }, ctx) {
  if (!GATE_RE.test(text)) return undefined;
  if (VENDORED_RE.test(rel)) return { unresolved: cleanUnresolved(ctx?.state, rel, [{ kind: 'http', raw: rel, file: rel, line: 1, reason: 'third-party spec (vendored)' }]) };
  const lines = splitLines(text);
  const json = /\.json$/i.test(rel);
  const y = loadYaml(json ? blankComments(text, { slash: true, quotes: '"' }) : text, { json, maxBytes: LIMITS.MAX_FILE_BYTES });
  const walk = fileBudget(text);
  const facts = [];
  for (const { doc, root, js } of y.docs) {
    if (!js || typeof js !== 'object' || (!js.openapi && !js.swagger)) continue;
    const serverUrls = [...new Set(Array.isArray(js.servers) ? js.servers.map((s) => s?.url).filter((u) => typeof u === 'string') : [])];
    if (typeof js.host === 'string') serverUrls.push(`http://${js.host}${typeof js.basePath === 'string' ? js.basePath : ''}`);
    let target = null;
    let prefix = typeof js.basePath === 'string' ? js.basePath : '';
    for (const u of serverUrls) {
      const m = /^[a-z][a-z0-9+.-]*:\/\/(.*)$/i.exec(u);
      const { host, path } = m ? splitAuthority(m[1]) : { host: '', path: u.startsWith('/') ? u : '' };
      if (!prefix && path && path !== '/') prefix = path;
      if (!target && host && otherMemberForHost(ctx, host)) target = host;
    }
    prefix = clip(prefix, LIMITS.DETAIL_MAX);
    const dir = target ? 'consumes' : 'provides';
    for (const p of entries(doc, nodeAt(doc, root, ['paths'], walk), walk)) {
      if (!p.key.startsWith('/')) continue;
      const line = y.lineOf(p.keyNode);
      for (const op of entries(doc, p.value, walk)) {
        if (op.key.length > 7 || !METHODS.has(op.key.toLowerCase())) continue;
        const method = op.key.toUpperCase();
        const opId = nodeAt(doc, op.value, ['operationId'], walk);
        const detail = [js.swagger ? 'Swagger' : 'OpenAPI', prefix && `prefix ${prefix}`, opId?.value && `operationId ${clip(opId.value, LIMITS.DETAIL_MAX)}`].filter(Boolean).join(', ');
        facts.push(fact({ kind: 'http', dir, key: `${method} ${p.key}`, rel, lines, line, needle: p.key, detail, target: target || undefined, confidence: 'exact' }));
      }
    }
  }
  const problem = yamlProblem(y, walk);
  const unresolved = problem ? [{ kind: 'http', raw: rel, file: rel, line: 1, reason: `parse error: ${problem}` }] : [];
  return { facts: onePerKey(facts), unresolved: cleanUnresolved(ctx?.state, rel, unresolved) };
}

export default Object.freeze({
  id: 'api-openapi',
  claims: (rel) => /\.(ya?ml|json)$/i.test(rel) && !SKIP_RE.test(rel),
  detect,
});
