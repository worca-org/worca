import { posix } from 'node:path';
import { isSeq } from 'yaml';
import { splitLines, fact, memberForImage, imageRepo, isLibraryImage, onePerKey, cleanUnresolved, isSamplePath, aliasable, hasCode } from './lib/text.mjs';
import { loadYaml, nodeAt, entries, walkScalars, yamlProblem } from './lib/yaml.mjs';
import { classifyValue, isPlaceholder, PEER_KEY_RE, shellTarget, unresolvedValue } from './lib/urls.mjs';
import { hostName } from '../../../shared/workspace-map/keys.mjs';
import { isTestPath } from '../files.mjs';
import { COMPOSE_FILE_RE } from './deploy-compose.mjs';

const WORKLOADS = new Set(['Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet', 'Job', 'CronJob', 'Pod', 'Rollout', 'DeploymentConfig']);
const podSpecPath = (kind, apiVersion) => {
  if (kind === 'Pod') return ['spec'];
  if (kind === 'CronJob') return ['spec', 'jobTemplate', 'spec', 'template', 'spec'];
  if (kind === 'Service' && /^serving\.knative\.dev\//.test(apiVersion || '')) return ['spec', 'template', 'spec'];
  return WORKLOADS.has(kind) ? ['spec', 'template', 'spec'] : null;
};
const get = (o, path) => path.reduce((a, k) => (a && typeof a === 'object' ? a[k] : undefined), o);
const dirOf = (rel) => posix.dirname(rel);
const isObj = (o) => o && typeof o === 'object' && !Array.isArray(o);
const NAMESPACE_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const VALUE_MAX = 4096;
const fits = (v) => typeof v === 'string' && v.length <= VALUE_MAX;

const memberNamed = (ctx, name) => memberForImage(ctx, name);
const words = (s) => `_${String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')}_`;
const ownNames = (ctx) => [ctx.member.key, ctx.member.name, ctx.member.dir && posix.basename(String(ctx.member.dir).replace(/\\/g, '/')), ctx.member.projectDir && posix.basename(String(ctx.member.projectDir).replace(/\\/g, '/'))].filter((x) => typeof x === 'string' && x.trim()).map(words);
const namesWorkload = (w, c) => typeof c.image === 'string' && words(c.image).includes(words(w.name));
const namesOwn = (c, ctx) => ownNames(ctx).some((n) => words(imageRepo(c.image) ?? '').includes(n));
const imageNamesWorkload = (w, ctx, guard = true) => w.containers.some((c) => namesWorkload(w, c) && !(guard && namesOwn(c, ctx)));
const fileSet = (ctx) => { ctx.state.fileSet ??= new Set(ctx.files); return ctx.state.fileSet; };

function chartDirOf(ctx, rel) {
  let d = dirOf(rel);
  for (;;) {
    const c = d === '.' ? 'Chart.yaml' : `${d}/Chart.yaml`;
    if (fileSet(ctx).has(c)) return d;
    if (d === '.' || !d) return null;
    d = dirOf(d);
  }
}

function isSubchart(ctx, dir) {
  const m = /^(?:(.*)\/)?charts\/[^/]+$/.exec(dir);
  return !!m && fileSet(ctx).has(m[1] ? `${m[1]}/Chart.yaml` : 'Chart.yaml');
}

function manifest(y, doc, root, js, rel, lines, st) {
  const test = isTestPath(rel);
  const docs = js?.kind === 'List' && Array.isArray(js.items) ? js.items.map((it, i) => [it, ['items', i]]) : [[js, []]];
  for (const [obj, prefix] of docs) {
    if (!isObj(obj) || typeof obj.kind !== 'string') continue;
    const name = fits(get(obj, ['metadata', 'name'])) ? obj.metadata.name : null;
    const ns = get(obj, ['metadata', 'namespace']);
    const namespace = typeof ns === 'string' && NAMESPACE_RE.test(ns) ? ns : null;
    const spec = podSpecPath(obj.kind, obj.apiVersion);
    if (spec) {
      const pod = get(obj, spec) || {};
      const containers = [];
      for (const group of ['containers', 'initContainers']) {
        (Array.isArray(pod[group]) ? pod[group] : []).forEach((c, ci) => {
          if (!isObj(c)) return;
          const env = [];
          const envNode = Array.isArray(c.env) && c.env.length ? nodeAt(doc, root, [...prefix, ...spec, group, ci, 'env']) : null;
          (Array.isArray(c.env) ? c.env : []).forEach((e, ei) => {
            if (!isObj(e) || !fits(e.name)) return;
            const cmRef = get(e, ['valueFrom', 'configMapKeyRef', 'name']);
            if (typeof e.value === 'string') env.push({ name: e.name, value: e.value, line: y.lineOf(nodeAt(doc, isSeq(envNode) ? envNode.items[ei] : null, ['value'])) });
            if (typeof cmRef === 'string') env.push({ configMap: cmRef });
          });
          const refs = [...(Array.isArray(c.envFrom) ? c.envFrom : []).map((f) => get(f, ['configMapRef', 'name'])), ...env.map((e) => e.configMap)].filter((x) => typeof x === 'string');
          containers.push({ image: fits(c.image) ? c.image : null, env: env.filter((e) => !e.configMap), refs });
        });
      }
      const volumeRefs = (Array.isArray(pod.volumes) ? pod.volumes : []).map((v) => get(v, ['configMap', 'name'])).filter((x) => typeof x === 'string');
      const labels = { ...(get(obj, ['metadata', 'labels']) || {}), ...(get(obj, [...spec.slice(0, -1), 'metadata', 'labels']) || {}) };
      if (typeof name === 'string') st.workloads.push({ name, namespace, labels, containers, volumeRefs, rel, lines, test });
      continue;
    }
    if (obj.kind === 'Service' && typeof name === 'string') {
      const selector = get(obj, ['spec', 'selector']);
      st.services.push({ name, namespace, selector: isObj(selector) && Object.keys(selector).length ? selector : null, test });
    } else if (obj.kind === 'Ingress') {
      const backendsOf = (http) => (Array.isArray(http?.paths) ? http.paths : []).map((p) => get(p, ['backend', 'service', 'name']) ?? get(p, ['backend', 'serviceName'])).filter((x) => typeof x === 'string');
      const def = get(obj, ['spec', 'defaultBackend', 'service', 'name']) ?? get(obj, ['spec', 'backend', 'serviceName']);
      for (const r of Array.isArray(get(obj, ['spec', 'rules'])) ? obj.spec.rules : []) {
        const backends = backendsOf(r?.http);
        if (!backends.length && typeof def === 'string') backends.push(def);
        if (fits(r?.host) && backends.length) st.ingress.push({ host: r.host, backends, test });
      }
    } else if (obj.kind === 'ConfigMap' && typeof name === 'string' && isObj(obj.data)) {
      const data = [];
      const lineOf = new Map(entries(doc, nodeAt(doc, root, [...prefix, 'data'])).map((e) => [e.key, y.lineOf(nodeAt(doc, e.value, []))]));
      for (const [k, v] of Object.entries(obj.data)) {
        if (typeof v === 'string') data.push({ name: k, value: v, line: lineOf.get(k) || 0 });
      }
      st.configMaps.set(name, { rel, lines, data });
    }
  }
}

function detect({ rel, text }, ctx) {
  const st = ctx.state;
  st.workloads ??= []; st.services ??= []; st.ingress ??= []; st.configMaps ??= new Map(); st.values ??= []; st.charts ??= new Map();
  const base = posix.basename(rel);
  const lines = splitLines(text);
  if (/^serverless\.ya?ml$/i.test(base)) {
    if (isTestPath(rel)) return undefined;
    const y = loadYaml(text);
    const svc = y.docs[0]?.js?.service;
    const name = typeof svc === 'string' ? svc : isObj(svc) && typeof svc.name === 'string' ? svc.name : null;
    return name && !name.includes('${') && aliasable(rel, name) ? { aliases: [{ value: name, source: 'serverless' }] } : undefined;
  }
  if (base === 'Chart.yaml') {
    const y = loadYaml(text);
    const name = y.docs[0]?.js?.name;
    if (typeof name === 'string' && name && !isTestPath(rel) && !isSubchart(ctx, dirOf(rel))) st.charts.set(dirOf(rel), name);
    return undefined;
  }
  const chartDir = chartDirOf(ctx, rel);
  if (chartDir !== null) {
    const inChart = chartDir === '.' ? rel : rel.slice(chartDir.length + 1);
    if (/^templates\//.test(inChart)) return undefined;
    if (/^values[\w.-]*\.ya?ml$/i.test(inChart)) {
      const y = loadYaml(text);
      const budget = {};
      for (const { doc, root } of y.docs) {
        if (walkScalars(y, doc, root, ({ path, value, line }) => {
          const key = String(path[path.length - 1] ?? '');
          if (typeof value !== 'string' || !PEER_KEY_RE.test(key)) return;
          if (path.some((p) => typeof p === 'string' && /^ingress$/i.test(p))) return;
          st.values.push({ chartDir, key: path.join('.'), shells: classifyValue(value, key), rel, lines, line });
        }, budget)) { y.errors.push('yaml too large'); break; }
      }
      const problem = yamlProblem(y);
      return problem ? { unresolved: cleanUnresolved(st, rel, [{ kind: 'service', raw: rel, file: rel, line: 1, reason: `yaml parse error: ${problem}` }]) } : undefined;
    }
  }
  if (!/^[ \t]*kind[ \t]*:/m.test(text) || !/^[ \t]*apiVersion[ \t]*:/m.test(text)) return undefined;
  const y = loadYaml(text);
  for (const { doc, root, js } of y.docs) manifest(y, doc, root, js, rel, lines, st);
  const problem = yamlProblem(y);
  return problem ? { unresolved: cleanUnresolved(st, rel, [{ kind: 'service', raw: rel, file: rel, line: 1, reason: `yaml parse error: ${problem}` }]) } : undefined;
}

function finish(ctx) {
  const st = ctx.state;
  const own = ctx.member.key;
  const facts = [];
  const aliases = [];
  const unresolved = [];
  const seen = new Set();
  const alias = (value, subject, source, namespace = null) => {
    if (typeof value !== 'string' || !value.trim() || !subject) return;
    const named = memberNamed(ctx, value);
    if (named && named.key !== subject) return;
    for (const v of namespace ? [value, `${value}.${namespace}`] : [value]) {
      const id = `${v}\u0000${subject}`;
      if (seen.has(id)) continue;
      seen.add(id);
      aliases.push(subject === own ? { value: v, source } : { value: v, source, member: subject });
    }
  };
  const emit = (shells, env, rel, lines, detail, key) => {
    for (const s of shells) {
      const { target, confidence } = shellTarget(s, key);
      facts.push(fact({ kind: s.kind, dir: 'consumes', key: s.key, rel, lines, line: env.line, needle: s.needle, alt: String(key).split('.').pop(), detail, target, confidence }));
    }
  };
  const subjectOfWorkload = new Map();
  const guessOfWorkload = new Map();
  const ownImage = new Map();
  const byLabel = new Map();
  const workloads = st.workloads || [];
  const imaged = (w) => w.containers.some((c) => typeof c.image === 'string' && c.image.trim());
  const imageMember = new Map();
  for (const w of workloads) {
    const m = imaged(w) ? w.containers.map((c) => memberForImage(ctx, c.image)).find(Boolean) : null;
    w.imageMember = m ? m.key : null;
    if (m && !imageMember.has(w.name)) imageMember.set(w.name, m.key);
  }
  const prefixed = new Set();
  for (const w of workloads) {
    const m = imaged(w) && w.containers.some((c) => namesWorkload(w, c) && namesOwn(c, ctx)) ? memberNamed(ctx, w.name) : null;
    if (m && m.key !== own) prefixed.add(m.key);
  }
  const guard = prefixed.size < 2;
  for (const w of workloads) {
    if (!imaged(w)) continue;
    const tied = w.imageMember ?? imageMember.get(w.name) ?? (imageNamesWorkload(w, ctx, guard) || !hasCode(ctx) ? memberNamed(ctx, w.name)?.key : null);
    w.subject = tied ?? (w.containers.every((c) => isLibraryImage(c.image)) ? null : own);
    w.guess = tied == null && w.subject === own && (!hasCode(ctx) || !w.containers.some((c) => { if (!ownImage.has(c.image)) ownImage.set(c.image, namesOwn(c, ctx)); return ownImage.get(c.image); }));
    if (!subjectOfWorkload.get(w.name)) { subjectOfWorkload.set(w.name, w.subject); guessOfWorkload.set(w.name, w.guess); }
  }
  for (const w of workloads) {
    if (!imaged(w)) { w.subject = subjectOfWorkload.get(w.name) ?? null; w.guess = guessOfWorkload.get(w.name) === true; }
    const subject = w.subject;
    for (const [k, v] of Object.entries(w.labels)) {
      const key = `${k}\u0000${v}`;
      if (!byLabel.has(key)) byLabel.set(key, []);
      byLabel.get(key).push(w);
    }
    if (!w.test) alias(w.name, subject, w.guess ? 'deploy-self' : 'k8s', w.namespace);
    if (subject !== own) continue;
    for (const c of w.containers) {
      for (const e of c.env) {
        const shells = classifyValue(e.value, e.name);
        if (!shells.length && isPlaceholder(e.value) && PEER_KEY_RE.test(e.name)) unresolved.push({ kind: 'service', raw: `${e.name}=${unresolvedValue(e.value)}`, file: w.rel, line: e.line, reason: 'placeholder' });
        emit(shells, e, w.rel, w.lines, `${e.name} (${w.name})`, e.name);
      }
    }
    const refs = new Set([...w.containers.flatMap((c) => c.refs), ...w.volumeRefs]);
    for (const ref of refs) {
      const cm = st.configMaps?.get(ref);
      if (!cm) continue;
      for (const d of cm.data) emit(classifyValue(d.value, d.name), d, cm.rel, cm.lines, `${d.name} (configmap ${ref})`, d.name);
    }
  }
  const code = hasCode(ctx);
  const subjectOfService = new Map();
  for (const s of st.services || []) {
    if (!s.selector) continue;
    const pairs = Object.entries(s.selector);
    let pool = null;
    for (const [k, v] of pairs) { const list = byLabel.get(`${k}\u0000${v}`) || []; if (!pool || list.length < pool.length) pool = list; }
    const w = (pool || []).find((x) => pairs.every(([k, v]) => x.labels[k] === v));
    const subject = w ? w.subject : code ? own : null;
    subjectOfService.set(s.name, subject);
    if (!s.test) alias(s.name, subject, w?.guess ? 'deploy-self' : 'k8s', s.namespace);
  }
  const selectorless = new Set((st.services || []).filter((s) => !s.selector).map((s) => s.name));
  const hostSubjects = new Map();
  for (const i of st.ingress || []) {
    if (i.test) continue;
    const h = hostName(i.host);
    if (!hostSubjects.has(h)) hostSubjects.set(h, new Set());
    for (const b of i.backends) {
      if (subjectOfService.has(b)) hostSubjects.get(h).add(subjectOfService.get(b));
      else if (subjectOfWorkload.has(b)) hostSubjects.get(h).add(subjectOfWorkload.get(b));
      else if (!code) hostSubjects.get(h).add(null);
      else if (!selectorless.has(b)) { const n = memberNamed(ctx, b); hostSubjects.get(h).add(n && n.key !== own ? null : own); }
    }
  }
  for (const [h, subjects] of hostSubjects) if (subjects.size === 1) alias(h, [...subjects][0], 'k8s-ingress');
  const valuesByChart = new Map();
  for (const v of st.values || []) {
    if (!valuesByChart.has(v.chartDir)) valuesByChart.set(v.chartDir, []);
    valuesByChart.get(v.chartDir).push(v);
  }
  for (const [dir, name] of st.charts || []) {
    const m = memberNamed(ctx, name);
    const subject = m ? m.key : own;
    alias(name, subject, !m && (!code || !ownNames(ctx).some((n) => words(name).includes(n))) ? 'deploy-self' : 'helm');
    if (subject !== own) continue;
    const otherOf = (x) => { const o = !m && x && !hasCode(ctx) ? memberNamed(ctx, x) : null; return !!o && o.key !== own; };
    for (const v of valuesByChart.get(dir) || []) {
      if (otherOf(/^values-(.+)\.ya?ml$/i.exec(posix.basename(v.rel))?.[1])) continue;
      emit(v.shells, v, v.rel, v.lines, `${v.key} (helm values)`, v.key);
    }
  }
  return { facts: onePerKey(facts), aliases, unresolved: cleanUnresolved(st, null, unresolved) };
}

export default Object.freeze({
  id: 'deploy-k8s',
  claims: (rel) => /\.ya?ml$/i.test(rel) && !COMPOSE_FILE_RE.test(rel) && !isSamplePath(rel),
  detect,
  finish,
});
