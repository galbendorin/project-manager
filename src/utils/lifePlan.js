export const LIFE_PILLAR_COLORS = Object.freeze([
  '#ef4444', // Red
  '#f97316', // Orange
  '#eab308', // Amber
  '#22c55e', // Green
  '#10b981', // Emerald
  '#14b8a6', // Teal
  '#0ea5e9', // Sky
  '#3b82f6', // Blue
  '#6366f1', // Indigo
  '#a855f7', // Purple
  '#64748b', // Slate
  '#92400e', // Warm Brown
]);

export const DEFAULT_LIFE_PILLAR_COLOR = '#6366f1';

export const LIFE_CADENCE_OPTIONS = Object.freeze([
  { id: 'monthly', label: 'Monthly' },
  { id: 'quarterly', label: 'Quarterly' },
  { id: 'ongoing', label: 'Ongoing' },
]);

export const STARTER_LIFE_PILLARS = Object.freeze([
  { name: 'Health', whyStatement: 'Energy, fitness, sleep, and medical checkups', color: '#10b981', cadence: 'monthly' },
  { name: 'Family', whyStatement: 'Quality time as partner and parent', color: '#eab308', cadence: 'monthly' },
  { name: 'Business', whyStatement: 'Long-term projects and ownership', color: '#64748b', cadence: 'monthly' },
  { name: 'Career', whyStatement: 'Professional growth, mastery, and impact', color: '#a855f7', cadence: 'monthly' },
  { name: 'Finance', whyStatement: 'Financial security, savings, and smart choices', color: '#0ea5e9', cadence: 'monthly' },
  { name: 'Personal Growth', whyStatement: 'Learning, reading, journaling, and reflection', color: '#ef4444', cadence: 'monthly' },
  { name: 'Social & Friends', whyStatement: 'Meaningful relationships and new circles', color: '#14b8a6', cadence: 'monthly' },
  { name: 'Hobby', whyStatement: 'Creative joy and curiosity outside work', color: '#3b82f6', cadence: 'monthly' },
  { name: 'Me Time', whyStatement: 'Rest, recharge, and quiet space', color: '#92400e', cadence: 'monthly' },
  { name: 'Spirituality', whyStatement: 'Values, gratitude, and inner calm', color: '#f97316', cadence: 'ongoing' },
  { name: 'Society & Environment', whyStatement: 'Positive contribution and smaller footprint', color: '#22c55e', cadence: 'quarterly' },
]);

export const LIFE_PILLAR_META_KEYS = Object.freeze([
  'lifePillarId',
  'lifePillarName',
  'lifePillarColor',
]);

const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

const MONTH_NAMES_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

const MONTH_NAMES_LONG = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export const isValidLifeColor = (value = '') => HEX_COLOR_PATTERN.test(String(value || '').trim());

export const normalizeLifeColor = (value = '') => {
  const trimmed = String(value || '').trim().toLowerCase();
  return isValidLifeColor(trimmed) ? trimmed : DEFAULT_LIFE_PILLAR_COLOR;
};

export const normalizeLifeCadence = (value = '') => {
  const key = String(value || '').trim().toLowerCase();
  if (key === 'quarterly' || key === 'ongoing') return key;
  return 'monthly';
};

export const getCurrentYearMonth = (now = new Date()) => {
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) {
    const fallback = new Date();
    return { year: fallback.getFullYear(), month: fallback.getMonth() + 1 };
  }
  return { year: date.getFullYear(), month: date.getMonth() + 1 };
};

export const shiftYearMonth = (year, month, deltaMonths = 0) => {
  const baseYear = Number(year) || new Date().getFullYear();
  const baseMonth = Math.max(1, Math.min(12, Number(month) || 1));
  const total = baseYear * 12 + (baseMonth - 1) + Number(deltaMonths || 0);
  const nextYear = Math.floor(total / 12);
  const nextMonth = ((total % 12) + 12) % 12 + 1;
  return { year: nextYear, month: nextMonth };
};

export const formatPlanMonthLabel = (year, month, { short = false } = {}) => {
  const safeMonth = Math.max(1, Math.min(12, Number(month) || 1));
  const name = short ? MONTH_NAMES_SHORT[safeMonth - 1] : MONTH_NAMES_LONG[safeMonth - 1];
  return `${name} ${year}`;
};

export const formatMonthName = (month, { short = false } = {}) => {
  const safeMonth = Math.max(1, Math.min(12, Number(month) || 1));
  return short ? MONTH_NAMES_SHORT[safeMonth - 1] : MONTH_NAMES_LONG[safeMonth - 1];
};

