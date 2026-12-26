import * as acorn from 'acorn';
import { analyze } from 'eslint-scope';
import path from 'node:path';

export function passedDeps(files) {
  const mods = new Map();
  const read = (word) => { for (const [file, src] of Object.entries(files)) {
    if (mods.has(file) || !word.test(src)) continue;
    const ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'module', ranges: true, locations: true, allowHashBang: true });
    const scopes = analyze(ast, { ecmaVersion: 2024, sourceType: 'module' });
    (function link(n, up) { n.up = up; for (const [k, v] of Object.entries(n)) { if (k === 'up') continue; for (const c of Array.isArray(v) ? v : [v]) if (c && typeof c.type === 'string') link(c, n); } })(ast, null);
    const imports = new Map();
    for (const n of ast.body) if (n.type === 'ImportDeclaration' && n.source.value.startsWith('.')) for (const s of n.specifiers) if (s.type === 'ImportSpecifier') imports.set(s.local.name, [path.posix.join(path.posix.dirname(file), n.source.value), s.imported.name]);
    mods.set(file, { ast, scopes, imports });
  } };
  read(/\bdeps\b/);
  const nameOf = (p) => (p.computed ? null : p.key.name ?? p.key.value);
  const depsIn = (pattern) => pattern?.type === 'ObjectPattern' && pattern.properties.find((p) => p.type === 'Property' && nameOf(p) === 'deps');
  const variable = (m, id) => { for (const s of m.scopes.scopes) for (const r of s.references) if (r.identifier === id) return r.resolved; return null; };
  const takers = new Map();
  const declared = (n) => (n?.type === 'FunctionDeclaration' ? [[n.id.name, n]]
    : (n?.type === 'VariableDeclaration' ? n.declarations : []).filter((d) => /Function/.test(d.init?.type)).map((d) => [d.id.name, d.init]));
  for (const [file, m] of mods) for (const n of m.ast.body) for (const [name, f] of declared(n.type === 'ExportNamedDeclaration' ? n.declaration : n)) {
    const slot = f.params.findIndex((p) => (p.left || p).name === 'deps' || depsIn(p.left || p));
    if (slot < 0) continue;
    const param = f.params[slot]; const inObject = depsIn(param.left || param);
    const own = inObject ? inObject.value : param;
    const local = own.type === 'AssignmentPattern' ? own.left : own;
    if (local.type === 'ArrayPattern') continue;
    const byDefault = own.right || param.right;
    const t = { file, name, slot, param: inObject && (param.left || param), mayMiss: !!own.right, standIn: !!byDefault && byDefault.properties?.length !== 0, reads: new Map(), optional: new Set(), bare: new Set(), writes: new Set(), on: [], given: [] };
    if (local.type === 'ObjectPattern') { for (const p of local.properties) if (p.type === 'Property' && !p.computed) { t.reads.set(nameOf(p), p.loc.start.line); if (p.value.type === 'AssignmentPattern') t.optional.add(nameOf(p)); } else t.whole = true; }
    else {
      t.variable = m.scopes.acquire(f, true).set.get(local.name);
      for (const { identifier: id } of t.variable.references) {
        const up = id.up;
        if (up === own || id === own) continue;
        if (up.type === 'MemberExpression' && up.object === id && !up.computed) {
          const key = up.property.name; const read = up.up.type === 'ChainExpression' ? up.up : up; const top = read.up;
          if (top.type === 'AssignmentExpression' && top.left === read) { t.writes.add(key); if (top.operator === '=') continue; }
          if (top.type === 'UpdateExpression') t.writes.add(key);
          if (!t.reads.has(key)) t.reads.set(key, id.loc.start.line);
          (top.type === 'LogicalExpression' && top.operator !== '&&' && top.left === read ? t.optional : t.bare).add(key);
        } else if (up.type === 'VariableDeclarator' && up.init === id && up.id.type === 'ObjectPattern') {
          for (const p of up.id.properties) { if (p.type !== 'Property' || p.computed) { t.whole = true; continue; } t.reads.set(nameOf(p), p.loc.start.line); (p.value.type === 'AssignmentPattern' ? t.optional : t.bare).add(nameOf(p)); }
        } else if (up.type === 'CallExpression' || (up.type === 'Property' && nameOf(up) === 'deps' && up.up.up.type === 'CallExpression')) t.given.push(id);
        else t.whole = true;
      }
    }
    takers.set(`${file} ${name}`, t);
  }
  const named = [...takers.values()].map((t) => t.name);
  if (named.length) read(new RegExp(`\\b(${named.join('|')})\\b`));
  const calls = [];
  for (const [file, m] of mods) (function see(n) {
    if (n.type === 'CallExpression' && n.callee.type === 'Identifier') {
      const [home, name] = m.imports.get(n.callee.name) || [file, n.callee.name]; const to = takers.get(`${home} ${name}`);
      if (to && (variable(m, n.callee)?.scope.type ?? 'module') === 'module') {
        const NONE = { type: 'ObjectExpression', properties: [] };
        const arg = n.arguments.slice(0, to.slot + 1).some((a) => a.type === 'SpreadElement') ? null : n.arguments[to.slot] || NONE;
        const inside = arg?.type === 'ObjectExpression' ? arg.properties : null;
        const handed = to.param ? inside?.find((x) => x.type === 'Property' && nameOf(x) === 'deps')?.value : arg;
        const given = handed || (to.mayMiss && inside?.every((x) => x.type === 'Property') ? NONE : null);
        calls.push({ file, m, to, node: n, inside, given, missing: given === NONE });
      }
    }
    for (const [k, v] of Object.entries(n)) if (k !== 'up') for (const c of Array.isArray(v) ? v : [v]) if (c && typeof c.type === 'string') see(c);
  })(m.ast);
  const known = new Set(calls.map((c) => c.given));
  for (const t of takers.values()) if (t.given.some((n) => !known.has(n))) t.whole = true;
  for (const c of calls) {
    if (c.given?.type === 'Identifier') { const v = variable(c.m, c.given); c.via = [...takers.values()].find((t) => t.variable && t.variable === v);
      if (c.via) c.via.on.push(c.to); else { const init = v?.defs[0]?.node.init; c.given = init?.type === 'ObjectExpression' ? init : null; } } }
  const all = (t, seen = new Set()) => { if (seen.has(t)) return []; seen.add(t); return [t, ...t.on.flatMap((x) => all(x, seen))]; };
  const found = []; let checked = 0; const skipped = [];
  for (const c of calls) {
    if (c.missing && (c.to.standIn || c.to.whole)) continue;
    const at = `${c.file}:${c.node.loc.start.line} ${c.to.name}`;
    if (c.to.param && c.inside && !c.inside.some((p) => p.type !== 'Property')) for (const p of c.to.param.properties) if (p.type === 'Property' && p.value.type !== 'AssignmentPattern' && !c.inside.some((x) => nameOf(x) === nameOf(p))) found.push({ at, kind: 'not passed', name: nameOf(p) });
    if (c.via) continue;
    if (c.given?.type !== 'ObjectExpression' || c.given.properties.some((p) => p.type !== 'Property' || p.computed)) { skipped.push(`${c.file} ${c.to.name}`); continue; }
    checked += 1;
    const keys = new Map(); for (const p of c.given.properties) { const k = nameOf(p); const was = keys.get(k) || {}; keys.set(k, { ...was, [p.kind]: true }); }
    const ts = all(c.to); const wants = (k) => ts.some((t) => t.reads.has(k) || t.writes.has(k));
    for (const t of ts) {
      for (const k of t.reads.keys()) if (!keys.has(k) && (t.bare.has(k) || !t.optional.has(k))) found.push({ at, kind: 'not passed', name: `${k} (read in ${t.file}:${t.reads.get(k)})` });
      for (const k of t.writes) if (keys.has(k) && !keys.get(k).set) found.push({ at, kind: 'no setter', name: `${k} (written in ${t.file})` });
      for (const k of t.reads.keys()) if (keys.get(k)?.set && !keys.get(k).get) found.push({ at, kind: 'no getter', name: `${k} (read in ${t.file}:${t.reads.get(k)})` });
      for (const k of t.writes) if (!keys.has(k)) found.push({ at, kind: 'not passed', name: `${k} (written in ${t.file})` });
    }
    if (!ts.some((t) => t.whole)) for (const k of keys.keys()) if (!wants(k)) found.push({ at, kind: 'never read', name: k });
  }
  return { found, checked, skipped, whole: [...takers.values()].filter((t) => t.whole).map((t) => `${t.file} ${t.name}`) };
}

