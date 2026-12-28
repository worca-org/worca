import { defaultComposerDeps, composerPromptBlock } from './composer-deps.mjs';
import { composerCardFrom } from './composer-payload.mjs';
import { COMPOSER_CARD_TOOLS, DESIGN_ACTION_TOOLS } from './events.mjs';
import { defaultDesignDeps, designPromptBlock } from '../design/chat/design-deps.mjs';
import { designIdForThread } from '../design/chat-thread.mjs';
import { DESIGN_ID_RE } from '../design/ids.mjs';
import { designWorkDir } from '../design/paths.mjs';
import { getDesign } from '../design/store.mjs';
import { flagEnabled } from '../flags.mjs';
import { listProjects } from '../projects.mjs';

const parsed = (text) => { try { return JSON.parse(text); } catch { return null; } };

const DESIGN = Object.freeze({
  id: 'design',
  active: (thread) => flagEnabled('design') && !!designIdForThread(thread.id),
  locks: false,
  promptBlock: (thread) => designPromptBlock(thread),
  tools: ({ threadId }) => defaultDesignDeps({ threadId }),
  resultTools: DESIGN_ACTION_TOOLS,
  async onToolResult(reply, { name, text, isError }) {
    if (isError) return;
    const out = parsed(text);
    if (!out || out.ok !== true) return;
    const d = reply.deps;
    if (name === 'design_questions') {
      const about = typeof out.designId === 'string' && DESIGN_ID_RE.test(out.designId) ? { designId: out.designId } : {};
      reply.addBlock({ kind: 'card', id: d.newAskId('card'), state: 'asking',
        card: out.form && typeof out.form === 'object'
          ? { type: 'design-questions', heading: out.heading, form: out.form, summary: out.heading, ...about }
          : { type: 'design-questions', heading: out.heading, questions: out.questions, summary: out.heading, ...about } });
      return;
    }
    if (typeof d.designAction !== 'function' || !out.requested) return;
    let r;
    try { r = await d.designAction(out.requested, { threadId: reply.threadId }); }
    catch (err) { r = { ok: false, notice: `Could not start the build: ${err?.message || err}` }; }
    if (r && r.ok && r.block) {
      const added = reply.ended() ? null
        : reply.addBlock({ kind: 'card', id: r.block.id, state: r.block.state, card: r.block.card });
      if (typeof r.posted === 'function') r.posted(Boolean(added));
      return;
    }
    reply.addBlock({ kind: 'notice', text: (r && r.notice) || 'Could not start the build.' });
  },
  async readRoots(thread) {
    const id = designIdForThread(thread.id);
    if (!id) return null;
    const key = getDesign(id)?.projectKey;
    const project = key ? (await listProjects()).find((p) => p.key === key)?.path : null;
    return { workDir: designWorkDir(id), ...(project ? { projectDir: project } : {}) };
  },
});

const COMPOSER = Object.freeze({
  id: 'composer',
  active: (thread) => thread.mode === 'composer',
  locks: true,
  promptBlock: (thread) => composerPromptBlock(thread),
  tools: ({ threadId }) => defaultComposerDeps({ threadId }),
  resultTools: COMPOSER_CARD_TOOLS,
  async onToolResult(reply, { name, text, isError }) {
    if (isError) return;
    let out = parsed(text);
    if (!reply.composer && Array.isArray(out?.scriptNodes) && out.scriptNodes.length) {
      try { out = { ...out, scriptNodes: await reply.deps.scriptNodesForThread(reply.threadId, out.workflow?.nodes) }; } catch {}
    }
    const card = composerCardFrom(name, out, reply.composer, reply.composer ? {} : { target: reply.pinnedScope });
    if (card) reply.addBlock({ kind: 'card', id: reply.deps.newAskId('card'), state: 'proposed', card });
  },
  readRoots: async () => null,
});

export const SURFACES = Object.freeze([DESIGN, COMPOSER]);

export const surfacesOf = (thread) => SURFACES.filter((s) => s.active(thread));

export async function onSurfaceResult(reply, call) {
  const row = SURFACES.find((s) => s.resultTools.has(call.name) || s.resultTools.has(`mcp__worca__${call.name}`));
  if (row) await row.onToolResult(reply, call);
}