export const extractLifePillarMeta = (todo = {}) => {
  const meta = todo?.meta && typeof todo.meta === 'object' ? todo.meta : null;
  if (!meta) return null;
  const name = String(meta.lifePillarName || '').trim();
  const color = String(meta.lifePillarColor || '').trim();
  if (!name || !isValidLifeColor(color)) return null;
  return {
    id: String(meta.lifePillarId || '').trim() || null,
    name,
    color: color.toLowerCase(),
  };
};

export const buildLifePillarTodoMeta = (existingMeta = {}, pillar = {}) => {
  const base = existingMeta && typeof existingMeta === 'object' && !Array.isArray(existingMeta)
    ? { ...existingMeta }
    : {};
  const name = String(pillar?.name || '').trim();
  if (!name) return base;
  return {
    ...base,
    lifePillarId: String(pillar?.id || '').trim() || null,
    lifePillarName: name,
    lifePillarColor: normalizeLifeColor(pillar?.color),
  };
};

export const stripLifePillarTodoMeta = (existingMeta = {}) => {
  const base = existingMeta && typeof existingMeta === 'object' && !Array.isArray(existingMeta)
    ? { ...existingMeta }
    : {};
  LIFE_PILLAR_META_KEYS.forEach((key) => {
    delete base[key];
  });
  return base;
};

export const getEffectiveCompletionYearMonth = (todo = {}, link = {}) => {
  if (todo?.completedAt) {
    const parsed = new Date(todo.completedAt);
    if (!Number.isNaN(parsed.getTime())) {
      return { year: parsed.getFullYear(), month: parsed.getMonth() + 1 };
    }
  }
  return {
    year: Number(link?.planYear) || new Date().getFullYear(),
    month: Math.max(1, Math.min(12, Number(link?.planMonth) || 1)),
  };
};

export const computeMonthlyCoverage = ({
  pillars = [],
  links = [],
  todosById = new Map(),
  year,
  month,
} = {}) => {
  const activePillars = [...(pillars || [])]
    .filter((pillar) => pillar && !pillar.archivedAt)
    .sort((a, b) => (Number(a.sortOrder) - Number(b.sortOrder)) || String(a.name || '').localeCompare(String(b.name || '')));

  const targetYear = Number(year);
  const targetMonth = Number(month);
  const itemsByPillarId = new Map();
  activePillars.forEach((pillar) => {
    itemsByPillarId.set(pillar.id, []);
  });

  let totalPlannedTasks = 0;
  let totalDoneTasks = 0;

  (links || []).forEach((link) => {
    if (Number(link?.planYear) !== targetYear || Number(link?.planMonth) !== targetMonth) return;
    if (!itemsByPillarId.has(link.pillarId)) return;
    const todo = todosById instanceof Map ? todosById.get(link.todoId) : todosById?.[link.todoId];
    if (!todo) return;
    itemsByPillarId.get(link.pillarId).push({ link, todo });
    totalPlannedTasks += 1;
    if (todo.status === 'Done') totalDoneTasks += 1;
  });

  itemsByPillarId.forEach((entries) => {
    entries.sort((a, b) => {
      const doneDiff = (a.todo.status === 'Done' ? 1 : 0) - (b.todo.status === 'Done' ? 1 : 0);
      if (doneDiff !== 0) return doneDiff;
      const dueA = a.todo.dueDate || '9999-12-31';
      const dueB = b.todo.dueDate || '9999-12-31';
      if (dueA !== dueB) return dueA.localeCompare(dueB);
      return String(a.todo.title || '').localeCompare(String(b.todo.title || ''));
    });
  });

  const monthlyTargetPillars = activePillars.filter((pillar) => (pillar.cadence || 'monthly') === 'monthly');
  const coveredMonthlyPillars = monthlyTargetPillars.filter((pillar) => (itemsByPillarId.get(pillar.id) || []).length > 0);
  const uncoveredMonthlyPillars = monthlyTargetPillars.filter((pillar) => (itemsByPillarId.get(pillar.id) || []).length === 0);

  return {
    year: targetYear,
    month: targetMonth,
    activePillars,
    totalActivePillars: activePillars.length,
    monthlyTargetPillars,
    coveredMonthlyPillars,
    uncoveredMonthlyPillars,
    itemsByPillarId,
    totalPlannedTasks,
    totalDoneTasks,
  };
};

