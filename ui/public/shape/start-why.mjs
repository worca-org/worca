// ui/public/shape/start-why.mjs — the one sentence under the first step's title (flag shaperSmallRuns): why the step is
// here, the size, about how many requirements and the runs at the picked Effort. The runs come from careRunCount, the
// formula the Effort line uses. The same words in plain and technical wording. Pure.
import { careRunCount } from '../../../src/shared/shape/slices.mjs';

/** The sentence with no size or count: it states no number. */
export const START_WHY_UNKNOWN = 'Worca writes the requirements down first, then builds.';

/** The sentence while Refiner sizes the feature again after a Story edit. */
export const SIZING_AGAIN = 'Sizing again\u2026';

const SIZES = ['small', 'medium', 'large'];

/** `{ size, requirements, position }` → the sentence; START_WHY_UNKNOWN without a known size and a positive whole
 *  count. Never throws. */
export function startWhySentence(input) {
  try {
    const { size, requirements, position } = input;
    const runs = careRunCount(requirements, position);
    if (!SIZES.includes(size) || runs === null) return START_WHY_UNKNOWN;
    return `This is a ${size} task, about ${requirements} requirements. Worca writes them down first, then builds in about ${runs} ${runs === 1 ? 'run' : 'runs'}.`;
  } catch {
    return START_WHY_UNKNOWN;
  }
}
