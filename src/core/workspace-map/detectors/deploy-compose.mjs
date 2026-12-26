import { resolve } from 'node:path';
import { splitLines, fact, memberForPath, memberForImage, samePathOrInside, onePerKey, cleanUnresolved, isSamplePath } from './lib/text.mjs';
import { isTestPath } from '../files.mjs';
import { loadYaml, nodeAt, entries, keyLine, yamlProblem } from './lib/yaml.mjs';
import { classifyValue, isPlaceholder, PEER_KEY_RE, shellTarget, unresolvedValue } from './lib/urls.mjs';
import { isSeq, isScalar } from 'yaml';

export const COMPOSE_FILE_RE = /(^|\/)(docker-)?compose([.-][\w.-]+)?\.ya?ml$/i;
const TEST_STACK_RE = /(?:^|\/)(?:docker-)?compose[.-](?:[\w-]+[.-])?(?:tests?|e2e|it|integration)[.-][^/]*$/i;

function nestedContext(ctx, rel, context, subject) {
  const dir = resolve(ctx.member.projectDir, ...rel.split('/').slice(0, -1), context.trim().replace(/\\/g, '/'));
  return !samePathOrInside(dir, subject.projectDir);
}
const multiWord = (name) => /[-_.]/.test(name.trim());
const VALUE_MAX = 4096;
const fits = (v) => typeof v === 'string' && v.length <= VALUE_MAX;
const words = (s) => `_${String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')}_`;
function perService(build, context, name) {
  const dockerfile = build && typeof build === 'object' && fits(build.dockerfile) ? build.dockerfile : '';
  const named = isPlaceholder(dockerfile) && words(name).split('_').some((w) => w.length > 1 && words(dockerfile.replace(/:-[^}]*/g, '')).includes(`_${w}_`));
  return named || words(`${context} ${dockerfile}`).includes(words(name));
}

function envPairs(y, doc, envNode) {
  const out = [];
  if (isSeq(envNode)) {
    for (const it of envNode.items) {
      if (!isScalar(it) || typeof it.value !== 'string') continue;
      const eq = it.value.indexOf('=');
      if (eq > 0 && eq <= VALUE_MAX) out.push({ name: it.value.slice(0, eq), value: it.value.slice(eq + 1), line: y.lineOf(it) });
    }
    return out;
  }
  for (const e of entries(doc, envNode)) {
    const v = nodeAt(doc, e.value, []);
    if (isScalar(v) && v.value != null && e.key.length <= VALUE_MAX) out.push({ name: e.key, value: String(v.value), line: y.lineOf(v) || y.lineOf(e.keyNode) });
  }
  return out;
}

function detect({ rel, text }, ctx) {
  const lines = splitLines(text);
  const nameTest = !isTestPath(rel) && TEST_STACK_RE.test(rel);
  const test = isTestPath(rel) || nameTest;
  const y = loadYaml(text);
  const facts = [];
  const aliases = [];
  const unresolved = [];
  const problem = yamlProblem(y);
  if (problem) unresolved.push({ kind: 'service', raw: rel, file: rel, line: 1, reason: `yaml parse error: ${problem}` });
  const own = ctx.member.key;
  for (const { doc, root, js } of y.docs) {
    const services = js && typeof js === 'object' && js.services && typeof js.services === 'object' ? js.services : null;
    if (!services) continue;
    const svcNodes = new Map(entries(doc, nodeAt(doc, root, ['services'])).map((e) => [e.key, e.value]));
    for (const [name, svc] of Object.entries(services)) {
      if (!svc || typeof svc !== 'object') continue;
      const node = svcNodes.get(name) ?? null;
      const context = typeof svc.build === 'string' ? svc.build : svc.build && typeof svc.build === 'object' ? (svc.build.context ?? '.') : null;
      let subject = null;
      let nested = false;
      if (fits(context)) {
        if (isPlaceholder(context) || context.includes('${')) {
          unresolved.push({ kind: 'service', raw: `build: ${unresolvedValue(context)}`, file: rel, line: keyLine(y, doc, node, ['build']) || 1, reason: 'compose variable in build context' });
        } else {
          subject = memberForPath(ctx, rel, context);
          nested = !!subject && nestedContext(ctx, rel, context, subject);
        }
      }
      const imageMember = fits(svc.image) ? memberForImage(ctx, svc.image) : null;
      subject ??= imageMember;
      const named = subject?.key === own && imageMember?.key !== own && perService(svc.build, context, name) ? memberForImage(ctx, name) : null;
      if (named && named.key !== own) { subject = named; nested = false; }
      if (!subject) continue;
      const aliasNames = [name, svc.container_name, svc.hostname];
      if (svc.networks && typeof svc.networks === 'object' && !Array.isArray(svc.networks)) {
        for (const n of Object.values(svc.networks)) if (n && Array.isArray(n.aliases)) aliasNames.push(...n.aliases);
      }
      const other = (x) => { const m = memberForImage(ctx, x); return !!m && m.key !== subject.key; };
      const ok = (x) => fits(x) && x.trim() && !other(x) && (!nested || multiWord(x));
      const guess = subject.key === own && (nested || (typeof context === 'string' && imageMember?.key !== own && perService(svc.build, context, name)));
      for (const a of test ? [] : new Set(aliasNames.filter(ok))) {
        aliases.push(subject.key === own ? { value: a, source: guess ? 'deploy-self' : 'compose' } : { value: a, source: 'compose', member: subject.key });
      }
      if (subject.key !== own || nameTest) continue;
      const dep = nodeAt(doc, node, ['depends_on']);
      const depNames = isSeq(dep)
        ? dep.items.map((it) => ({ name: isScalar(it) ? String(it.value) : null, line: y.lineOf(it) }))
        : entries(doc, dep).map((e) => ({ name: e.key, line: y.lineOf(e.keyNode) }));
      for (const d of depNames) {
        if (!d.name || d.name.length > VALUE_MAX) continue;
        facts.push(fact({ kind: 'service', dir: 'consumes', key: d.name, rel, lines, line: d.line, needle: d.name, detail: `compose depends_on (${name})`, target: d.name, confidence: 'exact' }));
      }
      const links = nodeAt(doc, node, ['links']);
      if (isSeq(links)) {
        for (const it of links.items) {
          if (!isScalar(it) || (typeof it.value === 'string' && it.value.length > VALUE_MAX)) continue;
          const target = String(it.value).split(':')[0];
          facts.push(fact({ kind: 'service', dir: 'consumes', key: target, rel, lines, line: y.lineOf(it), needle: target, detail: `compose links (${name})`, target, confidence: 'exact' }));
        }
      }
      for (const env of envPairs(y, doc, nodeAt(doc, node, ['environment']))) {
        const shells = classifyValue(env.value, env.name);
        if (!shells.length && isPlaceholder(env.value) && PEER_KEY_RE.test(env.name)) {
          unresolved.push({ kind: 'service', raw: `${env.name}=${unresolvedValue(env.value)}`, file: rel, line: env.line, reason: 'placeholder' });
        }
        for (const s of shells) {
          const { target, confidence } = shellTarget(s, env.name);
          facts.push(fact({ kind: s.kind, dir: 'consumes', key: s.key, rel, lines, line: env.line, needle: s.needle, alt: env.name, detail: `${env.name} (${name})`, target, confidence }));
        }
      }
    }
  }
  return { facts: onePerKey(facts), aliases, unresolved: cleanUnresolved(ctx.state, rel, unresolved) };
}

export default Object.freeze({
  id: 'deploy-compose',
  claims: (rel) => COMPOSE_FILE_RE.test(rel) && !isSamplePath(rel),
  detect,
});
