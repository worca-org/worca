// src/core/ask/surfaces.mjs
// The chats with more to them than plain Ask: a chat with a design, and the Workflows view's chat on its canvas. A row
// holds what such a chat adds, so the server that starts a turn, the tool server and the turn read the rows and need
// not know which chats there are.
//
//   id
//   active(thread)          whether this thread is such a chat. Only the server asks. The tool server calls every row's
//                           tools() on every chat: an Ask chat gets its drafts from the composer's, and a thread that
//                           cannot be read keeps the Workflows chat's short tool list
//   locks                   a page's own chat: none of Ask's cards, commands, tabs, widgets, MCP servers and skills
//   promptBlock(thread)     its block in the turn's prompt; a chat with two rows gets the first one's
//   tools({ threadId })     its bundle for the tool server
//   resultTools             the tools whose answer onToolResult gets, by the names events.mjs watches for
//   onToolResult(reply, { name, text, isError })
//                           what the answer puts on the turn's reply: { threadId, deps, composer, pinnedScope,
//                           addBlock(block): the stored block or null, ended(): the turn is writing its last state }
//   readRoots(thread)       the folders worca's own file tools may read there as well, for an engine that runs locked down;
//                           null = none
//
// Read by turn.mjs, mcp-stdio.mjs and the server only. store.mjs cannot: the rows read the store.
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
  /** The child validated; design_questions becomes an `asking` card here, and start_design_build / change_design go to
   *  deps.designAction (the design registry), whose card lands on this reply — then posted(added) runs after the store
   *  write — or whose refusal becomes a notice row. An isError result or a child refusal already reached the model as
   *  text. */
  async onToolResult(reply, { name, text, isError }) {
    if (isError) return;
    const out = parsed(text);
    if (!out || out.ok !== true) return;
    const d = reply.deps;
    if (name === 'design_questions') {
      // The card names the design it asks about (several designs per chat): its answer makes that design active.
      const about = typeof out.designId === 'string' && DESIGN_ID_RE.test(out.designId) ? { designId: out.designId } : {};
      reply.addBlock({ kind: 'card', id: d.newAskId('card'), state: 'asking',
        // `fields` asked: the card carries its compiled form (design-payload.mjs compileDesignFields) instead of questions.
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
      // Once the turn writes its last state (a stop, a limit or CLI-error exit), the reply's next store write is
      // finishMessage, after this: the card goes in as its own row (posted(false)), so the receipt finds it when posted runs.
      const added = reply.ended() ? null
        : reply.addBlock({ kind: 'card', id: r.block.id, state: r.block.state, card: r.block.card });
      if (typeof r.posted === 'function') r.posted(Boolean(added));
      return;
    }
    reply.addBlock({ kind: 'notice', text: (r && r.notice) || 'Could not start the build.' });
  },
  async readRoots(thread) {
    const id = designIdForThread(thread.id);
    if (!id) return null;   // deleted while the turn starts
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
  /** An answer becomes a card the dock applies — canvas-edit (applied at once, inline Undo), workflow-build (Apply to
   *  canvas), agent-draft / script-draft (Save). Errors stay tool rows. */
  async onToolResult(reply, { name, text, isError }) {
    if (isError) return;
    let out = parsed(text);
    // The chat read the commands redacted; the card shows, and its Save confirms, the real ones. When they cannot be read
    // the card keeps the redacted list, and the Save (409 SCRIPTS_UNCONFIRMED) answers with the real one to confirm.
    if (!reply.composer && Array.isArray(out?.scriptNodes) && out.scriptNodes.length) {
      try { out = { ...out, scriptNodes: await reply.deps.scriptNodesForThread(reply.threadId, out.workflow?.nodes) }; } catch { /* the redacted list stays */ }
    }
    // An Ask chat (no composer session) stamps its pinned scope on a graph card: its Save event names that target.
    const card = composerCardFrom(name, out, reply.composer, reply.composer ? {} : { target: reply.pinnedScope });
    if (card) reply.addBlock({ kind: 'card', id: reply.deps.newAskId('card'), state: 'proposed', card });
  },
  readRoots: async () => null,
});

export const SURFACES = Object.freeze([DESIGN, COMPOSER]);

/** The rows this thread is, in their order; a plain Ask chat has none. */
export const surfacesOf = (thread) => SURFACES.filter((s) => s.active(thread));

/** A tool answered: the row whose tool it is puts what follows on the reply. events.mjs names some tools in full and
 *  some without the server's prefix. */
export async function onSurfaceResult(reply, call) {
  const row = SURFACES.find((s) => s.resultTools.has(call.name) || s.resultTools.has(`mcp__worca__${call.name}`));
  if (row) await row.onToolResult(reply, call);
}
