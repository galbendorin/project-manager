import {
  DEFAULT_TASK_REMINDER_TIMEZONE,
  buildReminderIsoFromLocalInputs,
  resolveReminderTimeZone,
} from '../src/utils/taskReminders.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const VALID_RECURRENCE_TYPES = new Set(['weekdays', 'weekly', 'monthly', 'yearly']);
const WRITABLE_ORG_ROLES = new Set(['owner', 'admin', 'member']);
const WRITABLE_PROJECT_ROLES = new Set(['owner', 'admin', 'editor', 'member']);

const isShoppingListProjectName = (name = '') => String(name || '').trim().toLowerCase() === 'shopping list';

const isValidIsoDateOnly = (value) => {
  const match = ISO_DATE_PATTERN.exec(String(value || '').trim());
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};

const isValidIsoTimestamp = (value) => {
  const raw = String(value || '').trim();
  if (!raw || !raw.includes('T')) return false;
  const parsed = new Date(raw);
  return !Number.isNaN(parsed.getTime());
};

const mapExternalTask = (row = {}, projectNameById = new Map()) => ({
  id: row.id,
  projectId: row.project_id || null,
  projectName: row.project_id ? (projectNameById.get(row.project_id) || 'Project') : 'Other / no project',
  title: row.title || '',
  description: row.description || '',
  dueDate: row.due_date || null,
  status: row.status === 'Done' ? 'Done' : 'Open',
  recurrence: row.recurrence || null,
  remindAt: row.remind_at || null,
  reminderTimezone: row.reminder_timezone || null,
  reminderSentAt: row.reminder_sent_at || null,
  createdAt: row.created_at || null,
  updatedAt: row.updated_at || null,
  completedAt: row.completed_at || null,
});

const loadProjectRoleMaps = async (supabase, userId) => {
  const [ownedRes, sharedRes, orgMemberRes] = await Promise.all([
    supabase
      .from('projects')
      .select('id, name, user_id, organization_id')
      .eq('user_id', userId),
    supabase
      .from('project_members')
      .select('project_id, user_id, role')
      .eq('user_id', userId),
    supabase
      .from('organization_members')
      .select('organization_id, user_id, role')
      .eq('user_id', userId),
  ]);

  if (ownedRes.error) {
    throw new Error(`Unable to load owned projects: ${ownedRes.error.message || 'unknown'}`);
  }
  if (sharedRes.error) {
    throw new Error(`Unable to load shared project memberships: ${sharedRes.error.message || 'unknown'}`);
  }
  if (orgMemberRes.error) {
    throw new Error(`Unable to load organization memberships: ${orgMemberRes.error.message || 'unknown'}`);
  }

  const orgRoleById = new Map();
  for (const membership of orgMemberRes.data || []) {
    if (membership?.organization_id) {
      orgRoleById.set(membership.organization_id, String(membership.role || '').toLowerCase());
    }
  }

  const orgIds = [...orgRoleById.keys()];
  const orgProjects = [];
  if (orgIds.length > 0) {
    const orgProjectsRes = await supabase
      .from('projects')
      .select('id, name, user_id, organization_id')
      .in('organization_id', orgIds);
    if (orgProjectsRes.error) {
      throw new Error(`Unable to load organization projects: ${orgProjectsRes.error.message || 'unknown'}`);
    }
    for (const proj of orgProjectsRes.data || []) {
      if (proj?.organization_id && orgRoleById.has(proj.organization_id)) {
        orgProjects.push(proj);
      }
    }
  }

  const sharedRoleByProjectId = new Map();
  for (const membership of sharedRes.data || []) {
    if (membership?.project_id) {
      sharedRoleByProjectId.set(membership.project_id, String(membership.role || 'editor').toLowerCase());
    }
  }

  const sharedProjectIds = [...sharedRoleByProjectId.keys()];
  const sharedProjects = [];
  if (sharedProjectIds.length > 0) {
    const sharedProjectsRes = await supabase
      .from('projects')
      .select('id, name, user_id, organization_id')
      .in('id', sharedProjectIds);
    if (sharedProjectsRes.error) {
      throw new Error(`Unable to load shared projects: ${sharedProjectsRes.error.message || 'unknown'}`);
    }
    for (const proj of sharedProjectsRes.data || []) {
      sharedProjects.push(proj);
    }
  }

  const projectMap = new Map();
  const registerProject = (proj) => {
    if (!proj?.id) return;
    if (isShoppingListProjectName(proj.name)) return;
    if (proj.organization_id) {
      const orgRole = orgRoleById.get(proj.organization_id);
      if (!orgRole) return;
      projectMap.set(proj.id, {
        id: proj.id,
        name: proj.name || 'Untitled project',
        organizationId: proj.organization_id,
        role: orgRole,
        canWrite: WRITABLE_ORG_ROLES.has(orgRole),
      });
      return;
    }
    if (proj.user_id === userId) {
      projectMap.set(proj.id, {
        id: proj.id,
        name: proj.name || 'Untitled project',
        organizationId: null,
        role: 'owner',
        canWrite: true,
      });
      return;
    }
    const sharedRole = sharedRoleByProjectId.get(proj.id);
    if (sharedRole) {
      projectMap.set(proj.id, {
        id: proj.id,
        name: proj.name || 'Untitled project',
        organizationId: null,
        role: sharedRole,
        canWrite: WRITABLE_PROJECT_ROLES.has(sharedRole),
      });
    }
  };

  for (const proj of ownedRes.data || []) registerProject(proj);
  for (const proj of sharedProjects) registerProject(proj);
  for (const proj of orgProjects) registerProject(proj);

  return projectMap;
};

