const MOST_SHOWN = 100;
const MOST_NAMED = 10;
const EXCERPT = 90;

export const excerpt = (text) => (text.length > EXCERPT ? `${text.slice(0, EXCERPT)}…` : text);

const filesOf = (comments) => [...new Set(comments.map(({ file }) => file))];

export const counted = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;

function listed(lines) {
  const hidden = lines.length - MOST_SHOWN;
  return [...lines.slice(0, MOST_SHOWN), ...(hidden > 0 ? [`… and ${hidden} more, --json lists all`] : [])];
}

function listedComments(comments) {
  return listed(comments.map(({ file, line, text, refusal }) => `${file}:${line}: "${excerpt(text)}" (${refusal})`));
}

export function refusedMessage(refused) {
  const files = filesOf(refused);
  const targets = files.length > MOST_NAMED ? '--changed' : files.join(' ');
  return [
    ...listedComments(refused),
    '',
    `${counted(refused.length, 'comment')} to delete in ${counted(files.length, 'file')}. Say it with a name or a small function, then run:`,
    `  node tools/comments.mjs --fix ${targets}`,
    'Only where correct code looks wrong, write "// Why: " and one short sentence.',
  ].join('\n');
}

const BROKE_THE_RULE = 'These broke the rule for "Why: " and "Usage: ". If one is needed, write it again so that it keeps the rule:';

export function deletedMessage(deleted) {
  const lines = [`Deleted ${counted(deleted.length, 'comment')} in ${counted(filesOf(deleted).length, 'file')}.`];
  const labelled = deleted.filter(({ label }) => label);
  if (labelled.length) lines.push('', BROKE_THE_RULE, ...listedComments(labelled));
  return lines.join('\n');
}

export function failureMessage(failures) {
  return ['Could not handle, nothing was changed there:', ...listed(failures.map(({ file, reason }) => `${file}: ${reason}`))].join('\n');
}
