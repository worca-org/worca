import { andList, plural } from '../text.mjs';

export const FOLDER_MISSING_TITLE = 'The project folder is missing';
export const folderMissingText = (name, path) => `Worca can't find ${name} in ${path}. Move the folder back, or pick where it is now. The start point is kept.`;
export const FOLDER_PROJECT_TITLE = "Folder projects can't be tested yet";
export const folderProjectText = (name) => `${name} is a Folder project. Worca can test examples on Git projects for now. Pick a Git project.`;
export const UNSUPPORTED_TITLE = "This project can't be tested yet";
export const lfsText = (name) => `${name} keeps large files with Git LFS. Worca's own copy of the project would not have them, so tries could go wrong.`;
export const submodulesText = (name) => `${name} holds other projects inside it (submodules). Worca's own copy of the project would not have them, so tries could go wrong.`;
export const START_GONE_TEXT = 'The start point of this example is no longer in the project. Pick a new start point.';
export const CHANGES_TOO_BIG_TEXT = 'Your changes that are not committed are larger than 5 MB: commit them first, or leave them out.';
export const TRY_NEEDS_GIT_TEXT = 'a project try needs git, and Worca cannot find git on this computer. Install git, then choose Finish the rest';
export const setupFailedText = (cmd) => `The setup step failed: ${cmd} ended with an error.`;
export const TRY_NEVER_SHIPS_TEXT = 'A test try stays in Worca: it is never pushed and gets no pull request or issue.';
export const TRY_STAYS_IN_COPY_TEXT = "A test try's branch stays in Worca's copy of the project: it cannot be checked out, checked against its base or updated.";
export const TEST_TRY_PAUSE_TEXT = 'A test try cannot be paused: stop its test instead.';
export const TEST_TRY_RESUME_TEXT = 'A test try cannot be resumed: finish the rest from its test.';
const GB = 2 ** 30;
export const fmtGb = (bytes) => {
  const gb = Math.max(0.1, Number(bytes || 0) / GB);
  return `${gb < 9.95 ? gb.toFixed(1) : Math.round(gb)} GB`;
};
const freeUp = (need, free) => fmtGb(Math.max(0, need - free));
export const DISK_TITLE = 'Not enough free disk';
export const diskRow = (need, free) => `Needs about ${fmtGb(need)} free while it runs · ${fmtGb(free)} free`;
export const diskRefusalText = (need, free) => `Not enough free disk to start. This test needs about ${fmtGb(need)} free, and this computer has ${fmtGb(free)} free. Free up at least ${freeUp(need, free)}, or pick fewer examples.`;
export const diskRefusalOnceText = (need, free) => `One try needs about ${fmtGb(need)} free, and this computer has ${fmtGb(free)} free. Free up at least ${freeUp(need, free)} and try again. Nothing was tried and nothing was charged.`;
export const leftOutText = (names) => `${andList(names)} ${names.length === 1 ? 'is' : 'are'} left out: pick ${names.length === 1 ? 'its' : 'their'} project first.`;
export const leftOutBlockedText = (names) => `${andList(names)} ${names.length === 1 ? 'is' : 'are'} left out: ${names.length === 1 ? 'it cannot' : 'they cannot'} be tried yet. See the Tests list.`;
export const NONE_READY_TEXT = 'Nothing to try yet: every example is left out. Fix them in the Tests list, then test again.';

