# Tests and TDD: how we measure before we remove

We decide two things separately: can most of the old tests go, and can TDD be optional for agents. Each has its own measurement and its own answer.

## Run it on your machine

You need git, Node 22.19 or newer, npm, about 3 GB of free disk space, and Chrome for one of the bugs. No sign-in.

```bash
git clone -b docs/test-measurement https://github.com/worca-org/worca.git worca-measure
```

```bash
node worca-measure/plans/test-measurement/measure.mjs --try
```

The trial takes about a minute and saves nothing. If it works, start the real run:

```bash
node worca-measure/plans/test-measurement/measure.mjs
```

The real run times the small suite, the old suite and the small suite again, then puts the saved bugs back. It uses the whole machine, and takes about 50 minutes on a fast laptop (the old suite alone took 27 on an 11-core Mac), longer on a smaller one. Close heavy apps and plug in a laptop.

When it ends, it names one file in `machines/`. Send that file back. It holds the system, processor, memory, Node version, times and test names, and no user or computer name. Then delete the `worca-measure` folder.

It is safe to run. The tests and the bugs exist only in temporary copies with their own home folder and without your keys. It does not change your other checkouts, your Worca settings or anything on GitHub. Ctrl-C stops the tests and cleans up.

## Put the results together

Put everyone's files in `machines/`, then:

```bash
node plans/test-measurement/measure.mjs report
```

`report.html` shows the old and the small suite side by side for every machine, which tests end differently, and which bugs each machine caught.

`measure.mjs shared` reads the CI times from GitHub again and puts the bugs back for the main result. It needs a signed-in `gh`, and one person runs it.

## Baseline, 27 December 2026

| | Before | After (worca-org/worca#2077) |
| --- | --- | --- |
| Tests in the repo | 35,799 | 1,158 |
| Time to wait for CI | 13.4 min | 9.9 min |
| Computer time per CI run | 85.5 min | 13.3 min |

Before is the median of 40 green runs. After is one run so far.

## Part 1: can the old tests go?

We put 23 past problems back into today's code and see whether the small suite goes red:

- **10 that did the most harm:** lost data, access or money, or a broken main flow. Picked by hand.
- **10 drawn by a fixed rule:** every fifth of the 51 other closed bugs with a merged product fix and a test, by issue number. Nobody chose them, so they balance the first list.
- **3 that CI stopped before merge.** The closed bugs all got past the old suite once; these did not.

If a drawn bug cannot be put back because its code was replaced later, the next one on the list takes its place. The full list is in `results.json`.

### Add a bug

1. Put the bug back by hand on `dev` before the cut, with the smallest change you can. Old fixes no longer revert cleanly.
2. Save the change: `git diff > plans/test-measurement/bugs/<number>.patch`.
3. In `results.json`, list the old test that must go red in `proofTests`, and the closest tests of the small suite in `smallTests`.
4. Run `measure.mjs shared`. It checks that the tests are green without the bug, that the old test goes red with it, and that the small suite goes red too. If the closest tests stay green, it runs `npm run check` and the whole small suite before it counts a miss. A test counts as red there only if it is red twice, because one can fail by chance on a busy machine.
5. Read the red test it names. It must fail because of the bug.

For each miss, add one test for that behaviour and run again, or set `now` to `accepted` and say why in `note`. `first` keeps the first result, so a repaired miss still shows.

Do not judge by test names. #1567 looked unprotected by name, but the small suite catches it.

### Then run both suites for four weeks

The small suite decides whether a pull request can merge. The old suite runs every night on its own branch and blocks nothing. One person looks only at tests that turned red since the night before, and counts real bugs that the small suite missed. This is a safety net, not proof.

## Part 2: can TDD be optional?

We run the same tasks both ways. Comparing two months does not work, because tasks and models change.

1. Pick five finished tasks of different kinds: a bug fix, a server feature, a UI change, a refactoring, and a change that touches data.
2. For each task, note the start commit and write the checks a good result must pass. The agent does not see them.
3. Run A on Worca from `dev`. Run B on Worca from the branch with the new test rules, exactly as they would ship. Both start from the same commit; B's copy also has the new rules in `CLAUDE.md` and `CONTRIBUTING.md`.
4. Run each task three times per side, 30 runs in total. If B fails at least two more runs of a task than A, run that task three more times on both sides.
5. A person or a fresh agent session that does not know which side made a result reviews it and counts critical and major findings.
6. Add one row per run to `tdd` in `results.json`:

```json
{ "task": "Bug fix", "arm": "without", "passed": true, "findings": 1, "testsLeft": 2, "costUsd": 4.4, "minutes": 13 }
```

The 30 runs cost real money. Multiply your own average cost per run by 30 before you start.

## When do we say yes?

These limits are a proposal. Agree on them before the first results.

| Decision | Yes, if |
| --- | --- |
| Switch to the small suite | All 23 are replayed, at most two were missed the first time, and every miss has a new test or an accepted risk |
| Delete the old tests | After four weeks side by side, the old suite alone found no serious bug and at most two others |
| Make TDD optional | No task fails three or more extra runs out of six without TDD |

What the numbers can and cannot say:

- Even 23 of 23 caught leaves room for a miss rate of about 12%. That is why both suites run side by side afterwards.
- The TDD rule finds large differences only. If TDD made no difference, it would still say "keep TDD" about 9% of the time. If failures rose from 20% to 60%, it would notice about 87% of the time.
- Findings, cost, time and tests left behind are shown in the report. They inform the decision but do not make it.

## Order

1. Agree on the bug list and the limits.
2. Split worca-org/worca#2077: the test rules in one pull request, the test cut in another. The code that keeps temporary tests out of commits goes with the rules.
3. Everyone runs the command and sends the file back.
4. Run the TDD tasks. This does not wait for step 3.
5. Switch to the small suite, start the four weeks, then decide on the old tests.