export function sharedParts(files, { name, outside = {} }) {
  const put = new Map(); const read = []; const found = [];
  const nameOf = (p) => p.key.name ?? p.key.value;
  const offer = (file, object, changing = new Set()) => { for (const p of object.properties) {
    if (p.type !== 'Property') continue;
    const k = nameOf(p); const was = put.get(k);
    if (p.kind === 'init' && changing.has(p.value.name)) found.push(`a copy of what changes, give it a getter: ${k} (${file})`);
    if (was && was.at !== file) found.push(`twice: ${k} (${was.at}, ${file})`);
    put.set(k, { at: file, ...was, plain: p.kind === 'init', [p.kind]: true });
  } };
  for (const [file, src] of Object.entries(files)) {
    const ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'module', locations: true, allowHashBang: true });
    const here = outside[file] || name;
    for (const n of ast.body) {
      const f = n.type === 'ExportNamedDeclaration' ? n.declaration : n;
      if (outside[file] || f?.type !== 'FunctionDeclaration' || f.params[0]?.type !== 'ObjectPattern' || !f.params[0].properties.some((p) => p.type === 'Property' && nameOf(p) === name)) continue;
      const changing = new Set(f.body.body.filter((d) => d.type === 'VariableDeclaration' && d.kind === 'let').flatMap((d) => d.declarations.map((x) => x.id.name)));
      for (const r of f.body.body) if (r.type === 'ReturnStatement' && r.argument?.type === 'ObjectExpression') offer(file, r.argument, changing);
    }
    (function see(n, up) {
      if (n.type === 'CallExpression' && n.callee.name === 'add' && n.arguments[0]?.type === 'ObjectExpression') offer(file, n.arguments[0]);
      if (n.type === 'MemberExpression' && !n.computed && n.object.name === here) read.push({ k: n.property.name, at: `${file}:${n.loc.start.line}`, writes: up.type === 'UpdateExpression' || (up.type === 'AssignmentExpression' && up.left === n) });
      if (n.type === 'VariableDeclarator' && n.init?.name === here && n.id.type === 'ObjectPattern') for (const p of n.id.properties) if (p.type === 'Property') read.push({ k: nameOf(p), at: `${file}:${p.loc.start.line}`, copies: true });
      for (const v of Object.values(n)) for (const c of Array.isArray(v) ? v : [v]) if (c && typeof c.type === 'string') see(c, n);
    })(ast, null);
  }
  for (const { k, at, writes, copies } of read) {
    const p = put.get(k);
    if (!p) found.push(`nobody puts it there: ${k} (${at})`);
    else if (writes && !p.set) found.push(`no setter: ${k} (${at})`);
    else if (copies && (p.get || p.set)) found.push(`copied, and it changes: ${k} (${at})`);
  }
  for (const k of put.keys()) if (!read.some((r) => r.k === k)) found.push(`never read: ${k} (${put.get(k).at})`);
  return { found, names: put.size };
}
