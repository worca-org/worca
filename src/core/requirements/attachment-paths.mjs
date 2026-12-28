import { join } from 'node:path';
import { worcaHome } from '../projects.mjs';
import { extensionForAttachment } from '../ask/attachment-kind.mjs';
import { REQ_ATT_ID_RE } from './attachments.mjs';

export const attachmentsDir = () => join(worcaHome(), 'requirements', 'att');

export function attachmentFile(row) {
  if (!row || typeof row.id !== 'string' || !REQ_ATT_ID_RE.test(row.id)) throw new Error('attachmentFile: refusing an id the store never minted');
  return join(attachmentsDir(), `${row.id}${extensionForAttachment(row.kind, row.mime, row.name)}`);
}
