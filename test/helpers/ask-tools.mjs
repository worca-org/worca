// The chat's tools for a test, joined as the MCP server joins them (src/core/ask/mcp-stdio.mjs): the whole list of
// families, then the ones the test's deps bring.
import { createAskTools as createCoreTools } from '../../src/core/ask/tools.mjs';
import { allToolFamilies } from '../../src/core/ask/tool-families.mjs';

export { AskToolError } from '../../src/core/ask/tools.mjs';

/** createAskTools with every family. It reads the test's own deps object, so a dep the test sets later still counts. */
export const createAskTools = (deps) => createCoreTools(Object.create(deps, { toolFamilies: { value: allToolFamilies(deps.toolFamilies), enumerable: true } }));
