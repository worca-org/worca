import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { planRoutes, parseModule, routeCalls, VERBS } from './routes.mjs';
import { featureForRoute } from './plan.mjs';

export const SPLIT_START_ANCHOR = 'app.use(function servePublic(';
const SERVER_EXPORTS = Object.freeze(['app', 'server', '_testing']);
const MONOLITHS = Object.freeze({ 'style.css': '/style.css', 'index.html': 'the page' });

export function catchUpCommand(root) {
  let b = '';
  try { b = execFileSync('git', ['-C', root, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
  return `npm run split:catch-up -- ${b && b !== 'HEAD' ? b : '<branch>'}`;
}

export function residualRouteProblems(serverSrc, map, pinnedKeys, cmd) {
  let plan;
  try { plan = planRoutes(serverSrc, map, { startAnchor: SPLIT_START_ANCHOR }); }
  catch (err) { return [`${err.message} (ui/server.mjs:1)`]; }
  const out = [...plan.problems];
  for (const [i, { key }] of plan.routeInfo) {
    const g = plan.group.get(i);
    if (g === undefined || pinnedKeys.has(key)) continue;
    out.push(`route ${key.replaceAll('"', '')} (ui/server.mjs:${plan.body[i].loc.start.line}) belongs in ui/routes/${g.slice(0, g.lastIndexOf('#'))}/ — run ${cmd}`);
  }
  return out;
}

export function topZoneRouteProblems(serverSrc, map, centralKeys, cmd) {
  let ast;
  try { ({ ast } = parseModule(serverSrc)); } catch { return []; }
  const end = ast.body.findIndex((s) => serverSrc.startsWith(SPLIT_START_ANCHOR, s.start));
  const out = [];
  for (const s of ast.body.slice(0, Math.max(end, 0))) {
    for (const c of routeCalls(s)) {
      const p = c.pathNode;
      const path = p?.type === 'Literal' && typeof p.value === 'string' ? p.value : p ? serverSrc.slice(p.start, p.end) : '';
      const key = `${(c.method || '?').toUpperCase()} ${path}`;
      if (centralKeys.has(key)) continue;
      const f = typeof p?.value === 'string' ? featureForRoute(map, p.value) : null;
      out.push(`route ${key} (ui/server.mjs:${c.line}) belongs in ui/routes/${f ?? '<feature>'}/ — run ${cmd} (top of ui/server.mjs is for central sign-in and guards only)`);
    }
  }
  return out;
}

const childNodes = (n) => Object.keys(n).filter((k) => k !== 'loc' && k !== 'range').flatMap((k) => n[k]).filter((v) => v && typeof v.type === 'string');

export function functionRouteProblems(serverSrc, map, cmd) {
  let ast;
  try { ({ ast } = parseModule(serverSrc)); } catch { return []; }
  const out = [];
  (function walk(n, inFunction) {
    const { callee } = n;
    if (inFunction && n.type === 'CallExpression' && callee.type === 'MemberExpression' && callee.object.name === 'app' && VERBS.has(callee.property.name)
        && n.arguments.length > 1) {
      const [p] = n.arguments;
      const path = typeof p.value === 'string' ? p.value : serverSrc.slice(p.start, p.end);
      const f = typeof p.value === 'string' ? featureForRoute(map, p.value) : null;
      out.push(`route ${callee.property.name.toUpperCase()} ${path} (ui/server.mjs:${n.loc.start.line}) is registered inside a function, where no other check sees it: it belongs in ui/routes/${f ?? '<feature>'}/ — run ${cmd}`);
    }
    for (const c of childNodes(n)) walk(c, inFunction || /Function/.test(n.type));
  })(ast, false);
  return out;
}

function boundNames(p) {
  if (!p) return [];
  if (p.type === 'Identifier') return [p.name];
  if (p.type === 'ObjectPattern') return p.properties.flatMap((x) => boundNames(x.type === 'RestElement' ? x.argument : x.value));
  if (p.type === 'ArrayPattern') return p.elements.flatMap(boundNames);
  return boundNames(p.type === 'RestElement' ? p.argument : p.left);
}

export function serverExportProblems(serverSrc) {
  let ast;
  try { ({ ast } = parseModule(serverSrc)); } catch { return []; }
  const found = new Map();
  for (const s of ast.body) {
    const names = s.type === 'ExportDefaultDeclaration' ? ['default'] : s.type === 'ExportAllDeclaration' ? [s.exported?.name ?? '*']
      : s.type !== 'ExportNamedDeclaration' ? [] : [...s.specifiers.map((x) => x.exported.name ?? x.exported.value),
        ...(s.declaration?.declarations?.flatMap((d) => boundNames(d.id)) ?? boundNames(s.declaration?.id))];
    for (const name of names) found.set(name, s.loc.start.line);
  }
  return [...found].filter(([name]) => !SERVER_EXPORTS.includes(name)).map(([name, line]) =>
    `ui/server.mjs exports ${name} (ui/server.mjs:${line}), but it exports only ${SERVER_EXPORTS.join(', ')}: put it on the context (ui/server/context.mjs) and read it there, or move it to the module that uses it`);
}

export function keptMonolithProblems(publicDir, cmd) {
  if (!existsSync(join(publicDir, 'parts.json'))) return [];
  return Object.entries(MONOLITHS).filter(([f]) => existsSync(join(publicDir, f))).map(([f, what]) =>
    `ui/public/${f} next to ui/public/parts.json is not served: the app builds ${what} from the parts listed in parts.json, so this file's changes are lost — run ${cmd}`);
}

const EXPRESS4_SYNTAX = [
  [/:(\w+)\(/, (m) => `:${m[1]}(…) has an inline regex, which Express 5 dropped: register :${m[1]} and check it in the handler (next() when it does not match)`],
  [/\/?:(\w+)\?/, (m) => `the optional :${m[1]}? is {/:${m[1]}} in Express 5`],
  [/\*(?![A-Za-z_$])/, () => 'a bare * is a named wildcard in Express 5: *splat (the handler reads req.params.splat, an array of segments, not req.params[0])'],
  [/[()[\]?+!]/, (m) => `"${m[0]}" is reserved in Express 5 paths: escape it (\\${m[0]}) or use a RegExp route`],
];
const ROUTE_METHODS = new Set([...VERBS, 'use', 'route']);

export function express4SyntaxProblems(root) {
  const files = ['ui/server.mjs', ...['ui/server', 'ui/routes'].flatMap((top) => (existsSync(join(root, top)) ? readdirSync(join(root, top), { recursive: true })
    .map((f) => `${top}/${String(f).split('\\').join('/')}`).filter((f) => f.endsWith('.mjs')).sort() : []))];
  const out = [];
  for (const rel of files) {
    let ast;
    try { ({ ast } = parseModule(readFileSync(join(root, rel), 'utf8'))); } catch { continue; }
    (function walk(n) {
      if (!n || typeof n.type !== 'string') return;
      if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && !n.callee.computed && ROUTE_METHODS.has(n.callee.property.name)) {
        const arg = n.arguments[0];
        for (const a of arg?.type === 'ArrayExpression' ? arg.elements : [arg]) {
          const texts = a?.type === 'Literal' && typeof a.value === 'string' ? [a.value] : a?.type === 'TemplateLiteral' ? a.quasis.map((q) => q.value.cooked) : [];
          const path = a?.type === 'Literal' ? a.value : texts.join('${…}');
          if (texts[0] !== '' && !String(texts[0]).startsWith('/')) continue;
          for (const t of texts) {
            const hit = EXPRESS4_SYNTAX.map(([re, fix]) => [re.exec(t), fix]).find(([m]) => m);
            if (hit) { out.push(`route ${n.callee.property.name.toUpperCase()} ${path} (${rel}:${a.loc.start.line}) uses Express 4 path syntax: ${hit[1](hit[0])} — dev is on Express 5`); break; }
          }
        }
      }
      for (const k of Object.keys(n)) {
        if (k === 'loc' || k === 'range') continue;
        const v = n[k];
        if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') walk(v);
      }
    })(ast);
  }
  return out;
}
