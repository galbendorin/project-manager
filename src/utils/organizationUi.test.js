import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canManageOrganization, filterWorkspaceProjects, getMovablePersonalProjects,
  getOrganizationMemberActions, getOrganizationRoleOptions, isPendingOrganizationInvite,
  prepareOrganizationSave, requestOrganizationOperation,
} from './organizationUi.js';

test('Personal keeps legacy and unassigned projects and each organisation has its own list', () => {
  const projects = [
    { id: 'legacy' }, { id: 'personal', organization_id: null },
    { id: 'alpha', organization_id: 'org-alpha' }, { id: 'beta', organization_id: 'org-beta' },
  ];
  const ids = workspace => filterWorkspaceProjects(projects, workspace).map(project => project.id);
  assert.deepEqual(ids(), ['legacy', 'personal']);
  assert.deepEqual(ids('org-alpha'), ['alpha']);
  assert.deepEqual(ids('org-beta'), ['beta']);
  assert.deepEqual(ids('unknown'), []);
});

test('movement lists only owned eligible personal projects', () => {
  const projects = [
    { id: 'one', name: 'Zulu', user_id: 'me' },
    { id: 'two', name: 'Alpha', user_id: 'me' },
    { id: 'shopping', name: ' Shopping   LIST ', user_id: 'me' },
    { id: 'sample', name: 'Sample', user_id: 'me', is_demo: true },
    { id: 'shared', name: 'Shared', user_id: 'me', project_members: [{ user_id: 'other' }] },
    { id: 'organisation', name: 'Team', user_id: 'me', organization_id: 'org' },
    { id: 'other', name: 'Someone else', user_id: 'other' },
  ];
  assert.deepEqual(getMovablePersonalProjects(projects, 'me').map(project => project.id), ['two', 'one']);
});

test('manager actions reflect owner, admin, member, and viewer permissions', () => {
  for (const role of ['owner', 'admin']) assert.equal(canManageOrganization(role), true);
  for (const role of ['member', 'viewer', null]) assert.equal(canManageOrganization(role), false);
  assert.deepEqual(getOrganizationRoleOptions('owner'), ['admin', 'member', 'viewer', 'owner']);
  assert.deepEqual(getOrganizationRoleOptions('admin'), ['admin', 'member', 'viewer']);
  assert.deepEqual(getOrganizationRoleOptions('viewer'), []);
  assert.deepEqual(getOrganizationMemberActions('owner', 'owner', 1),
    { lastOwner: true, canChangeRole: false, canRemove: false });
  assert.deepEqual(getOrganizationMemberActions('owner', 'owner', 2),
    { lastOwner: false, canChangeRole: true, canRemove: true });
  assert.deepEqual(getOrganizationMemberActions('admin', 'owner', 2),
    { lastOwner: false, canChangeRole: false, canRemove: false });
  assert.deepEqual(getOrganizationMemberActions('admin', 'viewer', 1),
    { lastOwner: false, canChangeRole: true, canRemove: true });
});

test('only pending and unexpired invitations occupy reserved seats in the roster', () => {
  const now = Date.parse('2026-12-01T00:00:00Z');
  assert.equal(isPendingOrganizationInvite({ expires_at: null }, now), true);
  assert.equal(isPendingOrganizationInvite({ expires_at: '2026-12-02T00:00:00Z' }, now), true);
  assert.equal(isPendingOrganizationInvite({ expires_at: '2026-12-01T00:00:00Z' }, now), false);
  assert.equal(isPendingOrganizationInvite({ accepted_at: '2026-11-30T00:00:00Z' }, now), false);
  assert.equal(isPendingOrganizationInvite({ revoked_at: '2026-11-30T00:00:00Z' }, now), false);
});

test('a stale session or dismissed dialog never sends an organisation operation', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected request'));
  const supabase = { auth: { getSession: async () => ({
    data: { session: { user: { id: 'replacement' }, access_token: 'fixture-token' } },
  }) } };
  assert.deepEqual(await requestOrganizationOperation(supabase, 'old', 'invite'), { code: 'unauthorized' });
  const controller = new AbortController();
  controller.abort();
  assert.deepEqual(await requestOrganizationOperation(supabase, 'replacement', 'invite', {}, controller.signal),
    { code: 'aborted' });
  assert.equal(fetch.mock.callCount(), 0);
});

test('a failed create keeps its receipt ID across reload for only that account and name', async t => {
  const entries = new Map();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  });
  const first = await prepareOrganizationSave('test-actor', 'create', { name: ' Test team ' });
  const reloaded = await import('./organizationUi.js?reloaded');
  const retry = await reloaded.prepareOrganizationSave('test-actor', 'create', { name: 'Test team' });
  assert.deepEqual(retry, first);
  assert.notEqual((await reloaded.prepareOrganizationSave('different-actor', 'create', { name: 'Test team' })).requestId, first.requestId);
  assert.notEqual((await reloaded.prepareOrganizationSave('test-actor', 'create', { name: 'Different team' })).requestId, first.requestId);
  assert.ok([...entries.keys()].every(key => !key.includes('test-actor') && !key.includes('Test team')));
  reloaded.finishOrganizationSave(retry);
  assert.notEqual((await prepareOrganizationSave('test-actor', 'create', { name: 'Test team' })).requestId, first.requestId);
});
