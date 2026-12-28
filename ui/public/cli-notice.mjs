import { findingSignature, findingText, sideText, worstFinding } from '../../src/shared/cli-finding.mjs';
import { dismissSubject, notify as defaultNotify } from './feedback.mjs';

export const CLI_NOTICE_KEY = 'worca-cc.cliNoticeClosed';

let painted = false;

const readClosed = (storage) => { try { return storage?.getItem(CLI_NOTICE_KEY) || ''; } catch { return ''; } };
const dropClosed = (storage) => { try { storage?.removeItem(CLI_NOTICE_KEY); } catch {} };
const inUseRows = (rows) => (Array.isArray(rows) ? rows : []).filter((r) => r && r.inUse === true);

export function cliNoticeFor(rows, { runEngine = 'claude', chatEngine = 'claude', closed = '' } = {}) {
  const row = worstFinding(inUseRows(rows), { runEngine, chatEngine });
  if (!row) return null;
  const signature = findingSignature(row.finding);
  if (signature === closed) return null;
  const t = findingText(row.finding, { label: row.label, command: row.command, surface: 'notice' });
  const detail = `${t.cause}${t.fix ? ` ${t.fix}` : ''}`.replace(/`/g, '');
  return { signature, engine: row.name, title: t.title, detail };
}

export function paintCliNotice(rows, { storage, notify = defaultNotify, runEngine, chatEngine } = {}) {
  if (painted || !Array.isArray(rows)) return null;
  painted = true;
  if (!worstFinding(inUseRows(rows), { runEngine, chatEngine })) { dropClosed(storage); return false; }
  const n = cliNoticeFor(rows, { runEngine, chatEngine, closed: readClosed(storage) });
  if (!n) return false;
  const toast = notify({ tone: 'err', title: n.title, detail: n.detail, key: 'cli-finding', subject: `cli-finding:${n.engine}`, timeout: 0 });
  toast?.el?.querySelector('.toast-x')?.addEventListener('click', () => { try { storage?.setItem(CLI_NOTICE_KEY, n.signature); } catch {} });
  return true;
}

export function clearCliNotice(engine, { storage } = {}) {
  dismissSubject(`cli-finding:${engine}`);
  if (readClosed(storage).startsWith(`${engine}:`)) dropClosed(storage);
}

export const SIDE_NOTICE_KEY = 'worca-cc.sideNoticeClosed';

let sidePainted = false;

const readSideClosed = (storage) => { try { return storage?.getItem(SIDE_NOTICE_KEY) || ''; } catch { return ''; } };
const dropSideClosed = (storage) => { try { storage?.removeItem(SIDE_NOTICE_KEY); } catch {} };

const isMarked = (p) => p && p.otherSide && p.exists !== false;

export function sideNoticeFor(projects, { closed = '' } = {}) {
  const marked = (Array.isArray(projects) ? projects : []).filter(isMarked);
  if (!marked.length) return null;
  const worcaIn = marked[0].otherSide === 'windows' ? 'wsl' : 'windows';
  const signature = `side:${worcaIn}`;
  if (signature === closed) return null;
  const t = sideText({ worcaIn, projects: marked.map((p) => p.name) });
  return { signature, title: t.title, detail: `${t.cause} ${t.fix}`.replace(/`/g, '') };
}

export function paintSideNotice(projects, { storage, notify = defaultNotify } = {}) {
  if (sidePainted) return;
  sidePainted = true;
  const n = sideNoticeFor(projects, { closed: readSideClosed(storage) });
  if (!n) {
    if (!(Array.isArray(projects) ? projects : []).some(isMarked)) dropSideClosed(storage);
    return;
  }
  const toast = notify({ tone: 'warn', title: n.title, detail: n.detail, key: 'wsl-side', subject: 'wsl-side', timeout: 0 });
  toast?.el?.querySelector('.toast-x')?.addEventListener('click', () => { try { storage?.setItem(SIDE_NOTICE_KEY, n.signature); } catch {} });
}

export function clearSideNotice({ storage } = {}) {
  dismissSubject('wsl-side');
  dropSideClosed(storage);
}

export async function paintBootNotices(rows, { storage, notify, runEngine, chatEngine, projects } = {}) {
  if (paintCliNotice(rows, { storage, notify, runEngine, chatEngine }) !== false) return;
  let list = null;
  try { list = await projects(); } catch { return; }
  if (!Array.isArray(list)) return;
  paintSideNotice(list, { storage, notify });
}
