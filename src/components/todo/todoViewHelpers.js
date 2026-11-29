import { supabase } from '../../lib/supabase';
import { readLocalJson } from '../../utils/offlineState';
import { readCompleteTodoRows } from '../../utils/todoSourceLoading';
import {
  LEGACY_MANUAL_TODO_SELECT,
  MANUAL_TODO_SELECT,
  SHOPPING_MANUAL_TODO_EXTRA_FIELDS,
  SHOPPING_MANUAL_TODO_SELECT,
  isMissingSchemaFieldError,
} from '../../hooks/projectData/manualTodoUtils';
import {
  TODO_FOCUS_VIEWS,
  normalizeTodoFocusView,
} from '../../utils/todoCommandCentre';

export const SOURCE_FILTER_OPTIONS = [
  { value: 'all', label: 'All Sources' },
  { value: 'manual', label: 'Manual' },
  { value: 'derived', label: 'Derived' },
  { value: 'action', label: 'Action Log' },
  { value: 'issue', label: 'Issue Log' },
  { value: 'change', label: 'Change Log' },
  { value: 'tracker', label: 'Master Tracker' },
  { value: 'plan', label: 'Project Plan' }
];

export const RECURRENCE_OPTIONS = [
  { value: 'none', label: 'One-time' },
  { value: 'weekdays', label: 'Weekdays' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'yearly', label: 'Yearly' }
];

export const recurrenceLabel = (recurrence) => {
  const type = String(recurrence?.type || '').toLowerCase();
  if (!type) return 'One-time';
  if (type === 'weekdays') return 'Weekdays';
  if (type === 'weekly') return 'Weekly';
  if (type === 'monthly') return 'Monthly';
  if (type === 'yearly') return 'Yearly';
  return 'One-time';
};

export const statusClass = (status) => {
  if (status === 'Done') return 'text-emerald-700 bg-emerald-50 border border-emerald-100';
  return 'text-amber-700 bg-amber-50 border border-amber-100';
};

export const dueHint = (defaultDueDate) => {
  if (!defaultDueDate) return 'No deadline';

  const parsed = new Date(`${defaultDueDate}T00:00:00`);
  return `Due: ${parsed.toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short'
  })}`;
};

export const DESKTOP_COMPLETE_DELAY_MS = 1600;
export const MOBILE_COMPLETE_DELAY_MS = 3200;

export const TODO_VIEW_MODE_KEY = 'pmworkspace:todo-view-mode:v1';
export const TODO_FUTURE_MONTHS_KEY = 'pmworkspace:todo-future-months:v1';
export const TODO_COMMAND_STATE_KEY = 'pmworkspace:todo-command-state:v1';
export const isMatrixCreation = key => key === 'matrix' || key.startsWith('calendar:') || key.startsWith('matrix:');

export const readTodoCommandState = () => {
  const cached = readLocalJson(TODO_COMMAND_STATE_KEY, {});
  const readArray = (key) => Array.isArray(cached?.[key]) ? cached[key].filter(Boolean) : [];
  return {
    focusView: cached?.focusView
      ? normalizeTodoFocusView(cached.focusView)
      : TODO_FOCUS_VIEWS.today,
    scope: cached?.scope === 'project' ? 'project' : 'all',
    projectFilter: readArray('projectFilter'),
    sourceFilter: readArray('sourceFilter'),
    ownerFilter: readArray('ownerFilter'),
    recurrenceFilter: readArray('recurrenceFilter'),
    bucketFilter: readArray('bucketFilter'),
    quickAddProjectId: String(cached?.quickAddProjectId || '').trim(),
  };
};

export const loadAllManualTodos = async () => {
  let selectClause = SHOPPING_MANUAL_TODO_SELECT;
  let response = await readCompleteTodoRows(() => supabase
    .from('manual_todos')
    .select(selectClause, { count: 'exact' })
    .neq('status', 'Done')
    .order('created_at', { ascending: true }).order('id', { ascending: true }));

  if (response.error && isMissingSchemaFieldError(response.error, SHOPPING_MANUAL_TODO_EXTRA_FIELDS)) {
    selectClause = MANUAL_TODO_SELECT;
    response = await readCompleteTodoRows(() => supabase
      .from('manual_todos')
      .select(selectClause, { count: 'exact' })
      .neq('status', 'Done')
      .order('created_at', { ascending: true }).order('id', { ascending: true }));
  }

  if (response.error && isMissingSchemaFieldError(response.error, ['description', 'kanban_column_id', 'kanban_position'])) {
    response = await readCompleteTodoRows(() => supabase
      .from('manual_todos')
      .select(LEGACY_MANUAL_TODO_SELECT, { count: 'exact' })
      .neq('status', 'Done')
      .order('created_at', { ascending: true }).order('id', { ascending: true }));
  }

  return response;
};

export const resolveTodoTargetProjectId = (todo) => (
  todo?.planLink?.projectId
  || todo?.meta?.projectPlanLink?.projectId
  || todo?.projectId
  || null
);
