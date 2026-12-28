import * as acorn from 'acorn';

function parse(source, sourceType) {
  const tokens = [];
  const comments = [];
  const tree = acorn.parse(source, {
    ecmaVersion: 'latest',
    sourceType,
    allowHashBang: true,
    allowReturnOutsideFunction: true,
    onToken: ({ start, end }) => { if (end > start) tokens.push({ start, end, language: 'js' }); },
    onComment: (isBlock, text, start, end) => comments.push({ start, end, language: 'js' }),
  });
  return { tokens, comments, trees: [tree] };
}

export function scanJs(source) {
  try {
    return parse(source, 'module');
  } catch (moduleError) {
    try {
      return parse(source, 'script');
    } catch {
      throw moduleError;
    }
  }
}
