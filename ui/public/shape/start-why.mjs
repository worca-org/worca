// ui/public/shape/start-why.mjs — the one sentence under the first step's title (flag shaperSmallRuns): why the step is
// here, the size, about how many requirements and the runs at the picked Effort. The runs come from careRunCount, the
// formula the Effort line uses. The same words in plain and technical wording. Pure.
import { careRunCount } from '../../../src/shared/shape/slices.mjs';

/** The sentence with no size or count: it states no number. */
export const START_WHY_UNKNOWN = 'Worca writes the requirements down first, then builds.';

/** The sentence while Refiner sizes the feature again after a Story edit. */
export const SIZING_AGAIN = 'Sizing again\u2026';

const SIZES = ['small', 'medium', 'large'];
/** Slice 12 (H9): the same sentence with no number, naming the story criteria. */
const START_WHY_UNKNOWN_CRITERIA = 'Worca writes the story criteria down first, then builds.';

/** `{ size, requirements, position, criteria }` → the sentence; START_WHY_UNKNOWN without a known size and a positive
 *  whole count. `criteria` (live flag AND a marked feature) names the story criteria. Never throws. */
export function startWhySentence(input) {
  const unknown = input && input.criteria === true ? START_WHY_UNKNOWN_CRITERIA : START_WHY_UNKNOWN;
  try {
    const { size, requirements, position, criteria } = input;
    const runs = careRunCount(requirements, position);
    if (!SIZES.includes(size) || runs === null) return unknown;
    const noun = criteria === true ? `story ${requirements === 1 ? 'criterion' : 'criteria'}` : 'requirements';
    return `This is a ${size} task, about ${requirements} ${noun}. Worca writes them down first, then builds in about ${runs} ${runs === 1 ? 'run' : 'runs'}.`;
  } catch {
    return unknown;
  }
}