export const listAccessibleProjects = async (supabase, userId) => {
  const projectMap = await loadProjectRoleMaps(supabase, userId);
  return [...projectMap.values()].sort((a, b) => a.name.localeCompare(b.name));
};

export const verifyProjectAccess = async (supabase, userId, projectId, { requireWrite = false } = {}) => {
  if (!projectId) {
    return { ok: true, project: null };
  }
  if (!UUID_PATTERN.test(String(projectId).trim())) {
    return { ok: false, status: 400, error: 'Invalid projectId format.' };
  }
  const normalizedId = String(projectId).trim();
  const projectMap = await loadProjectRoleMaps(supabase, userId);
  const project = projectMap.get(normalizedId);
  if (!project) {
    return { ok: false, status: 403, error: 'You do not have access to this project.' };
  }
  if (requireWrite && !project.canWrite) {
    return { ok: false, status: 403, error: 'Read-only access cannot modify tasks in this project.' };
  }
  return { ok: true, project };
};

const hasProjectPlanLink = (row) => Boolean(row?.meta && typeof row.meta === 'object' && row.meta.projectPlanLink);

export const listExternalTasks = async (supabase, userId, {
  projectId = null,
  status = 'Open',
  onlyReminders = false,
  limit = 50,
} = {}) => {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 100));
  const fetchLimit = Math.min(safeLimit + 50, 200);
  const normalizedStatus = status === 'Done' ? 'Done' : status === 'all' ? 'all' : 'Open';
  const projectMap = await loadProjectRoleMaps(supabase, userId);
  const projectNameById = new Map([...projectMap.values()].map((p) => [p.id, p.name]));

  if (projectId) {
    if (!UUID_PATTERN.test(String(projectId).trim())) {
      return { ok: false, status: 400, error: 'Invalid projectId format.' };
    }
    const normalizedId = String(projectId).trim();
    if (!projectMap.has(normalizedId)) {
      return { ok: false, status: 403, error: 'You do not have access to this project.' };
    }
  }

  let query = supabase
    .from('manual_todos')
    .select('id, user_id, project_id, title, description, due_date, status, recurrence, meta, remind_at, reminder_timezone, reminder_sent_at, created_at, updated_at, completed_at');

  if (projectId) {
    query = query.eq('project_id', String(projectId).trim());
  } else {
    const allowedProjectIds = [...projectMap.keys()];
    if (allowedProjectIds.length > 0) {
      query = query.or(`and(project_id.is.null,user_id.eq.${userId}),project_id.in.(${allowedProjectIds.join(',')})`);
    } else {
      query = query.is('project_id', null).eq('user_id', userId);
    }
  }

  if (normalizedStatus !== 'all') {
    query = query.eq('status', normalizedStatus);
  }
  if (onlyReminders) {
    query = query.not('remind_at', 'is', null);
  }

  const { data, error } = await query
    .order(onlyReminders ? 'remind_at' : 'created_at', { ascending: onlyReminders })
    .limit(fetchLimit);

  if (error) {
    return { ok: false, status: 500, error: 'Unable to load tasks.' };
  }

  const filtered = (data || [])
    .filter((row) => (
      !hasProjectPlanLink(row)
      && (!row.project_id ? row.user_id === userId : projectMap.has(row.project_id))
    ))
    .slice(0, safeLimit);

  return {
    ok: true,
    tasks: filtered.map((row) => mapExternalTask(row, projectNameById)),
  };
};