export const shortSha = (sha) => String(sha || '').slice(0, 7);
export const WHERE_TITLE = 'Where it starts';
export const WHERE_HINT = "Each try works in Worca's own copy of the project. Your folder and your branches are never touched.";
export const START_HINT = 'Both versions start from here. It stays the same until you change it, so results can be compared.';
export const behindText = (n, ref) => `The project has moved on: ${n} newer ${n === 1 ? 'commit' : 'commits'} on ${ref} since this start point.`;
export const LATEST_BUTTON = 'Start from the latest';
export const LATEST_HINT = 'Both versions are then tried again from the new point, so their results stay comparable.';
export const CHANGES_LABEL = 'Include my changes that are not committed yet';
export const CHANGES_HINT = 'Off: the example starts from the commit only. On: your changes are saved with the example.';
export const DEV_CAPTION = 'For developers';
export const SETUP_LABEL = 'Before each try, run';
export const SETUP_HINT = "Filled in from the project's setup. If it fails, the test stops and no try counts as failed.";
export const SETUP_HINT_PAST = "Filled in from the project's setup.";
export const CARD1_HINT_PROJECT = 'The same request and the same starting point are used every time this example is tried.';
export const CHECKS_HINT_PROJECT = "Counted exactly, without AI. They look at what changed in Worca's own copy of the project.";
export const PROJECT_LABEL = 'Project';
export const START_LABEL = 'Start point';
export const CHANGE_BUTTON = 'Change';
export const NO_PROJECT_OPTION = 'No project';
export const PICK_PROJECT_OPTION = 'Pick a project';
export const START_DIALOG_TITLE = 'Start point';
export const START_DIALOG_HINT = 'Pick the branch this example starts from. Worca takes its newest commit.';
export const START_DIALOG_OK = 'Use this start point';
export const MISSING_FOLDER_ADD_AGAIN = 'If the folder moved, add it again under Projects, then pick it here.';
export const notRegisteredText = (name) => `${name} is no longer one of Worca's projects. Add it again under Projects, or pick another project.`;
export const PROJECTS_UNREAD_TEXT = 'Worca could not read your projects. Reload the page to try again.';
export const NOT_ON_BRANCH_TEXT = 'The project folder is not on a branch. Check out a branch in it, then come back.';
export const changesMovesText = (branch) => `Turning this on also moves the start point to the newest commit on ${branch}.`;
export const FILE_NAME_NEEDED = 'Write the file name.';
export const NO_BRANCHES_TEXT = 'Worca found no branches in this project.';
export const startNowText = (ref, date) => `Saved: the start point is now ${ref} · ${date}.`;
export const startWillBeText = (ref, date) => `The start point will be ${ref} · ${date} when you save the example.`;
export const PICK_BRANCH_FIRST = 'Pick a branch first.';
export const BRANCHES_UNREAD_TEXT = 'Worca could not read the branches of the project.';
export const START_NOT_MOVED_TEXT = 'The start point did not move.';
export const LATEST_BUSY_TEXT = 'A test is trying this example. Stop it first, then start from the latest.';
export const FILE_IN_PROJECT_LABEL = 'File in the project';
export const SAVE_FIRST_TEXT = 'Save the example first.';

export const CHECK_DIALOG_HINT_PROJECT = "Counted exactly, without AI. Project checks look at what a try changed in Worca's own copy of the project.";
export const GROUP_RESULT = 'The result';
export const GROUP_PROJECT = 'The project';
export const COMMAND_LABEL = 'Command';
export const COMMAND_HINT = 'It runs in Worca\'s own copy of the project after the try is done. Worca shows its last summary line, for example "212 passed, 1 failed".';
export const TIMEOUT_LABEL = 'Stop the command after';
export const TIMEOUT_HINT = 'A command that runs longer counts as not met.';
export const timeoutText = (n) => `${n} ${n === 1 ? 'minute' : 'minutes'}`;
export const READ_FROM_LEGEND = 'Read from';
export const READ_FROM_RESULT = 'The final result';
export const READ_FROM_RESULT_SUB = ' · what the workflow says at the end';
export const READ_FROM_FILE = 'A file in the project';
export const ADD_CHECK = 'Add check';

