import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { createChatContext } from '../src/core/chat/chat-context.mjs';
import { createCommandRouter } from '../src/core/chat/command-router.mjs';
import { DIRECTIONS_CLOSED } from '../src/core/directions.mjs';
import { checkRows } from './helpers/rows.mjs';

useTempHome(after);

const CONFIG = { allowedChatIds: '42' };

function fixture(overrideActions = {}) {
  const calls = [];
  const state = {
    live: [{ runId: 'run-aaaa1111', pipelineId: 'pipe-aaaa1111', title: 'Deck', status: 'running', kind: 'run', projectDir: '/x/worca' }],
    rows: [],
  };
  const actions = {
    listRuns: () => state.live,
    runState: () => null,
    pendingQuestion: () => null,
    answer: async () => {},
    stop: async () => {},
    pause: async () => {},
    resume: async () => ({ ok: true }),
    history: async () => state.rows,
    listProjects: async () => [{ name: 'worca', path: '/x/worca' }],
    direct: async (runId, text) => { calls.push(['direct', runId, text]); return { id: 'd123' }; },
    ...overrideActions,
  };
  const chatContext = createChatContext(join(worcaHome(), `chat-context-${Math.random().toString(36).slice(2)}.json`));
  const router = createCommandRouter({ actions, chatContext, logger: () => {} });
  const send = (text, chatId = '42') => router.handleIncoming({
    plugin: 'p', channelId: 'main', platform: 'testchat',
    channelConfig: CONFIG, msg: { chatId, userId: 'u1', text, meta: { isGroup: false } },
  });
  return { send, calls, state };
}

test('/direct forwards the verbatim prose (newlines and @mentions intact) to the single live run', async () => {
  const { send, calls } = fixture();
  const out = await send('/direct cut the roadmap section,\nping @alice about the accent');
  assert.deepEqual(calls, [['direct', 'run-aaaa1111', 'cut the roadmap section,\nping @alice about the accent']]);
  assert.equal(out.severity, 'success');
});

test('/direct *ref picks the run; empty text is a warning; no live run is a warning', async () => {
  const { send, calls, state } = fixture();
  await send('/direct *1111 make it darker');
  assert.deepEqual(calls[0], ['direct', 'run-aaaa1111', 'make it darker']);
  assert.equal((await send('/direct')).severity, 'warning');
  state.live = [];
  assert.equal((await send('/direct x')).severity, 'warning');
});

test('/direct reports a warning, not success, when nothing was recorded', async () => {
  const { send } = fixture({ direct: async () => null });
  const out = await send('/direct cut the roadmap');
  assert.equal(out.severity, 'warning', JSON.stringify(out));
  const body = JSON.stringify(out.body);
  assert.match(body, /not addressable yet/);
  assert.doesNotMatch(body, /\*\*posted\*\*/);
});

test('/direct mentions: a leading bot mention is stripped; mentions after the command are kept; a consumed ref is always stripped', async () => {
  await checkRows([
    { name: '/direct addressed to the bot by name records only the prose', run: async () => {
      const { send, calls } = fixture();
      const out = await send('@worca /direct cut the roadmap section');
      assert.equal(out.severity, 'success', JSON.stringify(out));
      assert.deepEqual(calls, [['direct', 'run-aaaa1111', 'cut the roadmap section']]);
    } },
    { name: '/direct after a Slack/Discord wire mention records only the prose', run: async () => {
      const { send, calls } = fixture();
      const out = await send('<@U0123ABC> /direct cut the roadmap section');
      assert.equal(out.severity, 'success', JSON.stringify(out));
      assert.deepEqual(calls, [['direct', 'run-aaaa1111', 'cut the roadmap section']]);
    } },
    { name: '/direct strips a consumed ref behind a wire mention and keeps the mention', run: async () => {
      const { send, calls } = fixture();
      await send('/direct <@U0123ABC> *aaaa1111 cut the roadmap slide');
      assert.deepEqual(calls, [['direct', 'run-aaaa1111', '<@U0123ABC> cut the roadmap slide']]);
    } },
    { name: '/direct keeps a mention that opens the direction itself', run: async () => {
      const { send, calls } = fixture();
      await send('/direct @alice should sign off on slide 3');
      assert.deepEqual(calls, [['direct', 'run-aaaa1111', '@alice should sign off on slide 3']]);
    } },
    { name: '/direct keeps a mention in the middle of the direction', run: async () => {
      const { send, calls } = fixture();
      await send('/direct tell @alice the accent is wrong');
      assert.deepEqual(calls, [['direct', 'run-aaaa1111', 'tell @alice the accent is wrong']]);
    } },
    { name: '/direct strips a consumed ref even when a mention sits between command and ref', run: async () => {
      const { send, calls } = fixture();
      await send('/direct @bot *aaaa1111 cut the roadmap slide');
      assert.deepEqual(calls, [['direct', 'run-aaaa1111', '@bot cut the roadmap slide']],
        'the ref is gone; the mention stays, because a mention after the command may be the subject');
    } },
  ]);
});

