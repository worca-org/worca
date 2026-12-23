// src/core/ask/tool-families.mjs
// The chat's tools in the order the model reads them. The core tools stay in tools.mjs, in a few groups that stand between
// the families; a string here is the place of such a group, a function is a family. mcp-stdio.mjs puts this list in front
// of the families its bundles bring (deps.toolFamilies), and tools.mjs joins the whole list.
//
// A family is a function in its own file, <family>-tools.mjs. It gets tools.mjs's helpers (`h` there) and returns
//   when()             whether this chat has the family's tools: one switch for what is listed and what may be called
//   off(tool, input)   the refusal a call of a tool the chat does not have answers
//   defs               its tools for the list; one may carry a `when()` of its own, on top of the family's
//   handlers           name -> async (input) => answer
// `when` and `off` may be left out: the family is then always there.
//
// Like tools.mjs, a family imports nothing and names no SQL verb in capitals: every reader and every check of a change
// comes in through deps, so a file with tools in it can never write.
import { commentToolFamily } from './comment-tools.mjs';
import { gitToolFamily } from './git-tools.mjs';
import { runInspectToolFamily } from './run-inspect-tools.mjs';
import { metricsToolFamily } from './metrics-tools.mjs';
import { policyToolFamily } from './policy-tools.mjs';
import { awayToolFamily } from './away-tools.mjs';
import { memoryToolFamily } from './memory-tools.mjs';
import { scheduleToolFamily } from './schedule-tools.mjs';
import { sourceToolFamily } from './source-tools.mjs';
import { scriptToolFamily } from './script-tools.mjs';
import { composerToolFamily } from './composer-tools.mjs';
import { designToolFamily, startDesignToolFamily } from './design-tools.mjs';
import { modelToolFamily } from './model-tools.mjs';
import { proxyToolFamily } from './proxy-tools.mjs';
import { projectToolFamily } from './project-tools.mjs';
import { actionsToolFamily } from './actions-tools.mjs';
import { mcpToolFamily } from './mcp-tools.mjs';
import { webToolFamily } from './web-tools.mjs';
import { fileToolFamily } from './file-tools.mjs';
import { commandToolFamily } from './command-tools.mjs';
import { chatActionToolFamily, changesToolFamily } from './chat-action-tools.mjs';
import { panelTabToolFamily } from './panel-tab-tools.mjs';

export const TOOL_FAMILIES = Object.freeze([
  'main', commentToolFamily, gitToolFamily,
  'runFiles', runInspectToolFamily, metricsToolFamily, policyToolFamily, awayToolFamily, memoryToolFamily, scheduleToolFamily, sourceToolFamily,
  'presets', scriptToolFamily, composerToolFamily, designToolFamily, modelToolFamily, proxyToolFamily, projectToolFamily,
  actionsToolFamily, mcpToolFamily, webToolFamily, fileToolFamily, commandToolFamily,
  'showFiles', chatActionToolFamily, changesToolFamily,
  'question', panelTabToolFamily, startDesignToolFamily,
]);

/** The whole list for one chat: the tools above, then the families its bundles bring, each once. */
export const allToolFamilies = (brought) => [...new Set([...TOOL_FAMILIES, ...(Array.isArray(brought) ? brought : [])])];
