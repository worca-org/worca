import { closeSync, constants as fsc, openSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readConfined } from './assemble.mjs';
import { designWorkDir, inWorkFolder, removeWorkEntry, sectionDir } from './paths.mjs';

const SOURCES = Object.freeze([
  ['plan.json', 'plan.json'],
  ['brand.md', 'brand.md'],
  ['.crew.json', 'crew.json'],
  ['tokens.css', 'tokens.css'],
  ['global.css', 'global.css'],
  [join('.kit', 'CONTRACT.md'), 'CONTRACT.md'],
]);
// Why: An agent can plant a link at any name or folder here while worca stages:
// without O_EXCL and the held folders, worca writes through it.
const NEW_FILE = fsc.O_WRONLY | fsc.O_CREAT | fsc.O_EXCL | (fsc.O_NOFOLLOW ?? 0);

export function stageReadBundle({ designId, sectionId }) {
  const work = designWorkDir(designId);
  const dir = join(sectionDir(designId, sectionId), '.ctx');
  inWorkFolder(designId, ['sections', sectionId], { create: true }, (section) => removeWorkEntry(designId, section, '.ctx', { aside: true }));
  const files = inWorkFolder(designId, ['sections', sectionId, '.ctx'], { create: true }, (ctx) => {
    const names = [];
    for (const [src, name] of SOURCES) {
      const text = readConfined(work, src);
      if (text === null) continue;
      // Why: An agent can plant a link here after the remove: a plain write would follow it out of work/.
      // Why: 0600 here would lock out a builder that runs as another user: it reads the copies through its group.
      const fd = openSync(join(ctx, name), NEW_FILE, 0o666);
      try {
        writeFileSync(fd, text);
      } finally {
        closeSync(fd);
      }
      names.push(name);
    }
    return names;
  });
  return { dir, files: files.sort() };
}

export function removeReadBundle({ designId, sectionId }) {
  sectionDir(designId, sectionId);
  inWorkFolder(designId, ['sections', sectionId], {}, (section) => removeWorkEntry(designId, section, '.ctx', { aside: true }));
}