export const LOCK_LEAD = 'Tests never push, create pull requests or change your project.';
export const LOCK_REST = " Each try works in Worca's own copy of the project, which is deleted after the checks.";
export const REAL_BLOCKED_HINT = ' Pushes, pull requests and issues stay blocked.';
export const allOnProject = (n, name) => `All ${n} · on ${name}`;
export const DISK_KEY = 'Disk';
export const TIME_KEY = 'Time';
export const TIME_NOT_KNOWN = 'not known yet';
export function aboutDuration(ms) {
  const m = Math.max(1, Math.round(Number(ms || 0) / 60000));
  const h = Math.floor(m / 60);
  const r = m % 60;
  const mins = (n) => `${n} ${n === 1 ? 'minute' : 'minutes'}`;
  if (!h) return `about ${mins(r)}`;
  return `about ${h} ${h === 1 ? 'hour' : 'hours'}${r ? ` ${mins(r)}` : ''}`;
}
export const SETUP_TAKES_LEAD = ' · setup ';
export const setupTakesRest = (ms) => ` takes ${aboutDuration(ms)} a try`;

export const PHASES = Object.freeze([['preparing', 'Preparing a copy of the project'], ['setup', 'Running setup'], ['working', 'Working'], ['checking', 'Checking']]);
export const PHASE_LABEL = Object.freeze(Object.fromEntries(PHASES));
export const PHASE_SUB = Object.freeze({ working: 'The workflow does its work', checking: 'The checks run, then the copy is deleted' });
export const PHASES_TITLE = 'What happens in each try';
export const inSentence = (label) => (/^Your\b/.test(String(label ?? '')) ? `y${String(label).slice(1)}` : label);
export const phasesShownFor = (name, label, tryNo) => `Shown for ${name}, ${inSentence(label)}, try ${tryNo}. Up to three tries run at once, each in its own copy of the project.`;
export const nowText = (now) => `Try ${now.tryNo} · ${PHASE_LABEL[now.phase] || PHASE_LABEL.working}`;
export const forMinutes = (ms) => { const m = Math.max(1, Math.round(ms / 60000)); return `for ${m} ${m === 1 ? 'minute' : 'minutes'}`; };
export const RUNNING_LEAD = 'running ';
export const FROM_LEAD = 'From ';
export const DISK_IN_USE = 'Disk in use';
export const diskInUseSub = (need, free) => `of about ${fmtGb(need)} · ${fmtGb(free)} free`;
export const SETUP_STOP_REST = ' The test stopped, and no try counts as failed.';
export const SETUP_STOP_HINT = "Setup gets the project ready before the workflow starts, so a problem there is not the workflow's fault. Cost: ";
export const SEE_SETUP_OUTPUT = 'See the setup output';
export const setupWhere = (name, label, tryNo) => `${name}, ${inSentence(label)}, try ${tryNo}`;
export const SETUP_FIX_HINT = 'If something on this computer was missing, fix it and try again. To change the setup or the start point, edit the example and start a new test.';
export const SETUP_EDITED_HINT = 'Something this test uses changed since it started (an example or a version). Start a new test to try it again.';
export const START_NEW_TEST = 'Start a new test';
export const SETUP_NO_OUTPUT = 'The command printed nothing.';
export const EDIT_EXAMPLE = 'Edit the example';
export const TRY_AGAIN = 'Try again';

export const changesTitle = (label) => `What changed in the project · ${label}`;
export function changeCountText(c) {
  const parts = [];
  if (c && c.added) parts.push(`${c.added} added`);
  if (c && c.changed) parts.push(`${c.changed} changed`);
  if (c && c.removed) parts.push(`${c.removed} removed`);
  return parts.length ? parts.join(', ') : 'Nothing changed';
}
export const FILE_BADGE = Object.freeze({ added: 'Added', changed: 'Changed', renamed: 'Renamed', removed: 'Removed' });
export const READ_ALL_CHANGES = 'Read all the changes';
export const BOTH_STARTED_FROM = ' · both started from ';
export const DEV_SBS_HINT = "Each try worked in Worca's own copy of the project, which was deleted after the checks. The list of changes and the full diff of each try are kept here.";
export const DEV_START_LEAD = 'Start point: ';
export const DEV_SETUP_LEAD = 'Setup: ';
export const changesLine = (label, c) => `${label}: ${plural(c.total, 'file', 'files')}, ${plural(c.added, 'line', 'lines')} added, ${c.removed} removed`;
export const notMetFor = (label) => `Not met for ${label}:`;
export const COMMAND_ENDED = ' the command ended with an error.';
export const COMMAND_TIMED_OUT = ' the command ran longer than its time limit and was stopped.';
export const SEE_COMMAND_OUTPUT = 'See the command output';

