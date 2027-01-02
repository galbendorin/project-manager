import { getAdminSupabase } from './_auth.js';
import { logServerError } from './_observability.js';
import {
  deactivatePushSubscription,
  isWebPushConfigured,
  sendWebPushNotification,
} from './_webPush.js';
import {
  DEFAULT_TASK_REMINDER_WINDOW_MINUTES,
  advanceRecurringReminderIso,
  isTaskReminderDue,
  normalizeTaskRecurrence,
} from '../src/utils/taskReminders.js';

const PERMANENT_PUSH_FAILURE_CODES = new Set([404, 410]);
const DEFAULT_PAGE_SIZE = 500;
const DEFAULT_ID_CHUNK_SIZE = 200;
const DEFAULT_SENT_RECOVERY_GRACE_MINUTES = 5;
const REMINDER_COLUMNS = ['remind_at', 'reminder_timezone', 'reminder_sent_at'];
const TASK_REMINDER_SELECT = 'id, user_id, assignee_user_id, project_id, title, status, due_date, recurrence, remind_at, reminder_timezone, reminder_sent_at, updated_at';

const isMissingColumnError = (error, columnNames = []) => {
  const code = String(error?.code || '');
  const msg = `${error?.message || ''} ${error?.details || ''} ${error?.hint || ''}`.toLowerCase();
  if (!['42703', 'PGRST204'].includes(code) && !msg.includes('column') && !msg.includes('schema cache')) {
    return false;
  }
  return columnNames.some((column) => msg.includes(String(column || '').toLowerCase()));
};

const fetchAllPagedRows = async (buildQuery, { pageSize = DEFAULT_PAGE_SIZE, orderColumn = 'id' } = {}) => {
  const rows = [];
  let offset = 0;
  const orderColumns = Array.isArray(orderColumn) ? orderColumn : [orderColumn];

  while (true) {
    let query = buildQuery();
    const canOrder = typeof query?.order === 'function';
    const canRange = typeof query?.range === 'function';
    if (canOrder) {
      for (const col of orderColumns) {
        if (col) query = query.order(col, { ascending: true });
      }
    }
    if (canRange) {
      query = query.range(offset, offset + pageSize - 1);
    }

    const { data, error } = await query;
    if (error) {
      return { data: null, error };
    }

    const batch = data || [];
    rows.push(...batch);

    if (!canRange || batch.length < pageSize) {
      break;
    }
    offset += pageSize;
  }

  return { data: rows, error: null };
};

const fetchRowsByIdChunks = async (
  ids,
  buildChunkQuery,
  { chunkSize = DEFAULT_ID_CHUNK_SIZE, pageSize = DEFAULT_PAGE_SIZE, orderColumn = 'id' } = {},
) => {
  if (!ids.length) {
    return { data: [], error: null };
  }

  const rows = [];
  for (let index = 0; index < ids.length; index += chunkSize) {
    const chunk = ids.slice(index, index + chunkSize);
    const result = await fetchAllPagedRows(() => buildChunkQuery(chunk), {
      pageSize,
      orderColumn,
    });
    if (result.error) {
      return result;
    }
    rows.push(...result.data);
  }

  return { data: rows, error: null };
};

