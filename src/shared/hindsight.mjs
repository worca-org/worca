export const HINDSIGHT_WORKFLOW_ID = 'wf_hindsight';
export const HINDSIGHT_NAME = 'Hindsight';
export const HINDSIGHT_LIST_TEXT = "Scans finished runs and updates this project's memory";

export const SCAN_SIZES = Object.freeze([10, 20, 50, 100]);
export const SCAN_DEFAULT = 50;
export const SCAN_FIRST = 100;
export const SCAN_MAX = 100;

export const SCAN_WORDS = Object.freeze({
  BAD_SIZE: 'Pick 10, 20, 50 or 100 runs.',
  NOTHING_NEW: 'No new finished runs since the last scan.',
  NO_RUNS: 'This project has no finished runs yet.',
  SCAN_RUNNING: 'A scan of this project is already running.',
  SCAN_PAUSED: 'A scan of this project is paused. Resume or stop it first.',
  SCAN_OVERTAKEN: 'A newer scan has read these runs already. Nothing was changed.',
  SCAN_ENDED: 'A newer scan has read these runs already, so this one was stopped. Nothing was changed.',
  NO_PROJECT: 'Hindsight scans one project. Pick a project.',
});

export const isScanSize = (n) => SCAN_SIZES.includes(n);

export const scanTask = (projectName) => `Scan the finished runs of ${projectName} and update its memory.`;
