// Usage: node copilot-task-gate.mjs <agent-name>   (a Copilot preToolUse hook on the task tool; the event on stdin)
import { readFileSync } from 'node:fs';

const allowed = process.argv[2];
let reason = null;
try {
  const event = JSON.parse(readFileSync(0, 'utf8'));
  const args = typeof event.toolArgs === 'string' ? JSON.parse(event.toolArgs) : event.toolArgs;
  if (args?.agent_type !== allowed) reason = `In this worca step the task tool runs only the ${allowed} agent; ${JSON.stringify(args?.agent_type ?? null)} is not allowed.`;
  else if (args.model !== undefined && args.model !== null && args.model !== '') reason = `In this worca step ${allowed} runs on the step's model: call task again without the model argument.`;
} catch (err) {
  reason = `worca could not read this task call: ${err.message}`;
}
if (reason) process.stdout.write(JSON.stringify({ permissionDecision: 'deny', permissionDecisionReason: reason }));
