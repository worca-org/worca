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

It is safe to run. The tests and the bugs exist only in temporary copies with their own home folder and without your keys. It does not change your other checkouts, your Worca settings or anything on GitHub. Ctrl-C stops the tests and cleans up.

## Measure TDD

This part costs money, so it never starts by itself. It uses your own `claude` login, on macOS or Linux.

```bash
node worca-measure/plans/test-measurement/measure.mjs tdd
```

It says what it would do and stops. Add `--yes` to start. Two agents then repair the same bug at the same time, each in its own copy: one with the implementer rules of `dev`, one with the rules of the pull request. Each stops at 10 USD. The tests that prove the repair are removed first, and decide at the end who succeeded. The command picks the bug with the fewest results so far, so everyone's runs add up.

## Send your results

```bash
node worca-measure/plans/test-measurement/measure.mjs send
```

It opens one draft pull request with one file, from your GitHub account, into the measurement branch and never into `dev`. It starts no CI. Run it again after a new measurement to update the same pull request. It needs a signed-in `gh`; without one, it names the file to send by hand.

The file holds the system, processor, memory, Node version, times, test names and TDD results. It holds no user or computer name, but the pull request shows your GitHub account. Everything sent is public.

## See everyone's results

```bash
node worca-measure/plans/test-measurement/measure.mjs report
```

It reads every result sent so far from GitHub, also from open pull requests, and writes `report.html`: the two answers, a conclusion in words, the graphs and every machine. No sign-in. To take a result out, delete its `measurement/` branch.

A bug counts as missed when it was missed on any machine. `measure.mjs shared` reads the CI times again; one person runs it, with a signed-in `gh`.

## Baseline, 27 December 2026

| | Before | After (worca-org/worca#2077) |
| --- | --- | --- |
| Tests in the repo | 35,799 | 1,158 |
| Time to wait for CI | 14 min | 9.9 min |
| Computer time per CI run | 91.3 min | 13.3 min |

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
4. Run the command. It checks that the tests are green without the bug, that the old test goes red with it, and that the small suite goes red too. If the closest tests stay green, it runs `npm run check` and the whole small suite before it counts a miss. A test counts as red there only if it is red twice, because one can fail by chance on a busy machine.
5. Read the red test it names. It must fail because of the bug.

For each miss, add one test for that behaviour and run again, or add `accepted` to the bug in `results.json` and say there why we take the risk.

After tests were brought back, draw ten new bugs by the same rule and measure those too. Tests written for a known list say little about other bugs.

Do not judge by test names. #1567 looked unprotected by name, but the small suite catches it.

### Then run both suites for four weeks

The small suite decides whether a pull request can merge. The old suite runs every night on its own branch and blocks nothing. One person looks only at tests that turned red since the night before, and counts real bugs that the small suite missed. This is a safety net, not proof.

## Part 2: can TDD be optional?

The same agent repairs the same bug both ways. Comparing two months does not work, because tasks and models change.

| Task | Kind |
| --- | --- |
| #1484 Attachments with the same name | Data |
| #1658 A draft for each chat | Screen |
| #1960 Create PR on a finished sequence | Feature |
| #1478 A failed pull request lookup | Server |
| #1491 Two resumes at once | Timing |

- **The same on both sides:** the code with the bug in it, the description, the model, the spending limit and the tools. Personal settings, skills and memory are off.
- **Different:** only the implementer's rules. "With" gets today's test-first rules, "without" gets the new ones, where test-first is allowed but not demanded and at most three tests stay.
- **Who succeeded:** the old tests that prove the repair. The agent starts without them and without the git history. A run that hits the spending limit is judged the same way.
- **How often:** three runs per side and task, 30 in total. If a task fails at least two more times without TDD, it gets three more runs per side.

This measures one agent that repairs a known bug, not a whole Worca run with a planner and a reviewer, and not a large new feature. If the result is close, repeat it with whole runs before deciding.

## When do we say yes?

These limits are a proposal. Agree on them before the first results.

| Decision | Yes, if |
| --- | --- |
| Switch to the small suite | All 23 are tried, at most two are missed, and every miss has a new test or an accepted risk |
| Delete the old tests | After four weeks side by side, the old suite alone found no serious bug and at most two others |
| Make TDD optional | No task fails three or more extra runs out of six without TDD |

What the numbers can and cannot say:

- Even 23 of 23 caught leaves room for a miss rate of about 12%. That is why both suites run side by side afterwards.
- The TDD rule finds large differences only. If TDD made no difference, it would still say "keep TDD" about 9% of the time. If failures rose from 20% to 60%, it would notice about 87% of the time.
- Cost, time and tests left behind are shown in the report. They inform the decision but do not make it.

## Order

1. Agree on the bug list and the limits.
2. Split worca-org/worca#2077: the test rules in one pull request, the test cut in another. The code that keeps temporary tests out of commits goes with the rules.
3. Everyone runs the command and sends the result.
4. Whoever can spend the money also runs `tdd`. This does not wait for step 3.
5. Switch to the small suite, start the four weeks, then decide on the old tests.
