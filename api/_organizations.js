import { applyApiCors, getAdminSupabase, requireAuthenticatedUser } from './_auth.js';
import { hasVerifiedInviteEmail } from './_projectMembersAcceptPending.js';
import { logServerError, recordServerMetric } from './_observability.js';
import { checkRateLimit, getClientIp, sendRateLimitResponse } from './_rateLimit.js';

export const ORGANIZATION_OPERATIONS = Object.freeze([
  'create', 'update', 'invite', 'invite-revoke', 'accept-invites', 'member-role', 'member-remove', 'assign-project',
]);
const ROLES = ['owner', 'admin', 'member', 'viewer'];
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CONFLICTS = ['seat_limit', 'last_owner', 'already_invited', 'already_member', 'project_already_assigned',
  'household_project', 'shared_project', 'linked_plan_tasks', 'project_limit', 'project_task_limit',
  'organization_has_projects', 'organization_has_members', 'organization_has_billing', 'deletion_in_progress', 'conflict'];
const RESULT_STATUS = Object.freeze({
  ok: 200, forbidden: 403, email_not_verified: 403, not_found: 404, invalid_request: 400,
  ...Object.fromEntries(CONFLICTS.map(code => [code, 409])),
});

function buildOrganizationInput(op, body) {
  if (op === 'accept-invites') return {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const organizationId = op === 'assign-project' ? body.targetOrgId : body.organizationId;
  if (op !== 'create' && (typeof organizationId !== 'string' || !UUID.test(organizationId))) return null;
  if (op === 'create' || op === 'update') {
    if (op === 'update' && body.delete === true) return { organizationId, delete: true };
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 120 || /\p{Cc}/u.test(name)) return null;
    return op === 'create' ? { name } : { organizationId, name };
  }
  if (op === 'invite') {
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (email.length > 320 || !EMAIL.test(email) || !ROLES.includes(body.role)) return null;
    return { organizationId, email, role: body.role };
  }
  if (op === 'invite-revoke') {
    if (typeof body.inviteId !== 'string' || !UUID.test(body.inviteId)) return null;
    return { organizationId, inviteId: body.inviteId };
  }
  if (op === 'assign-project') {
    if (typeof body.projectId !== 'string' || !UUID.test(body.projectId)) return null;
    return { organizationId, projectId: body.projectId };
  }
  if (typeof body.userId !== 'string' || !UUID.test(body.userId)) return null;
  if (op === 'member-remove') return { organizationId, userId: body.userId };
  return ROLES.includes(body.role) ? { organizationId, userId: body.userId, role: body.role } : null;
}

export function createOrganizationHandler({
  requireUser = requireAuthenticatedUser,
  rateLimit = checkRateLimit,
  getAdmin = getAdminSupabase,
  logError = logServerError,
  metric = recordServerMetric,
} = {}) {
  return async function handleOrganization(req, res, op) {
    applyApiCors(req, res);
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') return res.status(200).end();
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST, OPTIONS');
      return res.status(405).json({ code: 'method_not_allowed' });
    }

    const route = `/api/organizations-${op}`;
    const started = Date.now();
    const respond = (status, data) => {
      metric('organizations.duration_ms', Date.now() - started, { op, status });
      return res.status(status).json(data);
    };
    try {
      const user = await requireUser(req, res);
      if (!user) return;
      const limit = await rateLimit({
        key: `organization:${op}:${user.id}:${getClientIp(req)}`,
        max: op === 'create' ? 5 : 30,
        windowMs: 5 * 60_000,
        strictShared: true,
      });
      if (!limit.ok) {
        metric('organizations.blocked', 1, { op, status: limit.status ?? 429 });
        return sendRateLimitResponse(res, limit, 'Too many organisation requests. Please try again later.');
      }

      if (op === 'accept-invites' && !hasVerifiedInviteEmail(user)) return respond(403, { code: 'email_not_verified' });
      const input = buildOrganizationInput(op, req.body);
      if (!input) return respond(400, { code: 'invalid_request' });
      const requestId = op === 'accept-invites' ? undefined : req.body?.requestId;
      if (requestId !== undefined && (typeof requestId !== 'string' || !UUID.test(requestId))) {
        return respond(400, { code: 'invalid_request' });
      }

      const admin = getAdmin();
      if (!admin) return respond(503, { code: 'unavailable' });
      const args = { target_user: user.id, operation: op, input };
      const { data, error } = requestId
        ? await admin.rpc('manage_organization_save_v1', { ...args, request_id: requestId })
        : await admin.rpc('manage_organization_v1', args);
      if (error?.code === '23514' && error.message === 'ORGANIZATION_LAST_OWNER_REQUIRED') {
        return respond(409, { code: 'last_owner' });
      }
      if (error || !Object.hasOwn(RESULT_STATUS, data?.code)) throw new Error('Organisation operation failed.');
      return respond(RESULT_STATUS[data.code], data);
    } catch {
      logError({ event: 'organizations.operation_failed', route, status: 503, durationMs: Date.now() - started });
      return respond(503, { code: 'unavailable' });
    }
  };
}

export default createOrganizationHandler();
