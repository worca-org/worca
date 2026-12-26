import process from 'node:process';
import { createRequire } from 'node:module';

export const MIN_NODE = '22.19.0';

const require = createRequire(import.meta.url);

function parse(v) {
  const core = String(v).trim().replace(/^v/i, '').split(/[-+]/, 1)[0];
  const [maj = '0', min = '0', pat = '0'] = core.split('.');
  const n = (s) => {
    const x = parseInt(s, 10);
    return Number.isFinite(x) ? x : 0;
  };
  return [n(maj), n(min), n(pat)];
}

export function cmpVersions(a, b) {
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

export function meetsMinNode(actual = process.versions.node) {
  return cmpVersions(actual, MIN_NODE) >= 0;
}

export function probeSqlite() {
  try {
    const mod = require('node:sqlite');
    if (!mod || typeof mod.DatabaseSync !== 'function') {
      return 'node:sqlite imported but DatabaseSync is missing';
    }
    return null;
  } catch (err) {
    return err && err.message ? err.message : String(err);
  }
}

export function preflightNode(io = {}) {
  const exit = io.exit || ((c) => process.exit(c));
  const err = io.err || ((s) => process.stderr.write(s));
  const actual = process.versions.node;

  if (!meetsMinNode(actual)) {
    err(
      `\nworca: Node ${actual} is too old.\n` +
        `  Worca CC needs Node >= ${MIN_NODE}: it stores its state in SQLite via the\n` +
        `  built-in node:sqlite module, and its proxy support uses undici 8.\n` +
        `  Please upgrade Node (e.g. \`nvm install --lts\` or use the bundled .nvmrc:\n` +
        `  \`nvm use\`), then re-run.\n\n`
    );
    return exit(1);
  }

  const sqliteErr = probeSqlite();
  if (sqliteErr) {
    err(
      `\nworca: the built-in node:sqlite module could not be loaded.\n` +
        `  (${sqliteErr})\n` +
        `  Worca CC requires Node >= ${MIN_NODE} with node:sqlite available.\n` +
        `  You are on Node ${actual}. Upgrade Node (\`nvm use\` with the bundled\n` +
        `  .nvmrc) and re-run.\n\n`
    );
    return exit(1);
  }
}
