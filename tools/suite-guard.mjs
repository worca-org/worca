// tools/suite-guard.mjs — the suite regression guard. A test file may not boot ui/public/app.js inside each of its
// tests, and it may not read product source (.js, .mjs, .cjs, .css under ui/ or src/) as text: such a test fails when
// code moves, with no change in behaviour. Today's offenders sit on test/suite-guard-offenders.json, two shrink-only
// lists: "perTestBoot", and "sourceText" with the reason each reader stays. Beside them, "seams" is how many test seams
// product code has; that number only shrinks too. A new test file may not cost more than BUDGET_S seconds, read from
// test/timings.json (the per-file wall seconds CI's shards measure). And no test file may await at its top level once a
// test is registered: the tests below such an await can be lost without a word.
// Pure functions first; all I/O sits in readRepo and the CLI entry. Run by test/suite-guard.test.mjs.
//   node tools/suite-guard.mjs                     print each problem; exit 1 when there is one, 2 on a base or read error
//   node tools/suite-guard.mjs --list              print the sorted JSON array of the files that boot per test today
//   node tools/suite-guard.mjs --list sourceText   the same for the files that read product source as text
import * as acorn from 'acorn';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const BUDGET_S = 20;
export const LIST_FILE = 'test/suite-guard-offenders.json';

const TEST_CALLEES = new Set(['test', 'it']);
const TEST_VARIANTS = new Set(['only', 'skip', 'todo']);
const EACH_HOOKS = new Set(['beforeEach', 'afterEach']);
const ARRAY_METHODS = new Set(['forEach', 'map', 'flatMap', 'filter', 'some', 'every', 'reduce', 'find']);
const LOOPS = new Set(['ForStatement', 'ForOfStatement', 'ForInStatement', 'WhileStatement', 'DoWhileStatement']);
const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
// A path segment naming app.js, optionally followed by a query or hash.
const APP_JS = /(^|[/\\])app\.js([?#]|$)/;

const parse = (source) => acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });

// Calls visit(node, ancestors) for every node below root, root included; ancestors runs outermost first.
function walk(root, visit, ancestors = []) {
  if (!root || typeof root.type !== 'string') return;
  visit(root, ancestors);
  ancestors.push(root);
  for (const key of Object.keys(root)) {
    const v = root[key];
    if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') walk(c, visit, ancestors); }
    else if (v && typeof v.type === 'string') walk(v, visit, ancestors);
  }
  ancestors.pop();
}

// The helpers' syntax trees, parsed once per helpers Map; null for a helper that does not parse.
const helperTrees = new WeakMap();
function treesOf(helpers) {
  let trees = helperTrees.get(helpers);
  if (!trees) {
    trees = new Map([...helpers].map(([path, source]) => { try { return [path, parse(source)]; } catch { return [path, null]; } }));
    helperTrees.set(helpers, trees);
  }
  return trees;
}

const resolveRel = (from, spec) => (spec.startsWith('./') || spec.startsWith('../'))
  ? posix.normalize(posix.join(posix.dirname(from), spec)) : null;

// The module-level facts both classify and helperBoots need: variable initialisers (for following a binding to
// app.js), named local functions, names imported from helpers, and the module's exports.
function scan(ast, path) {
  const vars = new Map();
  const fns = new Map();
  walk(ast, (n) => {
    if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init) {
      vars.set(n.id.name, n.init);
      if (FUNCTIONS.has(n.init.type)) fns.set(n.id.name, n.init);
    } else if (n.type === 'FunctionDeclaration' && n.id) fns.set(n.id.name, n);
  });
  const imports = []; // { local, from, imported } — imported '*' for a namespace
  const exports = []; // { exported, local } or { exported, from, imported } or { star: from }
  for (const s of ast.body) {
    if (s.type === 'ImportDeclaration') {
      const from = resolveRel(path, s.source.value);
      if (!from) continue;
      for (const sp of s.specifiers) {
        const imported = sp.type === 'ImportSpecifier' ? (sp.imported.name ?? sp.imported.value)
          : sp.type === 'ImportDefaultSpecifier' ? 'default' : '*';
        imports.push({ local: sp.local.name, from, imported });
      }
    } else if (s.type === 'ExportNamedDeclaration') {
      const from = s.source ? resolveRel(path, s.source.value) : null;
      if (s.declaration) {
        const d = s.declaration;
        if (d.id) exports.push({ exported: d.id.name, local: d.id.name });
        for (const v of d.declarations || []) if (v.id.type === 'Identifier') exports.push({ exported: v.id.name, local: v.id.name });
      }
      for (const sp of s.specifiers) {
        const local = sp.local.name ?? sp.local.value;
        const exported = sp.exported.name ?? sp.exported.value;
        if (s.source) { if (from) exports.push({ exported, from, imported: local }); }
        else exports.push({ exported, local });
      }
    } else if (s.type === 'ExportAllDeclaration' && !s.exported) {
      const from = resolveRel(path, s.source.value);
      if (from) exports.push({ star: from });
    } else if (s.type === 'ExportDefaultDeclaration' && s.declaration.id) {
      exports.push({ exported: 'default', local: s.declaration.id.name });
    }
  }
  return { vars, fns, imports, exports };
}

// A boot import: a dynamic import() whose argument refers to app.js (directly or through a binding) and carries a
// query string (the cache bust that re-runs the whole app).
function isBootImport(node, vars) {
  const strings = [];
  const seen = new Set();
  const collect = (root) => walk(root, (n) => {
    if (n.type === 'Literal' && typeof n.value === 'string') strings.push(n.value);
    else if (n.type === 'TemplateElement') strings.push(n.value.cooked ?? n.value.raw);
    else if (n.type === 'Identifier' && vars.has(n.name) && !seen.has(n.name)) { seen.add(n.name); collect(vars.get(n.name)); }
  });
  collect(node.source);
  return strings.some((s) => APP_JS.test(s)) && strings.some((s) => s.includes('?'));
}