test('/direct ref-vs-prose: only a token naming a live run (4+ chars) is a ref; emphasis and non-matching ids stay prose', async () => {
  await checkRows([
    { name: '/direct with markdown emphasis in the first word is prose, not a ref', run: async () => {
      const { send, calls } = fixture();
      const out = await send('/direct *never* use red for anything but the ask');
      assert.equal(out.severity, 'success', JSON.stringify(out));
      assert.deepEqual(calls, [['direct', 'run-aaaa1111', '*never* use red for anything but the ask']]);
    } },
    { name: '/direct *ref still binds when the token is id-shaped', run: async () => {
      const { send, calls } = fixture();
      await send('/direct *aaaa1111 cut the roadmap');
      assert.deepEqual(calls, [['direct', 'run-aaaa1111', 'cut the roadmap']]);
    } },
    { name: '/direct with multi-word emphasis is prose, not a ref', run: async () => {
      const { send, calls } = fixture();
      const out = await send('/direct *please remove* the roadmap slide');
      assert.equal(out.severity, 'success', JSON.stringify(out));
      assert.deepEqual(calls, [['direct', 'run-aaaa1111', '*please remove* the roadmap slide']]);
    } },
    { name: '/direct with an id-shaped token that matches no run is prose too', run: async () => {
      const { send, calls } = fixture();
      await send('/direct *deadbeef99 was never a run here');
      assert.deepEqual(calls, [['direct', 'run-aaaa1111', '*deadbeef99 was never a run here']]);
    } },
    { name: '/direct with a one-letter emphasis opener is prose, not a ref', run: async () => {
      const { send, calls, state } = fixture();
      state.live[0].runId = 'run-aaaa111a';
      await send('/direct *a bit shorter on slide 4');
      assert.deepEqual(calls, [['direct', 'run-aaaa111a', '*a bit shorter on slide 4']]);
    } },
  ]);
});

test('/direct refuses finished/unknown-status runs (live or History) and never retargets another run', async () => {
  await checkRows([
    { name: '/direct with a ref that names a non-live run errors instead of picking another', run: async () => {
      const { send, calls, state } = fixture();
      state.live.push({ runId: 'run-dead9999', pipelineId: 'dead9999', title: 'finished', status: 'done', projectDir: '/x/worca' });
      const out = await send('/direct *dead9999 cut the roadmap slide');
      assert.equal(out.severity, 'warning', JSON.stringify(out));
      assert.match(JSON.stringify(out.body), /No running or paused run matches/);
      assert.deepEqual(calls, [], 'and nothing is filed against the other live run');
    } },
    { name: '/direct refuses a ref naming a run only History still knows', run: async () => {
      const { send, calls, state } = fixture();
      state.rows = [{ id: 'pipe-dddd4444', title: 'from before the restart', status: 'done' }];
      const out = await send('/direct *dddd4444 cut the roadmap slide');
      assert.equal(out.severity, 'warning', JSON.stringify(out));
      assert.deepEqual(calls, [], 'and it is not silently retargeted');
    } },
    { name: '/direct still refuses a finished run found only in History', run: async () => {
      const { send, calls, state } = fixture();
      state.live = [];
      state.rows = [{ id: 'pipe-ffff6666', title: 'done', status: 'done', projectDir: '/x/worca' }];
      const out = await send('/direct *ffff6666 cut the roadmap slide');
      assert.equal(out.severity, 'warning', JSON.stringify(out));
      assert.deepEqual(calls, []);
    } },
    { name: '/direct still refuses a finished or unknown status', run: async () => {
      for (const status of ['done', 'error', 'stopped', 'weird-new-state', '']) {
        const { send, calls, state } = fixture();
        state.live = [];
        state.rows = [{ id: 'pipe-7777bbbb', title: 'not directable', status, projectDir: '/x/worca' }];
        const out = await send('/direct cut the roadmap slide');
        assert.notEqual(out.severity, 'success', `${status || '(empty)'} must not be directable`);
        assert.deepEqual(calls, [], `nothing may be filed for ${status || '(empty)'}`);
      }
    } },
  ]);
});

