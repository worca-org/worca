// src/core/ask/command-tools.mjs
// The chat's command tools (agent mode): run one command line in a Worca terminal, read, wait for and stop it, list the
// recorded ones. They are there only when the server handed the turn the command bridge. Every rail (the command check, the
// limits, whose command it is) is enforced in the server (commands.mjs), not here.
// No imports: the bridge comes in through deps.commands (command-deps.mjs).

/** The command tools: there with deps.commands. */
export function commandToolFamily({ deps, L, SCHEMA, str, clampInt, AskToolError, wrapErr }) {
  const defs = [
    { name: 'run_command',
      description: "Run ONE shell command line in a Worca terminal and return at once with its blockId. Runs in the run's folder (runId, plus member on a workspace run) or the folder of this chat's project (projectKey: the chat's project or a member of its workspace; omit it for the chat's project) — never another project's. The terminal is shared with the user: a cd, export or venv (theirs or yours) carries over while the shell stays inside that folder, and the result's cwd says where it ran; a shell that left the folder is replaced by a fresh one in it. The command shows live to the user in the chat, and its tab is in the terminal pane when the user opens it. Then use wait_for (exit or an output match) or end your reply: a '[worca event] terminal block <id> exited <code>' message wakes you when it ends. One line only; at most 3 at once per chat; stopped after 30 minutes. Protected paths, worca's own API and hard-to-undo commands are refused.",
      inputSchema: SCHEMA.obj({ command: SCHEMA.s('one command line, e.g. "npm test"'), runId: SCHEMA.s('run id (optional)'),
        member: SCHEMA.s('project key of a workspace run member (optional)'), projectKey: SCHEMA.s('project key (optional)'),
        summary: SCHEMA.s('what the command does, in plain words, e.g. "Running the naming tests" (optional, one line)') }, ['command']) },
    { name: 'read_output',
      description: 'Read one terminal block\'s output (ANSI stripped), paged by characters: any block — yours or the user\'s (see list_blocks). A running block shows its output so far.',
      inputSchema: SCHEMA.obj({ blockId: SCHEMA.s('block id, e.g. t-0123456789:4'), offset: SCHEMA.i('character offset', 0, 1_000_000),
        maxChars: SCHEMA.i('page size', 1, L.commandOutputPageChars) }, ['blockId']) },
    { name: 'wait_for',
      description: `Wait until a block exits, or its output contains \`match\` (plain text, case-sensitive), or the timeout (default ${L.commandWaitDefaultSec} s, at most ${L.commandWaitMaxSec} s). Returns status, exitCode, matched, timedOut and the last 2000 characters. For longer work, end your reply and wait for the event instead.`,
      inputSchema: SCHEMA.obj({ blockId: SCHEMA.s('block id'), match: SCHEMA.s('text to wait for (optional)'),
        timeoutSec: SCHEMA.i('seconds', 1, L.commandWaitMaxSec) }, ['blockId']) },
    { name: 'stop_command',
      description: 'Stop one of YOUR running commands (Ctrl+C, then kill after 3 s). Commands the user ran are theirs to stop.',
      inputSchema: SCHEMA.obj({ blockId: SCHEMA.s('block id') }, ['blockId']) },
    { name: 'list_blocks',
      description: 'The newest recorded terminal commands (blocks), the user\'s and yours, newest first: of a run (runId), of a project\'s terminals (projectKey), or of all terminals. Use it for "why did this fail?" about a command the user ran.',
      inputSchema: SCHEMA.obj({ runId: SCHEMA.s('run id (optional)'), projectKey: SCHEMA.s('project key (optional)'),
        limit: SCHEMA.i('how many', 1, 50) }) },
  ];

  const handlers = {
    async run_command(input) {
      const c = deps.commands;
      const command = str(input.command);
      if (!command) throw new AskToolError('run_command: command is required');
      if (/[\r\n]/.test(command)) throw new AskToolError('run_command: send one line per command — join steps with && or ;');
      if (command.length > L.commandMaxChars) throw new AskToolError(`run_command: the command is longer than ${L.commandMaxChars} characters`);
      return wrapErr('run_command', () => c.run({ command, runId: str(input.runId) || null, member: str(input.member) || null,
        projectKey: str(input.projectKey) || null, summary: str(input.summary) || null }));
    },
    async read_output(input) {
      const c = deps.commands;
      const blockId = str(input.blockId);
      if (!blockId) throw new AskToolError('read_output: blockId is required');
      return wrapErr('read_output', async () => {
        const r = await c.read({ blockId, offset: clampInt(input.offset, 0, 1_000_000, 0), maxChars: clampInt(input.maxChars, 1, L.commandOutputPageChars, L.commandOutputPageChars) });
        return { ...r, text: deps.redact(String(r.text ?? '')) };
      });
    },
    async wait_for(input) {
      const c = deps.commands;
      const blockId = str(input.blockId);
      if (!blockId) throw new AskToolError('wait_for: blockId is required');
      const match = str(input.match) || null;
      return wrapErr('wait_for', async () => {
        const r = await c.wait({ blockId, match: match ? match.slice(0, 200) : null, timeoutSec: clampInt(input.timeoutSec, 1, L.commandWaitMaxSec, L.commandWaitDefaultSec) });
        return { ...r, tail: deps.redact(String(r.tail ?? '')) };
      });
    },
    async stop_command(input) {
      const c = deps.commands;
      const blockId = str(input.blockId);
      if (!blockId) throw new AskToolError('stop_command: blockId is required');
      return wrapErr('stop_command', () => c.stop({ blockId }));
    },
    async list_blocks(input) {
      const c = deps.commands;
      return wrapErr('list_blocks', () => c.list({ runId: str(input.runId) || null, projectKey: str(input.projectKey) || null, limit: clampInt(input.limit, 1, 50, 20) }));
    },
  };

  return {
    when: () => !!deps.commands,
    off: (tool) => `${tool}: agent mode is off here: commands cannot run in this chat on this worca`,
    defs, handlers,
  };
}
