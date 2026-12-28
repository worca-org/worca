import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildChangelog, fill } from './changelog.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..');
const dist = path.join(here, 'dist');
const docs = path.join(repo, 'docs');

const REPO_URL = 'https://github.com/worca-org/worca';

const pkg = JSON.parse(await readFile(path.join(repo, 'package.json'), 'utf8'));
const version = pkg.version;
const isPrerelease = version.includes('-');

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

await cp(path.join(here, 'public'), dist, { recursive: true });
await cp(path.join(here, 'public', 'worca-favicon.png'), path.join(dist, 'favicon.ico'));

const BUILD_DATE = new Date().toISOString().slice(0, 10);
const changelog = await buildChangelog({
  repoRoot: repo,
  dist,
  template: await readFile(path.join(here, 'src', 'changelog.html'), 'utf8'),
  vars: { REPO_URL, BUILD_DATE },
});
const latestChangelog = changelog[0] ?? null;
if (latestChangelog) {
  await writeFile(path.join(dist, '_redirects'), `/changelog/latest/ /changelog/${latestChangelog.version}/ 302\n`);
}

const deck = path.join(docs, 'why-worca', 'why-worca.standalone.html');
const hasDeck = existsSync(deck);
if (hasDeck) {
  await mkdir(path.join(dist, 'why-worca'), { recursive: true });
  await cp(deck, path.join(dist, 'why-worca', 'index.html'));
}

const archPage = path.join(docs, 'architecture', 'viewer.html');
const archModel = path.join(docs, 'architecture', 'architecture.c4');
const hasArch = existsSync(archPage) && existsSync(archModel);
if (hasArch) {
  const out = path.join(dist, 'architecture');
  await mkdir(out, { recursive: true });
  await cp(archPage, path.join(out, 'index.html'));
  await cp(archModel, path.join(out, 'architecture.c4'));
  for (const f of ['c4-view.mjs', 'dagre.min.js']) await cp(path.join(repo, 'ui', 'public', 'c4', f), path.join(out, f));
}

const template = await readFile(path.join(here, 'src', 'index.html'), 'utf8');
const vars = {
  VERSION: version,
  VERSION_LABEL: isPrerelease ? 'Release candidate' : 'Current release',
  VERSION_CLASS: isPrerelease ? 'rc' : '',
  RELEASE_URL: `${REPO_URL}/releases/tag/worca-app-v${version}`,
  REPO_URL,
  CHANGELOG_HREF: latestChangelog ? `/changelog/${latestChangelog.version}/` : `${REPO_URL}/blob/dev/docs/changelog/README.md`,
  CHANGELOG_VERSION: latestChangelog ? latestChangelog.version : version,
  DECK_HREF: hasDeck ? '/why-worca/' : `${REPO_URL}/blob/dev/docs/why-worca.md`,
  ARCH_HREF: hasArch ? '/architecture/' : `${REPO_URL}/blob/dev/docs/ARCHITECTURE.md`,
  BUILD_DATE,
};
const html = fill(template, vars);
await writeFile(path.join(dist, 'index.html'), html);
await writeFile(path.join(dist, '404.html'), html);

console.log(
  `docs-site: built dist/ for @worca/app ${version}` +
    ` (changelog pages: ${changelog.length}, deck: ${hasDeck ? 'yes' : 'no'}, architecture: ${hasArch ? 'yes' : 'no'})`,
);
