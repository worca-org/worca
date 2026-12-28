import { clean, review } from './clean.mjs';
import { changedBetween, commitOf, commitTree, includes, mergeTrees, sourcesIn, treeWith } from './commits.mjs';
import { git, gitLine } from './git.mjs';

const BEFORE = 'comments/before';
const AFTER = 'comments/after';
const SUBJECT = 'Catch up with the comment removal';

const mergeByHand = (commit) => `Run "git merge ${commit}"`;

export class CannotCatchUp extends Error {
  constructor(reason, files = []) {
    super([reason, ...files.map((file) => `  ${file}`), 'Nothing was changed.'].join('\n'));
  }
}

function knownCommit(root, name) {
  try {
    return commitOf(root, name);
  } catch {
    throw new CannotCatchUp(`Git does not know ${name}. The two tags come with "git fetch --tags origin".`);
  }
}

function removalOn(root, lower) {
  knownCommit(root, lower);
  const after = gitLine(root, ['log', '-1', '--first-parent', '--format=%H', `--grep=^${SUBJECT}$`, lower]);
  if (!after) throw new CannotCatchUp(`${lower} is not caught up yet. Check it out and run this command there first.`);
  return { before: commitOf(root, `${after}^1`), after };
}

function removalOf(root, lower) {
  return lower ? removalOn(root, lower) : { before: knownCommit(root, BEFORE), after: knownCommit(root, AFTER) };
}

function withOldTrunk(root, head, before) {
  if (includes(root, head, before)) return head;
  const { tree, conflicts } = mergeTrees(root, { ours: head, theirs: before });
  if (conflicts.length) {
    throw new CannotCatchUp(`${mergeByHand(before)}, resolve the conflicts (comments may stay), commit, and run this command again:`, conflicts);
  }
  return commitTree(root, tree, [head, before], 'Merge the last commit before the comment removal');
}

function cleanAll(sources) {
  const failures = [];
  const cleaned = [];
  for (const entry of sources) {
    try {
      cleaned.push({ ...entry, source: clean(entry.source, entry.file) });
    } catch (error) {
      failures.push(`${entry.file}: ${error.message}`);
    }
  }
  if (failures.length) throw new CannotCatchUp('Repair these files, commit, and run this command again:', failures);
  return cleaned;
}

function commitWithoutComments(root, commit, sources) {
  return commitTree(root, treeWith(root, commit, cleanAll(sources)), [commit], 'Without comments');
}

function mergeRemoval(root, { merged, before, after, own, old }) {
  const ours = commitWithoutComments(root, merged, own);
  const base = commitWithoutComments(root, before, old);
  const { tree, conflicts } = mergeTrees(root, { ours, theirs: after, base });
  if (conflicts.length) {
    throw new CannotCatchUp(`${mergeByHand(after)}: it changed more than comments in files that this branch changes too:`, conflicts);
  }
  return commitTree(root, tree, [merged, after], SUBJECT);
}

function commentsIn(sources) {
  return sources.flatMap(({ file, source }) => review(source, file).map((comment) => ({ file, ...comment })));
}

function missingFrom(others, comments) {
  const texts = new Set(others.map(({ text }) => text));
  return comments.filter(({ text }) => !texts.has(text));
}

export function catchUp(root, lower) {
  if (git(root, ['status', '--porcelain', '--untracked-files=no'])) throw new CannotCatchUp('Commit or drop the changes in this checkout first.');
  const { before, after } = removalOf(root, lower);
  const head = commitOf(root, 'HEAD');
  if (includes(root, head, after)) return null;

  const merged = withOldTrunk(root, head, before);
  const changed = changedBetween(root, before, merged);
  const old = sourcesIn(root, before, changed);
  const own = sourcesIn(root, merged, changed);
  const result = mergeRemoval(root, { merged, before, after, own, old });
  git(root, ['merge', '--ff-only', '--quiet', result]);

  const notes = commentsIn(sourcesIn(root, after, changed)).filter(({ label }) => label === 'Why');
  const refused = commentsIn(own).filter(({ refusal }) => refusal);
  return {
    lost: missingFrom(commentsIn(sourcesIn(root, result, changed)), notes),
    deleted: missingFrom(commentsIn(old), refused),
  };
}
