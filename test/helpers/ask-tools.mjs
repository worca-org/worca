import { createAskTools as createCoreTools } from '../../src/core/ask/tools.mjs';
import { allToolFamilies } from '../../src/core/ask/tool-families.mjs';

export { AskToolError } from '../../src/core/ask/tools.mjs';

export const createAskTools = (deps) => createCoreTools(Object.create(deps, { toolFamilies: { value: allToolFamilies(deps.toolFamilies), enumerable: true } }));