export const MET_WHEN_LEGEND = 'Met when';
export const MET_WHEN_PASSES = 'It passes';
export const MET_WHEN_PASSES_SUB = ' · the command ends without an error';
export const MET_WHEN_NOTHING = 'It breaks nothing that passed before';
export const MET_WHEN_NOTHING_SUB = ' · Worca runs it once on the start point first and compares';
export const MET_WHEN_HINT = 'Use this when some tests already fail on the start point. Those tests then do not count against the change, if Worca can read which tests failed.';
export const metFor = (label) => `Met for ${label}:`;
export const MET_DESPITE_TEXT = ' the command ended with an error, but every test that passed before still passes.';
export function metWhyText(w) {
  const n = Number(w && w.n) || 0;
  switch (w && w.why) {
    case 'broke': return ` it broke ${plural(n, 'test', 'tests')} that passed before.`;
    case 'lost': return ` ${plural(n, 'test', 'tests')} that passed before ${n === 1 ? 'no longer runs' : 'no longer run'}.`;
    case 'failing-now': return ` ${plural(n, 'test fails', 'tests fail')} now that did not fail before.`;
    case 'fewer-pass': return ` fewer tests pass now: ${w.before} before, ${w.after} now.`;
    case 'more-skipped': return ` more tests are skipped now: ${w.before} before, ${w.after} now.`;
    case 'broke-exit': return ' it passed before the change and fails now.';
    case 'no-before': return ' Worca could not run it before the change, so it cannot tell what broke.';
    case 'no-counts': return ' Worca read which tests failed, but not how many passed, so it cannot tell whether the change broke something.';
    case 'timed-out': return COMMAND_TIMED_OUT;
    case 'failed': return COMMAND_ENDED;
    default: return ' the command ended with an error, and Worca could not read which tests failed, so it cannot tell whether the change broke something.';
  }
}
export const NOTHING_PUSHED_TEXT = "The changes stayed in Worca's own copy of the project: nothing was pushed.";
export const REAL_BLOCKED_TEXT = ' Pushes, pull requests and issues stay blocked in every test, also with Real connectors.';
export const EACH_ANSWERED_TEXT = 'Each one answered "Not sent: this is a test."';
export const EACH_STOPPED_ANSWERED_TEXT = 'Each one Worca stopped answered "Not sent: this is a test."';
export const READING_CHANGES = 'Reading the changes…';
export const NO_FILE_DIFF_TEXT = 'No changes to show for this file.';
export const BINARY_FILE_TEXT = 'This file is not text, so its changes are not shown.';
export const CHANGES_UNREAD_TEXT = 'Worca could not read the changes of this try. Read all the changes to try again.';
export const DIFF_SHORTENED_TEXT = 'Shortened here: read all the changes.';
export const moreFilesText = (n) => `And ${plural(n, 'more file', 'more files')}: read all the changes.`;
export const CHANGES_NOT_READ_TITLE = 'Could not read the changes';
export const NO_DIFF_TEXT = 'Worca kept no record of what this try changed.';
export const PATCH_CUT_TEXT = 'The changes are longer than 5 MB: only the first 5 MB are shown.';

