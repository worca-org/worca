import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { useTempHome } from './helpers/temp-home.mjs';
import { setNightMode, setNightModeToggle, setPersonNightModeToggle, awayPeopleFile } from '../src/core/settings.mjs';
import { effectiveNightConfig } from '../src/core/night/effective.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
let home; const prev = {};
const ENV = ['HOME', 'USERPROFILE', 'WORCA_AWAY_PER_PERSON', 'WORCA_IDENTITY_HEADER', 'WORCA_MOCK'];
before(async () => {
  home = tmpDir('worca-away-pp-');
  for (const k of ENV) prev[k] = process.env[k];
  process.env.HOME = home; process.env.USERPROFILE = home;
});
after(async () => {
  for (const k of ENV) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
  await rm(home, { recursive: true, force: true, maxRetries: 3 });
});
beforeEach(async () => {
  delete process.env.WORCA_AWAY_PER_PERSON;
  await setNightMode(null); await setNightModeToggle('auto');
  await rm(awayPeopleFile(), { force: true });
});

const ADA = 'ada@example.com';
const BOB = 'bob@example.com';

const stateOf = (orch) => orch._nightStateNow(effectiveNightConfig('/tmp/away-pp').config);

test('flag on: each run follows its owner (starter, else the person who last resumed it)', async () => {
  process.env.WORCA_AWAY_PER_PERSON = '1';
  await setNightMode({ enabled: true, window: null });
  await setPersonNightModeToggle(ADA, 'on');
  await setPersonNightModeToggle(BOB, 'off');
  const adaRun = createOrchestrator({ projectDir: '/tmp/away-pp', nightMode: true, startedBy: ADA });
  const bobRun = createOrchestrator({ projectDir: '/tmp/away-pp', nightMode: true, startedBy: BOB });
  assert.equal(stateOf(adaRun).active, true, "ada is away: worca may answer her run's questions");
  assert.equal(stateOf(bobRun).active, false, "bob is here: his run waits for him");
  assert.equal(adaRun.getState().night.owner, ADA);
  assert.equal(adaRun.getState().night.ownerToggle, 'on');
  const resumed = createOrchestrator({ projectDir: '/tmp/away-pp', startedBy: ADA,
    resume: { row: { started_by: ADA, status: 'paused' }, resumePoint: { night: { optIn: true, override: 'auto', owner: BOB } } } });
  assert.equal(resumed.awayOwner(), BOB);
  assert.equal(stateOf(resumed).active, false);
  await setNightModeToggle('on');
  const chat = createOrchestrator({ projectDir: '/tmp/away-pp', nightMode: true, startedBy: 'ada via Slack' });
  assert.equal(stateOf(chat).active, true);
});

