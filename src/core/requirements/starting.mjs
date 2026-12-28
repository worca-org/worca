const starting = new Set();

export const STARTING_MESSAGE = 'this feature is starting a run. Try again in a moment.';
export const markStarting = (seq) => { starting.add(Number(seq)); };
export const unmarkStarting = (seq) => { starting.delete(Number(seq)); };
export const isStarting = (seq) => starting.has(Number(seq));

const exporting = new Set();
export const EXPORTING_MESSAGE = 'Worca is exporting this feature. Try again in a moment.';
export const markExporting = (seq) => { exporting.add(Number(seq)); };
export const unmarkExporting = (seq) => { exporting.delete(Number(seq)); };
export const isExporting = (seq) => exporting.has(Number(seq));