export const createTaskRemindersDispatcher = ({
  supabase = getAdminSupabase(),
  now = () => new Date(),
  windowMinutes = DEFAULT_TASK_REMINDER_WINDOW_MINUTES,
  sentRecoveryGraceMinutes = DEFAULT_SENT_RECOVERY_GRACE_MINUTES,
  pageSize = DEFAULT_PAGE_SIZE,
  idChunkSize = DEFAULT_ID_CHUNK_SIZE,
  isPushConfigured = isWebPushConfigured,
  sendPush = sendWebPushNotification,
  deactivatePush = deactivatePushSubscription,
} = {}) => async function dispatchTaskReminders() {
  if (!isPushConfigured()) {
    return {
      ok: false,
      skipped: 'push_not_configured',
      checked: 0,
      dueCount: 0,
      claimed: 0,
      sent: 0,
      failed: 0,
      deactivated: 0,
    };
  }

  if (!supabase) {
    return {
      ok: false,
      skipped: 'supabase_not_configured',
      checked: 0,
      dueCount: 0,
      claimed: 0,
      sent: 0,
      failed: 0,
      deactivated: 0,
    };
  }

  const currentNow = typeof now === 'function' ? now() : new Date(now);
  const currentNowIso = currentNow.toISOString();
  const graceMs = Math.max(1, Number(sentRecoveryGraceMinutes) || DEFAULT_SENT_RECOVERY_GRACE_MINUTES) * 60 * 1000;
  const sentRecoveryCutoffIso = new Date(currentNow.getTime() - graceMs).toISOString();

  const { data: candidates, error: loadError } = await fetchAllPagedRows(
    () => supabase
      .from('manual_todos')
      .select(TASK_REMINDER_SELECT)
      .eq('status', 'Open')
      .not('remind_at', 'is', null)
      .is('reminder_sent_at', null)
      .lte('remind_at', currentNowIso),
    { pageSize },
  );

  if (loadError) {
    if (isMissingColumnError(loadError, REMINDER_COLUMNS)) {
      return {
        ok: true,
        skipped: 'reminder_schema_unavailable',
        checked: 0,
        dueCount: 0,
        claimed: 0,
        sent: 0,
        failed: 0,
        deactivated: 0,
        rescheduled: 0,
        advancedStale: 0,
      };
    }
    throw new Error(`Failed to load task reminders: ${loadError.message || 'unknown error'}`);
  }

  const { data: sentRecurringCandidates, error: sentRecurringLoadError } = await fetchAllPagedRows(
    () => supabase
      .from('manual_todos')
      .select(TASK_REMINDER_SELECT)
      .eq('status', 'Open')
      .not('recurrence', 'is', null)
      .not('remind_at', 'is', null)
      .not('reminder_sent_at', 'is', null)
      .lte('reminder_sent_at', sentRecoveryCutoffIso)
      .lte('remind_at', currentNowIso),
    { pageSize },
  );

  if (sentRecurringLoadError) {
    if (isMissingColumnError(sentRecurringLoadError, REMINDER_COLUMNS)) {
      return {
        ok: true,
        skipped: 'reminder_schema_unavailable',
        checked: 0,
        dueCount: 0,
        claimed: 0,
        sent: 0,
        failed: 0,
        deactivated: 0,
        rescheduled: 0,
        advancedStale: 0,
      };
    }
    throw new Error(`Failed to load sent recurring task reminders: ${sentRecurringLoadError.message || 'unknown error'}`);
  }

  const candidateList = candidates || [];
  const dueEntries = [];
  const staleRecurringEntries = [];
  const sentRecurringEntries = [];
  let skippedStale = 0;

  for (const todo of candidateList) {
    const evaluation = isTaskReminderDue(todo, { now: currentNow, windowMinutes });
    const targetUserId = todo.assignee_user_id || todo.user_id;
    if (evaluation.due) {
      dueEntries.push({ todo, targetUserId });
    } else if (evaluation.reason === 'stale') {
      if (normalizeTaskRecurrence(todo.recurrence)) {
        staleRecurringEntries.push({ todo, targetUserId, mode: 'stale_unsent' });
      } else {
        skippedStale += 1;
      }
    }
  }

  for (const todo of (sentRecurringCandidates || [])) {
    if (!normalizeTaskRecurrence(todo.recurrence)) continue;
    sentRecurringEntries.push({
      todo,
      targetUserId: todo.assignee_user_id || todo.user_id,
      mode: 'already_sent',
    });
  }

  const fastForwardEntries = [...staleRecurringEntries, ...sentRecurringEntries];
  const allAccessEntries = [...dueEntries, ...fastForwardEntries];

  if (allAccessEntries.length === 0) {
    return {
      ok: true,
      checked: candidateList.length,
      dueCount: 0,
      claimed: 0,
      sent: 0,
      failed: 0,
      deactivated: 0,
      rescheduled: 0,
      advancedStale: 0,
      skippedStale,
      skippedNoSubscription: 0,
      skippedUnauthorized: 0,
      skippedRace: 0,
    };
  }

  const projectIds = [...new Set(allAccessEntries.map(({ todo }) => todo.project_id).filter(Boolean))];
  const projectById = new Map();
  const projectMembersByProject = new Map();
  const orgMembersByOrg = new Map();

  if (projectIds.length > 0) {
    let projectsResult = await fetchRowsByIdChunks(
      projectIds,
      (projectChunk) => supabase
        .from('projects')
        .select('id, user_id, name, organization_id')
        .in('id', projectChunk),
      { chunkSize: idChunkSize, pageSize },
    );

    if (projectsResult.error && isMissingColumnError(projectsResult.error, ['organization_id'])) {
      projectsResult = await fetchRowsByIdChunks(
        projectIds,
        (projectChunk) => supabase
          .from('projects')
          .select('id, user_id, name')
          .in('id', projectChunk),
        { chunkSize: idChunkSize, pageSize },
      );
    }

    if (projectsResult.error) {
      throw new Error(`Failed to load task reminder projects: ${projectsResult.error.message || 'unknown error'}`);
    }

    const membersResult = await fetchRowsByIdChunks(
      projectIds,
      (projectChunk) => supabase
        .from('project_members')
        .select('id, project_id, user_id')
        .in('project_id', projectChunk),
      { chunkSize: idChunkSize, pageSize },
    );

    if (membersResult.error) {
      throw new Error(`Failed to load task reminder project members: ${membersResult.error.message || 'unknown error'}`);
    }

    for (const project of projectsResult.data || []) {
      if (project?.id) {
        projectById.set(project.id, project);
      }
    }
    for (const member of membersResult.data || []) {
      if (!member?.project_id || !member?.user_id) continue;
      const set = projectMembersByProject.get(member.project_id) || new Set();
      set.add(member.user_id);
      projectMembersByProject.set(member.project_id, set);
    }

    const organizationIds = [...new Set(
      (projectsResult.data || []).map((project) => project?.organization_id).filter(Boolean),
    )];

    if (organizationIds.length > 0) {
      const orgMembersResult = await fetchRowsByIdChunks(
        organizationIds,
        (orgChunk) => supabase
          .from('organization_members')
          .select('organization_id, user_id')
          .in('organization_id', orgChunk),
        { chunkSize: idChunkSize, pageSize, orderColumn: ['organization_id', 'user_id'] },
      );

      if (orgMembersResult.error) {
        throw new Error(`Failed to load task reminder organization members: ${orgMembersResult.error.message || 'unknown error'}`);
      }

      for (const member of orgMembersResult.data || []) {
        if (!member?.organization_id || !member?.user_id) continue;
        const set = orgMembersByOrg.get(member.organization_id) || new Set();
        set.add(member.user_id);
        orgMembersByOrg.set(member.organization_id, set);
      }
    }
  }

  const canUserAccessTodo = (todo, targetUserId) => {
    if (!todo || !targetUserId) return false;
    if (!todo.project_id) {
      return targetUserId === todo.user_id;
    }
    const project = projectById.get(todo.project_id);
    if (!project) return false;
    if (project.user_id === targetUserId) return true;
    if (projectMembersByProject.get(todo.project_id)?.has(targetUserId)) return true;
    if (project.organization_id && orgMembersByOrg.get(project.organization_id)?.has(targetUserId)) {
      return true;
    }
    return false;
  };

  const eligibleEntries = [];
  const eligibleFastForwardEntries = [];
  let skippedUnauthorized = 0;

  for (const entry of dueEntries) {
    if (!canUserAccessTodo(entry.todo, entry.targetUserId)) {
      skippedUnauthorized += 1;
      continue;
    }
    eligibleEntries.push(entry);
  }

  for (const entry of fastForwardEntries) {
    if (!canUserAccessTodo(entry.todo, entry.targetUserId)) {
      skippedUnauthorized += 1;
      continue;
    }
    eligibleFastForwardEntries.push(entry);
  }

  const targetUserIds = [...new Set(eligibleEntries.map(({ targetUserId }) => targetUserId).filter(Boolean))];
  const subscriptionsByUser = new Map();

  if (targetUserIds.length > 0) {
    const subscriptionsResult = await fetchRowsByIdChunks(
      targetUserIds,
      (userChunk) => supabase
        .from('push_subscriptions')
        .select('id, user_id, endpoint, subscription')
        .in('user_id', userChunk)
        .eq('is_active', true),
      { chunkSize: idChunkSize, pageSize },
    );

    if (subscriptionsResult.error) {
      throw new Error(`Failed to load push subscriptions for task reminders: ${subscriptionsResult.error.message || 'unknown error'}`);
    }

    for (const row of subscriptionsResult.data || []) {
      if (!row?.user_id || !row?.subscription) continue;
      const list = subscriptionsByUser.get(row.user_id) || [];
      list.push(row);
      subscriptionsByUser.set(row.user_id, list);
    }
  }

  let claimed = 0;
  let sent = 0;
  let failed = 0;
  let deactivated = 0;
  let rescheduled = 0;
  let advancedStale = 0;
  let skippedNoSubscription = 0;
  let skippedRace = 0;

  const advanceRecurringTodo = async (todo, {
    expectedSentAt = null,
    matchNullSentAt = false,
    expectedUpdatedAt,
    isStale = false,
  } = {}) => {
    if (!matchNullSentAt && !expectedSentAt) return false;
    const nextRemindAt = advanceRecurringReminderIso(todo.remind_at, todo.recurrence, {
      now: currentNow,
      timeZone: todo.reminder_timezone,
    });
    if (!nextRemindAt || nextRemindAt === todo.remind_at) return false;

    let query = supabase
      .from('manual_todos')
      .update({ remind_at: nextRemindAt, reminder_sent_at: null })
      .eq('id', todo.id)
      .eq('status', 'Open')
      .eq('remind_at', todo.remind_at);

    const guardUpdatedAt = expectedUpdatedAt !== undefined ? expectedUpdatedAt : todo.updated_at;
    if (guardUpdatedAt !== undefined) {
      query = guardUpdatedAt === null
        ? query.is('updated_at', null)
        : query.eq('updated_at', guardUpdatedAt);
    }

    if (matchNullSentAt) {
      query = query.is('reminder_sent_at', null);
    } else {
      query = query.eq('reminder_sent_at', expectedSentAt);
    }

    const { data: updatedRows, error: rescheduleError } = await query.select('id');
    if (rescheduleError) {
      logServerError({
        event: 'task_reminders.reschedule_failed',
        route: '/api/habit-reminders-dispatch',
        error: rescheduleError,
        meta: { todoId: todo.id, isStale },
      });
      return false;
    }
    if (!updatedRows?.length) {
      skippedRace += 1;
      return false;
    }

    rescheduled += 1;
    if (isStale) advancedStale += 1;
    return true;
  };

  for (const { todo, targetUserId } of eligibleEntries) {
    const userSubscriptions = subscriptionsByUser.get(targetUserId) || [];
    if (userSubscriptions.length === 0) {
      skippedNoSubscription += 1;
      continue;
    }

    const claimedAtIso = (typeof now === 'function' ? now() : new Date(now)).toISOString();
    const { data: claimedRows, error: claimError } = await supabase
      .from('manual_todos')
      .update({ reminder_sent_at: claimedAtIso })
      .eq('id', todo.id)
      .eq('status', 'Open')
      .eq('remind_at', todo.remind_at)
      .is('reminder_sent_at', null)
      .select('id, updated_at, recurrence, reminder_timezone');

    if (claimError || !claimedRows?.length) {
      skippedRace += 1;
      continue;
    }

    const claimedRow = claimedRows[0] || {};
    const rescheduleCandidate = {
      ...todo,
      ...(claimedRow.recurrence !== undefined ? { recurrence: claimedRow.recurrence } : {}),
      ...(claimedRow.reminder_timezone !== undefined ? { reminder_timezone: claimedRow.reminder_timezone } : {}),
      ...(claimedRow.updated_at !== undefined ? { updated_at: claimedRow.updated_at } : {}),
    };

    claimed += 1;

    const projectName = todo.project_id ? String(projectById.get(todo.project_id)?.name || '').trim() : '';
    const titleText = String(todo.title || '').trim() || 'Task reminder';
    const targetUrl = `/?shortcut=tasks&todoId=${encodeURIComponent(todo.id)}`;
    const payload = {
      title: 'Task reminder',
      body: projectName ? `${titleText} (${projectName})` : titleText,
      icon: '/pmworkspace-icon-192.png',
      badge: '/pmworkspace-icon-192.png',
      tag: `task-reminder:${todo.id}:${todo.remind_at}`,
      data: {
        url: targetUrl,
        kind: 'task-reminder',
        todoId: todo.id,
        projectId: todo.project_id || '',
        remindAt: todo.remind_at,
      },
    };

    let sentForTodo = 0;
    const results = await Promise.allSettled(
      userSubscriptions.map(async (row) => {
        try {
          await sendPush({ subscription: row.subscription, payload });
          return { ok: true };
        } catch (error) {
          const statusCode = Number(error?.statusCode || error?.status || 0);
          if (PERMANENT_PUSH_FAILURE_CODES.has(statusCode) || error?.code === 'invalid_push_subscription') {
            await deactivatePush(row.endpoint);
            return { ok: false, deactivated: true };
          }
          logServerError({
            event: 'task_reminders.push_failed',
            route: '/api/habit-reminders-dispatch',
            error,
            status: statusCode || undefined,
            meta: { todoId: todo.id },
          });
          return { ok: false, deactivated: false };
        }
      }),
    );

    for (const entry of results) {
      if (entry.status === 'fulfilled' && entry.value?.ok) {
        sent += 1;
        sentForTodo += 1;
      } else {
        failed += 1;
        if (entry.status === 'fulfilled' && entry.value?.deactivated) {
          deactivated += 1;
        }
      }
    }

    if (sentForTodo === 0) {
      await supabase
        .from('manual_todos')
        .update({ reminder_sent_at: null })
        .eq('id', todo.id)
        .eq('remind_at', todo.remind_at)
        .eq('reminder_sent_at', claimedAtIso);
    } else if (normalizeTaskRecurrence(rescheduleCandidate.recurrence)) {
      await advanceRecurringTodo(rescheduleCandidate, {
        expectedSentAt: claimedAtIso,
        expectedUpdatedAt: rescheduleCandidate.updated_at,
        isStale: false,
      });
    }
  }

  for (const { todo, mode } of eligibleFastForwardEntries) {
    await advanceRecurringTodo(todo, {
      expectedSentAt: mode === 'already_sent' ? todo.reminder_sent_at : null,
      matchNullSentAt: mode === 'stale_unsent',
      expectedUpdatedAt: todo.updated_at,
      isStale: true,
    });
  }

  return {
    ok: true,
    checked: candidateList.length,
    dueCount: dueEntries.length,
    claimed,
    sent,
    failed,
    deactivated,
    rescheduled,
    advancedStale,
    skippedStale,
    skippedNoSubscription,
    skippedUnauthorized,
    skippedRace,
  };
};
