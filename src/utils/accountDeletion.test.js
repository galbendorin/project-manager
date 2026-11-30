import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createAccountHandler } from '../../api/account.js';
import { createAccountDeletionHandler } from '../../api/_accountDeletion.js';

const user = { id: '8edcbb00-dfed-4edf-845a-05795490b51d', email: 'owner@example.test' };
const reference = '1ddd5a3c-7d50-420b-916e-afc182941294';
const scopeToken = 'a'.repeat(64);
const requestBody = { email: ' OWNER@example.test ', scopeToken, reference, acknowledgeShared: true, userId: 'ignored' };
const emptyBilling = { customer: null, subscriptions: [], checkouts: [] };
const paidBilling = { customer: 'cus_fixture', subscriptions: ['sub_fixture'], checkouts: [] };

function fixture({ billing = emptyBilling, scope = {}, failMark = false, loseDeleteResponse = false, loseReceipt = false,
  preventDelete = false, settle = 'active', failCancel = false, requireUser, rateLimit } = {}) {
  const trace = [], limits = [];
  let status = settle, verified = false, deleted = false, markFailed = false;
  let cancelFailed = false, receiptFailed = false, leased = false;
  const summary = () => ({ code: 'eligible', stage: verified ? 'billing_verified' : 'none', scopeToken, sharedSpaces: [], ...scope });
  const admin = {
    rpc: async (name, args) => {
      assert.equal(name, 'manage_account_deletion_v1');
      assert.equal(args.target_user, user.id);
      trace.push(args.operation);
      switch (args.operation) {
        case 'inspect': return { data: summary() };
        case 'begin':
          if (summary().code !== 'eligible') return { data: summary() };
          if (leased) return { data: { ...summary(), code: 'busy' } };
          leased = true;
          return { data: { ...summary(), code: 'started', attemptId: 'attempt', stage: verified ? 'billing_verified' : 'started', reference, billing } };
        case 'mark_billing':
          assert.equal(args.attempt, 'attempt');
          if (failMark && !markFailed) {
            markFailed = true;
            return { error: { message: 'write acknowledgment lost' } };
          }
          verified = true;
          return { data: { code: 'billing_verified' } };
        case 'release':
          assert.equal(args.attempt, 'attempt');
          leased = false;
          return { data: { code: 'released' } };
        default: throw new Error('Unexpected operation');
      }
    },
    from: table => {
      assert.equal(table, 'account_deletion_requests');
      return { select: () => ({ eq: (column, value) => {
        assert.deepEqual([column, value], ['reference', reference]);
        return { is: () => ({ maybeSingle: async () => {
          if (loseReceipt && !receiptFailed) {
            receiptFailed = true;
            return { error: { message: 'timed out' } };
          }
          return { data: deleted ? { completed_at: '2026-12-01T00:00:00Z' } : null };
        } }) };
      } }) };
    },
    auth: { admin: {
      deleteUser: async (id, soft) => {
        assert.deepEqual([id, soft], [user.id, false]);
        assert.equal(verified, true);
        trace.push('auth-delete');
        if (preventDelete && trace.filter(value => value === 'auth-delete').length === 1) {
          return { error: { status: 500 } };
        }
        deleted = true;
        if (loseDeleteResponse) throw new Error('acknowledgment lost');
        return { error: null };
      },
      getUserById: async id => {
        assert.equal(id, user.id);
        return deleted ? { error: { status: 404, code: 'user_not_found' } } : { data: { user } };
      },
    } },
  };
  const mockStripe = {
    subscriptions: {
      retrieve: async id => {
        trace.push('stripe-read');
        return { id, customer: 'cus_fixture', status };
      },
      list: async () => ({ data: [], has_more: false }),
      cancel: async id => {
        trace.push('stripe-cancel');
        if (failCancel && !cancelFailed) {
          cancelFailed = true;
          throw new Error('Stripe unavailable');
        }
        status = 'canceled';
        return { id, status };
      },
    },
  };
  const handler = createAccountHandler({ handleDeletion: createAccountDeletionHandler({
    getAdmin: () => admin,
    getStripe: () => mockStripe,
    isDisabled: () => false,
    requireUser: requireUser || (async () => user),
    rateLimit: rateLimit || (async options => { limits.push(options); return { ok: true }; }),
    logError: () => {}, metric: () => {},
  }) });
  return { handler, trace, limits, mockStripe };
}

async function send(handler, op = 'delete', body = requestBody, method = 'POST') {
  const output = { headers: {} };
  const res = {
    setHeader: (name, value) => { output.headers[name] = value; },
    status: status => { output.status = status; return res; },
    json: result => { output.body = result; },
    end: () => {},
  };
  // Simulate caller query plus trusted trailing rewrite operation.
  await handler({ method, query: { op: ['unknown', op] }, headers: { origin: 'https://pmworkspace.com' }, body }, res);
  return output;
}

test('check is read-only and uses strict shared limits; both rewrites precede the SPA fallback', async () => {
  const { handler, trace, limits } = fixture({ billing: paidBilling });
  const output = await send(handler, 'deletion-check');
  assert.equal(output.status, 200);
  assert.equal(output.body.code, 'eligible');
  assert.equal(output.headers['Cache-Control'], 'no-store');
  assert.deepEqual(trace, ['inspect']);
  assert.deepEqual([limits[0].max, limits[0].windowMs, limits[0].strictShared], [10,300_000,true]);
  assert.ok(!JSON.stringify(output.body).includes('cus_fixture'));
  const config = JSON.parse(await readFile(new URL('../../vercel.json', import.meta.url), 'utf8'));
  const fallback = config.rewrites.findIndex(rule => rule.destination === '/index.html');
  for (const [path, op] of [['account-deletion-check','deletion-check'],['account-delete','delete']]) {
    const index = config.rewrites.findIndex(rule => rule.source === `/api/${path}`);
    assert.ok(index >= 0 && index < fallback);
    assert.equal(config.rewrites[index].destination, `/api/account?op=${op}`);
  }
});

