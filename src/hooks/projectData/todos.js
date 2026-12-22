import { getCurrentDate, getNextRecurringDueDate } from '../../utils/helpers.js';
import {
  advanceRecurringReminderIso,
  computeNextRecurringReminderIso,
  getBrowserTimeZone,
  shiftReminderToDueDateIso,
} from '../../utils/taskReminders.js';
import { createManualTodoId, normalizeTodoRecurrence } from './manualTodoUtils.js';

export const createLocalManualTodo = ({ todoData = {}, projectId, userId, ts }) => {
  const normalizedRecurrence = normalizeTodoRecurrence(todoData.recurrence);
  const nextProjectId = Object.prototype.hasOwnProperty.call(todoData, 'projectId')
    ? todoData.projectId
    : projectId;
  const nextDueDate = Object.prototype.hasOwnProperty.call(todoData, 'dueDate')
    ? (todoData.dueDate || '')
    : getCurrentDate();
  const nextRemindAt = todoData.remindAt || '';
  const nextReminderTimezone = nextRemindAt ? (todoData.reminderTimezone || '') : '';

  return {
    _id: createManualTodoId(),
    projectId: nextProjectId || null,
    title: todoData.title || 'New Task',
    description: todoData.description || '',
    dueDate: nextDueDate,
    owner: todoData.owner || 'PM',
    assigneeUserId: todoData.assigneeUserId || userId || null,
    status: todoData.status === 'Done' ? 'Done' : 'Open',
    recurrence: normalizedRecurrence,
    kanbanColumnId: todoData.kanbanColumnId || null,
    kanbanPosition: Number.isFinite(Number(todoData.kanbanPosition)) ? Number(todoData.kanbanPosition) : 0,
    remindAt: nextRemindAt,
    reminderTimezone: nextReminderTimezone,
    reminderSentAt: '',
    createdAt: ts,
    updatedAt: ts,
    completedAt: todoData.status === 'Done' ? ts : ''
  };
};

export const buildLocalTodoUpdate = ({ todo, key, value, userId, ts }) => {
  const normalizedRecurrence = key === 'recurrence'
    ? normalizeTodoRecurrence(value)
    : normalizeTodoRecurrence(todo.recurrence);
  const nextStatus = key === 'status' ? value : todo.status;
  const transitionedToDone = todo.status !== 'Done' && nextStatus === 'Done';

  const localUpdated = {
    ...todo,
    updatedAt: ts
  };

  if (key === 'title') localUpdated.title = value;
  if (key === 'description') localUpdated.description = value;
  if (key === 'dueDate') {
    const shifted = shiftReminderToDueDateIso(
      todo.remindAt,
      todo.dueDate,
      value,
      todo.reminderTimezone || getBrowserTimeZone(),
    );
    localUpdated.dueDate = value;
    if (shifted) {
      localUpdated.remindAt = shifted.remindAt;
      localUpdated.reminderTimezone = shifted.reminderTimezone;
      localUpdated.reminderSentAt = '';
    }
  }
  if (key === 'owner') localUpdated.owner = value;
  if (key === 'projectId') { localUpdated.projectId = value || null; localUpdated.kanbanColumnId = null; }
  if (key === 'assigneeUserId') localUpdated.assigneeUserId = value || null;
  if (key === 'recurrence') localUpdated.recurrence = normalizedRecurrence;
  if (key === 'kanbanColumnId') localUpdated.kanbanColumnId = value || null;
  if (key === 'kanbanPosition') localUpdated.kanbanPosition = Number.isFinite(Number(value)) ? Number(value) : 0;
  if (key === 'kanbanMeta') {
    localUpdated.kanbanColumnId = value?.kanbanColumnId || null;
    localUpdated.kanbanPosition = Number.isFinite(Number(value?.kanbanPosition)) ? Number(value.kanbanPosition) : 0;
  }
  if (key === 'remindAt') {
    const nextRemindAt = value || '';
    if (nextRemindAt !== (todo.remindAt || '')) {
      localUpdated.reminderSentAt = '';
    }
    localUpdated.remindAt = nextRemindAt;
    if (!nextRemindAt) {
      localUpdated.reminderTimezone = '';
      localUpdated.reminderSentAt = '';
    }
  }
  if (key === 'reminder') {
    const nextRemindAt = value?.remindAt || '';
    const nextTimezone = nextRemindAt ? (value?.reminderTimezone || todo.reminderTimezone || '') : '';
    if (nextRemindAt !== (todo.remindAt || '')) {
      localUpdated.reminderSentAt = '';
    }
    localUpdated.remindAt = nextRemindAt;
    localUpdated.reminderTimezone = nextTimezone;
    if (!nextRemindAt) {
      localUpdated.reminderSentAt = '';
    }
  }
  if (key === 'status') {
    localUpdated.status = value;
    localUpdated.completedAt = value === 'Done' ? (todo.completedAt || ts) : '';
  }

  const referenceNow = ts ? new Date(ts) : new Date();
  const nextRecurringDueDate = transitionedToDone && normalizedRecurrence
    ? getNextRecurringDueDate(localUpdated.dueDate, normalizedRecurrence, getCurrentDate())
    : '';
  const nextRecurringRemindAt = transitionedToDone && normalizedRecurrence && localUpdated.remindAt
    ? (
      advanceRecurringReminderIso(localUpdated.remindAt, normalizedRecurrence, {
        now: referenceNow,
        timeZone: localUpdated.reminderTimezone,
        anchorDate: nextRecurringDueDate,
      })
      || ''
    )
    : '';

  let followUpLocal = null;
  if (transitionedToDone && normalizedRecurrence) {
    followUpLocal = {
      _id: createManualTodoId(),
      projectId: localUpdated.projectId || null,
      title: localUpdated.title || 'New Task',
      description: localUpdated.description || '',
      dueDate: nextRecurringDueDate,
      owner: localUpdated.owner || 'PM',
      assigneeUserId: localUpdated.assigneeUserId || userId || null,
      status: 'Open',
      recurrence: normalizedRecurrence,
      kanbanColumnId: localUpdated.kanbanColumnId || null,
      kanbanPosition: 0,
      remindAt: nextRecurringRemindAt,
      reminderTimezone: nextRecurringRemindAt ? (localUpdated.reminderTimezone || '') : '',
      reminderSentAt: '',
      createdAt: ts,
      updatedAt: ts,
      completedAt: ''
    };
  }

  return {
    localUpdated,
    followUpLocal,
    normalizedRecurrence,
    nextStatus,
    transitionedToDone,
    nextRecurringDueDate
  };
};