// The local names that boot: names imported from a helper that exports a boot, then every named local function
// whose body boots, to a fixed point. Returns a predicate over a function body (or any node).
function bootFinder({ vars, fns, imports }, boots) {
  const names = new Set();
  const namespaces = new Map(); // local namespace name -> the helper's booting exports
  for (const { local, from, imported } of imports) {
    const b = boots.get(from);
    if (!b?.size) continue;
    if (imported === '*') namespaces.set(local, b);
    else if (b.has(imported)) names.add(local);
  }
  const boots_ = (root) => {
    let hit = false;
    walk(root, (n) => {
      if (hit) return;
      if (n.type === 'ImportExpression') hit = isBootImport(n, vars);
      else if (n.type === 'CallExpression') {
        const c = n.callee;
        if (c.type === 'Identifier') hit = names.has(c.name);
        else if (c.type === 'MemberExpression' && c.object.type === 'Identifier' && !c.computed) hit = !!namespaces.get(c.object.name)?.has(c.property.name);
      }
    });
    return hit;
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const [name, fn] of fns) if (!names.has(name) && boots_(fn.body)) { names.add(name); changed = true; }
  }
  return { names, boots: boots_ };
}

// helpers: Map(repo-relative path -> source) of test/helpers/*.mjs. Returns Map(path -> Set of exported names that
// boot app.js), resolved across helpers that import or re-export each other.
export function helperBoots(helpers) {
  const scans = new Map();
  for (const [path, ast] of treesOf(helpers)) if (ast) scans.set(path, scan(ast, path)); // an unparsable helper exports no boot
  const out = new Map([...helpers.keys()].map((p) => [p, new Set()]));
  for (let changed = true; changed;) {
    changed = false;
    for (const [path, s] of scans) {
      const { names } = bootFinder(s, out);
      const mine = out.get(path);
      const add = (name) => { if (!mine.has(name)) { mine.add(name); changed = true; } };
      for (const e of s.exports) {
        if (e.star) for (const n of out.get(e.star) ?? []) add(n);
        else if (e.from) { if (out.get(e.from)?.has(e.imported)) add(e.exported); }
        else if (names.has(e.local)) add(e.exported);
      }
    }
  }
  return out;
}

const isTestCall = (c) => (c.type === 'Identifier' && TEST_CALLEES.has(c.name))
  || (c.type === 'MemberExpression' && !c.computed && c.object.type === 'Identifier'
    && ((TEST_CALLEES.has(c.object.name) && TEST_VARIANTS.has(c.property.name)) || c.property.name === 'test'));
const isEachHook = (c) => (c.type === 'Identifier' && EACH_HOOKS.has(c.name))
  || (c.type === 'MemberExpression' && !c.computed && EACH_HOOKS.has(c.property.name));
const callback = (call) => [...call.arguments].reverse().find((a) => FUNCTIONS.has(a.type));

// Decides whether one test file boots app.js inside each test. bootingTests counts the booting test() calls, each
// weighted by how often it runs: a local factory's call count, and 2 for a loop or an array-method callback.
function perTestBoots(path, ast, boots) {
  const s = scan(ast, path);
  const finder = bootFinder(s, boots);
  const calls = new Map(); // local function name -> how often the file calls it
  walk(ast, (n) => { if (n.type === 'CallExpression' && n.callee.type === 'Identifier') calls.set(n.callee.name, (calls.get(n.callee.name) ?? 0) + 1); });
  const fnName = new Map([...s.fns].map(([name, fn]) => [fn, name]));
  let bootingTests = 0;
  let eachHook = false;
  walk(ast, (n, ancestors) => {
    if (n.type !== 'CallExpression') return;
    const cb = callback(n);
    if (!cb) return;
    if (isEachHook(n.callee)) { if (finder.boots(cb.body)) eachHook = true; return; }
    if (!isTestCall(n.callee) || !finder.boots(cb.body)) return;
    let weight = 1;
    for (let i = 0; i < ancestors.length; i++) {
      const a = ancestors[i];
      if (LOOPS.has(a.type) && a.body === ancestors[i + 1]) weight *= 2;
      else if (FUNCTIONS.has(a.type)) {
        const name = fnName.get(a);
        if (name) weight *= Math.max(calls.get(name) ?? 0, 1);
        const parent = ancestors[i - 1];
        if (parent?.type === 'CallExpression' && parent.arguments.includes(a) && parent.callee.type === 'MemberExpression'
          && !parent.callee.computed && ARRAY_METHODS.has(parent.callee.property.name)) weight *= 2;
      }
    }
    bootingTests += weight;
  });
  return { offends: eachHook || bootingTests >= 2, bootingTests };
}

// ── late awaits ──────────────────────────────────────────────────────────────
// The runner ends a file's process as soon as the tests it knows of are done (forceExit in tools/test-run.mjs). While the
// module waits at its top level, the tests below the await are not known yet: when those above end first, the rest never
// run, and the file is green. So the file is followed as it is loaded: what is awaited, what registers a test, in order.

const REGISTERS = new Set([...TEST_CALLEES, 'describe', 'suite']);
const registersTest = (c) => (c.type === 'Identifier' && REGISTERS.has(c.name))
  || (c.type === 'MemberExpression' && !c.computed && c.object.type === 'Identifier' && REGISTERS.has(c.object.name)
    && (TEST_VARIANTS.has(c.property.name) || REGISTERS.has(c.property.name)));

