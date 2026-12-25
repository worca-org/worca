// src/core/static-imports.mjs — the specifiers a module's text names in `import … from`, `export … from` and
// `import '…'`, in their order. import() and require() are not in it. It reads lines, not syntax: each statement starts
// its own line, as everywhere in this repository.
const STATIC_IMPORT = /^\s*(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm;

export const staticImports = (source) => Array.from(source.matchAll(STATIC_IMPORT), (m) => m[1] || m[2]);
