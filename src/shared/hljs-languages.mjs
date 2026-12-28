export const BY_EXT = Object.freeze({
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'typescript',
  json: 'json', jsonc: 'json', json5: 'json',
  css: 'css', scss: 'scss', sass: 'scss', less: 'less',
  html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', vue: 'xml',
  md: 'markdown', markdown: 'markdown',
  yml: 'yaml', yaml: 'yaml', toml: 'ini', ini: 'ini', properties: 'properties',
  sh: 'bash', bash: 'bash', zsh: 'bash', fish: 'bash',
  py: 'python', rb: 'ruby', php: 'php', go: 'go', rs: 'rust',
  java: 'java', kt: 'kotlin', kts: 'kotlin', swift: 'swift', scala: 'scala',
  c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp',
  cs: 'csharp', sql: 'sql', graphql: 'graphql', gql: 'graphql',
  proto: 'protobuf', lua: 'lua', pl: 'perl', r: 'r', dart: 'dart',
  ex: 'elixir', exs: 'elixir', erl: 'erlang', hs: 'haskell', clj: 'clojure',
  diff: 'diff', patch: 'diff', nix: 'nix', gradle: 'gradle',
});

export const BY_NAME = Object.freeze({
  dockerfile: 'dockerfile', makefile: 'makefile', gemfile: 'ruby',
  rakefile: 'ruby', vagrantfile: 'ruby', brewfile: 'ruby',
});

const codeUnitCompare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
export const SUPPORTED_LANGUAGE_IDS = Object.freeze(
  [...new Set([...Object.values(BY_EXT), ...Object.values(BY_NAME)])].sort(codeUnitCompare),
);

export const HLJS_SUB_LANGUAGES = Object.freeze({
  dart: Object.freeze(['css', 'graphql', 'javascript', 'markdown', 'xml']),
  dockerfile: Object.freeze(['bash']),
  javascript: Object.freeze(['css', 'graphql', 'xml']),
  markdown: Object.freeze(['css', 'graphql', 'javascript', 'xml']),
  nix: Object.freeze(['css', 'graphql', 'javascript', 'markdown', 'xml']),
  perl: Object.freeze(['css', 'graphql', 'javascript', 'mojolicious', 'xml']),
  typescript: Object.freeze(['css', 'graphql', 'javascript', 'xml']),
  xml: Object.freeze(['css', 'graphql', 'javascript']),
  yaml: Object.freeze(['ruby']),
});

export const HLJS_GRAMMAR_IDS = Object.freeze(
  [...new Set([...SUPPORTED_LANGUAGE_IDS, ...Object.values(HLJS_SUB_LANGUAGES).flat()])]
    .sort(codeUnitCompare),
);