// Where the first top-level await below a test starts in the source; -1 when there is none.
function lateAwait(ast) {
  const fns = new Map(); // module-level function name -> the function
  for (const s of ast.body) {
    const d = s.declaration ?? s;
    if (d.type === 'FunctionDeclaration' && d.id) fns.set(d.id.name, d);
    for (const v of d.declarations ?? []) if (FUNCTIONS.has(v.init?.type)) fns.set(v.id.name, v.init);
  }
  let tests = 0;
  let late = -1;
  const running = new Set();
  const wait = (node) => { if (tests && late < 0) late = node.start; };
  // A function called while the file loads. One that registers no test does not hold the module up by itself: what
  // waits for it is an await of the caller.
  const enter = (fn) => {
    if (running.has(fn)) return;
    const [before, was] = [tests, late];
    running.add(fn);
    follow(fn.body);
    running.delete(fn);
    if (tests === before) late = was;
  };
  function follow(node) {
    if (FUNCTIONS.has(node.type)) return; // runs when it is called
    for (const key of Object.keys(node)) for (const n of [node[key]].flat()) if (typeof n?.type === 'string') follow(n);
    if (node.type === 'AwaitExpression' || (node.type === 'ForOfStatement' && node.await)) wait(node);
    // The second round of a loop comes after the tests of the first.
    if (LOOPS.has(node.type)) follow(node.body);
    if (node.type !== 'CallExpression') return;
    const c = node.callee;
    if (registersTest(c)) tests += 1;
    else if (FUNCTIONS.has(c.type)) enter(c);
    else if (c.type === 'Identifier' && fns.has(c.name)) enter(fns.get(c.name));
    else if (c.type === 'MemberExpression' && !c.computed && ARRAY_METHODS.has(c.property.name)) {
      for (const fn of node.arguments.map((a) => (a.type === 'Identifier' ? fns.get(a.name) : a)).filter((a) => FUNCTIONS.has(a?.type))) { enter(fn); enter(fn); }
    }
  }
  follow(ast);
  return late;
}

// ── source text ──────────────────────────────────────────────────────────────
// Which product files a test reads as text. The file is walked as a small interpreter would run it, keeping only what
// a path can be made of: strings, arrays, object literals, functions and the node: modules. A local function runs once
// per distinct call and a loop once per element, so `read('ui/public/app.js')` and a list of files both resolve. A
// value that is not known (a temp folder, a folder listing) makes the whole path unknown, and an unknown path is no read.
//
// A value is an array of what an expression may be; [] is "not known". Each entry is a string (a path or a file: URL),
// { items } (an array, a Set or a Map, as a list of values), { props } (an object literal or a module), { fn, env } (a
// local function), { module } (node:fs, node:path or node:url), { module, name } (a function of it) or { reader }.

const CSS_RULES = 'test/helpers/css-rules.mjs'; // the allowed way to check CSS: importing it is no read
const READER_MODULES = new Set(['src/core/read-style-css.mjs', 'src/core/read-server-source.mjs']);
const NODE_MODULES = new Map([['fs', 'fs'], ['fs/promises', 'fs'], ['path', 'path'], ['path/posix', 'path'], ['url', 'url']]);
const SUBMODULES = new Set(['default', 'promises', 'posix']);
const READS = new Set(['readFile', 'readFileSync', 'createReadStream']);
const ROOT_DIR = '/-repo-'; // stands for the repo's root: no literal path in a test starts with it
const PRODUCT = /^(ui|src)\/.*\.(js|mjs|cjs|css)$/;
const NOT_KNOWN = [];
const MANY = 1000; // more ways than this to build one string is no path
const SAME_LIST = new Set(['sort', 'reverse', 'slice']);
// A file with none of these words can only read through a helper that has one.
const READ_WORD = /readFile|createReadStream|read-style-css|read-server-source/;

const text = (value) => value.filter((v) => typeof v === 'string');
const lists = (value) => value.filter((v) => v.items);
// Every way to join one string of each part, in order.
const joined = (parts, sep = '') => parts.reduce((heads, part, i) => heads.flatMap((h) => text(part).map((t) => (i ? h + sep + t : t))).slice(0, MANY), ['']);

// A value worked out when it is first asked for. One that needs itself is not known.
function lazy(make) {
  let value = null;
  let busy = false;
  return () => {
    if (value || busy) return value ?? NOT_KNOWN;
    busy = true;
    try { value = make() ?? NOT_KNOWN; } finally { busy = false; }
    return value;
  };
}

// The names of a scope, and the scope around it.
class Env {
  constructor(parent) { this.parent = parent; this.vars = new Map(); }
  set(name, make) { this.vars.set(name, lazy(make)); }
  find(name) { for (let e = this; e; e = e.parent) if (e.vars.has(name)) return e.vars.get(name); return null; }
}

