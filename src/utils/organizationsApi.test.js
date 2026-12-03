import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { createAccountDeletionHandler } from '../../api/_accountDeletion.js';
import { createOrganizationHandler, ORGANIZATION_OPERATIONS } from '../../api/_organizations.js';
import { createOrganizationsDispatcher, resolveOrganizationOp } from '../../api/organizations.js';
import { resolveOrganizationProjectPlan } from './planAccess.js';

const actor = { id: 'd54c9406-0947-448f-ab8f-58d80383ee60', email: 'owner@example.test', email_confirmed_at: '2026-01-01' };
const organizationId = '0d142c64-bd8d-4e45-9b93-37c94733f8cc';
const projectId = 'a5c9f2ed-b8c8-4e7f-8887-b3d24bf4a606';
const invite = { organizationId, email: ' Recipient@Example.test ', role: 'member' };

async function send(handler, op, body, method = 'POST') {
  const result = { headers: {} };
  const response = {
    setHeader: (header, value) => { result.headers[header] = value; },
    status: status => { result.status = status; return response; },
    json: value => { result.body = value; },
    end: () => {},
  };
  await handler({ query: { op }, body, method, headers: {} }, response);
  return result;
}

function setup({ user = actor, code = 'ok', error, limit = { ok: true } } = {}) {
  const calls = [];
  const limits = [];
  const handleOperation = createOrganizationHandler({
    requireUser: async (_req, res) => {
      if (user) return user;
      res.status(401).json({ code: 'unauthenticated' });
      return null;
    },
    rateLimit: async options => { limits.push(options); return limit; },
    getAdmin: () => ({ rpc: async (name, input) => {
      calls.push({ name, input });
      return error ? { error } : { data: { code } };
    } }),
    logError: () => {},
    metric: () => {},
  });
  return { handler: createOrganizationsDispatcher({ handleOperation }), calls, limits };
}

test('dispatch uses the final rewritten operation and ignores identity supplied in the body', async () => {
  const { handler, calls, limits } = setup();
  assert.equal(resolveOrganizationOp({ url: '/api/organizations?op=member-remove&op=invite' }), 'invite');
  const result = await send(handler, ['member-remove', 'invite'], { ...invite, target_user: 'other-user' });
  assert.equal(result.status, 200);
  assert.equal(result.headers['Cache-Control'], 'no-store');
  assert.deepEqual(calls, [{ name: 'manage_organization_v1', input: {
    target_user: actor.id, operation: 'invite', input: { ...invite, email: 'recipient@example.test' },
  } }]);
  assert.equal(limits[0].strictShared, true);
  assert.equal((await send(handler, 'toString', {})).status, 404);
  assert.equal((await send(handler, 'invite', null, 'OPTIONS')).status, 200);
  assert.equal((await send(handler, 'invite', invite, 'GET')).status, 405);
  assert.equal((await send(handler, 'invite', { ...invite, organizationId: 'bad' })).status, 400);
});

test('requires authentication, shared rate limits and verified email before invite acceptance', async () => {
  const signedOut = setup({ user: null });
  assert.equal((await send(signedOut.handler, 'create', { name: 'Example' })).status, 401);
  const limited = setup({ limit: { ok: false, status: 429, retryAfterSeconds: 30 } });
  assert.equal((await send(limited.handler, 'invite', invite)).status, 429);
  const unverified = setup({ user: { ...actor, email_confirmed_at: null } });
  const response = await send(unverified.handler, 'accept-invites');
  assert.deepEqual([response.status, response.body.code], [403, 'email_not_verified']);
  assert.deepEqual([...signedOut.calls, ...limited.calls, ...unverified.calls], []);
});

test('invitation revocation validates its target and uses the authenticated actor', async () => {
  const { handler, calls } = setup();
  assert.equal((await send(handler, 'invite-revoke', { organizationId, inviteId: 'bad' })).status, 400);
  assert.equal((await send(handler, ['invite', 'invite-revoke'], {
    organizationId, inviteId: projectId, userId: 'ignored',
  })).status, 200);
  assert.deepEqual(calls, [{ name: 'manage_organization_v1', input: {
    target_user: actor.id, operation: 'invite-revoke', input: { organizationId, inviteId: projectId },
  } }]);
});

