import { join } from 'node:path';
import { ATTACH_NOTE_MAX, attachmentNote, designRoundSummary, fromDesignNote, givenId, validateDesignRequest } from './chat/design-payload.mjs';
import { getThread } from '../ask/store.mjs';
import { copyThreadAttachments } from './attachments.mjs';
import { designBuildModels, openBuildInThread, selectThreadDesign } from './chat-thread.mjs';
import { copyFromDesign } from './from-design.mjs';
import { designWorkDir, ensureDesignFolders } from './paths.mjs';
import { readRegularTextSync } from '../regular-file.mjs';
import { validatePlan } from './plan.mjs';
import { getDesign, updateDesign } from './store.mjs';

const OPEN_BUILD_PREFIX = 'This design already has a build open';

const notice = (text) => ({ ok: false, notice: text });
const messageOf = (err) => (err instanceof Error ? err.message : String(err));

function planSectionIds(design, workDir) {
  let text;
  try { text = readRegularTextSync(join(workDir, 'plan.json')); } catch { return null; }
  const check = validatePlan(text, { kind: design.kind });
  return check.ok ? check.plan.sections.map((s) => s.id) : null;
}

export function refusalNotice(err, what) {
  const status = err?.status;
  const message = messageOf(err);
  if (status === 409) {
    return message.startsWith(OPEN_BUILD_PREFIX) ? 'A build is already open: wait for it, or press Resume or Stop.' : message;
  }
  if (status === 403) return 'Total cost limit reached: no build started.';
  if (status === 503) return message;
  return `Could not start the ${what}: ${message}.`;
}

export async function startHeldRound({ designBuilds, stageKit, design, what, opts, beforeStart = null }) {
  const workDir = designWorkDir(design.id);
  const handOff = async () => {
    try {
      await stageKit({ kind: design.kind, workDir });
    } catch (err) {
      console.error(`[worca-design] staging the kit of ${design.id} failed: ${messageOf(err)}`);
      return { refused: `Could not prepare the ${what}: try again.` };
    }
    let before;
    try {
      ensureDesignFolders(design.id);
      before = beforeStart ? await beforeStart.run({ workDir }) : undefined;
    } catch (err) {
      console.error(`[worca-design] ${err?.label ?? (beforeStart ? beforeStart.label : 'making the folders')} of ${design.id} failed: ${messageOf(err)}`);
      return { refused: typeof err?.refusal === 'string' ? err.refusal : beforeStart ? beforeStart.refused : `Could not prepare the ${what}: try again.` };
    }
    const baseVersion = getDesign(design.id)?.version ?? design.version;
    return { started: await designBuilds.start(typeof opts === 'function' ? opts(before) : opts), baseVersion };
  };
  let held;
  try {
    held = await designBuilds.whileStarting(design.id, handOff);
  } catch (err) {
    return { ok: false, notice: refusalNotice(err, what), ...(Number.isInteger(err?.status) ? { status: err.status } : {}) };
  }
  if (held.refused) return { ok: false, notice: held.refused };
  return { ok: true, started: held.started, baseVersion: held.baseVersion };
}