// One reader per helpers Map: the helpers' own reads are worked out once, for every test file.
function sourceReader(helpers) {
  const trees = treesOf(helpers);
  let hits; // what the walk under way has read
  let ran; // Map(function node -> Map(environment -> Map(arguments -> the call's value)))
  const running = new Set();

  const hitPath = (p) => {
    const abs = p.startsWith('file:') ? urlPath(p) : posix.resolve(ROOT_DIR, p);
    const rel = abs.startsWith(`${ROOT_DIR}/`) ? abs.slice(ROOT_DIR.length + 1) : '';
    if (PRODUCT.test(rel)) hits.add(rel);
  };
  const urlPath = (href) => {
    const path = href.replace(/^file:\/\//, '').replace(/[?#].*$/, '');
    try { return decodeURIComponent(path); } catch { return path; }
  };

  // ── modules ──
  const member = (v, key) => {
    if (v.props) return v.props.get(key)?.() ?? NOT_KNOWN;
    if (v.items) return /^\d+$/.test(key) ? v.items[key] ?? NOT_KNOWN : NOT_KNOWN;
    if (v.module && !v.name) return [SUBMODULES.has(key) ? v : { module: v.module, name: key }];
    if (typeof v === 'string') return key === 'href' ? [v] : key === 'pathname' ? [urlPath(v)] : NOT_KNOWN;
    return NOT_KNOWN;
  };
  // What `name` of a module is; '*' is the module itself.
  function imported(from, spec, name) {
    const node = NODE_MODULES.get(spec.replace(/^node:/, ''));
    if (node) return name === '*' ? [{ module: node }] : member({ module: node }, name);
    const path = resolveRel(from, spec);
    if (READER_MODULES.has(path)) return name === '*' ? [{ props: { get: (key) => () => [{ reader: key }] } }] : [{ reader: name }];
    if (path === CSS_RULES || !trees.get(path)) return NOT_KNOWN;
    return name === '*' ? [{ props: { get: (key) => () => exported(path, key) } }] : exported(path, name);
  }
  const helperModules = new Map(); // path -> { env, exports }
  const helperModule = (path) => {
    if (!helperModules.has(path)) helperModules.set(path, { env: moduleEnv(path, trees.get(path)), exports: scan(trees.get(path), path).exports });
    return helperModules.get(path);
  };
  function exported(path, name) {
    const { env, exports } = helperModule(path);
    const e = exports.find((x) => x.exported === name);
    if (!e) return NOT_KNOWN;
    return e.from ? imported(path, `./${posix.relative(posix.dirname(path), e.from)}`, e.imported) : env.find(e.local)?.() ?? NOT_KNOWN;
  }
  const moduleEnv = (path, ast) => {
    const top = new Env(null);
    top.path = path;
    top.assigned = [];
    walk(ast, (n) => { if (n.type === 'AssignmentExpression' && n.operator === '=' && n.left.type === 'Identifier') top.assigned.push(n); });
    return hoist(ast, ast.body, top);
  };
  const topOf = (env) => { let e = env; while (e.parent) e = e.parent; return e; };

  // ── names ──
  // Binds every name of a pattern. `make` gives the value matched against it, or undefined where there is none (an
  // argument left out, a key the object lacks): only then does a default apply.
  function bind(pattern, make, env) {
    if (pattern.type === 'Identifier') env.set(pattern.name, make);
    else if (pattern.type === 'AssignmentPattern') bind(pattern.left, () => make() ?? evaluate(pattern.right, env), env);
    else if (pattern.type === 'ArrayPattern') pattern.elements.forEach((p, i) => { if (p) bind(p, () => part(make(), i), env); });
    else if (pattern.type === 'ObjectPattern') {
      for (const p of pattern.properties) if (p.type === 'Property' && !p.computed) bind(p.value, () => part(make(), p.key.name ?? String(p.key.value)), env);
    }
  }
  const part = (value = NOT_KNOWN, key) => (value.length && value.every((v) => v.props instanceof Map && !v.props.has(key)) ? undefined
    : value.flatMap((v) => member(v, key)));
  // The environment of a block: its declarations are known to the whole block, as their functions run later.
  function hoist(block, statements, parent) {
    const env = new Env(parent);
    const { path, assigned } = topOf(env);
    for (const st of statements) {
      const d = st.declaration && st.type.startsWith('Export') ? st.declaration : st;
      if (d.type === 'ImportDeclaration') {
        for (const sp of d.specifiers) {
          const name = sp.type === 'ImportSpecifier' ? sp.imported.name ?? sp.imported.value : sp.type === 'ImportDefaultSpecifier' ? 'default' : '*';
          env.set(sp.local.name, () => imported(path, d.source.value, name));
        }
      } else if (d.type === 'FunctionDeclaration' && d.id) env.set(d.id.name, () => [{ fn: d, env }]);
      else if (d.type === 'VariableDeclaration') {
        for (const { id, init } of d.declarations) {
          const later = d.kind === 'const' || id.type !== 'Identifier' ? []
            : assigned.filter((a) => a.left.name === id.name && a.start >= block.start && a.end <= block.end).map((a) => a.right);
          bind(id, () => [init, ...later].flatMap((n) => (n ? evaluate(n, env) : NOT_KNOWN)), env);
        }
      }
    }
    return env;
  }

  // ── values ──
  function evaluate(node, env) {
    switch (node.type) {
      case 'Literal': return typeof node.value === 'string' || typeof node.value === 'number' ? [String(node.value)] : NOT_KNOWN;
      case 'TemplateLiteral': return joined(node.quasis.flatMap((q, i) => [[q.value.cooked], ...(node.expressions[i] ? [evaluate(node.expressions[i], env)] : [])]));
      case 'BinaryExpression': return node.operator === '+' ? joined([evaluate(node.left, env), evaluate(node.right, env)]) : NOT_KNOWN;
      case 'ConditionalExpression': return [...evaluate(node.consequent, env), ...evaluate(node.alternate, env)];
      case 'LogicalExpression': return [...evaluate(node.left, env), ...evaluate(node.right, env)];
      case 'AwaitExpression': return evaluate(node.argument, env);
      case 'Identifier': return env.find(node.name)?.() ?? NOT_KNOWN;
      case 'FunctionExpression': case 'ArrowFunctionExpression': return [{ fn: node, env }];
      case 'ArrayExpression': return [{ items: spread(node.elements, env) }];
      case 'ObjectExpression': return [{ props: new Map(node.properties.filter((p) => p.type === 'Property' && !p.computed)
        .map((p) => [p.key.name ?? String(p.key.value), lazy(() => evaluate(p.value, env))])) }];
      case 'ImportExpression': return text(evaluate(node.source, env)).flatMap((spec) => imported(topOf(env).path, spec, '*'));
      case 'MemberExpression': {
        if (node.object.type === 'MetaProperty') return metaOf(node.property.name, topOf(env).path);
        const keys = node.computed ? text(evaluate(node.property, env)) : [node.property.name];
        return evaluate(node.object, env).flatMap((v) => keys.flatMap((k) => member(v, k)));
      }
      case 'NewExpression': {
        const args = node.arguments.map((a) => evaluate(a, env));
        if (node.callee.name === 'URL') return urls(args);
        return node.callee.name === 'Set' || node.callee.name === 'Map' ? lists(args[0] ?? NOT_KNOWN) : NOT_KNOWN;
      }
      case 'CallExpression': return call(node, env);
      default: return NOT_KNOWN;
    }
  }
  const metaOf = (name, path) => {
    const file = `${ROOT_DIR}/${path}`;
    return name === 'url' ? [`file://${file}`] : name === 'dirname' ? [posix.dirname(file)] : NOT_KNOWN;
  };
  const spread = (nodes, env) => nodes.flatMap((n) => {
    if (n?.type !== 'SpreadElement') return [n ? evaluate(n, env) : NOT_KNOWN];
    const [list] = lists(evaluate(n.argument, env));
    return list ? list.items : [NOT_KNOWN];
  });
  const urls = ([spec, base]) => text(spec ?? NOT_KNOWN).flatMap((a) => (base ? text(base) : [undefined]).flatMap((b) => {
    try { return [new URL(a, b).href]; } catch { return []; }
  }));

  // ── calls ──
  function call(node, env) {
    const args = spread(node.arguments, env);
    const c = node.callee;
    if (c.type === 'MemberExpression' && !c.computed) {
      const method = c.property.name;
      if (c.object.type === 'Identifier' && !env.find(c.object.name)) return globalCall(c.object.name, method, args);
      return evaluate(c.object, env).flatMap((v) => (v.items ? listCall(v, method, args) : typeof v === 'string' ? textCall(v, method, args)
        : member(v, method).flatMap((f) => apply(f, args))));
    }
    return evaluate(c, env).flatMap((f) => apply(f, args));
  }
  function globalCall(object, method, [arg = NOT_KNOWN]) {
    if (object === 'process' && method === 'cwd') return [ROOT_DIR];
    if (object !== 'Object') return NOT_KNOWN;
    if (method === 'freeze') return arg;
    if (method !== 'entries') return NOT_KNOWN;
    return arg.filter((v) => v.props instanceof Map).map((v) => ({ items: [...v.props].map(([k, get]) => [{ items: [[k], get()] }]) }));
  }
  const textCall = (v, method, [arg = NOT_KNOWN]) => (method === 'split' ? text(arg).map((sep) => ({ items: v.split(sep).map((t) => [t]) })) : NOT_KNOWN);
  function listCall(v, method, args) {
    if (SAME_LIST.has(method)) return [v];
    if (method === 'concat') return [{ items: [...v.items, ...args.flatMap((a) => lists(a)[0]?.items ?? [a])] }];
    if (!ARRAY_METHODS.has(method) || method === 'reduce') return NOT_KNOWN; // reduce hands its callback something else first
    const results = v.items.map((item) => (args[0] ?? NOT_KNOWN).flatMap((f) => apply(f, [item])));
    if (method === 'map') return [{ items: results }];
    if (method === 'flatMap') return [{ items: results.flatMap((r) => lists(r)[0]?.items ?? [r]) }];
    return method === 'filter' ? [v] : NOT_KNOWN;
  }
  // The value of calling one function; a read is noted here.
  function apply(f, args) {
    if (f.reader) { hits.add(`${f.reader}()`); return NOT_KNOWN; }
    if (f.fn) return run(f, args);
    if (!f.name) return NOT_KNOWN;
    const first = text(args[0] ?? NOT_KNOWN);
    if (f.module === 'fs') {
      if (READS.has(f.name)) first.forEach(hitPath);
      return f.name.startsWith('realpath') ? first : NOT_KNOWN;
    }
    if (f.name === 'fileURLToPath') return first.map(urlPath);
    if (f.name === 'dirname') return first.map((p) => posix.dirname(p));
    if (f.name !== 'join' && f.name !== 'resolve') return NOT_KNOWN;
    return joined(args, '\0').map((parts) => (f.name === 'join' ? posix.join(...parts.split('\0')) : posix.resolve(ROOT_DIR, ...parts.split('\0'))));
  }
  // Runs a local function's body once per distinct arguments. A function that is already running is not entered again.
  function run({ fn, env }, args) {
    if (!ran.has(fn)) ran.set(fn, new Map());
    const byEnv = ran.get(fn);
    if (!byEnv.has(env)) byEnv.set(env, new Map());
    const known = byEnv.get(env);
    const key = args.map(keyOf).join('\u0001');
    if (known.has(key)) return known.get(key);
    if (running.has(fn)) return NOT_KNOWN;
    const returned = [];
    running.add(fn);
    try {
      enter(fn, env, args, returned);
      known.set(key, returned.flatMap((r) => r()));
    } finally { running.delete(fn); }
    return known.get(key);
  }
  const ids = new WeakMap();
  let lastId = 0;
  const idOf = (o) => { if (!ids.has(o)) ids.set(o, ++lastId); return ids.get(o); };
  const keyOf = (value) => value.map((v) => (typeof v === 'string' ? v : v.items ? `[${v.items.map(keyOf).join('\u0002')}]` : `#${idOf(v.fn ?? v.props ?? v)}`)).join('\u0003');

  // ── the walk ──
  // args null: the function is met as a value, so nothing is known of its parameters.
  function enter(fn, env, args, returned) {
    const inner = new Env(env);
    fn.params.forEach((p, i) => {
      if (p.type === 'RestElement') bind(p.argument, () => (args ? [{ items: args.slice(i) }] : NOT_KNOWN), inner);
      else bind(p, () => (args ? args[i] : NOT_KNOWN), inner);
      visit(p, inner, null); // a default may read
    });
    if (fn.body.type === 'BlockStatement') visit(fn.body, inner, returned);
    else { visit(fn.body, inner, null); returned?.push(() => evaluate(fn.body, inner)); }
  }
  // Visits every node once per set of names it can see; `returned` collects what the function being run returns.
  function visit(node, env, returned) {
    if (FUNCTIONS.has(node.type)) { enter(node, env, null, null); return; }
    switch (node.type) {
      case 'BlockStatement': {
        const inner = hoist(node, node.body, env);
        for (const n of node.body) visit(n, inner, returned);
        return;
      }
      case 'ForOfStatement': {
        visit(node.right, env, returned);
        const pattern = node.left.type === 'VariableDeclaration' ? node.left.declarations[0].id : null;
        const items = lists(evaluate(node.right, env)).flatMap((l) => l.items);
        for (const item of items.length ? items : [NOT_KNOWN]) {
          const inner = new Env(env);
          if (pattern) bind(pattern, () => item, inner);
          visit(node.body, inner, returned);
        }
        return;
      }
      case 'ReturnStatement': if (node.argument) returned?.push(() => evaluate(node.argument, env)); break;
      case 'CallExpression': call(node, env); break;
      default:
    }
    for (const key of Object.keys(node)) {
      const v = node[key];
      if (Array.isArray(v)) { for (const n of v) if (n && typeof n.type === 'string') visit(n, env, returned); }
      else if (v && typeof v.type === 'string') visit(v, env, returned);
    }
  }

  const readsOf = (path, ast) => {
    hits = new Set();
    ran = new Map();
    const env = moduleEnv(path, ast);
    for (const n of ast.body) visit(n, env, null);
    return hits;
  };
  const helpersOf = (path, ast) => {
    const out = new Set();
    walk(ast, (n) => { if (n.source?.type === 'Literal' && typeof n.source.value === 'string') out.add(resolveRel(path, n.source.value)); });
    return [...out].filter((p) => trees.get(p));
  };
  const uses = new Map([...trees].filter(([path, ast]) => ast && path !== CSS_RULES).map(([path, ast]) => [path, helpersOf(path, ast)]));
  // The helpers `is` holds for, and those that import one of them.
  const helpersWhere = (is) => {
    const found = new Set([...uses.keys()].filter(is));
    for (let before = -1; before !== found.size;) {
      before = found.size;
      for (const [path, used] of uses) if (used.some((h) => found.has(h))) found.add(path);
    }
    return found;
  };
  const wordy = helpersWhere((path) => READ_WORD.test(helpers.get(path)));
  const reading = helpersWhere((path) => readsOf(path, trees.get(path)).size > 0);
  return (path, source, ast) => {
    const used = source.includes('helpers/') ? helpersOf(path, ast) : [];
    const own = READ_WORD.test(source) || used.some((h) => wordy.has(h)) ? readsOf(path, ast) : [];
    return [...own, ...used.filter((h) => reading.has(h))].sort();
  };
}

const sourceReaders = new WeakMap();
const readerFor = (helpers) => {
  if (!sourceReaders.has(helpers)) sourceReaders.set(helpers, sourceReader(helpers));
  return sourceReaders.get(helpers);
};

// ── test seams ───────────────────────────────────────────────────────────────
// What a product module exports only so that a test can reach in: each member of an exported `_testing` object, and each
// other export named `_…` or `…ForTest(s)`. One total for the whole repo, so a seam moves between modules at no cost.

const PRODUCT_DIRS = ['src', 'ui', 'plugins', 'extension'];
const SEAM_NAME = /^_|ForTests?$/;
const NOT_SEAMS = new Set(['materializeForTest', 'projectsForTests']); // product features that test a server or a workflow

const nameOf = (id) => id.name ?? id.value; // an export's name may be a string
// The identifiers a declaration binds: one, or those of a pattern.
const boundIds = (p) => {
  if (p.type === 'Identifier') return [p];
  if (p.type === 'ObjectPattern') return p.properties.flatMap((q) => boundIds(q.value ?? q));
  if (p.type === 'ArrayPattern') return p.elements.flatMap((q) => (q ? boundIds(q) : []));
  return boundIds(p.left ?? p.argument); // a default, or the rest
};

// How many test seams one product file exports. Throws when the file does not parse.
export function countSeams(source) {
  const values = new Map(); // module-level name -> what it is set to
  const exported = []; // [the exported name, its local identifier; null when it comes from another module]
  for (const s of parse(source).body) {
    const d = (s.type === 'ExportNamedDeclaration' && s.declaration) || s;
    const vars = d.type === 'VariableDeclaration' ? d.declarations : [];
    for (const v of vars) if (v.id.type === 'Identifier') values.set(v.id.name, v.init);
    if (s.type === 'ExportAllDeclaration' && s.exported) exported.push([nameOf(s.exported), null]);
    if (s.type !== 'ExportNamedDeclaration') continue;
    if (d !== s) for (const id of vars.length ? vars.flatMap((v) => boundIds(v.id)) : [d.id]) exported.push([id.name, id]);
    for (const sp of s.specifiers) exported.push([nameOf(sp.exported), s.source ? null : sp.local]);
  }
  // The members of the object a node gives; 1 when this file does not show them.
  const members = (node, seen) => {
    if (node?.type === 'Identifier' && !seen.has(node.name)) return members(values.get(node.name), seen.add(node.name));
    if (node?.type === 'CallExpression' && node.callee.object?.name === 'Object' && node.callee.property.name === 'freeze') return members(node.arguments[0], seen);
    if (node?.type !== 'ObjectExpression') return 1;
    return node.properties.reduce((n, p) => n + (p.type === 'SpreadElement' ? members(p.argument, seen) : 1), 0);
  };
  return exported.reduce((n, [name, id]) => {
    if (name === '_testing') return n + members(id, new Set());
    return n + (SEAM_NAME.test(name) && !NOT_SEAMS.has(name) ? 1 : 0);
  }, 0);
}

// ── the rules ────────────────────────────────────────────────────────────────

// The findings about one test file, from one parse: { error }, or { offends, bootingTests, reads }, and { lateAwait } with
// the line of a top-level await below a test when there is one. reads names what the
// file reads of product source as text, sorted: repo paths, `readStyleCss()` or `readServerSource()`, and the helpers it
// imports that read by themselves. boots: what helperBoots gives; helpers: Map(test/helpers path -> source).
export function classify(path, source, boots, helpers = new Map()) {
  let ast;
  try { ast = parse(source); } catch (e) { return { error: e.message }; }
  // Only a file that names app.js, or a helper that boots it, can boot it.
  const mayBoot = source.includes('app.js') || [...boots].some(([p, names]) => names.size && source.includes(posix.basename(p)));
  try {
    const late = lateAwait(ast);
    return { ...(mayBoot ? perTestBoots(path, ast, boots) : { offends: false, bootingTests: 0 }), reads: readerFor(helpers)(path, source, ast),
      ...(late < 0 ? {} : { lateAwait: acorn.getLineInfo(source, late).line }) };
  } catch (e) { throw new Error(`suite guard: ${path} could not be checked (${e.message})`, { cause: e }); }
}

// The files that belong on one of the lists today, sorted.
export function listFiles({ files, helpers, boots }, key) {
  if (key !== 'perTestBoot' && key !== 'sourceText') throw new Error(`unknown list "${key}": perTestBoot or sourceText`);
  return [...files].filter(([file, source]) => {
    const r = classify(file, source, boots, helpers);
    return !r.error && (key === 'sourceText' ? r.reads.length > 0 : r.offends);
  }).map(([file]) => file).sort();
}

// files: Map(top-level test path -> source). helpers: Map(test/helpers path -> source). product: Map(path -> source) of
// the code that ships, for the seams. list: the HEAD list or null.
// base: { ref, files: Set, list } or null when the base-dependent rules (time, added) are skipped.
// Returns the sorted problem messages; [] when clean.
export function checkSuite({ files, helpers = new Map(), product = new Map(), boots, timings, list, base }) {
  const problems = [];
  const entries = Array.isArray(list?.perTestBoot) ? list.perTestBoot : [];
  if (!list) problems.push(`${LIST_FILE} is missing.`);
  else if (entries.some((f, i) => i > 0 && !(entries[i - 1] < f))) problems.push(`${LIST_FILE} must list each file once, sorted.`);
  const listed = new Set(entries);
  const sourceText = list?.sourceText ?? {};
  const readers = Object.keys(sourceText);
  if (readers.some((f, i) => i > 0 && !(readers[i - 1] < f))) problems.push(`${LIST_FILE} must list the files of "sourceText" sorted.`);
  const offends = new Set();
  const reads = new Set();
  const broken = new Set();
  for (const [file, source] of files) {
    const r = classify(file, source, boots, helpers);
    if (r.error) { broken.add(file); problems.push(`${file} could not be parsed: ${r.error}`); continue; }
    if (r.offends) {
      offends.add(file);
      if (!listed.has(file)) {
        problems.push(`${file} boots ui/public/app.js inside each test (${r.bootingTests} tests): boot it once in before(), see test/helpers/*-boot.mjs. ${LIST_FILE} only shrinks.`);
      }
    }
    if (r.lateAwait) {
      problems.push(`${file} awaits at its top level below its first test (line ${r.lateAwait}): the runner may end the file before the tests below it are registered, and they are lost without a word. Move what is awaited above the first test.`);
    }
    if (r.reads.length) {
      reads.add(file);
      if (!Object.hasOwn(sourceText, file)) {
        problems.push(`${file} reads product source as text (${r.reads.join(', ')}): test what the code does, or check CSS with styleRules() from ${CSS_RULES}. "sourceText" in ${LIST_FILE} only shrinks.`);
      }
    }
  }
  for (const file of listed) {
    if (!files.has(file)) problems.push(`${file} is on ${LIST_FILE} but no longer exists: remove it from the list.`);
    else if (!offends.has(file) && !broken.has(file)) problems.push(`${file} is on ${LIST_FILE} but no longer boots app.js per test: remove it from the list.`);
  }
  for (const file of readers) {
    if (!files.has(file)) problems.push(`${file} is in "sourceText" of ${LIST_FILE} but no longer exists: remove it.`);
    else if (!reads.has(file) && !broken.has(file)) problems.push(`${file} is in "sourceText" of ${LIST_FILE} but no longer reads product source: remove it.`);
    if (typeof sourceText[file] !== 'string') problems.push(`${file} needs a string as its reason in "sourceText" of ${LIST_FILE} ("" while nobody has judged it).`);
  }
  let seams = 0; // null: a file does not parse, so the total is not known
  for (const [file, source] of product) {
    try { const n = countSeams(source); if (seams !== null) seams += n; } catch (e) { seams = null; problems.push(`${file} could not be parsed: ${e.message}`); }
  }
  if (list && seams !== null) {
    if (!Number.isInteger(list.seams)) problems.push(`"seams" in ${LIST_FILE} must be the number of test seams in product code: ${seams}.`);
    else if (seams > list.seams) {
      problems.push(`product code has ${seams} test seams, "seams" in ${LIST_FILE} allows ${list.seams}: test what the module gives its callers instead of a new \`_testing\` member or an export named \`_…\` or \`…ForTests\`. The number only shrinks.`);
    } else if (seams < list.seams) problems.push(`"seams" in ${LIST_FILE} is ${list.seams}, but product code has ${seams} test seams: set it to ${seams}.`);
  }
  if (base) {
    for (const file of files.keys()) {
      const t = timings?.[file];
      if (!base.files.has(file) && typeof t === 'number' && t > BUDGET_S) {
        problems.push(`${file} is a new test file timed at ${t} s in test/timings.json, over the ${BUDGET_S} s budget.`);
      }
    }
    if (base.list) {
      const was = new Set(base.list.perTestBoot ?? []);
      for (const file of listed) {
        if (!was.has(file)) problems.push(`${file} was added to ${LIST_FILE}: the list only shrinks (compared with ${base.ref.slice(0, 10)}).`);
      }
    }
    // A base from before one of these keys has nothing to compare with.
    if (list && base.list && list.seams > base.list.seams) {
      problems.push(`"seams" in ${LIST_FILE} went from ${base.list.seams} to ${list.seams}: the number only shrinks (compared with ${base.ref.slice(0, 10)}).`);
    }
    if (base.list?.sourceText) {
      for (const file of readers) {
        if (!Object.hasOwn(base.list.sourceText, file)) problems.push(`${file} was added to "sourceText" in ${LIST_FILE}: the list only shrinks (compared with ${base.ref.slice(0, 10)}).`);
      }
    }
  }
  return problems.sort();
}

// env: the process environment. git(args) returns stdout and throws on a non-zero exit.
// Returns { ref } (a commit to compare with) or { skip: reason } (the base-dependent rules are skipped).
export function resolveBase(env, git) {
  const v = env.WORCA_SUITE_GUARD_BASE;
  if (v === 'none') return { skip: 'WORCA_SUITE_GUARD_BASE=none' };
  if (v) {
    try { return { ref: git(['rev-parse', '--verify', `${v}^{commit}`]).trim() }; } catch {
      throw new Error(`suite guard: WORCA_SUITE_GUARD_BASE=${v} is not a commit here`);
    }
  }
  if (env.GITHUB_ACTIONS === 'true') {
    throw new Error(`suite guard: no base commit to compare ${LIST_FILE} with; set WORCA_SUITE_GUARD_BASE`);
  }
  try { return { ref: git(['merge-base', 'HEAD', 'origin/dev']).trim() }; } catch {
    return { skip: 'no origin/dev to compare with' };
  }
}

// The I/O layer: what checkSuite needs, read from the working tree at root and (when ref is set) from that commit.
// parsed counts the files the checks parse: every helper, every top-level test file and every product file, each once.
export function readRepo(root, ref) {
  const read = (rel) => readFileSync(posix.join(root, rel), 'utf8');
  const git = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 });
  const mjs = (dir) => readdirSync(posix.join(root, dir), { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith('.mjs')).map((d) => d.name).sort();
  const helpers = new Map(mjs('test/helpers').map((f) => [`test/helpers/${f}`, read(`test/helpers/${f}`)]));
  const boots = helperBoots(helpers);
  const files = new Map(mjs('test').map((f) => [`test/${f}`, read(`test/${f}`)]));
  // What git tracks or would add, so that a seam moved to a new file counts before it is committed.
  let paths;
  try { paths = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...PRODUCT_DIRS]).split('\0'); } catch {
    paths = PRODUCT_DIRS.flatMap((dir) => readdirSync(posix.join(root, dir), { recursive: true }).map((f) => `${dir}/${f}`)); // a copy without git
  }
  const product = new Map(paths.filter((p) => /\.[cm]?js$/.test(p) && existsSync(posix.join(root, p))).map((p) => [p, read(p)]));
  const timingsPath = posix.join(root, 'test/timings.json');
  const timings = existsSync(timingsPath) ? JSON.parse(readFileSync(timingsPath, 'utf8')) : {};
  const listPath = posix.join(root, LIST_FILE);
  const list = existsSync(listPath) ? JSON.parse(readFileSync(listPath, 'utf8')) : null;
  let base = null;
  if (ref) {
    const baseFiles = new Set(git(['ls-tree', '--name-only', ref, 'test/']).split('\n').filter(Boolean));
    let baseList = null;
    try { baseList = JSON.parse(git(['show', `${ref}:${LIST_FILE}`])); } catch { /* no list at the base: first landing */ }
    base = { ref, files: baseFiles, list: baseList };
  }
  return { files, helpers, product, boots, timings, list, base, parsed: helpers.size + files.size + product.size };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const at = process.argv.indexOf('--list');
  if (at > 0) {
    try { console.log(JSON.stringify(listFiles(readRepo(root, null), process.argv[at + 1] ?? 'perTestBoot'), null, 1)); } catch (e) { console.error(e.message); process.exit(2); }
    process.exit(0);
  }
  let repo;
  try {
    const git = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const base = resolveBase(process.env, git);
    if (base.skip) console.error(`suite guard: base-dependent rules skipped (${base.skip})`);
    repo = readRepo(root, base.ref ?? null);
  } catch (e) { console.error(e.message); process.exit(2); }
  const problems = checkSuite(repo);
  for (const p of problems) console.log(p);
  console.log(`suite guard: ${problems.length} problem(s), ${repo.parsed} files parsed`);
  process.exit(problems.length ? 1 : 0);
}
