import { registerWorkflowVersionRoutes } from '../../../src/core/workflow-versions-routes.mjs';

export function register(app, ctx) {
  registerWorkflowVersionRoutes(app, { agentsDir: ctx.AGENTS_DIR });
}