test('preflight, missing authentication, throttling and email mismatches never start cleanup', async () => {
  const noAuth = fixture({ requireUser: async (_req, res) => { res.status(401).json({}); return null; } });
  assert.equal((await send(noAuth.handler,'delete',undefined,'OPTIONS')).status,200);
  assert.equal((await send(noAuth.handler)).status,401);
  assert.deepEqual(noAuth.trace,[]);
  const limited = fixture({ rateLimit: async () => ({ ok: false, status: 429, retryAfterSeconds: 40 }) });
  assert.equal((await send(limited.handler)).status,429);
  assert.deepEqual(limited.trace,[]);
  const normal = fixture();
  assert.equal((await send(normal.handler,'delete',{ ...requestBody, email:'other@example.test' })).body.code,'email_mismatch');
  assert.deepEqual(normal.trace,[]);
  assert.deepEqual([normal.limits[0].max,normal.limits[0].windowMs,normal.limits[0].strictShared], [3,3_600_000,true]);
});

test('support-only and stale consent have no Stripe or Auth side effects', async () => {
  for (const info of [{ code:'support', supportReason:'shared_contributions' }, { code:'scope_changed' }]) {
    const { handler, trace } = fixture({ scope: info, billing: paidBilling });
    const output = await send(handler);
    assert.equal(output.status,409);
    assert.equal(output.body.code, info.code);
    assert.deepEqual(trace,['begin']);
  }
});

test('Stripe interruption is retryable and occurs before Auth deletion', async () => {
  const { handler, trace } = fixture({ billing:paidBilling, failCancel:true });
  const output = await send(handler);
  assert.equal(output.body.code,'retry');
  assert.equal(output.body.stage,'started');
  assert.deepEqual(trace,['begin','stripe-read','stripe-cancel','release']);
  assert.equal((await send(handler)).body.code,'deleted');
});

test('Stripe success with lost progress is reconciled without cancelling twice', async () => {
  const { handler, trace } = fixture({ billing:paidBilling, failMark:true });
  assert.equal((await send(handler)).body.code,'retry');
  assert.equal((await send(handler)).body.code,'deleted');
  assert.equal(trace.filter(value => value === 'stripe-read').length,2);
  assert.equal(trace.filter(value => value === 'stripe-cancel').length,1);
});

test('verified billing survives Auth failure and a lost Auth acknowledgment is confirmed by readback', async () => {
  const { handler, trace } = fixture({ billing:paidBilling, preventDelete:true, loseDeleteResponse:true });
  assert.equal((await send(handler)).body.stage,'billing_verified');
  assert.equal((await send(handler)).body.code,'deleted');
  assert.equal(trace.filter(value => value === 'auth-delete').length,2);
  assert.equal(trace.filter(value => value === 'stripe-read').length,1);
});

test('a missing completion receipt cannot be reported as success', async () => {
  const { handler } = fixture({ loseReceipt:true });
  assert.equal((await send(handler)).body.code,'retry');
});

test('foreign or ambiguous Stripe customer data routes to support without cancellation', async () => {
  const { handler, trace, mockStripe } = fixture({ billing:paidBilling });
  mockStripe.subscriptions.list = async () => ({ data:[{ id:'sub_unrelated', status:'active' }], has_more:false });
  const result = await send(handler);
  assert.equal(result.body.supportReason,'billing_review');
  assert.deepEqual(trace,['begin','stripe-read','release']);
});

test('a lost Checkout expiry response is reconciled without expiring the session twice', async () => {
  const { handler, trace, mockStripe } = fixture({
    billing: { ...emptyBilling, checkouts: [{ session:'cs_fixture', customer:null }] },
  });
  let status = 'open';
  mockStripe.checkout = { sessions: {
    retrieve: async id => ({ id, status, client_reference_id:user.id, metadata:{ supabase_user_id:user.id } }),
    expire: async () => {
      trace.push('stripe-expire');
      status = 'expired';
      throw new Error('acknowledgment lost');
    },
  } };
  assert.equal((await send(handler)).body.code,'retry');
  assert.equal(trace.includes('auth-delete'),false);
  assert.equal((await send(handler)).body.code,'deleted');
  assert.equal(trace.filter(value => value === 'stripe-expire').length,1);
});

test('a Checkout completed during expiration is reconciled as a new subscription on retry', async () => {
  const { handler, trace, mockStripe } = fixture({
    billing: { ...emptyBilling, checkouts: [{ session:'cs_fixture', customer:null }] },
  });
  let complete = false;
  mockStripe.checkout = { sessions: {
    retrieve: async id => ({ id, status:complete ? 'complete' : 'open',
      customer:complete ? 'cus_fixture' : null, subscription:complete ? 'sub_fixture' : null,
      client_reference_id:user.id, metadata:{ supabase_user_id:user.id } }),
    expire: async () => {
      complete = true;
      throw new Error('checkout completed before expiration');
    },
  } };
  assert.equal((await send(handler)).body.code,'retry');
  assert.equal(trace.includes('auth-delete'),false);
  assert.equal((await send(handler)).body.code,'deleted');
  assert.equal(trace.filter(value => value === 'stripe-cancel').length,1);
});