export const buildYearlyDoneSummary = ({
  pillars = [],
  links = [],
  todosById = new Map(),
  year,
} = {}) => {
  const targetYear = Number(year);
  const pillarById = new Map((pillars || []).map((pillar) => [pillar.id, pillar]));

  const completedEntries = [];
  let wantCount = 0;
  let mustCount = 0;

  (links || []).forEach((link) => {
    const todo = todosById instanceof Map ? todosById.get(link.todoId) : todosById?.[link.todoId];
    if (!todo || todo.status !== 'Done') return;
    const { year: doneYear, month: doneMonth } = getEffectiveCompletionYearMonth(todo, link);
    if (doneYear !== targetYear) return;
    const pillar = pillarById.get(link.pillarId) || {
      id: link.pillarId,
      name: extractLifePillarMeta(todo)?.name || 'Archived pillar',
      color: extractLifePillarMeta(todo)?.color || DEFAULT_LIFE_PILLAR_COLOR,
      archivedAt: 'archived',
    };
    if (link.motivation === 'must') mustCount += 1;
    else wantCount += 1;
    completedEntries.push({ link, todo, pillar, doneYear, doneMonth });
  });

  completedEntries.sort((a, b) => {
    const timeA = String(a.todo.completedAt || a.todo.updatedAt || '');
    const timeB = String(b.todo.completedAt || b.todo.updatedAt || '');
    return timeB.localeCompare(timeA);
  });

  const totalCompleted = completedEntries.length;

  const pillarBuckets = new Map();
  completedEntries.forEach((entry) => {
    if (!pillarBuckets.has(entry.pillar.id)) {
      pillarBuckets.set(entry.pillar.id, { pillar: entry.pillar, tasks: [] });
    }
    pillarBuckets.get(entry.pillar.id).tasks.push(entry);
  });

  const byPillar = [...pillarBuckets.values()]
    .map(({ pillar, tasks }) => ({
      pillar,
      count: tasks.length,
      percent: totalCompleted > 0 ? Math.round((tasks.length / totalCompleted) * 100) : 0,
      tasks,
    }))
    .sort((a, b) => (b.count - a.count) || String(a.pillar.name || '').localeCompare(String(b.pillar.name || '')));

  const monthBuckets = Array.from({ length: 12 }, (_, idx) => ({
    month: idx + 1,
    label: MONTH_NAMES_LONG[idx],
    shortLabel: MONTH_NAMES_SHORT[idx],
    tasks: [],
  }));

  completedEntries.forEach((entry) => {
    const bucket = monthBuckets[entry.doneMonth - 1];
    if (bucket) bucket.tasks.push(entry);
  });

  return {
    year: targetYear,
    totalCompleted,
    wantCount,
    mustCount,
    byPillar,
    byMonth: monthBuckets.filter((bucket) => bucket.tasks.length > 0).reverse(),
  };
};

export const filterLinkableTodos = ({
  todos = [],
  linkedTodoIds = new Set(),
  shoppingProjectIds = new Set(),
} = {}) => {
  const linked = linkedTodoIds instanceof Set ? linkedTodoIds : new Set(linkedTodoIds || []);
  const shopping = shoppingProjectIds instanceof Set ? shoppingProjectIds : new Set(shoppingProjectIds || []);
  return (todos || [])
    .filter((todo) => {
      if (!todo || todo.status === 'Done') return false;
      const id = todo._id || todo.id;
      if (!id || linked.has(id)) return false;
      if (todo.projectId && shopping.has(todo.projectId)) return false;
      return true;
    })
    .sort((a, b) => {
      const dueA = a.dueDate || '9999-12-31';
      const dueB = b.dueDate || '9999-12-31';
      if (dueA !== dueB) return dueA.localeCompare(dueB);
      return String(a.title || '').localeCompare(String(b.title || ''));
    });
};

export const DEFAULT_KAIZEN_LANES = Object.freeze([
  'Planned',
  'Ball on my side',
  'Waiting on others',
  'Today',
]);

export const MAX_KAIZEN_LANES = 8;

export const LIFE_INBOX_MOTIVATIONS = Object.freeze([
  { id: 'want', label: 'Want' },
  { id: 'must', label: 'Must' },
  { id: 'delegate', label: 'Delegate' },
]);

export const LIFE_INBOX_MISSION_FITS = Object.freeze([
  { id: 'aligned', label: 'Fits my mission' },
  { id: 'not_mine', label: 'Not mine / noise' },
]);

export const normalizeKaizenLanes = (lanes) => {
  if (!Array.isArray(lanes)) return [...DEFAULT_KAIZEN_LANES];
  const seen = new Set();
  const normalized = [];
  for (const raw of lanes) {
    const trimmed = String(raw ?? '').trim().slice(0, 60);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(trimmed);
    if (normalized.length >= MAX_KAIZEN_LANES) break;
  }
  return normalized.length > 0 ? normalized : [...DEFAULT_KAIZEN_LANES];
};