export const createExternalTask = async (supabase, userId, input = {}, { via = 'quick-capture' } = {}) => {
  const title = String(input.title || '').trim();
  if (!title || title.length > 280) {
    return { ok: false, status: 400, error: 'Task title must be between 1 and 280 characters.' };
  }

  const description = String(input.description || '').trim();
  if (description.length > 2000) {
    return { ok: false, status: 400, error: 'Description must be 2000 characters or fewer.' };
  }

  const projectId = input.projectId ? String(input.projectId).trim() : null;
  const projectAccess = await verifyProjectAccess(supabase, userId, projectId, { requireWrite: true });
  if (!projectAccess.ok) {
    return projectAccess;
  }

  const dueDate = input.dueDate ? String(input.dueDate).trim() : '';
  if (dueDate && !isValidIsoDateOnly(dueDate)) {
    return { ok: false, status: 400, error: 'dueDate must be a valid YYYY-MM-DD calendar date.' };
  }

  const reminderTimezone = resolveReminderTimeZone(input.reminderTimezone || input.timezone || DEFAULT_TASK_REMINDER_TIMEZONE);
  let remindAt = null;
  if (input.remindAt) {
    if (!isValidIsoTimestamp(input.remindAt)) {
      return { ok: false, status: 400, error: 'remindAt must be a valid ISO-8601 timestamp.' };
    }
    remindAt = new Date(input.remindAt).toISOString();
  } else if (input.reminderDate || input.reminderTime) {
    const built = buildReminderIsoFromLocalInputs(input.reminderDate, input.reminderTime, reminderTimezone);
    if (!built) {
      return { ok: false, status: 400, error: 'reminderDate (YYYY-MM-DD) and reminderTime (HH:MM) must both be valid.' };
    }
    remindAt = built;
  }

  let recurrence = null;
  if (input.recurrence) {
    const rawType = typeof input.recurrence === 'string'
      ? input.recurrence
      : input.recurrence?.type;
    const normalizedType = String(rawType || '').trim().toLowerCase();
    if (normalizedType && normalizedType !== 'none') {
      if (!VALID_RECURRENCE_TYPES.has(normalizedType)) {
        return { ok: false, status: 400, error: 'recurrence must be one of weekdays, weekly, monthly, or yearly.' };
      }
      recurrence = { type: normalizedType, interval: 1 };
    }
  }

  const insertPayload = {
    user_id: userId,
    project_id: projectAccess.project ? projectAccess.project.id : null,
    title,
    description,
    due_date: dueDate || null,
    owner_text: '',
    assignee_user_id: userId,
    status: 'Open',
    recurrence,
    remind_at: remindAt,
    reminder_timezone: remindAt ? reminderTimezone : null,
    reminder_sent_at: null,
    meta: { externalCaptureVia: via },
  };

  const { data: created, error } = await supabase
    .from('manual_todos')
    .insert(insertPayload)
    .select('id, user_id, project_id, title, description, due_date, status, recurrence, remind_at, reminder_timezone, reminder_sent_at, created_at, updated_at, completed_at')
    .single();

  if (error || !created) {
    return { ok: false, status: 500, error: 'Unable to create task.' };
  }

  const projectNameById = new Map();
  if (projectAccess.project) {
    projectNameById.set(projectAccess.project.id, projectAccess.project.name);
  }
  return {
    ok: true,
    task: mapExternalTask(created, projectNameById),
  };
};

export const completeExternalTask = async (supabase, userId, todoId) => {
  const normalizedId = String(todoId || '').trim();
  if (!UUID_PATTERN.test(normalizedId)) {
    return { ok: false, status: 400, error: 'Valid task id is required.' };
  }

  const { data: existing, error: loadError } = await supabase
    .from('manual_todos')
    .select('id, user_id, project_id, title, status, recurrence, meta, completed_at')
    .eq('id', normalizedId)
    .maybeSingle();

  if (loadError) {
    return { ok: false, status: 500, error: 'Unable to load task.' };
  }
  if (!existing) {
    return { ok: false, status: 404, error: 'Task not found.' };
  }

  const projectNameById = new Map();
  if (!existing.project_id) {
    if (existing.user_id !== userId) {
      return { ok: false, status: 403, error: 'You do not have permission to complete this task.' };
    }
  } else {
    const access = await verifyProjectAccess(supabase, userId, existing.project_id, { requireWrite: true });
    if (!access.ok) {
      return { ok: false, status: 403, error: access.error };
    }
    if (access.project) {
      projectNameById.set(access.project.id, access.project.name);
    }
  }

  if (hasProjectPlanLink(existing)) {
    return {
      ok: false,
      status: 409,
      error: 'Promoted project-plan tasks must be updated in PM Workspace.',
    };
  }

  if (existing.recurrence && existing.status !== 'Done') {
    return {
      ok: false,
      status: 409,
      error: 'Recurring tasks must be completed in PM Workspace so the next occurrence is generated atomically.',
    };
  }

  const nowIso = new Date().toISOString();
  const { data: updated, error: updateError } = await supabase
    .from('manual_todos')
    .update({
      status: 'Done',
      completed_at: existing.completed_at || nowIso,
      updated_at: nowIso,
    })
    .eq('id', normalizedId)
    .select('id, user_id, project_id, title, description, due_date, status, recurrence, remind_at, reminder_timezone, reminder_sent_at, created_at, updated_at, completed_at')
    .single();

  if (updateError || !updated) {
    return { ok: false, status: 500, error: 'Unable to complete task.' };
  }

  return { ok: true, task: mapExternalTask(updated, projectNameById) };
};
