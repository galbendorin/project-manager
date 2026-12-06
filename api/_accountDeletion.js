import Stripe from 'stripe';
import { applyApiCors, getAdminSupabase, requireAuthenticatedUser } from './_auth.js';
import { logServerError, recordServerMetric } from './_observability.js';
import { checkRateLimit, getClientIp, sendRateLimitResponse } from './_rateLimit.js';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SCOPE = /^[0-9a-f]{64}$/;
const TERMINAL_SUBSCRIPTIONS = new Set(['canceled', 'incomplete_expired']);
const objectId = value => typeof value === 'string' ? value : value?.id;
const isMissingAuthUser = error => error?.status === 404 && error?.code === 'user_not_found';

class BillingReviewRequired extends Error {}

export async function settleAccountBilling(stripe, billing, userId) {
  const customers = new Set([billing.customer].filter(Boolean));
  const subscriptions = new Set(billing.subscriptions.filter(Boolean));
  if (billing.uncertain || billing.checkouts.length > 25) throw new BillingReviewRequired();
  if (!customers.size && !subscriptions.size && !billing.checkouts.length) return;
  if (!stripe) throw new Error('Stripe is unavailable.');

  const confirmedSessions = [];
  for (const record of billing.checkouts) {
    if (!record.session) throw new BillingReviewRequired();
    const session = await stripe.checkout.sessions.retrieve(record.session);
    if (session.id !== record.session || session.client_reference_id !== userId || session.metadata?.supabase_user_id !== userId
      || (record.customer && objectId(session.customer) !== record.customer)
      || !['open', 'complete', 'expired'].includes(session.status)) throw new BillingReviewRequired();
    confirmedSessions.push(session);
  }

  // Establish ownership before expiring anything. A lost acknowledgement is
  // reconciled from Stripe on the next attempt.
  const addSessionBilling = session => {
    if (objectId(session.customer)) customers.add(objectId(session.customer));
    if (objectId(session.subscription)) subscriptions.add(objectId(session.subscription));
  };
  confirmedSessions.forEach(addSessionBilling);

  const readSubscriptions = async () => {
    const confirmed = new Map();
    for (const id of subscriptions) {
      const subscription = await stripe.subscriptions.retrieve(id);
      const owner = subscription.metadata?.supabase_user_id;
      const customer = objectId(subscription.customer);
      if (subscription.id !== id || !customer || (owner && owner !== userId)
        || (!customers.has(customer) && owner !== userId)) throw new BillingReviewRequired();
      customers.add(customer);
      confirmed.set(id, subscription.status);
    }
    for (const customer of customers) {
      const page = await stripe.subscriptions.list({ customer, status: 'all', limit: 100 });
      if (page.has_more) throw new BillingReviewRequired();
      for (const subscription of page.data) {
        if (TERMINAL_SUBSCRIPTIONS.has(subscription.status)) continue;
        if (objectId(subscription.customer) !== customer
          || (subscription.metadata?.supabase_user_id && subscription.metadata.supabase_user_id !== userId)
          || (!subscriptions.has(subscription.id) && subscription.metadata?.supabase_user_id !== userId)) {
          throw new BillingReviewRequired();
        }
        confirmed.set(subscription.id, subscription.status);
      }
    }
    return confirmed;
  };

  let confirmed = await readSubscriptions();
  let expiredCheckout = false;
  for (const session of confirmedSessions) {
    if (session.status === 'open') {
      const expired = await stripe.checkout.sessions.expire(session.id);
      if (expired.id !== session.id || expired.status !== 'expired') throw new Error('Checkout expiration is unconfirmed.');
      expiredCheckout = true;
    }
  }
  // An open checkout can finish while billing is being read. A failed
  // expiration stops the attempt; retry discovers the completed subscription.
  if (expiredCheckout) confirmed = await readSubscriptions();

  for (const [id, status] of confirmed) {
    if (TERMINAL_SUBSCRIPTIONS.has(status)) continue;
    const canceled = await stripe.subscriptions.cancel(id, { invoice_now: false, prorate: false });
    if (canceled.id !== id || canceled.status !== 'canceled') throw new Error('Subscription cancellation is unconfirmed.');
  }
}

const defaultStripe = () => process.env.STRIPE_SECRET_KEY
  ? new Stripe(process.env.STRIPE_SECRET_KEY, { timeout: 8_000, maxNetworkRetries: 0 })
  : null;

function clientSummary(result) {
  return {
    code: result.code,
    scopeToken: result.scopeToken ?? null,
    sharedSpaces: result.sharedSpaces ?? [],
    subscriptionStatus: result.subscriptionStatus ?? null,
    stage: result.stage ?? 'none',
    reference: result.reference ?? null,
    supportReason: result.supportReason ?? null,
  };
}

const responseStatus = {
  email_mismatch: 400,
  invalid_request: 400,
  account_unavailable: 401,
  support: 409,
  busy: 409,
  scope_changed: 409,
};