const stripNonAlphaNum = (value = '') => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');

export const matchLifePillarByNameOrId = (pillars = [], { pillarId = '', pillarName = '' } = {}) => {
  const active = (pillars || []).filter((pillar) => pillar && !pillar.archivedAt && !pillar.archived_at);
  const idKey = String(pillarId || '').trim();
  if (idKey) {
    return active.find((pillar) => pillar.id === idKey) || null;
  }

  const nameRaw = String(pillarName || '').trim().toLowerCase();
  if (!nameRaw) return null;

  const exact = active.find((pillar) => String(pillar.name || '').trim().toLowerCase() === nameRaw);
  if (exact) return exact;

  const normalizedQuery = stripNonAlphaNum(nameRaw);
  if (!normalizedQuery) return null;

  const alphaNumMatch = active.find((pillar) => stripNonAlphaNum(pillar.name) === normalizedQuery);
  if (alphaNumMatch) return alphaNumMatch;

  const prefixMatches = active.filter((pillar) => stripNonAlphaNum(pillar.name).startsWith(normalizedQuery));
  return prefixMatches.length === 1 ? prefixMatches[0] : null;
};

export const getUnfinishedLinksForMonth = ({
  pillars = [],
  links = [],
  todosById = new Map(),
  year,
  month,
} = {}) => {
  const activeById = new Map(
    (pillars || [])
      .filter((pillar) => pillar && !pillar.archivedAt)
      .map((pillar) => [pillar.id, pillar]),
  );
  const targetYear = Number(year);
  const targetMonth = Number(month);
  const entries = [];

  (links || []).forEach((link) => {
    if (Number(link?.planYear) !== targetYear || Number(link?.planMonth) !== targetMonth) return;
    const pillar = activeById.get(link.pillarId);
    if (!pillar) return;
    const todo = todosById instanceof Map ? todosById.get(link.todoId) : todosById?.[link.todoId];
    if (!todo || todo.status === 'Done') return;
    entries.push({ link, todo, pillar });
  });

  entries.sort((a, b) => {
    const orderDiff = (Number(a.pillar.sortOrder) || 0) - (Number(b.pillar.sortOrder) || 0);
    if (orderDiff !== 0) return orderDiff;
    const dueA = a.todo.dueDate || '9999-12-31';
    const dueB = b.todo.dueDate || '9999-12-31';
    if (dueA !== dueB) return dueA.localeCompare(dueB);
    return String(a.todo.title || '').localeCompare(String(b.todo.title || ''));
  });

  return entries;
};

export const groupMonthlyItemsByLane = ({
  coverage,
  lanes = DEFAULT_KAIZEN_LANES,
} = {}) => {
  const normalizedLanes = normalizeKaizenLanes(lanes);
  const laneGroups = normalizedLanes.map((lane) => ({ lane, items: [] }));
  const laneByKey = new Map(laneGroups.map((group) => [group.lane.toLowerCase(), group]));
  const overflowItems = [];
  const doneItems = [];

  const activePillars = coverage?.activePillars || [];
  const itemsByPillarId = coverage?.itemsByPillarId instanceof Map ? coverage.itemsByPillarId : new Map();

  activePillars.forEach((pillar) => {
    const list = itemsByPillarId.get(pillar.id) || [];
    list.forEach(({ link, todo }) => {
      const entry = { link, todo, pillar };
      if (todo.status === 'Done') {
        doneItems.push(entry);
        return;
      }
      const laneKey = String(link?.kaizenLane || '').trim().toLowerCase();
      const targetGroup = laneByKey.get(laneKey);
      if (targetGroup) {
        targetGroup.items.push(entry);
      } else {
        overflowItems.push(entry);
      }
    });
  });

  const sortEntries = (list) => {
    list.sort((a, b) => {
      const dueA = a.todo.dueDate || '9999-12-31';
      const dueB = b.todo.dueDate || '9999-12-31';
      if (dueA !== dueB) return dueA.localeCompare(dueB);
      const orderDiff = (Number(a.pillar.sortOrder) || 0) - (Number(b.pillar.sortOrder) || 0);
      if (orderDiff !== 0) return orderDiff;
      return String(a.todo.title || '').localeCompare(String(b.todo.title || ''));
    });
  };

  laneGroups.forEach((group) => sortEntries(group.items));
  sortEntries(overflowItems);
  sortEntries(doneItems);

  const totalOpen = laneGroups.reduce((sum, group) => sum + group.items.length, 0) + overflowItems.length;

  return {
    laneGroups,
    overflowItems,
    doneItems,
    totalOpen,
  };
};