export const applyTodoUpdateToState = (items, todoId, localUpdated, followUpLocal = null) => {
  const next = items.map((item) => (item._id === todoId ? localUpdated : item));
  if (followUpLocal) {
    next.push(followUpLocal);
  }
  return next;
};

export const buildTodoUpdatePatch = ({ todo, key, value, normalizedRecurrence, nextStatus, ts }) => {
  const patch = { updated_at: ts };
  if (key === 'title') patch.title = value || '';
  if (key === 'description') patch.description = value || '';
  if (key === 'dueDate') {
    patch.due_date = value || null;
    const shifted = shiftReminderToDueDateIso(
      todo?.remindAt,
      todo?.dueDate,
      value,
      todo?.reminderTimezone || getBrowserTimeZone(),
    );
    if (shifted) {
      patch.remind_at = shifted.remindAt;
      patch.reminder_timezone = shifted.reminderTimezone;
      patch.reminder_sent_at = null;
    }
  }
  if (key === 'owner') patch.owner_text = value || '';
  if (key === 'projectId') { patch.project_id = value || null; patch.kanban_column_id = null; }
  if (key === 'assigneeUserId') patch.assignee_user_id = value || null;
  if (key === 'recurrence') patch.recurrence = normalizedRecurrence;
  if (key === 'kanbanColumnId') patch.kanban_column_id = value || null;
  if (key === 'kanbanPosition') patch.kanban_position = Number.isFinite(Number(value)) ? Number(value) : 0;
  if (key === 'kanbanMeta') {
    patch.kanban_column_id = value?.kanbanColumnId || null;
    patch.kanban_position = Number.isFinite(Number(value?.kanbanPosition)) ? Number(value.kanbanPosition) : 0;
  }
  if (key === 'remindAt') {
    const nextRemindAt = value || null;
    patch.remind_at = nextRemindAt;
    if (!nextRemindAt) {
      patch.reminder_timezone = null;
      patch.reminder_sent_at = null;
    } else if (nextRemindAt !== (todo.remindAt || null)) {
      patch.reminder_sent_at = null;
    }
  }
  if (key === 'reminder') {
    const nextRemindAt = value?.remindAt || null;
    patch.remind_at = nextRemindAt;
    patch.reminder_timezone = nextRemindAt ? (value?.reminderTimezone || todo.reminderTimezone || null) : null;
    if (!nextRemindAt || nextRemindAt !== (todo.remindAt || null)) {
      patch.reminder_sent_at = null;
    }
  }
  if (key === 'status') {
    patch.status = nextStatus === 'Done' ? 'Done' : 'Open';
    patch.completed_at = nextStatus === 'Done' ? (todo.completedAt || ts) : null;
  }
  return patch;
};

export const buildRecurringFollowUpInsert = ({
  userId,
  localUpdated,
  normalizedRecurrence,
  nextRecurringDueDate,
  supportsExtendedFields = true,
  supportsReminderFields = false,
  referenceNow = new Date(),
}) => {
  const payload = {
    user_id: userId,
    project_id: localUpdated.projectId || null,
    title: localUpdated.title || 'New Task',
    due_date: nextRecurringDueDate || null,
    owner_text: localUpdated.owner || 'PM',
    assignee_user_id: localUpdated.assigneeUserId || userId,
    status: 'Open',
    recurrence: normalizedRecurrence,
    completed_at: null
  };

  if (supportsExtendedFields) {
    payload.description = localUpdated.description || '';
    payload.kanban_column_id = localUpdated.kanbanColumnId || null;
    payload.kanban_position = 0;
  }

  if (supportsReminderFields && localUpdated.remindAt) {
    const completedDate = localUpdated.completedAt ? new Date(localUpdated.completedAt) : null;
    const effectiveNow = (completedDate && completedDate.getTime() > referenceNow.getTime())
      ? completedDate
      : referenceNow;
    const nextRemindAt = advanceRecurringReminderIso(localUpdated.remindAt, normalizedRecurrence, {
      now: effectiveNow,
      timeZone: localUpdated.reminderTimezone,
      anchorDate: nextRecurringDueDate,
    });
    payload.remind_at = nextRemindAt || null;
    payload.reminder_timezone = nextRemindAt ? (localUpdated.reminderTimezone || null) : null;
    payload.reminder_sent_at = null;
  }

  return payload;
};
