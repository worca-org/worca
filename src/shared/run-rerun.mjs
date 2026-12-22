// src/shared/run-rerun.mjs
// Rerun (docs/runs.md): which saved statuses can be rerun, and the reason given for the others. Shared by the server's
// rerun routes and the run page's ⋯ › Rerun item, so the two never disagree. Pure: no I/O.
import { ENDED_SET } from './run-status.mjs';

export const RERUN_ENDED = ENDED_SET;
export const RERUN_NOT_ENDED = 'Rerun is available once the run has ended.';
/** Workflow tests: a test try is not rerun as an ordinary run (it would start in the person's own project, with the version
 *  now in use). It is tried again from its test. */
export const RERUN_TEST_TRY = 'A test try is not rerun as a run. Test the version again from its Tests page.';