test('save request IDs use the receipt RPC with the authenticated actor and normalized input', async () => {
  const { handler, calls } = setup();
  assert.equal((await send(handler, 'create', { name: 'Team', requestId: null })).status, 400);
  assert.equal((await send(handler, 'create', { name: 'Team', requestId: 'invalid' })).status, 400);
  assert.equal((await send(handler, 'create', {
    name: ' Team ', requestId: projectId, target_user: organizationId,
  })).status, 200);
  assert.deepEqual(calls, [{ name: 'manage_organization_save_v1', input: {
    target_user: actor.id, operation: 'create', input: { name: 'Team' }, request_id: projectId,
  } }]);

  const unavailable = setup({ error: { code: 'PGRST202' } });
  assert.equal((await send(unavailable.handler, 'create', { name: 'Team', requestId: projectId })).status, 503);
  assert.deepEqual(unavailable.calls.map(call => call.name), ['manage_organization_save_v1']);
});

test('maps role denial, seat cap, last-owner guard and household transfer failures', async () => {
  for (const [op, body, options, status, code] of [
    ['invite', invite, { code: 'forbidden' }, 403, 'forbidden'],
    ['invite', invite, { code: 'seat_limit' }, 409, 'seat_limit'],
    ['member-remove', { organizationId, userId: actor.id },
      { error: { code: '23514', message: 'ORGANIZATION_LAST_OWNER_REQUIRED' } }, 409, 'last_owner'],
    ['assign-project', { targetOrgId: organizationId, projectId }, { code: 'household_project' }, 409, 'household_project'],
    ['assign-project', { targetOrgId: organizationId, projectId }, { code: 'linked_plan_tasks' }, 409, 'linked_plan_tasks'],
    ['update', { organizationId, delete: true }, { code: 'organization_has_members' }, 409, 'organization_has_members'],
    ['update', { organizationId, delete: true }, { code: 'organization_has_billing' }, 409, 'organization_has_billing'],
  ]) {
    const { handler } = setup(options);
    const response = await send(handler, op, body);
    assert.deepEqual([response.status, response.body.code], [status, code]);
  }
});

test('deletion precheck returns 409 for an organisation last owner without starting deletion', async () => {
  const calls = [];
  const handle = createAccountDeletionHandler({
    requireUser: async () => actor,
    rateLimit: async () => ({ ok: true }),
    getAdmin: () => ({ rpc: async (_name, input) => {
      calls.push(input.operation);
      return { data: { code: 'support', supportReason: 'organization_last_owner' } };
    } }),
    isDisabled: () => false,
    logError: () => {},
    metric: () => {},
  });
  const result = await send((req, res) => handle(req, res, 'deletion-check'), 'deletion-check', {});
  assert.deepEqual([result.status, result.body.supportReason], [409, 'organization_last_owner']);
  assert.deepEqual(calls, ['inspect']);
});

test('organisation entitlements use only the selected workspace and fail closed on lost membership', () => {
  assert.equal(resolveOrganizationProjectPlan({ organization_id: null }), null);
  const memberships = [{ organizationId, role: 'viewer', organization: { plan: 'team', seat_limit: 5 } }];
  const scoped = resolveOrganizationProjectPlan({ organization_id: organizationId }, memberships);
  assert.deepEqual([scoped.plan, scoped.isReadOnly, scoped.limits.maxTasksPerProject, scoped.seatLimit], ['team', true, 999, 5]);
  const revoked = resolveOrganizationProjectPlan({ organization_id: 'removed' }, memberships);
  assert.deepEqual([revoked.plan, revoked.isReadOnly], ['starter', true]);
});

test('all organisations rewrites precede the app fallback and use one Hobby slot', async () => {
  const api = await readdir(new URL('../../api/', import.meta.url));
  assert.ok(api.filter(name => !name.startsWith('_') && name.endsWith('.js')).length <= 12);
  assert.ok(api.includes('organizations.js'));
  const { rewrites } = JSON.parse(await readFile(new URL('../../vercel.json', import.meta.url), 'utf8'));
  const fallback = rewrites.findIndex(row => row.source === '/((?!api/).*)');
  assert.ok(fallback > -1);
  for (const op of ORGANIZATION_OPERATIONS) {
    const index = rewrites.findIndex(row => row.source === `/api/organizations-${op}`);
    assert.ok(index >= 0 && index < fallback);
    assert.equal(rewrites[index].destination, `/api/organizations?op=${op}`);
  }
});
