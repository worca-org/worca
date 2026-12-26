const STATIC_IMPORT = /^\s*(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm;

export const staticImports = (source) => Array.from(source.matchAll(STATIC_IMPORT), (m) => m[1] || m[2]);
