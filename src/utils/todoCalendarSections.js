import { bucketByDeadline, getTodoBucketDefaultDueDate } from './helpers.js';
import {
  compareTodoDateAndImportance,
  matrixPriorityForTask,
  taskViewIdentity,
  validCalendarDay,
} from './todoEisenhower.js';
import { sortTodosForManualOrder } from './todoManualOrdering.js';

const MONTH_SECTION_PREFIX = 'month:';
const CORE_SECTION_KEYS = ['overdue', 'today', 'this_week', 'next_week', 'later'];

const parseIsoDate = (value) => {
  if (!value || typeof value !== 'string') return null;
  const parsed = new Date(`${value}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed;
};

const startOfMonth = (date) => new Date(date.getFullYear(), date.getMonth(), 1);
const endOfMonth = (date) => new Date(date.getFullYear(), date.getMonth() + 1, 0);

const addMonths = (date, count) => new Date(date.getFullYear(), date.getMonth() + count, 1);

const toMonthToken = (date) => (
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
);

const toIsoDateStringLocal = (date) => (
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
);

const compareTieGroupTitles = (a, b) => (
  String(a?.title || '').localeCompare(String(b?.title || ''))
  || taskViewIdentity(a).localeCompare(taskViewIdentity(b))
);

const sortSectionItems = (items = [], preferences = {}) => {
  const tieGroups = new Map();
  items.forEach((item) => {
    const statusKey = item?.status === 'Done' ? '1' : '0';
    const dateKey = validCalendarDay(item?.dueDate) ? item.dueDate : '';
    const priorityRank = matrixPriorityForTask(item, preferences).rank;
    const key = `${statusKey}|${dateKey}|${priorityRank}`;
    if (!tieGroups.has(key)) tieGroups.set(key, []);
    tieGroups.get(key).push(item);
  });

  return [...tieGroups.values()]
    .sort((left, right) => compareTodoDateAndImportance(left[0], right[0], preferences))
    .flatMap((group) => sortTodosForManualOrder([...group].sort(compareTieGroupTitles)));
};

export const isMonthSectionKey = (key = '') => String(key).startsWith(MONTH_SECTION_PREFIX);

export const formatTodoMonthLabel = (monthToken) => {
  const [year, month] = String(monthToken || '').split('-').map(Number);
  if (!year || !month) return String(monthToken || '');
  const date = new Date(year, month - 1, 1);
  const monthLabel = date.toLocaleDateString('en-GB', { month: 'short' });
  return `${monthLabel} '${String(year).slice(-2)}`;
};

export const getTodoSectionDefaultDueDate = (sectionKey, today) => {
  if (!isMonthSectionKey(sectionKey)) {
    return getTodoBucketDefaultDueDate(sectionKey, today);
  }

  const monthToken = sectionKey.slice(MONTH_SECTION_PREFIX.length);
  const [year, month] = String(monthToken).split('-').map(Number);
  if (!year || !month) return '';
  return toIsoDateStringLocal(endOfMonth(new Date(year, month - 1, 1)));
};

// Creation suggestions are separate from calendar boundaries and drag rescheduling.
export const getTodoCreationDueDate = (sectionKey, today, focus = 'all') => {
  const date = parseIsoDate(today) || new Date();
  if (focus === 'tomorrow') { date.setDate(date.getDate() + 1); return toIsoDateStringLocal(date); }
  if (focus === 'today' || sectionKey === 'today' || sectionKey === 'overdue') return toIsoDateStringLocal(date);
  if (sectionKey === 'this_week' || sectionKey === 'next_week') {
    const weekday = (date.getDay() + 6) % 7;
    date.setDate(date.getDate() + (sectionKey === 'next_week' ? 11 - weekday : (4 - weekday + 7) % 7));
    return toIsoDateStringLocal(date);
  }
  return getTodoSectionDefaultDueDate(sectionKey, today);
};

export const buildTodoCalendarSections = (items = [], options = {}) => {
  const {
    today,
    futureMonthCount = 12,
    showFutureMonths = true,
    preferences = {},
  } = options;

  const baseBuckets = bucketByDeadline(items, today);
  const bucketMap = new Map(baseBuckets.map((bucket) => [bucket.key, bucket.items || []]));
  const currentDate = parseIsoDate(today) || new Date();
  const futureWindowEnd = endOfMonth(addMonths(startOfMonth(currentDate), futureMonthCount - 1));

  const futureMonthMap = new Map();
  const laterItems = [];

  const addFutureMonthItem = (item) => {
    const dueDate = parseIsoDate(item?.dueDate);
    if (!dueDate) {
      laterItems.push(item);
      return;
    }

    if (dueDate > futureWindowEnd) {
      laterItems.push(item);
      return;
    }

    const monthToken = toMonthToken(dueDate);
    const existing = futureMonthMap.get(monthToken) || [];
    existing.push(item);
    futureMonthMap.set(monthToken, existing);
  };

  [...(bucketMap.get('in_2_weeks') || []), ...(bucketMap.get('weeks_3_4') || [])].forEach(addFutureMonthItem);

  (bucketMap.get('later') || []).forEach((item) => {
    if (item?.dueDate) {
      addFutureMonthItem(item);
      return;
    }
    laterItems.push(item);
  });

  const futureMonthSections = Array.from(futureMonthMap.entries())
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([monthToken, monthItems]) => ({
      key: `${MONTH_SECTION_PREFIX}${monthToken}`,
      label: formatTodoMonthLabel(monthToken),
      items: sortSectionItems(monthItems, preferences),
    }));

  const sections = [
    ...(baseBuckets
      .filter((bucket) => CORE_SECTION_KEYS.includes(bucket.key) && bucket.key !== 'later')
      .map((bucket) => ({
        ...bucket,
        items: sortSectionItems(bucket.items || [], preferences),
      }))),
    ...(showFutureMonths ? futureMonthSections : []),
    {
      key: 'later',
      label: 'Later / no deadline',
      items: sortSectionItems(laterItems, preferences),
    },
  ];

  return {
    sections,
    futureMonthSections,
    futureItemCount: futureMonthSections.reduce((count, section) => count + section.items.length, 0),
  };
};