test('/direct files against paused/interrupted runs, with or without a ref, live Map or History', async () => {
  await checkRows([
    { name: '/direct files against a paused run, the state the inbox exists for', run: async () => {
      const { send, calls, state } = fixture();
      state.live = [{ runId: 'run-bbbb2222', pipelineId: 'pipe-bbbb2222', title: 'Deck', status: 'paused', kind: 'run', projectDir: '/x/worca' }];
      const out = await send('/direct cut the roadmap slide');
      assert.equal(out.severity, 'success', JSON.stringify(out));
      assert.deepEqual(calls, [['direct', 'run-bbbb2222', 'cut the roadmap slide']]);
    } },
    { name: '/direct with an explicit ref reaches a paused run', run: async () => {
      const { send, calls, state } = fixture();
      state.live.push({ runId: 'run-bbbb2222', pipelineId: 'pipe-bbbb2222', title: 'Paused deck', status: 'paused', projectDir: '/x/worca' });
      const out = await send('/direct *bbbb2222 cut the roadmap slide');
      assert.equal(out.severity, 'success', JSON.stringify(out));
      assert.deepEqual(calls, [['direct', 'run-bbbb2222', 'cut the roadmap slide']]);
    } },
    { name: '/direct reaches a paused run that has left the live Map', run: async () => {
      const { send, calls, state } = fixture();
      state.live = [];
      state.rows = [{ id: 'pipe-eeee5555', title: 'paused before the restart', status: 'paused', projectDir: '/x/worca' }];
      const out = await send('/direct *eeee5555 cut the roadmap slide');
      assert.equal(out.severity, 'success', JSON.stringify(out));
      assert.deepEqual(calls, [['direct', 'pipe-eeee5555', 'cut the roadmap slide']]);
    } },
    { name: '/direct files against an interrupted run, live or from history', run: async () => {
      for (const where of ['live', 'history']) {
        const { send, calls, state } = fixture();
        const row = { runId: 'run-9999aaaa', pipelineId: 'pipe-9999aaaa', id: 'pipe-9999aaaa',
          title: 'interrupted by a restart', status: 'interrupted', projectDir: '/x/worca' };
        if (where === 'live') state.live = [row];
        else { state.live = []; state.rows = [row]; }

        const out = await send('/direct cut the roadmap slide');
        assert.equal(out.severity, 'success', `${where}: ${JSON.stringify(out)}`);
        assert.equal(calls.length, 1, `${where}: nothing was filed`);
        assert.equal(calls[0][2], 'cut the roadmap slide');
      }
    } },
  ]);
});

test('/direct agrees with DIRECTIONS_CLOSED about which runs can still be directed', async () => {
  for (const status of DIRECTIONS_CLOSED) {
    const { send, calls, state } = fixture();
    state.live.push({ runId: 'run-cccc3333', pipelineId: 'cccc3333', title: 'closed', status, projectDir: '/x/worca' });
    const out = await send('/direct *cccc3333 cut the roadmap slide');
    assert.equal(out.severity, 'warning', `${status} must be refused: ${JSON.stringify(out)}`);
    assert.deepEqual(calls, [], `nothing filed for ${status}`);
  }
  for (const status of ['running', 'starting', 'pausing', 'paused']) {
    const { send, calls, state } = fixture();
    state.live = [{ runId: 'run-dddd4444', pipelineId: 'dddd4444', title: 'open', status, projectDir: '/x/worca' }];
    const out = await send('/direct *dddd4444 cut the roadmap slide');
    assert.equal(out.severity, 'success', `${status} must be directable: ${JSON.stringify(out)}`);
    assert.deepEqual(calls, [['direct', 'run-dddd4444', 'cut the roadmap slide']], `filed for ${status}`);
  }
});

