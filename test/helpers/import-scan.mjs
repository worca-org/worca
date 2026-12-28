import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { Worker, parentPort, workerData } from 'node:worker_threads';
import * as acorn from 'acorn';
import { analyze } from 'eslint-scope';

export function scanImports(source) {
  const ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true, locations: true, ranges: true });
  const seen = new Set();
  const duplicate = [];
  for (const node of ast.body) {
    if (node.type !== 'ImportDeclaration') continue;
    const wholeModule = node.specifiers.some((s) => s.type === 'ImportNamespaceSpecifier');
    const key = `${wholeModule ? '* ' : ''}${node.source.value}`;
    if (seen.has(key)) duplicate.push(`${node.source.value} (line ${node.loc.start.line})`);
    seen.add(key);
  }
  if (!seen.size) return { duplicate, unused: [] };
  const { scopes, globalScope } = analyze(ast, { ecmaVersion: 2024, sourceType: 'module' });
  const unused = globalScope.through.some((r) => r.identifier.name === 'eval') ? [] : scopes.find((s) => s.type === 'module').variables
    .filter((v) => !v.references.length && v.defs.some((d) => d.type === 'ImportBinding'))
    .map((v) => `${v.name} from ${v.defs[0].parent.source.value} (line ${v.defs[0].name.loc.start.line})`);
  return { duplicate, unused };
}

function scanShare(files) {
  const found = { duplicate: [], unused: [] };
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    if (!/\bimport\b/.test(source)) continue;
    let scan;
    try { scan = scanImports(source); } catch (err) { throw new Error(`${file} cannot be parsed: ${err.message}`, { cause: err }); }
    for (const kind of ['duplicate', 'unused']) found[kind].push(...scan[kind].map((text) => `${file}: ${text}`));
  }
  return found;
}

export async function scanFiles(files) {
  const threads = Math.min(4, availableParallelism());
  const shares = await Promise.all(Array.from({ length: threads }, (_, i) => new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { importScan: files.filter((_f, at) => at % threads === i) }, execArgv: [] });
    worker.once('message', resolve).once('error', reject);
  })));
  return { duplicate: shares.flatMap((s) => s.duplicate).sort(), unused: shares.flatMap((s) => s.unused).sort() };
}

if (workerData?.importScan) parentPort.postMessage(scanShare(workerData.importScan));
