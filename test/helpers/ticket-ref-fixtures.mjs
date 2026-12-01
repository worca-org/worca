// The GitHub id grammar, one table: test/ticket-ref.test.mjs runs it against src/shared/ticket-ref.mjs and
// test/github-source-import.test.mjs against the connector's own parser (a plugin is self-contained), so the two cannot drift.
// `key`: the canonical id a text names, or null when it names none. Rows are only those the two parsers must agree on.
export const GITHUB_REF_ROWS = [
  { text: 'octo/hello#12', key: 'octo/hello#12' },
  { text: '  octo/hello#12  ', key: 'octo/hello#12' },
  { text: 'Octo/Hello-World#7', key: 'Octo/Hello-World#7' },
  { text: 'octo/hello.js#1', key: 'octo/hello.js#1' },
  { text: 'https://github.com/octo/hello/issues/12', key: 'octo/hello#12' },
  { text: 'http://github.com/octo/hello/issues/12', key: 'octo/hello#12' },
  { text: 'github.com/octo/hello/issues/12', key: 'octo/hello#12' },
  { text: 'https://www.github.com/octo/hello/issues/12', key: 'octo/hello#12' },
  { text: 'https://github.com/octo/hello/pull/12', key: 'octo/hello#12' },
  { text: 'https://github.com/octo/hello/issues/12#issuecomment-99', key: 'octo/hello#12' },
  { text: 'https://github.com/octo/hello/issues/12?x=1', key: 'octo/hello#12' },
  { text: 'https://github.com/octo/hello/pull/12/files', key: 'octo/hello#12' },
  { text: 'https://GitHub.com/Octo/Hello/issues/3', key: 'Octo/Hello#3' },
  { text: 'octo/hello', key: null },
  { text: 'octo/hello#', key: null },
  { text: 'octo/hello#x', key: null },
  { text: 'https://github.com/octo/hello/issues/', key: null },
  { text: 'https://github.com/octo/hello', key: null },
  { text: 'https://example.com/octo/hello/issues/12', key: null },
  { text: 'fix the login bug', key: null },
  { text: '', key: null },
];
