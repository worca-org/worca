import { templateRepo } from './git-dir.mjs';

export function sendNoProjectRunsToScratchRepo() {
  const ownCheckout = process.cwd();
  const scratch = templateRepo('scratch-cwd', { branch: 'main', user: true, files: { 'README.md': '# scratch\n' } });
  process.chdir(scratch);
  process.prependOnceListener('exit', () => process.chdir(ownCheckout));
  return scratch;
}
