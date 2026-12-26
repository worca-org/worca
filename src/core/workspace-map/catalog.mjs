import { realpath } from 'node:fs/promises';

import { LIMITS, MAP_VERSION } from '../../shared/workspace-map/limits.mjs';
import { KIND_LABELS, checkSurvey, storedCheckError } from '../../shared/workspace-map/schema.mjs';
import { cutQuery, envStems, hostAlias, hostName, httpTerm, normBody, normKey, normPath, pathSuffixMatch } from '../../shared/workspace-map/keys.mjs';
import { entryId } from '../../shared/workspace-map/ids.mjs';
import { redactSecrets } from '../../shared/workspace-map/redact.mjs';
import { mapWithCap } from '../fanout.mjs';
import { blankGraphql, sdlFields } from './detectors/api-graphql.mjs';
import { isTestPath, listMemberFiles, readText } from './files.mjs';
import { createFileCache, verifyFact } from './verify.mjs';
import { extractLiterals } from './lexer.mjs';
import { aliasTier, GUESS_SOURCES } from './alias-tiers.mjs';

const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const msg = (err) => redactSecrets(String((err && err.message) || err || 'unknown error')).slice(0, 300);
const SOURCE_ORDER = Object.freeze(['static', 'survey', 'usage', 'candidate']);
const SKIP_SCAN_RE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|go\.sum|poetry\.lock|Pipfile\.lock|composer\.lock|Gemfile\.lock|packages\.lock\.json|gradle\.lockfile)$|\.(min\.[a-z]+|map|svg|lock)$/i;
const PROTECTED_RE = /(^|\/)(\.env[^/]*|[^/]*\.(pem|key|p12|pfx)|\.npmrc|\.netrc|id_[^/]*)$/i;
const INTERNAL_SUFFIXES = Object.freeze(['.internal', '.local', '.localhost', '.lan', '.svc', '.cluster.local', '.consul', '.docker', '.home.arpa']);
const internalHost = (host) => !host.includes('.') || INTERNAL_SUFFIXES.some((s) => host.endsWith(s));
const publicHost = (value, aliasIndex) => {
  const h = hostName(value);
  if (!h || internalHost(h) || aliasIndex[h]) return false;
  return value.includes('://') || (!/[A-Z_]/.test(value.split(/[/?#]/)[0]) && !envStems(value).length);
};

function hostKey(value, aliasIndex) {
  const host = hostName(value);
  if (!host) return null;
  if (aliasIndex[host]) return host;
  if (!internalHost(host)) return null;
  const a = hostAlias(value);
  return a && aliasIndex[a] ? a : null;
}

export function isScanSkipped(rel) {
  return typeof rel !== 'string' || !rel || isTestPath(rel) || SKIP_SCAN_RE.test(rel) || PROTECTED_RE.test(rel);
}
const BUILD_FILE_RE = /(^|\/)(pom\.xml|[^/]*\.gradle(\.kts)?)$/;
const SQL_RE = /\b(select|insert\s+into|update|delete\s+from|from|join|into|create\s+table|alter\s+table)\b/i;
const ORM_RE = /(@Table\s*\(|@Entity\s*\(|__tablename__|db_table|tableName|\.table\s*\(|TableName\s*\(|@@map\s*\()/;
const IMPORT_LINE_RE = /^\s{0,64}(?:from\s{1,16}[\w.]{1,256}\s{1,16})?import\s|(?:\bfrom|\brequire\s{0,16}\(|\bimport\(?)\s{0,16}['"`]/;
const GO_IMPORT_BLOCK_RE = /^\s{0,64}import\s{0,16}\([^)]*$/;

function importLineTest(rel, lines) {
  let block = null;
  const memo = new Map();
  return (n) => {
    if (!memo.has(n)) {
      if (block === null) {
        block = new Set();
        if (/\.go$/i.test(rel)) {
          let open = false;
          lines.forEach((l, i) => {
            if (open) {
              if (/^\s*\)/.test(l)) open = false;
              else block.add(i + 1);
            } else if (GO_IMPORT_BLOCK_RE.test(l)) open = true;
          });
        }
      }
      memo.set(n, block.has(n) || IMPORT_LINE_RE.test(lines[n - 1] || ''));
    }
    return memo.get(n);
  };
}
const TERMS_PER_MEMBER_IN_BRIEF = 8;
const HOST_ADDRESSED = Object.freeze(['http', 'grpc', 'graphql', 'service']);
const arr = (v) => (Array.isArray(v) ? v : []);
const isObj = (v) => v !== null && typeof v === 'object';
// Why: A name with U+2028, U+0085, \v or \f would forge a line in the brief an agent follows.
export const one = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '').replace(/[\r\n\v\f\x85\p{Zl}\p{Zp}]+/gu, ' ');

export function usageBriefPath(key) {
  return `usage-briefs/${String(key).replace(/[^A-Za-z0-9._-]/g, '_')}.md`;
}

export function displayOf(kind, key, label = null) {
  if (kind === 'other' && typeof label === 'string' && label.trim()) return label.trim().slice(0, 120);
  let d = String(key ?? '').replace(/\s+/g, ' ').trim();
  if (kind === 'pkg') d = d.slice(d.indexOf(':') + 1);
  return d.slice(0, 120);
}

export function termsOf(kind, norm) {
  const body = normBody(norm);
  switch (kind) {
    case 'pkg': return [body.slice(body.indexOf(':') + 1)].filter(Boolean);
    case 'http': {
      const t = httpTerm(body.slice(body.indexOf(' ') + 1));
      return t ? [t] : [];
    }
    case 'topic': return body.length >= 3 && !/[*#>]/.test(body) ? [body] : [];
    case 'service': return body ? [body] : [];
    case 'grpc': {
      const svc = body.split('/')[0];
      const short = svc.split('.').pop();
      return [...new Set([svc, short])].filter((t) => t.length >= 3);
    }
    case 'db': {
      if (!norm.startsWith('table:')) return [];
      const last = body.split('.').pop();
      return [...new Set([body, last])].filter((t) => t.length >= 4);
    }
    default: return [];
  }
}

function emptyCatalog(name) {
  return { version: MAP_VERSION, workspace: { name: String(name ?? '') }, members: {}, entries: [],
    aliasIndex: Object.create(null), ambiguousAliases: {}, consumes: {}, candidates: {}, rejected: [], briefs: {}, errors: [] };
}

function extractMembers(extract) {
  const ms = extract && typeof extract === 'object' && extract.members && typeof extract.members === 'object' ? extract.members : {};
  return Object.values(ms)
    .filter((m) => m && typeof m.key === 'string' && m.key && typeof m.dir === 'string' && m.dir)
    .sort((a, b) => byStr(a.key, b.key));
}

const evidenceOf = (f) => ({ file: f.file, line: f.line, match: f.match });
// Why: Redaction can miss a secret in an unverified match, detail or target: a rejected fact keeps none.
const rejectedFact = (f) => ({ kind: f.kind, key: (f.kind === 'http' ? cutQuery(redactSecrets(String(f.key ?? ''))) : redactSecrets(String(f.key ?? ''))).slice(0, 200), file: redactSecrets(String(f.file ?? '')).slice(0, 300), line: f.line });

function dedupe(facts, limits) {
  const groups = new Map();
  for (const f of facts) {
    const k = `${f.dir}|${f.norm}|${f.external ? 'external' : ''}|${f.named || ''}|${f.guess || ''}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(f);
  }
  const rank = (f) => (f.test ? 2 : 0) + (f.source === 'static' ? 0 : 1);
  const str = (v) => (typeof v === 'string' ? v : '');
  const order = (a, b) => rank(a) - rank(b) || byStr(a.file, b.file) || a.line - b.line || byStr(String(a.key), String(b.key)) || byStr(String(a.match), String(b.match))
    || byStr(str(a.detail), str(b.detail)) || byStr(str(a.target), str(b.target)) || byStr(str(a.label), str(b.label));
  return [...groups.values()].map((list) => {
    const sorted = [...list].sort(order);
    const p = sorted[0];
    const seen = new Set();
    const evidence = [];
    for (const f of sorted) {
      const id = `${f.file}:${f.line}`;
      if (seen.has(id) || evidence.length >= limits.EVIDENCE_PER_SIDE) continue;
      seen.add(id);
      evidence.push(evidenceOf(f));
    }
    return {
      ...p,
      detail: p.detail ?? sorted.find((f) => f.detail)?.detail ?? null,
      target: p.target ?? sorted.find((f) => f.target)?.target ?? null,
      confidence: sorted.some((f) => f.source === 'static' && !f.test && f.confidence === 'exact') ? 'exact' : p.confidence ?? null,
      sources: SOURCE_ORDER.filter((s) => sorted.some((f) => f.source === s)),
      test: sorted.every((f) => f.test),
      evidence,
    };
  }).sort((a, b) => byStr(a.dir, b.dir) || byStr(a.kind, b.kind) || byStr(a.norm, b.norm) || byStr(a.external ? 'x' : '', b.external ? 'x' : '')
    || byStr(a.named || '', b.named || '') || byStr(a.guess || '', b.guess || '') || byStr(a.file, b.file) || a.line - b.line);
}

function containsRun(hay, needle) {
  outer: for (let i = 0; i + needle.length <= hay.length; i += 1) {
    for (let j = 0; j < needle.length; j += 1) if (hay[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

const looksHost = (v) => /^[a-z][a-z0-9+.-]*:\/\//i.test(v) || /^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(v) || /^[\w-]+:\d+(\/\S*)?$/.test(v);

export function routeIndex(items, pathOf) {
  const at = new Map();
  const lengths = new Set();
  for (const it of items) {
    const segs = String(pathOf(it) ?? '').split('/').filter(Boolean);
    if (!segs.length) continue;
    lengths.add(segs.length);
    segs.forEach((s, j) => { const k = `${segs.length}|${segs.length - 1 - j}|${s}`; if (!at.has(k)) at.set(k, []); at.get(k).push(it); });
  }
  const lens = [...lengths].sort((a, b) => a - b);
  return (path) => {
    const c = String(path ?? '').split('/').filter(Boolean);
    const out = [];
    for (const L of lens) {
      if (L > c.length) break;
      let best = null;
      for (let d = 0, tried = 0; d < L && tried < 8; d += 1) {
        const s = c[c.length - 1 - d];
        if (s === '{}') continue;
        tried += 1;
        const same = at.get(`${L}|${d}|${s}`) || [];
        const any = at.get(`${L}|${d}|{}`) || [];
        if (!best || same.length + any.length < best[0].length + best[1].length) best = [same, any];
      }
      if (best) for (const list of best) for (const x of list) out.push(x);
    }
    return out;
  };
}

function buildIndex(entries) {
  const idx = { exact: new Map(), maven: new Map(), service: new Map(), table: new Map(), http: [], httpNear: null, httpTerm: new Map(), size: 0 };
  const put = (map, k, v) => { if (!map.has(k)) map.set(k, []); map.get(k).push(v); };
  const add = (map, term, e) => { put(map, term, e); idx.size += 1; };
  for (const e of entries) {
    for (const t of e.terms) {
      if (e.kind === 'pkg' && e.norm.startsWith('pkg:maven:')) add(idx.maven, t, e);
      else if (e.kind === 'pkg' || e.kind === 'topic' || e.kind === 'grpc') add(idx.exact, t, e);
      else if (e.kind === 'service') add(idx.service, t, e);
      else if (e.kind === 'db') add(idx.table, t.toLowerCase(), e);
      else if (e.kind === 'http') {
        const body = normBody(e.norm);
        const path = body.slice(body.indexOf(' ') + 1);
        const h = { e, path, term: t.split('/').filter(Boolean), i: idx.http.length };
        idx.http.push(h);
        idx.size += 1;
        if (h.term.length) put(idx.httpTerm, h.term[h.term.length - 1], h);
      }
    }
  }
  idx.httpNear = routeIndex(idx.http, (h) => h.path);
  return idx;
}

function matchLiteral(lit, idx, rel, lineText, isImportLine) {
  const v = lit.value;
  const hits = [];
  for (const e of idx.exact.get(v) || []) hits.push({ e, via: e.kind === 'pkg' && isImportLine(lit.line) ? 'import' : 'literal' });
  if (v.includes('/') && !v.includes(' ')) {
    const pre = [];
    for (let i = v.indexOf('/'); i > 0; i = v.indexOf('/', i + 1)) {
      for (const e of idx.exact.get(v.slice(0, i)) || []) if (e.kind === 'pkg') pre.push(e);
    }
    if (pre.length && isImportLine(lit.line)) for (const e of pre) hits.push({ e, via: 'import' });
  }
  if (idx.maven.size && BUILD_FILE_RE.test(rel)) {
    const ga = v.split(':').slice(0, 2).join(':');
    for (const e of idx.maven.get(ga) || []) hits.push({ e, via: 'import' });
  }
  if (idx.http.length && v.includes('/')) {
    const p = normPath(v);
    if (p && p !== '/') {
      const segs = p.split('/').filter(Boolean);
      const near = new Set(idx.httpNear(p));
      for (const s of segs) if (s !== '{}') for (const h of idx.httpTerm.get(s) || []) near.add(h);
      const hk = looksHost(v) ? hostKey(v, idx.aliasIndex) : null;
      const to = hk ? idx.aliasIndex[hk] : null;
      for (const h of [...near].sort((a, b) => a.i - b.i)) {
        if (to && h.e.member !== to) continue;
        if (pathSuffixMatch(p, h.path) || (h.term.length && containsRun(segs, h.term))) hits.push({ e: h.e, via: 'path' });
      }
    }
  }
  if (idx.service.size && looksHost(v)) {
    const host = hostName(v);
    const named = host && !internalHost(host) ? idx.aliasIndex[host] ?? null : null;
    const a = host && (internalHost(host) || named) ? hostAlias(v) : null;
    for (const e of (a && idx.service.get(a)) || []) if (!named || e.member === named) hits.push({ e, via: 'host' });
  }
  if (idx.table.size) {
    if (SQL_RE.test(v)) {
      for (const tok of new Set(v.toLowerCase().match(/[\w.$]+/g) || [])) for (const e of idx.table.get(tok) || []) hits.push({ e, via: 'sql' });
    } else if (ORM_RE.test(lineText)) {
      for (const e of idx.table.get(v.toLowerCase()) || []) hits.push({ e, via: 'sql' });
    }
  }
  return hits;
}

async function scanMember(m, entries, resolved, limits, aliasIndex) {
  const own = new Set(entries.filter((e) => e.member === m.key).map((e) => e.norm));
  const others = entries.filter((e) => e.member !== m.key && e.terms.length && !resolved.has(e.id) && !own.has(e.norm));
  const idx = buildIndex(others);
  idx.aliasIndex = aliasIndex;
  if (!idx.size) return { list: [], truncated: false };
  const deadline = Date.now() + limits.MEMBER_BUDGET_MS;
  const listing = await listMemberFiles(m.dir, { maxFiles: limits.MAX_FILES_PER_MEMBER, git: m.workMode !== 'folder' });
  const realRoot = await realpath(m.dir).catch(() => null);
  const list = [];
  const perEntry = new Map();
  const seen = new Set();
  let truncated = listing.truncated;
  for (const rel of listing.files) {
    if (isScanSkipped(rel)) continue;
    if (list.length >= limits.MAX_CANDIDATES_PER_MEMBER || Date.now() > deadline) { truncated = true; break; }
    const text = await readText(m.dir, rel, { maxBytes: limits.MAX_FILE_BYTES, realRoot });
    if (text === null) continue;
    const lits = extractLiterals(text);
    if (!lits.length) continue;
    const lines = text.split(/\r?\n/);
    const isImportLine = importLineTest(rel, lines);
    for (const lit of lits) {
      for (const { e, via } of matchLiteral(lit, idx, rel, lines[lit.line - 1] || '', isImportLine)) {
        const id = `${e.id}|${rel}|${lit.line}`;
        if (seen.has(id)) continue;
        const n = perEntry.get(e.id) || 0;
        if (n >= limits.MAX_CANDIDATES_PER_ENTRY) continue;
        if (list.length >= limits.MAX_CANDIDATES_PER_MEMBER) { truncated = true; break; }
        seen.add(id);
        perEntry.set(e.id, n + 1);
        let match = lit.raw.slice(0, limits.MATCH_MAX);
        match = cutQuery(match);
        // Why: A URL cut in the middle is redacted unlike its whole line, so a citation of it fails to verify.
        while (match.length < lit.raw.length && match.length > 1 && redactSecrets(match) !== match) match = match.slice(0, -1);
        list.push({ entry: e.id, file: rel, line: lit.line, match, via });
      }
    }
  }
  return { list, truncated };
}

export async function buildCatalog({ extract, survey, limits = LIMITS } = {}) {
  const out = emptyCatalog(extract?.workspace?.name);
  try {
    const members = extractMembers(extract);
    if (!members.length) { out.errors.push('extract: no members'); return out; }
    const keys = members.map((m) => m.key);
    const surveyDoc = survey && typeof survey === 'object' ? survey : null;
    if (!surveyDoc) out.errors.push('survey: missing or not a JSON object');
    const checked = checkSurvey(surveyDoc, { memberKeys: keys });
    const surveyOf = (k) => (Object.hasOwn(checked.value.members, k) ? checked.value.members[k] : null);
    if (surveyDoc) {
      for (const e of checked.errors) {
        const m = /^members\.([^.[:]+)/.exec(e);
        // Why: This is stored: the raw message repeats the agent's text, which may hold a credential.
        out.rejected.push({ member: m ? redactSecrets(m[1]).slice(0, 100) : null, source: 'survey', reason: storedCheckError(e), fact: null });
      }
    }
    const cache = createFileCache();
    const observed = new Map();
    const counts = new Map();
    for (const m of members) {
      const statics = [...(Array.isArray(m.provides) ? m.provides : []), ...(Array.isArray(m.consumes) ? m.consumes : [])]
        .filter((f) => f && typeof f.norm === 'string' && typeof f.file === 'string');
      const llm = [];
      const sv = surveyOf(m.key);
      const copies = new Set((Array.isArray(m.unresolved) ? m.unresolved : [])
        .filter((u) => u && u.kind === 'graphql' && u.reason === 'client copy of a GraphQL schema' && typeof u.file === 'string')
        .map((u) => u.file.toLowerCase()));
      for (const dir of ['provides', 'consumes']) {
        for (const f of sv ? sv[dir] : []) {
          const v = await verifyFact(m.dir, f, { cache });
          if (!v.ok) { out.rejected.push({ member: m.key, source: 'survey', reason: v.reason, fact: rejectedFact(f) }); continue; }
          const x = v.fact;
          if (x.kind === 'http') { x.key = cutQuery(x.key); x.match = cutQuery(x.match); }
          const norm = normKey(x.kind, x.key);
          if (!norm) { out.rejected.push({ member: m.key, source: 'survey', reason: 'unkeyable', fact: rejectedFact(x) }); continue; }
          if (x.kind === 'graphql' && copies.has(x.file.toLowerCase())) { out.rejected.push({ member: m.key, source: 'survey', reason: 'client copy of a GraphQL schema', fact: rejectedFact(x) }); continue; }
          llm.push({ kind: x.kind, dir, key: x.key, norm, file: x.file, line: x.line, match: x.match,
            detail: x.detail ?? null, label: x.kind === 'other' ? x.label ?? null : null,
            target: dir === 'consumes' ? x.target ?? null : null,
            source: 'survey', detector: null, confidence: null, test: isTestPath(x.file) });
        }
      }
      counts.set(m.key, { static: statics.length, llm: llm.length });
      observed.set(m.key, [...statics, ...llm]);
    }
    const claims = new Map();
    const guessed = new Map();
    const selfGuessed = new Map();
    const MANIFEST_TIER = aliasTier('package.json');
    const DEPLOY_TIER = aliasTier('compose');
    const claim = (alias, key, tier, source = null) => {
      const a = typeof alias === 'string' ? alias.trim().toLowerCase() : '';
      if (!a || a.length > 100 || /\s/.test(a) || a === '__proto__') return;
      if (!claims.has(a)) claims.set(a, new Map());
      const byKey = claims.get(a);
      if (!byKey.has(key) || tier < byKey.get(key)) byKey.set(key, tier);
      if (GUESS_SOURCES.includes(source)) { if (!guessed.has(a)) guessed.set(a, new Set()); guessed.get(a).add(key); }
      if (source === 'deploy-self') { if (!selfGuessed.has(a)) selfGuessed.set(a, new Set()); selfGuessed.get(a).add(key); }
    };
    for (const m of members) {
      claim(m.key, m.key, 0);
      claim(m.name, m.key, 0);
      for (const a of Array.isArray(m.aliases) ? m.aliases : []) {
        claim(a?.value, m.key, aliasTier(a?.source), a?.source);
        if (a?.selfGuess === true) claim(a.value, m.key, aliasTier('deploy-self'), 'deploy-self');
      }
      if (Array.isArray(m.needs) && m.needs.includes('aliases')) for (const a of surveyOf(m.key)?.aliases || []) claim(redactSecrets(a), m.key, aliasTier('survey'), 'survey');
    }
    const aliasesOf = new Map(keys.map((k) => [k, []]));
    for (const [a, byKey] of [...claims.entries()].sort((x, y) => byStr(x[0], y[0]))) {
      const top = Math.min(...byKey.values());
      const owners = [...byKey].filter(([k, t]) => t === top || (top === MANIFEST_TIER && guessed.get(a)?.has(k)) || (top === DEPLOY_TIER && selfGuessed.get(a)?.has(k))).map(([k]) => k).sort(byStr);
      for (const k of owners) aliasesOf.get(k).push(a);
      if (owners.length === 1) out.aliasIndex[a] = owners[0];
      else out.ambiguousAliases[a] = owners;
    }
    const hintValues = (c) => {
      const vals = [];
      if (c.target) vals.push(c.target);
      if (c.kind === 'http') { const u = /[a-z][a-z0-9+.-]{0,31}:\/\/\S+/i.exec(c.key); if (u) vals.push(u[0]); }
      if (c.kind === 'service') vals.push(c.key);
      return vals.map((v) => String(v).trim());
    };
    const hintOf = (c, self = null) => {
      for (const s of hintValues(c)) {
        const direct = s.toLowerCase();
        if (out.aliasIndex[direct]) return direct;
        for (const stem of envStems(s)) if (out.aliasIndex[stem] && out.aliasIndex[stem] !== self) return stem;
        const h = hostKey(s, out.aliasIndex);
        if (h) return h;
      }
      return null;
    };
    const merged = new Map();
    for (const m of members) {
      const facts = observed.get(m.key);
      const at = (f) => `${f.norm}|${f.file}:${f.line}`;
      const hinted = (f) => (f.dir === 'consumes' && HOST_ADDRESSED.includes(f.kind) ? hintOf(f, m.key) : null);
      const namedOf = (f) => { const h = f.confidence !== 'heuristic' ? hinted(f) : null; return h ? out.aliasIndex[h] : ''; };
      const thirdParty = new Set(facts.filter((f) => f.dir === 'consumes' && HOST_ADDRESSED.includes(f.kind) && !hinted(f)
        && hintValues(f).some((v) => publicHost(v, out.aliasIndex))).map(at));
      const namedAt = new Map();
      for (const f of facts) { const n = namedOf(f); if (n) namedAt.set(at(f), namedAt.has(at(f)) && namedAt.get(at(f)) !== n ? '' : n); }
      const guessOf = (f) => { const h = f.confidence === 'heuristic' ? hinted(f) : null; return h ? out.aliasIndex[h] : ''; };
      const guessAt = new Map();
      for (const f of facts) { const n = guessOf(f); if (n) guessAt.set(at(f), guessAt.has(at(f)) && guessAt.get(at(f)) !== n ? '' : n); }
      merged.set(m.key, dedupe(facts.map((f) => {
        if (f.dir !== 'consumes') return f;
        const named = namedOf(f) || namedAt.get(at(f)) || '';
        const g = { ...f, named, guess: named ? '' : guessOf(f) || (hinted(f) ? '' : guessAt.get(at(f)) || '') };
        return thirdParty.has(at(f)) && !hinted(f) ? { ...g, external: true } : g;
      }), limits));
    }
    for (const m of members) {
      for (const f of merged.get(m.key).filter((x) => x.dir === 'provides' && !x.test)) {
        out.entries.push({ id: entryId(m.key, f.kind, f.norm), member: m.key, kind: f.kind, norm: f.norm,
          display: displayOf(f.kind, f.key, f.label), terms: termsOf(f.kind, f.norm), evidence: f.evidence, sources: f.sources,
          confidence: f.confidence ?? null });
      }
    }
    out.entries.sort((a, b) => byStr(a.member, b.member) || byStr(a.kind, b.kind) || byStr(a.norm, b.norm));
    const byNorm = new Map();
    for (const e of out.entries) {
      if (!byNorm.has(e.norm)) byNorm.set(e.norm, []);
      byNorm.get(e.norm).push(e);
    }
    const ownNorms = new Map(members.map((m) => [m.key, new Set(out.entries.filter((e) => e.member === m.key).map((e) => e.norm))]));
    const outsideCopy = new Map();
    for (const m of members) {
      const norms = new Set();
      for (const u of Array.isArray(m.unresolved) ? m.unresolved : []) {
        if (!u || u.kind !== 'graphql' || u.reason !== 'client copy of a GraphQL schema' || typeof u.file !== 'string') continue;
        const text = await readText(m.dir, u.file, { maxBytes: limits.MAX_FILE_BYTES }).catch(() => null);
        if (typeof text !== 'string') continue;
        let keys = [];
        try { keys = [...new Set(sdlFields(blankGraphql(text)).map((x) => normKey('graphql', x.key)).filter(Boolean))]; } catch { continue; }
        const served = keys.filter((n) => (byNorm.get(n) || []).some((e) => e.member !== m.key)).length;
        if (served * 2 < keys.length) for (const n of keys) norms.add(n);
      }
      outsideCopy.set(m.key, norms);
    }
    for (const m of members) {
      out.consumes[m.key] = merged.get(m.key).filter((x) => x.dir === 'consumes').map(({ named: hostNamed, guess, ...c }) => {
        if (c.external) return { ...c, entry: null, toMember: null };
        const strict = HOST_ADDRESSED.includes(c.kind) && !!hostNamed;
        const hint = strict ? null : hintOf(c, m.key);
        const named = strict ? hostNamed : hint ? out.aliasIndex[hint] : null;
        if (strict && named === m.key) return { ...c, entry: null, toMember: null, self: true };
        const httpPath = /^http:\S+ (\S+)$/.exec(c.norm)?.[1];
        if (!strict && httpPath && !httpPath.split('/').some((s) => s && s !== '{}')) return { ...c, entry: null, toMember: null };
        if (ownNorms.get(m.key).has(c.norm) && !strict) return { ...c, entry: null, toMember: null };
        if (c.kind === 'graphql' && !strict && outsideCopy.get(m.key).has(c.norm)) return { ...c, entry: null, toMember: null };
        const hits = c.kind === 'service' && publicHost(c.key, out.aliasIndex) ? [] : (byNorm.get(c.norm) || []).filter((e) => e.member !== m.key);
        const owners = [...new Set(hits.map((e) => e.member))];
        const viaAlias = named && named !== m.key ? named : null;
        let entry = null;
        let toMember = null;
        if (strict) { entry = hits.find((e) => e.member === viaAlias)?.id ?? null; toMember = viaAlias; }
        else if (owners.length === 1) { entry = hits[0].id; toMember = owners[0]; }
        else if (owners.length > 1 && viaAlias && owners.includes(viaAlias)) { entry = hits.find((e) => e.member === viaAlias).id; toMember = viaAlias; }
        else if (viaAlias) toMember = viaAlias;
        return strict ? { ...c, entry, toMember, hostNamed: true } : { ...c, entry, toMember };
      });
    }
    const scans = await mapWithCap(members, limits.EXTRACT_POOL, (m) => {
      const resolved = new Set(out.consumes[m.key].filter((c) => c.entry && !c.test).map((c) => c.entry));
      return scanMember(m, out.entries, resolved, limits, out.aliasIndex).catch((err) => ({ list: [], truncated: true, error: msg(err) }));
    });
    members.forEach((m, i) => {
      out.candidates[m.key] = scans[i].list;
      if (scans[i].error) out.errors.push(`candidates ${m.key}: ${scans[i].error}`);
      const sv = surveyOf(m.key);
      const needs = Array.isArray(m.needs) ? m.needs : [];
      out.members[m.key] = {
        key: m.key, name: typeof m.name === 'string' ? m.name : m.key, dir: m.dir,
        role: m.role || (sv?.role ? redactSecrets(sv.role) : null),
        roleSource: m.role ? 'static' : sv?.role ? 'survey' : null,
        roleFrom: m.roleSource ?? null,
        aliases: aliasesOf.get(m.key),
        stack: Array.isArray(m.stack) ? m.stack : [],
        coverage: m.coverage && typeof m.coverage === 'object' ? m.coverage : { level: 'none', files: 0, scannedFiles: 0, truncated: false, detectors: {} },
        graph: m.graph ?? null,
        surveyStatus: sv ? sv.status : needs.length ? 'failed' : 'skipped',
        unresolved: Array.isArray(m.unresolved) ? m.unresolved : [],
        facts: counts.get(m.key),
        candidatesTruncated: scans[i].truncated,
      };
    });
  } catch (err) {
    out.errors.push(`catalog: ${msg(err)}`);
  }
  return out;
}

const utf8Len = (s) => Buffer.byteLength(s, 'utf8');

function fitLines(items, room, moreText) {
  const out = [];
  let used = 0;
  for (let i = 0; i < items.length; i += 1) {
    const len = utf8Len(items[i]) + 1;
    if (used + len > room - 120) {
      out.push(`- (+${items.length - i} more ${moreText})`);
      return { lines: out, used: used + 120 };
    }
    out.push(items[i]);
    used += len;
  }
  return { lines: out, used };
}

export function usageBriefs(catalog, { catalogPath, checkerCmd, limits = LIMITS } = {}) {
  const cat = catalog && typeof catalog === 'object' ? catalog : emptyCatalog('');
  const members = Object.values(cat.members || {}).filter((m) => m && typeof m.key === 'string').sort((a, b) => byStr(a.key, b.key));
  const entries = arr(cat.entries).filter(isObj);
  const entryById = new Map(entries.map((e) => [e.id, e]));
  const candTotal = members.reduce((n, m) => n + arr(cat.candidates?.[m.key]).length, 0);
  const index = ['# Workspace usage brief', `<!-- worca:catalog=${catalogPath} -->`, `<!-- worca:check=${checkerCmd} -->`, '',
    `Workspace "${one(cat.workspace?.name)}": ${members.length} member projects, ${entries.length} catalog entries, ${candTotal} candidates. Catalog: \`${catalogPath}\`.`, '',
    '## Member briefs (one investigator per member)', '',
    ...members.map((m) => `- ${one(m.key)} (${one(m.name)}): ${usageBriefPath(m.key)}`), '',
    '## Output rules', '',
    '- Write ONE JSON file: `{ "version": 1, "members": { "<key>": { "status": "investigated|failed", "uses": [Use], "rejected": [Rejection], "other": [Relation] } } }` with every member key above. A member whose investigator could not finish is `"status": "failed"`.',
    '- Use = `{ "entry", "file", "line", "match", "detail"? }`; Rejection = `{ "entry", "file", "line", "reason" }`; Relation = `{ "to", "kind", "key", "label"?, "file", "line", "match", "detail"? }`.',
    '- entry = a catalog entry id exactly as written; to = another member key; file = relative to that member\'s checkout with `/` separators; line = 1-based; match = a literal substring of that line (≤ 200 chars).',
    `- Validate before finishing: \`${checkerCmd}\` — replace <OUT> with the path of your usage.json; fix every reported line and re-run until it prints OK.`,
  ].join('\n') + '\n';
  const files = {};
  for (const m of members) {
    const kindCounts = (key) => {
      const c = new Map();
      for (const e of entries) if (e.member === key) c.set(e.kind, (c.get(e.kind) || 0) + 1);
      return [...c].map(([k, n]) => `${(Object.hasOwn(KIND_LABELS, k) && KIND_LABELS[k]) || k} ${n}`).join(', ') || 'nothing catalogued';
    };
    const head = [`# Usage brief: ${one(m.key)} (${one(m.name)})`, '',
      `Checkout: \`${one(m.dir)}\`. Catalog: \`${catalogPath}\` (look up any entry id in \`entries\`).`, '',
      '## Task', '',
      '1. Confirm or reject every candidate below by reading the cited line in the checkout.',
      '2. Find further uses of the other members\' entries: dynamic URLs, base-URL constants, generated clients, config. Never cite test code (`test/`, `*.test.*`, `spec/`, fixtures): worca drops it.',
      '3. Report relations to named members that the catalog does not list (`other`, with evidence from this checkout). Never cite test code here either.', ''];
    const tail = [`## Output for ${one(m.key)}`, '',
      `\`"${one(m.key)}": { "status": "investigated", "uses": [...], "rejected": [...], "other": [...] }\` — see usage-brief.md for the entry shapes.`];
    const others = members.filter((o) => o.key !== m.key).map((o) => {
      const terms = [...new Set(entries.filter((e) => e.member === o.key).flatMap((e) => e.terms))].slice(0, TERMS_PER_MEMBER_IN_BRIEF);
      return `- ${o.key} (${o.name}): aliases ${arr(o.aliases).join(', ') || '(none)'} · provides ${kindCounts(o.key)}${terms.length ? ` · terms ${terms.map((t) => `\`${t}\``).join(', ')}` : ''}`;
    });
    const cands = arr(cat.candidates?.[m.key]).filter(isObj).map((c) => {
      const e = entryById.get(c.entry);
      return `- \`${c.entry}\` → ${e?.member ?? '?'} ${(Object.hasOwn(KIND_LABELS, e?.kind ?? '') && KIND_LABELS[e.kind]) || e?.kind || '?'} \`${e?.display ?? ''}\` at ${c.file}:${c.line} \`${c.match}\` (${c.via})`;
    });
    const unresolved = arr(m.unresolved).filter(isObj).map((u) => `- ${u.kind} \`${u.raw}\` — ${u.file}:${u.line} (${u.reason})`);
    const done = arr(cat.consumes?.[m.key]).filter((c) => isObj(c) && c.entry && !c.test).map((c) => {
      const e = entryById.get(c.entry);
      return `- \`${c.entry}\` → ${e?.member ?? c.toMember} ${(Object.hasOwn(KIND_LABELS, c.kind ?? '') && KIND_LABELS[c.kind]) || c.kind} \`${e?.display ?? c.key}\` at ${c.file}:${c.line}`;
    });
    let room = limits.BRIEF_MAX_BYTES - utf8Len(head.join('\n')) - utf8Len(tail.join('\n')) - 200;
    const body = [];
    for (const [title, items, more] of [
      [`## Candidates (${cands.length})`, cands, 'candidates in catalog.json → candidates'],
      [`## Other members (${others.length})`, others, 'members in catalog.json → members'],
      [`## Unresolved consumes (${unresolved.length})`, unresolved, 'unresolved items'],
      [`## Already resolved statically (${done.length}, no action)`, done, 'resolved consumes'],
    ]) {
      if (!items.length) continue;
      const titleLen = utf8Len(title) + 2;
      if (room - titleLen < 200) break;
      const fit = fitLines(items.map(one), room - titleLen, more);
      body.push(title, '', ...fit.lines, '');
      room -= titleLen + fit.used;
    }
    files[m.key] = [...head, ...body, ...tail].join('\n') + '\n';
  }
  return { index, files };
}