export function createAccountDeletionHandler({
  requireUser = requireAuthenticatedUser,
  rateLimit = checkRateLimit,
  getAdmin = getAdminSupabase,
  getStripe = defaultStripe,
  isDisabled = () => process.env.ACCOUNT_DELETION_ENABLED !== 'true',
  logError = logServerError,
  metric = recordServerMetric,
} = {}) {
  return async function handleAccountDeletion(req, res, operation) {
    const checkOnly = operation === 'deletion-check';
    const route = checkOnly ? '/api/account-deletion-check' : '/api/account-delete';
    applyApiCors(req, res);
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') return res.status(200).end();
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST, OPTIONS');
      return res.status(405).json({ code: 'method_not_allowed' });
    }

    const started = Date.now();
    let current;
    let manage;
    try {
      const user = await requireUser(req, res);
      if (!user) return;
      const limit = await rateLimit({
        key: `account-${operation}:${user.id}:${getClientIp(req)}`,
        max: checkOnly ? 10 : 3,
        windowMs: checkOnly ? 5 * 60_000 : 60 * 60_000,
        strictShared: true,
      });
      if (!limit.ok) return sendRateLimitResponse(res, limit, 'Too many requests. Please try again later.');
      if (isDisabled()) return res.status(503).json({ code: 'paused' });
      const admin = getAdmin();
      if (!admin) return res.status(503).json({ code: 'unavailable' });
      manage = async (action, fields = {}) => {
        const { data, error } = await admin.rpc('manage_account_deletion_v1', {
          target_user: user.id, operation: action, ...fields,
        });
        if (error || typeof data?.code !== 'string') throw new Error('Deletion state is unavailable.');
        return data;
      };

      if (checkOnly) {
        const result = await manage('inspect');
        const organizationBlocker = result.supportReason === 'organization_last_owner';
        const status = result.code === 'support' && !organizationBlocker ? 200 : responseStatus[result.code] ?? 200;
        return res.status(status).json(clientSummary(result));
      }

      const { email, scopeToken, acknowledgeShared, reference } = req.body || {};
      if (typeof email !== 'string' || email.length > 320
        || typeof scopeToken !== 'string' || !SCOPE.test(scopeToken)
        || typeof reference !== 'string' || !UUID.test(reference)) {
        return res.status(400).json({ code: 'invalid_request' });
      }
      if (!user.email || user.email.trim().toLowerCase() !== email.trim().toLowerCase()) {
        return res.status(400).json({ code: 'email_mismatch' });
      }

      current = await manage('begin', {
        confirmed_email: email, expected_scope: scopeToken,
        acknowledge_shared: acknowledgeShared === true, request_reference: reference,
      });
      if (current.code !== 'started') {
        return res.status(responseStatus[current.code] ?? 503).json(clientSummary(current));
      }
      if (current.stage !== 'billing_verified') {
        await settleAccountBilling(getStripe(), current.billing, user.id);
        const result = await manage('mark_billing', { attempt: current.attemptId });
        if (result.code !== 'billing_verified') throw new Error('Billing progress was not confirmed.');
        current.stage = 'billing_verified';
      }

      // A lost or generic GoTrue response is ambiguous. Only the committed
      // receipt plus an explicit absent-user response count as confirmation.
      try { await admin.auth.admin.deleteUser(user.id, false); } catch { /* Read back below. */ }
      const [{ data: receipt, error: receiptError }, auth] = await Promise.all([
        admin.from('account_deletion_requests').select('completed_at')
          .eq('reference', current.reference).is('user_id', null).maybeSingle(),
        admin.auth.admin.getUserById(user.id),
      ]);
      if (receiptError) throw new Error('Deletion receipt is unavailable.');
      if (receipt?.completed_at && isMissingAuthUser(auth.error)) {
        metric('account_deletion.completed', 1);
        return res.status(200).json({ code: 'deleted', reference: current.reference });
      }
      if (auth.data?.user) {
        const latest = await manage('inspect');
        if (latest.code === 'support') return res.status(409).json(clientSummary(latest));
        if (latest.scopeToken && latest.scopeToken !== current.scopeToken) {
          return res.status(409).json(clientSummary({ ...latest, code: 'scope_changed' }));
        }
      }
      throw new Error('Auth deletion is unconfirmed.');
    } catch (error) {
      if (current && (error instanceof BillingReviewRequired || error?.code === 'resource_missing')) {
        return res.status(409).json({ ...clientSummary(current), code: 'support', supportReason: 'billing_review' });
      }
      logError({ event: 'account_deletion.interrupted', route, status: 503, durationMs: Date.now() - started });
      metric('account_deletion.interrupted', 1, { operation });
      return res.status(503).json({
        code: current?.attemptId ? 'retry' : 'unavailable',
        stage: current?.stage ?? 'none',
        reference: current?.reference ?? null,
      });
    } finally {
      if (current?.attemptId) {
        try {
          await manage('release', { attempt: current.attemptId });
        } catch {
          logError({ event: 'account_deletion.release_unconfirmed', route, status: 503 });
        }
      }
    }
  };
}

export default createAccountDeletionHandler();
