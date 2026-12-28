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
