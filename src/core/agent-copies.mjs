import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadAgentRegistry } from './agent-registry.mjs';
import { withCommentRule } from './comment-rule.mjs';

export async function agentCopies(agentsDir) {
  const metas = Object.values(loadAgentRegistry(agentsDir, { userAgentsDir: null, includePlugins: false }));
  const names = (await readdir(agentsDir)).filter((name) => name.endsWith('.md'));
  return Promise.all(names.map(async (name) => {
    const text = await readFile(join(agentsDir, name), 'utf8');
    return { name, text: withCommentRule(text, metas.find((meta) => meta.agentFile === name)) };
  }));
}