export const PICK_FIRST_TEXT = 'Pick a project first';
export const CANT_TRY_TEXT = "Can't be tried yet";
export const refusedRunsCount = (n) => ` (${n} can't be used yet)`;
export const NO_PROJECT_YET_TAIL = ' · no project yet, so it is left out of tests';
export const NO_PROJECT_YET_HINT = `Request only${NO_PROJECT_YET_TAIL}`;
export const WITH_CHANGES_HINT = ' · with changes not committed yet';
export const MOVED_BADGE = 'Moved on';
export const LIST_FOOT_HINT = 'Each example keeps its start point. Open an example and pick "Start from the latest" to move it to the newest commit. Both versions are then tried again from there.';
export const fromRunIntro = (workflow) => `Worca keeps the request and where the run started, so every new version of ${workflow} can be tried on exactly the same thing.`;
export const STARTS_FROM_RUN = 'Starts from where this run started: ';
export const pastRunProjectNote = (name) => `Project: ${name} · Changes that were not committed: none. Runs always start from a commit. Each try works in Worca's own copy of the project.`;
export const PAST_RUN_REFUSALS = Object.freeze({
  'folder-run': "This run worked on a Folder project. Folder projects can't be tested yet.",
  'workspace-run': "This run worked on several projects. Workflows on several projects can't be tested yet.",
  'no-start': 'Worca did not record where this run started.',
});

export const PICK_PROJECT_TITLE = 'Pick the project this example works on';
export const pickProjectText = (workflow) => `${workflow} changes a project's code, so each example needs one. Each try works in Worca's own copy of the project.`;
export const PICK_THE_FOLDER = 'Pick the folder';
export const RUN_IT_ONCE = 'Run it once';
export const WRITE_YOURSELF = 'Or write an example yourself';
export const firstUseNoneText = (workflow, { needsProject }) => `Worca found no runs of ${workflow} yet. Run it once${needsProject ? ' on a project' : ''} to get a first result, or write an example yourself.`;
export const pickerNoneText = firstUseNoneText;

export const WORCA_PROBLEM_TEXT = Object.freeze({
  copy: 'it could not prepare its copy of the project',
  start: 'the try did not start',
  answer: 'it could not answer a question for the try',
  check: 'it could not run a check',
  settings: 'Claude Code did not load Worca\'s settings for it (an invalid settings file or a managed hooks policy), so its guards may not have applied',
});
export const worcaProblemText = (kind) => WORCA_PROBLEM_TEXT[kind] || WORCA_PROBLEM_TEXT.start;
export const worcaTryText = (kind) => `Worca could not run this try: ${worcaProblemText(kind)}.`;
export const worcaStoppedText = (reason) => `Stopped: Worca could not run a try, twice: ${reason || WORCA_PROBLEM_TEXT.start}. Nothing in your workflow failed, and these tries are not counted. Choose Finish the rest to try again.`;
export const worcaBeforeStoppedText = (detail, triedBefore = false) => {
  const line = String(detail ?? '').trim().replace(/[.\s]+$/, '');
  return `Worca could not run the command before the change${line ? `: ${line}` : ''}. ${triedBefore ? 'No more tries were made.' : 'No tries were made.'}`;
};
export const madeAgainText = (n) => (n === 1
  ? '1 try was made again after a problem in Worca. It is not counted.'
  : `${n} tries were made again after a problem in Worca. They are not counted.`);

export const BEFORE_HEADING = 'Before the change';
export const beforeExitText = (r) => (r.beforeTimedOut ? 'Before the change, it ran longer than its time limit.'
  : r.beforeOk && r.afterOk ? 'It passed before the change too.'
    : !r.beforeOk && r.afterOk ? 'It failed before the change, and passes now.'
      : r.beforeOk ? 'It passed before the change: the change broke it.'
        : 'It failed before the change too.');
export const beforeNotRunText = (r) => (r.reason === 'setup' ? 'Worca could not run it before the change: the setup step failed.'
  : r.reason === 'stopped' ? 'Worca did not run it before the change: the test was stopped.'
    : `Worca could not run it before the change${r.text ? `: ${String(r.text).replace(/[.\s]+$/, '')}` : ''}.`);