export function createDesignChatActions({ designBuilds, receipts, flagOn, brokerRefusal, appendCardRow, newCardId, stageKit, soundCards = null }) {
  const startingThreads = new Map();
  async function apply(req, { threadId, by, soundDecided = false } = {}) {
    if (!flagOn()) return notice('Design is switched off.');
    const target = selectThreadDesign(threadId, req?.designId);
    if (!target.ok) return notice(target.code === 'NO_DESIGN' ? 'This chat has no design.' : 'That design is not in this chat.');
    const design = getDesign(target.id);
    const thread = design ? getThread(threadId) : null;
    if (!design || !thread) return notice('This chat has no design.');
    const checked = validateDesignRequest(req);
    if (!checked.ok) return notice(`Could not start the ${req?.kind === 'design-change' ? 'change' : 'build'}: ${checked.error}.`);
    const ask = checked.value;
    const change = ask.kind === 'design-change';
    let from = change ? null : givenId(req?.fromDesignId);
    if (from && !(selectThreadDesign(threadId, from).ok && from !== target.id)) {
      if (!soundDecided) return notice('The design it builds on is not in this chat.');
      console.warn(`[worca-design] ${design.id}: the design it builds on is gone; built without its files`);
      from = null;
    }
    const workDir = designWorkDir(design.id);
    if (change) {
      const ids = planSectionIds(design, workDir);
      const unknown = ids ? ask.sections.find((id) => !ids.includes(id)) : undefined;
      if (unknown !== undefined) return notice(`Could not start the change: unknown section "${unknown}".`);
    }
    const holder = startingThreads.get(threadId);
    if (holder && holder.designId !== design.id) return notice('Another design in this chat is starting a build: wait for it.');
    if (holder) holder.n += 1;
    else startingThreads.set(threadId, { designId: design.id, n: 1 });
    try {
      return await handOff({ ask, change, design, thread, threadId, by, soundDecided, from });
    } finally {
      const h = startingThreads.get(threadId);
      if (h && (h.n -= 1) <= 0) startingThreads.delete(threadId);
    }
  }
  async function handOff({ ask, change, design, thread, threadId, by, soundDecided, from }) {
    const refusal = await brokerRefusal(thread, designBuildModels(design));
    if (refusal) return notice(refusal);
    // Why: Check after the await: another design of this chat can start its round meanwhile.
    if (openBuildInThread(threadId, { exceptDesignId: design.id })) return notice('Another design in this chat is building: wait for it, or press Resume or Stop.');
    if (!change && !soundDecided && soundCards) {
      if (soundCards.holding(threadId)) return notice('The sound card above starts the build when it is answered.');
      const fresh = getDesign(design.id);
      if (soundCards.available(fresh) && fresh.sound == null) {
        soundCards.closeGearCards(threadId);
        const block = soundCards.askBlock({ design: fresh, pending: { ...ask, designId: design.id, ...(from ? { fromDesignId: from } : {}) } });
        updateDesign(design.id, { sound: { on: false } });
        // Why: Last: a throw after the hold would leave it, and every later start in this chat is refused.
        soundCards.hold(threadId);
        return {
          ok: true,
          block,
          posted(added) {
            try {
              if (!added) appendCardRow(threadId, block);
            } finally {
              soundCards.release(threadId);
            }
          },
        };
      }
    }
    const rawText = change ? ask.instruction : ask.brief;
    const pins = thread.composer?.designId === design.id && Array.isArray(thread.composer.pins) ? thread.composer.pins : [];
    const what = change ? 'change' : 'build';
    const held = await startHeldRound({
      designBuilds, stageKit, design, what,
      beforeStart: { label: 'copying the uploads', refused: 'Could not copy the attachments: try again.',
        run: async ({ workDir: dir }) => {
          const att = await copyThreadAttachments({ threadId, workDir: dir });
          return { att, from: from ? copyFromDesign({ threadId, sourceId: from, targetId: design.id }) : null };
        } },
      opts: (before) => {
        const fromNote = change ? '' : fromDesignNote(before.from);
        const text = change ? rawText + attachmentNote(before.att) : rawText + fromNote + attachmentNote(before.att, ATTACH_NOTE_MAX - fromNote.length);
        return change
          ? { designId: design.id, instruction: text, sections: ask.sections, needsLead: ask.needsLead, ...(pins.length ? { pins } : {}), by }
          : { designId: design.id, brief: text, by };
      },
    });
    if (!held.ok) return notice(held.notice);
    const { started: { buildId, round, kind }, baseVersion } = held;
    const block = {
      id: newCardId(),
      state: 'running',
      card: { type: 'design-round', designId: design.id, buildId, round, kind, summary: designRoundSummary({ round, kind, text: rawText }), baseVersion },
    };
    return {
      ok: true,
      block,
      posted(added) {
        if (!added) appendCardRow(threadId, block);
        receipts.posted(buildId);
      },
    };
  }
  return { apply };
}
