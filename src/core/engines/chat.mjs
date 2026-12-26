import { listEngines } from './index.mjs';
import { ENGINES } from '../../shared/engine-switch.mjs';
import { ASK_ENGINES, envFlag } from '../model-env.mjs';
import { cliNotInstalled, configuredClaudeBin } from '../cli-resolve.mjs';
import { CLAUDE_CLI } from './cli-specs.mjs';

export { chatCostCapRefusal, chatEngineGate } from './chat-descriptor.mjs';

const DESCRIPTORS = new Map(listEngines().filter((a) => a.chat).map((a) => [a.name, a.chat]));

export const CHAT_ENGINES = Object.freeze(['claude', ...Object.keys(ENGINES).filter((e) => DESCRIPTORS.has(e) && DESCRIPTORS.get(e).lockdown())]);

for (const e of Object.keys(ENGINES)) {
  if (e !== 'claude' && !!ENGINES[e].chat !== DESCRIPTORS.has(e)) throw new Error(`engines/chat.mjs: ${e} ${DESCRIPTORS.has(e) ? 'exports a chat descriptor but engine-switch.mjs gives it no chat flag' : 'has a chat flag in engine-switch.mjs but its adapter exports no chat descriptor'}`);
}

if (JSON.stringify(CHAT_ENGINES) !== JSON.stringify(ASK_ENGINES)) {
  throw new Error(`engines/chat.mjs: the adapters with a chat descriptor (${CHAT_ENGINES.join(', ')}) differ from engine-switch.mjs's chat engines (${ASK_ENGINES.join(', ')})`);
}
for (const d of DESCRIPTORS.values()) {
  const flag = ENGINES[d.engine].chat;
  if (flag.images !== d.images || flag.pdfs !== d.pdfs) throw new Error(`engines/chat.mjs: ${d.engine}'s chat attachments differ from engine-switch.mjs`);
}

export function chatDescriptor(engine) {
  return DESCRIPTORS.get(engine) || null;
}

export function chatDescriptors() {
  return CHAT_ENGINES.filter((e) => e !== 'claude').map((e) => DESCRIPTORS.get(e));
}

export function chatEngineBin(engine) {
  if (engine === 'claude') { try { return configuredClaudeBin(); } catch { return null; } }
  return chatDescriptor(engine)?.bin() || null;
}

export function chatEngineNotInstalled(engine) {
  if (envFlag('WORCA_MOCK', 'ORCH_MOCK')) return null;
  try {
    if (engine === 'claude') return cliNotInstalled(configuredClaudeBin(), CLAUDE_CLI, 'Claude Code');
    return chatDescriptor(engine)?.notInstalled() || null;
  } catch { return null; }
}
