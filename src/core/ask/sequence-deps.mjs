import { sequenceToolFamily } from './sequence-tools.mjs';
import { validateRunSequence } from './sequence-proposal.mjs';

export function defaultSequenceDeps() {
  return { toolFamilies: [sequenceToolFamily], sequences: { validate: validateRunSequence } };
}
