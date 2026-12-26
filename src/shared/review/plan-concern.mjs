export function requirementConcernBlock(ids, { proposals = false } = {}) {
  if (!Array.isArray(ids) || !ids.length) return '';
  return '## Requirement concerns\n\n' +
    `These requirements are agreed with the person: ${ids.join(', ')}. Do not ask the plan to change, narrow or drop ` +
    'one of them. If you think an agreed requirement itself is wrong or cannot be met, raise that finding with a ' +
    '`"requirement": "R-po-1"` field naming the id it concerns. Such a finding goes to the person as a question at ' +
    'the plan approval and does not send the plan back. Use the field only for the requirement itself, never for how ' +
    'the plan covers it.' +
    (proposals ? ' With it, add a `"proposed"` field: the requirement\'s new text as you would agree it, in one plain ' +
      'sentence of 300 characters at most.' : '') + '\n\n';
}
