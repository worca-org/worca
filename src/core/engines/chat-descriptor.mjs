import { ENGINES, engineLabel, chatEnginesTaking, withArticle } from '../../shared/engine-switch.mjs';
import { CODEX_PRICES, codexCachedRate, listPriceFor } from '../list-prices.mjs';
import { cliNotInstalled } from '../cli-resolve.mjs';
import { ENGINE_CLIS } from './cli-specs.mjs';
import { engineSetupDocs } from '../../shared/engine-setup.mjs';

export const CHAT_MODEL = 'chat';
const never = () => false;
const ready = async () => ({});

export function makeChatDescriptor({
  engine, lockdown, bin = null, askSupport = ready, selfTest = null, preflight = ready, listRates = null, resumeNotFound = never,
  setupLabel, noLockdownMessage, shellTrippedMessage, titles = true, suggestionModel = CHAT_MODEL, prompt = {},
  notReadyFlag, metaTools = [], modelProblem = null, modelProblemShort = null, ownFolder = false, turnImages = false, threadServerAlias = false, signIn = () => [],
}) {
  const label = engineLabel(engine);
  const chat = ENGINES[engine]?.chat || { images: false, pdfs: false };
  const short = setupLabel || label;
  return Object.freeze({
    engine, label,
    lockdown: typeof lockdown === 'function' ? lockdown : () => lockdown,
    noLockdownMessage: noLockdownMessage || `Chat on ${label} is unavailable: worca cannot lock this ${label} down for a chat. Use a Claude chat.`,
    askSupport, selfTest, preflight,
    bin: () => { try { return typeof bin === 'function' ? bin() || null : null; } catch { return null; } },
    notInstalled: () => notInstalled(bin, ENGINE_CLIS[engine], label),
    reportsCost: ENGINES[engine]?.cost === true,
    listRates: typeof listRates === 'function' ? listRates : () => null,
    resumeNotFound,
    notReady: Object.freeze({ code: `${engine}-not-ready`, docsUrl: engineSetupDocs(engine), prefix: `${short} isn't ready`, setupLabel: `${short} setup`, flag: notReadyFlag || `${engine}Setup` }),
    shellTrippedMessage: shellTrippedMessage || `${label} tried to run a shell command although it was given none; worca stopped the turn.`,
    images: chat.images === true, pdfs: chat.pdfs === true, turnImages: turnImages === true,
    titles: titles === true,
    metaTools: Object.freeze([...metaTools]),
    modelProblem: typeof modelProblem === 'function' ? modelProblem : () => null,
    modelProblemShort: typeof modelProblemShort === 'function' ? modelProblemShort : () => null,
    ownFolder: ownFolder === true,
    threadServerAlias: threadServerAlias === true,
    signIn: typeof signIn === 'function' ? signIn : () => [],
    suggestionModel: typeof suggestionModel === 'string' && suggestionModel ? suggestionModel : null,
    prompt: Object.freeze({
      cli: prompt.cli || `${label} with its own sign-in`,
      attachments: prompt.attachments || attachmentWords(label, chat),
      composerBinary: prompt.composerBinary || composerBinaryWords(label, chat),
      webOff: prompt.webOff || `${label}'s own web tools stay off.`,
    }),
  });
}

export function attachmentWords(label, { images = false, pdfs = false } = {}) {
  const view = 'whether your model can view it is up to the model: when the result says it could not, tell the user';
  if (images && pdfs) return `Image and PDF attachments are different: read_attachment returns the image or PDF itself, as a block of its result beside its kind and size — read one to look at it (${view}).`;
  if (images) return `Image attachments are different: read_attachment returns the image itself, as a block of its result beside its kind and size — read one to look at it (${view}). ${withArticle(label, { capital: true })} chat cannot view a PDF: read_attachment returns only its kind and size, and ${chatEnginesTaking('pdfs')} chats can.`;
  return `Image and PDF attachments are different: ${withArticle(label)} chat cannot view them, and read_attachment returns only their kind and size. Tell the user ${chatEnginesTaking('images')} chats can view images${chatEnginesTaking('pdfs') !== chatEnginesTaking('images') ? ` (PDFs: ${chatEnginesTaking('pdfs')})` : ' and PDFs'}.`;
}
export function composerBinaryWords(label, { images = false, pdfs = false } = {}) {
  if (images && pdfs) return 'For an image or PDF, read_attachment returns the image or PDF itself as a block of its result: read it to look at it.';
  if (images) return `For an image, read_attachment returns the image itself as a block of its result: read it to look at it; ${withArticle(label)} chat cannot view a PDF (read_attachment returns only its kind and size).`;
  return `${withArticle(label, { capital: true })} chat cannot view images or PDFs: read_attachment returns only their kind and size.`;
}

