export const COMMENT_RULE = [
  '## Code comments',
  '',
  'Write no comments, docstrings or doc comments, in tests too, even where the code around yours is full of them. Put the meaning in names, types and small functions. Only these may stay:',
  "- what the task asks for, or the project's written rules, linter, doc tool or licence demand;",
  '- short doc comments on new public API, if the public API next to it has them;',
  '- one short sentence on why, where plain code is still extremely complex, or right but looks wrong.',
  "No plan, task, review or issue ids, no story of the change. The project's own comments are not yours: keep them, also in code you move, unless your change makes one wrong. At the end delete every comment you wrote that is not on this list.",
].join('\n');

export const PASS_COMMENT_RULE_ON = 'The sub-agents see none of your instructions: copy your whole `## Code comments` section into the prompt of each one. ';

const HAS_COMMENT_SECTION = /^## Code comments\s*$/m;

export function withCommentRule(body, meta) {
  const text = String(body ?? '').trimEnd();
  if (meta?.sideEffect !== 'code' || !text || HAS_COMMENT_SECTION.test(text)) return body;
  return `${text}\n\n${COMMENT_RULE}`;
}
