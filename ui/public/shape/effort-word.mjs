// ui/public/shape/effort-word.mjs — the word the Shaper screens use for a feature's level: "Effort" while
// shaperSmallRuns is on, else today's "Care". Pure functions such as stepTitle run in node with no document, where the
// flag reads off. The shared text builders never read the flag; their callers pass effortOn()'s answer in.
import { flagOn } from '../flags.mjs';
import { careLabel } from '../../../src/shared/shape/feature-record.mjs';

/** Is the Effort wording on? False when there is no document. */
export const effortOn = (doc) => !!(doc || globalThis.document) && flagOn('shaperSmallRuns', doc);

/** "Effort" or "Care", for a label. */
export const careWord = (doc) => careLabel(effortOn(doc));

/** Slice 12 (D2): are the story-criteria words on? The live flag AND a marked feature (`marked === true`), never the flag alone. */
export const criteriaOn = (doc, marked) => marked === true && effortOn(doc);
