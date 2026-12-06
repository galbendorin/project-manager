export const ORGANIZATION_ROLE_LABELS = Object.freeze({
  owner: 'Owner', admin: 'Admin', member: 'Member', viewer: 'Viewer',
});

export const canManageOrganization = role => role === 'owner' || role === 'admin';

export function getOrganizationRoleOptions(actorRole) {
  if (actorRole === 'owner') return ['admin', 'member', 'viewer', 'owner'];
  return actorRole === 'admin' ? ['admin', 'member', 'viewer'] : [];
}

export function getOrganizationMemberActions(actorRole, memberRole, ownerCount) {
  const lastOwner = memberRole === 'owner' && ownerCount <= 1;
  const canManage = canManageOrganization(actorRole) && (memberRole !== 'owner' || actorRole === 'owner');
  return { lastOwner, canChangeRole: canManage && !lastOwner, canRemove: canManage && !lastOwner };
}

export function filterWorkspaceProjects(projects, organizationId = null) {
  return projects.filter(project => (project.organization_id ?? null) === organizationId);
}

export function getMovablePersonalProjects(projects, userId) {
  return filterWorkspaceProjects(projects).filter(project => {
    const name = String(project.name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
    return project.user_id === userId && !project.is_demo && name !== 'shopping list'
      && !project.project_members?.length;
  }).sort((left, right) => String(left.name ?? '').localeCompare(String(right.name ?? '')));
}

export function isPendingOrganizationInvite(invite, now = Date.now()) {
  return !invite.accepted_at && !invite.revoked_at
    && (!invite.expires_at || Date.parse(invite.expires_at) > now);
}

const ORGANIZATION_ERRORS = {
  unavailable: 'Organisation settings are temporarily unavailable. Try again shortly.',
  unauthorized: 'Sign back in to manage this organisation.',
  forbidden: 'You no longer have permission to make this change.',
  not_found: 'This item is no longer available. Review the updated list.',
  invalid_request: 'Check the details and try again.',
  rate_limited: 'Too many requests. Wait a moment and try again.',
  seat_limit: 'All seats are in use or reserved by pending invitations.',
  already_member: 'That person is already a member.',
  already_invited: 'That email already has a pending invitation.',
  last_owner: 'This person is the only owner. Promote another member to owner first.',
  household_project: 'Shopping and household projects stay in Personal.',
  shared_project: 'This project has existing access or linked records that would be affected by a move.',
  linked_plan_tasks: 'Return linked tasks to their original source before moving this project.',
  project_already_assigned: 'This project already belongs to an organisation.',
  project_limit: 'This organisation has reached its project limit.',
  project_task_limit: 'This project exceeds the task limit for this organisation’s plan.',
  organization_has_projects: 'This organisation still has projects. Contact Privacy Requests for help if you need to preserve or transfer them.',
  organization_has_members: 'Other members still have access. Hand over ownership before deleting your account.',
  organization_has_billing: 'This organisation has billing records. Contact Privacy Requests for help closing it.',
  deletion_in_progress: 'An account deletion is pending. Wait for the current attempt to finish before handing over or closing this organisation.',
  conflict: 'Something changed while saving. Review the latest details and try again.',
};

export const getOrganizationErrorMessage = code => Object.hasOwn(ORGANIZATION_ERRORS, code)
  ? ORGANIZATION_ERRORS[code] : ORGANIZATION_ERRORS.unavailable;

const pendingCreates = new Map();
const REQUEST_UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export async function prepareOrganizationSave(userId, operation, input) {
  if (operation !== 'create') return { requestId: globalThis.crypto.randomUUID() };

  // Preserve unconfirmed creates across modal close and reload. The storage
  // key contains a digest rather than the account ID or organisation name.
  const bytes = new TextEncoder().encode(JSON.stringify([userId, input.name.trim()]));
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
  const hash = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  const createKey = `pmw:organization-create-retry:v1:${hash}`;
  let requestId = pendingCreates.get(createKey);
  try {
    requestId = globalThis.localStorage.getItem(createKey) ?? requestId;
  } catch {
    // Storage can be unavailable even though this tab is still active.
  }
  if (!REQUEST_UUID.test(requestId ?? '')) {
    requestId = globalThis.crypto.randomUUID();
    try {
      globalThis.localStorage.setItem(createKey, requestId);
    } catch {
      pendingCreates.set(createKey, requestId);
    }
  }
  return { requestId, createKey };
}

export function finishOrganizationSave({ createKey, requestId }) {
  if (!createKey) return;
  if (pendingCreates.get(createKey) === requestId) pendingCreates.delete(createKey);
  try {
    if (globalThis.localStorage.getItem(createKey) === requestId) globalThis.localStorage.removeItem(createKey);
  } catch {
    // A storage restriction leaves the in-memory fallback available.
  }
}

export function advanceClosedOrganizationCreate(attempt, result) {
  const { createKey, requestId } = attempt;
  const nextId = result.nextCreateRequestId;
  if (!createKey || result.code !== 'not_found' || typeof nextId !== 'string'
    || !REQUEST_UUID.test(nextId) || nextId === requestId) return null;

  // Keep a newer attempt from another tab, and persist the replacement before
  // sending it so its acknowledgement can also be lost safely.
  let current = pendingCreates.get(createKey);
  try {
    current = globalThis.localStorage.getItem(createKey) ?? current;
  } catch {
    // Use the tab's in-memory attempt when browser storage is unavailable.
  }
  if (current && current !== requestId && current !== nextId) return null;
  try {
    globalThis.localStorage.setItem(createKey, nextId);
    pendingCreates.delete(createKey);
  } catch {
    pendingCreates.set(createKey, nextId);
  }
  return { createKey, requestId: nextId };
}

export async function requestOrganizationOperation(supabase, userId, operation, input = {}, signal) {
  try {
    const { data } = await supabase.auth.getSession();
    const session = data?.session;
    if (signal?.aborted) return { code: 'aborted' };
    if (!session?.access_token || session.user?.id !== userId) return { code: 'unauthorized' };
    const response = await fetch(`/api/organizations-${operation}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify(input),
      signal,
    });
    const result = await response.json().catch(() => null);
    if (signal?.aborted) return { code: 'aborted' };
    if (response.status === 401) return { code: 'unauthorized' };
    if (response.status === 429) return { code: 'rate_limited' };
    if (!result?.code || (!response.ok && result.code === 'ok')) return { code: 'unavailable' };
    return result;
  } catch {
    return { code: signal?.aborted ? 'aborted' : 'unavailable' };
  }
}
