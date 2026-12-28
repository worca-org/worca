import { mkdirSync } from 'node:fs';
import { sep } from 'node:path';
import { GIT_MISSING } from '../git-available.mjs';
import { SKILL_LIMITS, SKILL_LINKS_AND_FOLDERS_MAX } from '../skills-registry/inspect.mjs';
import { SkillLibraryError } from '../skills-registry/library.mjs';
import { pickSkillFolder, skillTreeProblems } from '../skills-registry/git-tree.mjs';
import { githubRepoOf, createGithubClient, resolveCommit, GithubError } from './github.mjs';
import { extractTarGz, ARCHIVE_LIMITS } from './archive.mjs';

const TOO_LARGE = `too large for a skill (at most ${SKILL_LIMITS.files} files, ${SKILL_LINKS_AND_FOLDERS_MAX} links and folders and 8 MB)`;
const gitMissing = () => new SkillLibraryError(409, GIT_MISSING.message, { code: GIT_MISSING.code });

export async function fetchGitHttps({ url, ref, subdir, dest }) {
  const repo = githubRepoOf(url);
  if (!repo) throw gitMissing();
  const client = createGithubClient({ ...repo, role: 'read' });
  const sha = await resolveCommit(client, ref || null);
  if (ref && /^[0-9a-f]{4,39}$/i.test(ref) && sha.startsWith(ref.toLowerCase())) throw new SkillLibraryError(400, `git: could not fetch ${ref} from ${url}: use the full 40-character commit`);
  const tree = await client.json('GET', `/git/trees/${sha}?recursive=1`);
  if (tree.truncated) throw gitMissing();
  const rows = tree.tree.filter((e) => e.type !== 'tree').map((e) => ({ mode: e.mode, type: e.type, size: e.size ?? 0, path: e.path }));
  const { offered, pick } = pickSkillFolder(rows.map((r) => r.path), subdir);
  if (pick === null) return { sha, subdir: null, candidates: offered };
  const prefix = pick ? `${pick}/` : '';
  const problems = skillTreeProblems(rows.filter((r) => r.path.startsWith(prefix)).map((r) => ({ ...r, path: r.path.slice(prefix.length) })));
  if (problems.length) throw new SkillLibraryError(400, `${TOO_LARGE}: ${problems.join('; ')}`, { problems });
  mkdirSync(dest, { recursive: true, mode: 0o700 });
  let skipped;
  try {
    ({ skipped } = await extractTarGz(await client.archive(sha), dest, {
      include: (p) => pick === '' || p === pick || p.startsWith(`${pick}/`),
      stripPrefix: pick,
      links: true,
      limits: { downloadBytes: ARCHIVE_LIMITS.downloadBytes, extractBytes: SKILL_LIMITS.totalBytes, entries: SKILL_LIMITS.files + SKILL_LINKS_AND_FOLDERS_MAX + 1, fileBytes: SKILL_LIMITS.totalBytes },
    }));
  } catch (e) {
    if (e?.code === 'TOO_LARGE') throw new SkillLibraryError(400, e.limit === 'downloadBytes' ? 'the repository is too large to read without git' : `${TOO_LARGE}: the archive holds more than the tree lists`);
    if (!(e instanceof GithubError) && String(e?.message).includes(dest)) throw new SkillLibraryError(400, `could not write the skill's files: ${e.message.replaceAll(dest + sep, '').replaceAll(dest, '.')}`);
    throw e;
  }
  const unsafe = skipped.filter((s) => s.why === 'unsafe').map((s) => s.path.slice(s.path.indexOf('/') + 1).replace(/\/$/, ''))
    .filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length));
  if (unsafe.length) throw new SkillLibraryError(400, `names Worca cannot write without git: ${unsafe.join(', ')}`);
  return { sha, subdir: pick, candidates: offered };
}
