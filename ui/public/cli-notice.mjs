import { findingSignature, findingText, worstFinding } from '../../src/shared/cli-finding.mjs';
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
  if (painted || !Array.isArray(rows)) return;
  painted = true;
  if (!worstFinding(inUseRows(rows), { runEngine, chatEngine })) { dropClosed(storage); return; }
  const n = cliNoticeFor(rows, { runEngine, chatEngine, closed: readClosed(storage) });
  if (!n) return;
  const toast = notify({ tone: 'err', title: n.title, detail: n.detail, key: 'cli-finding', subject: `cli-finding:${n.engine}`, timeout: 0 });
  toast?.el?.querySelector('.toast-x')?.addEventListener('click', () => { try { storage?.setItem(CLI_NOTICE_KEY, n.signature); } catch {} });
}

export function clearCliNotice(engine, { storage } = {}) {
  dismissSubject(`cli-finding:${engine}`);
  if (readClosed(storage).startsWith(`${engine}:`)) dropClosed(storage);
}