export function chatSignInEnv(d, model, env = process.env) {
  const want = d ? d.signIn(model, env) : [];
  // Why: A provider named worca would otherwise pull Worca's own WORCA_ secrets into the chat.
  return Object.keys(env).filter((k) => !/^WORCA_/.test(k) && typeof env[k] === 'string' && env[k] !== ''
    && want.some((w) => (w.endsWith('_') ? k.startsWith(w) : k === w))).sort();
}

function notInstalled(bin, spec, label) {
  if (typeof bin !== 'function') return null;
  let name = null;
  try { name = bin(); } catch { return null; }
  return cliNotInstalled(name, spec, label);
}

export function chatCostCapRefusal(d, model, modelPriced) {
  if (!modelPriced(model)) return `A per-turn cost cap is set, and worca has no price for ${model || `${d.label}'s default model`}, so it cannot keep this turn under it. Set the model's price on the Models page, pick a priced model, or turn the cap off (Settings › Chat).`;
  return null;
}

export async function chatEngineGate(d, { model, capped = false, modelPriced = () => false, mock = false, relay = false, seams = {} } = {}) {
  const lockdown = seams.lockdown ?? d.lockdown;
  if (!lockdown()) return { message: d.noLockdownMessage };
  const problem = d.modelProblem(model);
  if (problem) return { message: `${model} cannot run a chat on ${d.label}: ${problem}. Pick another model for this chat.` };
  if (capped) {
    const refusal = chatCostCapRefusal(d, model, seams.modelPriced ?? modelPriced);
    if (refusal) return { message: refusal };
  }
  if (mock) return null;
  const notReady = (refusal) => ({ message: refusal, code: d.notReady.code, notReady: true });
  let support = null;
  try { support = await d.askSupport(undefined, seams.askSupport); } catch (err) { support = { refusal: err?.message || String(err) }; }
  if (support && support.refusal) return notReady(support.refusal);
  const selfTest = d.selfTest ? () => d.selfTest(undefined, seams.selfTest) : seams.selfTest;
  if (selfTest) {
    let st = null;
    try { st = await selfTest(); } catch (err) { st = { refusal: err?.message || String(err) }; }
    if (st && st.refusal) return notReady(st.refusal);
  }
  if (relay) return null;
  let pf = null;
  try { pf = await d.preflight({ model }, seams.preflight); } catch (err) { pf = { warning: err?.message || String(err) }; }
  if (pf && pf.refusal) return notReady(pf.refusal);
  return null;
}

export function openaiListRates(id) {
  const lc = typeof id === 'string' ? id.trim().toLowerCase() : '';
  const row = lc && Object.hasOwn(CODEX_PRICES, lc) ? CODEX_PRICES[lc] : null;
  return row ? { input: row[0], output: row[1], cacheRead: codexCachedRate(row) } : null;
}
export function providerListRates(id) {
  const m = /^([a-z0-9_.-]+)\/(.+)$/i.exec(String(id || '').trim());
  if (!m) return null;
  const p = m[1].toLowerCase();
  if (p === 'anthropic') return listPriceFor(m[2]);
  if (p === 'openai') return openaiListRates(m[2]);
  return null;
}

const PROVIDER_ENV_EXTRA = Object.freeze({
  google: ['GEMINI_'], gemini: ['GOOGLE_'], gcp_vertex_ai: ['GOOGLE_', 'GCP_'], 'google-vertex': ['GOOGLE_', 'GCP_'], vertex: ['GOOGLE_', 'GCP_'],
  aws_bedrock: ['AWS_'], 'amazon-bedrock': ['AWS_'], bedrock: ['AWS_'], azure_openai: ['AZURE_'], azure: ['AZURE_OPENAI_'],
});
export function providerEnvPrefixes(modelId) {
  const p = String(modelId || '').split('/')[0].trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_.-]*$/.test(p) || !String(modelId).includes('/')) return [];
  return [...new Set([`${p.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_`, ...(PROVIDER_ENV_EXTRA[p] || [])])];
}
