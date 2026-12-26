import { randomBytes } from 'node:crypto';
import { MAX_SECTIONS, SECTION_ID_RE } from '../../shared/design-names.mjs';

export { MAX_SECTIONS, SECTION_ID_RE };

export class DesignError extends Error {
  constructor(code, message, data) {
    super(message); this.name = 'DesignError'; this.code = code;
    if (data !== undefined) this.data = data;
  }
}

export const DESIGN_KINDS = Object.freeze(['web', 'presentation', 'pitch', 'video', 'document']);
export const DESIGN_ID_RE = /^d_[0-9a-f]{12}$/;
export const BUILD_ID_RE = /^b_[0-9a-f]{12}$/;
export const AGENT_ID_RE = /^a_[0-9a-f]{8}$/;
export const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/;
const GLOBAL_FILE_NAMES = Object.freeze(['tokens', 'global']);

export function newDesignId() { return `d_${randomBytes(6).toString('hex')}`; }
export function newBuildId() { return `b_${randomBytes(6).toString('hex')}`; }
export function newAgentId() { return `a_${randomBytes(4).toString('hex')}`; }

export function sectionIdProblem(id) {
  const head = `section id ${JSON.stringify(String(id))} `;
  if (typeof id !== 'string') return `${head}must be a string`;
  if (!SECTION_ID_RE.test(id)) {
    return `${head}must start with a lowercase letter and hold only lowercase letters, digits and -, at most 32 characters`;
  }
  if (WINDOWS_RESERVED.test(id)) return `${head}is a reserved Windows device name`;
  if (GLOBAL_FILE_NAMES.includes(id)) return `${head}is reserved for the design's global files`;
  return null;
}

export function isSectionId(id) {
  return sectionIdProblem(id) === null;
}