test('/direct turns RUN_FINISHED and unknown runId throws into a warning, never "Command failed"', async () => {
  await checkRows([
    { name: '/direct reports a run that finished under it, without a raw command failure', run: async () => {
      const { send, calls } = fixture({
        direct: async () => { const e = new Error('run is finished; a direction would never be read'); e.code = 'RUN_FINISHED'; throw e; },
      });
      const out = await send('/direct cut the roadmap slide');
      assert.equal(out.severity, 'warning', JSON.stringify(out));
      assert.doesNotMatch(JSON.stringify(out.body), /Command failed/, 'not the generic wrapper');
      assert.match(JSON.stringify(out.body), /finished/, JSON.stringify(out.body));
      assert.deepEqual(calls, []);
    } },
    { name: '/direct reports a run that is gone the same way', run: async () => {
      const { send } = fixture({ direct: async () => { throw new Error('unknown runId'); } });
      const out = await send('/direct cut the roadmap slide');
      assert.equal(out.severity, 'warning', JSON.stringify(out));
      assert.doesNotMatch(JSON.stringify(out.body), /Command failed/);
    } },
  ]);
});

test('/direct refuses a ref naming a run outside the active project scope', async () => {
  const { send, calls, state } = fixture();
  await send('/use worca');
  state.rows = [{ id: 'pipe-cccc3333', title: 'other project', status: 'running', projectDir: '/x/other' }];
  const out = await send('/direct *cccc3333 cut the roadmap slide');
  assert.equal(out.severity, 'warning', JSON.stringify(out));
  assert.deepEqual(calls, [], 'nothing is filed against the in-scope run');
});

test('/direct with no scope set reaches the run the ref names, wherever it lives', async () => {
  const { send, calls, state } = fixture();
  state.rows = [{ id: 'pipe-cccc3333', title: 'other project', status: 'running', projectDir: '/x/other' }];
  const out = await send('/direct *cccc3333 cut the roadmap slide');
  assert.equal(out.severity, 'success', JSON.stringify(out));
  assert.deepEqual(calls, [['direct', 'pipe-cccc3333', 'cut the roadmap slide']],
    'the run that was named, not the one that happened to be live');
});

test('/direct length: 4200 chars refused naming 4000, 3900 accepted', async () => {
  await checkRows([
    { name: '/direct refuses an over-long direction instead of silently truncating it', run: async () => {
      const { send, calls } = fixture();
      const out = await send(`/direct ${'x'.repeat(4200)}`);
      assert.equal(out.severity, 'warning', JSON.stringify(out).slice(0, 200));
      assert.match(JSON.stringify(out.body), /4000/, 'and says what the limit is');
      assert.deepEqual(calls, [], 'nothing truncated was filed');
    } },
    { name: '/direct still accepts a direction at the limit', run: async () => {
      const { send, calls } = fixture();
      const out = await send(`/direct ${'x'.repeat(3900)}`);
      assert.equal(out.severity, 'success', JSON.stringify(out).slice(0, 200));
      assert.equal(calls.length, 1);
    } },
  ]);
});

test('/direct reads History only when it can change the answer', async () => {
  let queries = 0;
  let f = fixture({ history: async () => { queries += 1; return []; } });
  await f.send('/direct cut the roadmap slide');
  assert.equal(queries, 0, 'the common form reads no History');

  queries = 0;
  f = fixture({ history: async () => { queries += 1; return []; } });
  await f.send('/direct *a1b2c3d4 cut the roadmap slide');
  assert.equal(queries, 1, 'a ref is resolved against History');

  queries = 0;
  f = fixture({ history: async () => { queries += 1; return []; } });
  await f.send('/direct *red is wrong here');
  assert.equal(queries, 0, 'a word too short to be a ref reads none');

  queries = 0;
  f = fixture({ history: async () => { queries += 1; return []; } });
  f.state.live = [];
  await f.send('/direct cut the roadmap slide');
  assert.equal(queries, 1, 'with no live candidate it still looks');
});
