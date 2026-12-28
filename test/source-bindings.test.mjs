import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import {
  getBinding, setBinding, clearBinding, listBindingsForScope,
  clearBindingsForProfile, clearBindingsForPlugin, resolveProfile,
} from '../src/core/source-bindings.mjs';

useTempHome(after);

const SRC = { plugin: 'jira-source', sourceId: 'jira' };
const proj = (key) => ({ scopeType: 'project', scopeKey: key, ...SRC });

test('a binding is per (scope, plugin, source) and survives re-binding', () => {
  assert.equal(getBinding(proj('proj-a')), null, 'unbound reads as null');
  setBinding(proj('proj-a'), 'work');
  setBinding(proj('proj-b'), 'client');
  assert.equal(getBinding(proj('proj-a')), 'work');
  assert.equal(getBinding(proj('proj-b')), 'client');

  setBinding(proj('proj-a'), 'client');
  assert.equal(getBinding(proj('proj-a')), 'client');
  assert.deepEqual(listBindingsForScope('project', 'proj-a'),
    [{ plugin: 'jira-source', sourceId: 'jira', profile: 'client' }]);

  setBinding({ scopeType: 'project', scopeKey: 'proj-a', plugin: 'gh-source', sourceId: 'issues' }, 'oss');
  assert.equal(getBinding(proj('proj-a')), 'client', 'untouched by the other source');
  assert.equal(listBindingsForScope('project', 'proj-a').length, 2);

  clearBinding(proj('proj-a'));
  assert.equal(getBinding(proj('proj-a')), null);
  clearBinding(proj('proj-a'));
});

test('resolveProfile prefers an explicit binding, then falls back to the only profile', () => {
  setBinding(proj('r-1'), 'work');
  assert.deepEqual(resolveProfile({ ...proj('r-1'), available: ['work', 'client'] }),
    { profile: 'work', via: 'binding' });

  assert.deepEqual(resolveProfile({ ...proj('r-2'), available: ['only-one'] }),
    { profile: 'only-one', via: 'only' });

  assert.deepEqual(resolveProfile({ ...proj('r-2'), available: ['a', 'b'] }),
    { profile: null, via: 'none' });
});

test('a binding naming a deleted profile degrades to "ask", never to a wrong run', () => {
  setBinding(proj('r-3'), 'retired');
  assert.deepEqual(resolveProfile({ ...proj('r-3'), available: ['work', 'client'] }),
    { profile: null, via: 'none' }, 'stale binding is ignored');
  assert.deepEqual(resolveProfile({ ...proj('r-3'), available: ['work'] }),
    { profile: null, via: 'none' });
  assert.deepEqual(resolveProfile({ ...proj('r-3-never-bound'), available: ['work'] }),
    { profile: 'work', via: 'only' });
  setBinding(proj('r-3'), 'work');
  assert.deepEqual(resolveProfile({ ...proj('r-3'), available: ['work'] }),
    { profile: 'work', via: 'binding' });
});

test('a workspace inherits from its members only when they agree', () => {
  const ws = { scopeType: 'workspace', scopeKey: 'wks-1', ...SRC };
  setBinding(proj('m-1'), 'work');
  setBinding(proj('m-2'), 'work');
  assert.deepEqual(
    resolveProfile({ ...ws, memberKeys: ['m-1', 'm-2'], available: ['work', 'client'] }),
    { profile: 'work', via: 'members' },
  );

  setBinding(proj('m-2'), 'client');
  assert.deepEqual(
    resolveProfile({ ...ws, memberKeys: ['m-1', 'm-2'], available: ['work', 'client'] }),
    { profile: null, via: 'conflict', candidates: ['work', 'client'] },
  );

  setBinding(ws, 'client');
  assert.deepEqual(
    resolveProfile({ ...ws, memberKeys: ['m-1', 'm-2'], available: ['work', 'client'] }),
    { profile: 'client', via: 'binding' },
  );
});

test('a workspace whose member lost its profile is asked again, even when only one profile is left', () => {
  setBinding(proj('m-lost'), 'gone');
  const ws = { scopeType: 'workspace', scopeKey: 'wks-lost', ...SRC, memberKeys: ['m-lost', 'm-never-bound'] };
  assert.deepEqual(resolveProfile({ ...ws, available: ['work'] }), { profile: null, via: 'none' });
  clearBindingsForProfile(SRC.plugin, 'gone');
  assert.deepEqual(resolveProfile({ ...ws, available: ['work'] }), { profile: null, via: 'none' });
  assert.deepEqual(resolveProfile({ ...ws, memberKeys: ['m-never-bound'], available: ['work'] }), { profile: 'work', via: 'only' });
});

test('deleting a profile TOMBSTONES the bindings that named it; uninstall drops them', () => {
  setBinding(proj('d-1'), 'doomed');
  setBinding(proj('d-2'), 'survivor');
  setBinding(proj('d-3'), 'doomed');
  setBinding({ scopeType: 'project', scopeKey: 'd-4', plugin: 'jira-source', sourceId: 'other' }, 'doomed');
  assert.equal(clearBindingsForProfile('jira-source', 'doomed'), 3);
  assert.equal(getBinding(proj('d-1')), null, 'a tombstone reads as unbound');
  assert.equal(getBinding(proj('d-3')), null);
  assert.equal(getBinding(proj('d-2')), 'survivor', 'other profiles untouched');
  assert.deepEqual(listBindingsForScope('project', 'd-1'), [], 'tombstones are not listed as bindings');

  assert.deepEqual(resolveProfile({ ...proj('d-1'), available: ['survivor'] }),
    { profile: null, via: 'none' });
  setBinding(proj('d-1'), 'survivor');
  assert.equal(getBinding(proj('d-1')), 'survivor');
  clearBinding(proj('d-3'));
  assert.deepEqual(resolveProfile({ ...proj('d-3'), available: ['survivor'] }),
    { profile: 'survivor', via: 'only' });

  clearBindingsForPlugin('jira-source');
  assert.equal(getBinding(proj('d-2')), null);
});

test('an invalid scope is a programming error, not a silent no-op', () => {
  assert.throws(() => getBinding({ scopeType: 'galaxy', scopeKey: 'x', ...SRC }), /invalid binding scope/);
});