export const BEFORE_GROUPS = Object.freeze({
  madePass: 'Tests the change made pass', stillPass: 'Tests that passed before and still pass', broke: 'Tests it broke',
  stillFailing: 'Tests that failed before and still fail', added: 'New tests', gone: 'Tests that no longer run',
  failingNow: 'Tests failing now that did not fail before', noLongerFail: 'Tests that failed before and no longer fail',
});
export const FAILURES_ONLY_NOTE = 'This test tool names only the tests that fail, so the tests that pass are counted, not named.';
export const EXIT_ONLY_NOTE = "Worca could not read test names in this command's output, so it compares only whether the command passed.";
export const passedCountsText = (b, a) => `Passed: ${b} before, ${a} now`;
export const skippedCountsText = (b, a) => `Skipped: ${b} before, ${a} now`;
export const TESTS_CUT_NOTE = 'There were more than 20,000 tests, so Worca kept only some of their names; tests that no longer run are not counted.';
export const addedRest = (failing) => (failing ? `, ${failing} failing` : '');
export const addedText = (n, failing) => `${n}${addedRest(failing)}`;
export const moreNamesText = (n) => `and ${n} more`;
export const BEFORE_KEPT_TEXT = ' · kept from an earlier test';
export const DEV_BEFORE_LEAD = 'Before the change: ';
export const devBeforeRest = (b, date) => ` · ${b.beforeTimedOut ? 'it ran longer than its time limit' : b.beforeOk ? 'it passed' : 'it failed'}${date ? ` · ${date}` : ''}${b.cached ? BEFORE_KEPT_TEXT : ''}`;
export const BEFORE_RUNS_LEAD = 'First, ';
export const BEFORE_RUNS_SEVERAL = 'the command checks';
export const beforeRunsRest = (b) => ` ${b.cmd ? 'runs' : 'run'} once on ${b.runs} ${b.runs === 1 ? 'start point' : 'start points'}${typeof b.ms === 'number' ? `: ${aboutDuration(b.ms)}` : ''}`;
export const BEFORE_NOW_TITLE = 'Before the tries';
export const BEFORE_NOW_LEAD = 'Running ';
export const beforeNowRest = (b) => ` on the start point of ${b.exampleName} · ${b.n} of ${b.of}`;
export const BEFORE_PHASE = Object.freeze({ copy: 'Preparing a copy of the project', setup: 'Running setup', command: 'Running the command' });
export const PHASES_BEFORE_HINT = 'Up to three tries run at once, each in its own copy of the project.';
export const BEFORE_NOW_WHY = 'Worca runs the tests once on the project as it was, so it can tell later which tests a version fixed or broke. This uses no AI.';
export const FAILED_LEAD = 'Failed: ';
const TEST_FILE_HEAD_RE = /(?:\.(?:test|spec)\.[cm]?[jt]sx?|\.py)$/;
export function splitTestName(name) {
  const s = String(name ?? '');
  for (const sep of [' > ', ' › ', '::']) {
    const i = s.indexOf(sep);
    if (i > 0 && TEST_FILE_HEAD_RE.test(s.slice(0, i))) return { file: s.slice(0, i), test: s.slice(i + sep.length) };
  }
  return { file: null, test: s };
}
export const FOLDERS_LABEL = 'Folders';
export const FOLDERS_HINT = 'Separate them with commas. Not met when the try changes a file anywhere else.';
export const FILES_LABEL = 'Files';
export const FILES_HINT_LEAD = 'A name, or a pattern such as ';
export const FILES_HINT_CODE = 'test/**';
export const FILES_HINT_REST = ' for everything in a folder.';
export const MOST_FILES_LABEL = 'Most files';
export const MOST_FILES_HINT = 'Added, changed and removed files all count.';

export const PLUGINS_OFF_PERSONAL = 'Your personal Claude Code plugins, skills and hooks are switched off.';
export const PLUGINS_OFF_PROJECT = "The project's own instructions stay on. Its hooks and plugins are switched off.";
export const pluginsEngineNoteLine = (label) => `Steps on ${label} still use ${label}'s own plugins and settings. Pretend switches off only Claude Code's.`;

export const FILE_SERVER_WHY = "Worca can't pretend for servers from a project file.";
export const fileServerOffLine = (name) => `${name} is switched off: ${FILE_SERVER_WHY}`;
export const engineNoteLine = (label) => `Steps on ${label} can still use connectors from ${label}'s own settings. Pretend can't stop those.`;
