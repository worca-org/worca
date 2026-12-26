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
import { profileToolFamily } from './profile-tools.mjs';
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
  'presets', scriptToolFamily, composerToolFamily, designToolFamily, modelToolFamily, proxyToolFamily, projectToolFamily, profileToolFamily,
  actionsToolFamily, mcpToolFamily, webToolFamily, fileToolFamily, commandToolFamily,
  'showFiles', chatActionToolFamily, changesToolFamily,
  'question', panelTabToolFamily, startDesignToolFamily,
]);

export const allToolFamilies = (brought) => [...new Set([...TOOL_FAMILIES, ...(Array.isArray(brought) ? brought : [])])];
