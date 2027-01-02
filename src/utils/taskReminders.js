export const DEFAULT_TASK_REMINDER_TIMEZONE = 'Europe/London';
export const DEFAULT_TASK_REMINDER_WINDOW_MINUTES = 120;

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_HM_PATTERN = /^(\d{2}):(\d{2})$/;

const isValidTimeZone = (value) => {
  const candidate = String(value || '').trim();
  if (!candidate) return false;
  try {
    Intl.DateTimeFormat('en-GB', { timeZone: candidate });
    return true;
  } catch {
    return false;
  }
};

export const resolveReminderTimeZone = (timeZone) => {
  const candidate = String(timeZone || '').trim();
  return isValidTimeZone(candidate) ? candidate : DEFAULT_TASK_REMINDER_TIMEZONE;
};

export const getBrowserTimeZone = () => {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions()?.timeZone;
    return resolveReminderTimeZone(resolved);
  } catch {
    return DEFAULT_TASK_REMINDER_TIMEZONE;
  }
};

const isValidCalendarDateParts = (year, month, day) => {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year
    && check.getUTCMonth() === month - 1
    && check.getUTCDate() === day
  );
};

const getZonedParts = (date, timeZone) => {
  const tz = resolveReminderTimeZone(timeZone);
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const map = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') map[part.type] = Number(part.value);
  }
  const hour = map.hour === 24 ? 0 : map.hour;
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour,
    minute: map.minute,
    second: map.second || 0,
  };
};

const formatDateParts = ({ year, month, day }) => (
  `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
);

const formatTimeParts = ({ hour, minute }) => (
  `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
);

const zonedWallTimeToUtcDate = ({ year, month, day, hour, minute }, timeZone) => {
  const tz = resolveReminderTimeZone(timeZone);
  const targetAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guessMs = targetAsUtcMs;

  // Refine twice so DST transitions resolve to the exact UTC instant.
  for (let i = 0; i < 2; i += 1) {
    const parts = getZonedParts(new Date(guessMs), tz);
    const renderedAsUtcMs = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, 0, 0);
    const diffMs = targetAsUtcMs - renderedAsUtcMs;
    if (diffMs === 0) break;
    guessMs += diffMs;
  }

  return new Date(guessMs);
};

const parseValidDate = (value) => {
  if (!value) return null;
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

export const parseReminderDateTimeInputs = (remindAtIso, timeZone) => {
  const date = parseValidDate(remindAtIso);
  if (!date) return { date: '', time: '' };
  const tz = timeZone ? resolveReminderTimeZone(timeZone) : getBrowserTimeZone();
  const parts = getZonedParts(date, tz);
  return {
    date: formatDateParts(parts),
    time: formatTimeParts(parts),
  };
};

export const buildReminderIsoFromLocalInputs = (dateStr, timeStr, timeZone) => {
  const trimmedDate = String(dateStr || '').trim();
  const trimmedTime = String(timeStr || '').trim();
  const dateMatch = ISO_DATE_PATTERN.exec(trimmedDate);
  const timeMatch = TIME_HM_PATTERN.exec(trimmedTime);
  if (!dateMatch || !timeMatch) return '';

  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);

  if (!isValidCalendarDateParts(year, month, day)) return '';
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return '';

  if (timeZone) {
    return zonedWallTimeToUtcDate({ year, month, day, hour, minute }, timeZone).toISOString();
  }

  const localDate = new Date(year, month - 1, day, hour, minute, 0, 0);
  return Number.isNaN(localDate.getTime()) ? '' : localDate.toISOString();
};

const RECURRENCE_TYPE_MAP = Object.freeze({
  weekday: 'weekdays',
  weekdays: 'weekdays',
  weekly: 'weekly',
  monthly: 'monthly',
  yearly: 'yearly',
  annual: 'yearly',
});

const RECURRENCE_LABEL_MAP = Object.freeze({
  weekdays: 'Weekdays',
  weekly: 'Weekly',
  monthly: 'Monthly',
  yearly: 'Yearly',
});

const parseDateKeyParts = (dateStr) => {
  const match = ISO_DATE_PATTERN.exec(String(dateStr || '').trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isValidCalendarDateParts(year, month, day)) return null;
  return { year, month, day };
};

const dateKeyFromUtcDate = (date) => formatDateParts({
  year: date.getUTCFullYear(),
  month: date.getUTCMonth() + 1,
  day: date.getUTCDate(),
});

const addDaysUtc = (dateStr, offsetDays) => {
  const parts = parseDateKeyParts(dateStr);
  if (!parts) return null;
  const next = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + offsetDays));
  return dateKeyFromUtcDate(next);
};

const getUtcDayOfWeek = (dateStr) => {
  const parts = parseDateKeyParts(dateStr);
  if (!parts) return null;
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
};

const addWeekdaysUtc = (dateStr, weekdayCount) => {
  const parts = parseDateKeyParts(dateStr);
  if (!parts) return null;
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  let remaining = weekdayCount;
  while (remaining > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    const day = date.getUTCDay();
    if (day !== 0 && day !== 6) {
      remaining -= 1;
    }
  }
  return dateKeyFromUtcDate(date);
};

const addMonthsClampedUtc = (dateStr, monthCount) => {
  const parts = parseDateKeyParts(dateStr);
  if (!parts) return null;
  const absoluteMonth = (parts.year * 12) + (parts.month - 1) + monthCount;
  const targetYear = Math.floor(absoluteMonth / 12);
  const targetMonth = ((absoluteMonth % 12) + 12) % 12;
  const lastDayOfTarget = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  return formatDateParts({
    year: targetYear,
    month: targetMonth + 1,
    day: Math.min(parts.day, lastDayOfTarget),
  });
};

const addYearsClampedUtc = (dateStr, yearCount) => {
  const parts = parseDateKeyParts(dateStr);
  if (!parts) return null;
  const targetYear = parts.year + yearCount;
  const lastDayOfTarget = new Date(Date.UTC(targetYear, parts.month, 0)).getUTCDate();
  return formatDateParts({
    year: targetYear,
    month: parts.month,
    day: Math.min(parts.day, lastDayOfTarget),
  });
};

export const normalizeTaskRecurrence = (recurrence) => {
  if (!recurrence) return null;
  let rawType = '';
  let rawInterval = 1;
  if (typeof recurrence === 'string') {
    rawType = recurrence;
  } else if (typeof recurrence === 'object' && !Array.isArray(recurrence)) {
    rawType = recurrence.type;
    rawInterval = recurrence.interval;
  } else {
    return null;
  }

  const mappedType = RECURRENCE_TYPE_MAP[String(rawType || '').trim().toLowerCase()];
  if (!mappedType) return null;

  const parsedNumber = Number(rawInterval);
  const interval = Number.isFinite(parsedNumber) && parsedNumber > 0
    ? Math.max(1, Math.min(Math.floor(parsedNumber), 1000))
    : 1;

  return { type: mappedType, interval };
};

export const getRecurrenceShortLabel = (recurrence) => {
  const normalized = normalizeTaskRecurrence(recurrence);
  return normalized ? (RECURRENCE_LABEL_MAP[normalized.type] || '') : '';
};

const stepRecurringDateKey = (dateStr, recurrence) => {
  const normalized = normalizeTaskRecurrence(recurrence);
  if (!normalized) return null;
  switch (normalized.type) {
    case 'weekdays':
      return addWeekdaysUtc(dateStr, normalized.interval);
    case 'weekly':
      return addDaysUtc(dateStr, normalized.interval * 7);
    case 'monthly':
      return addMonthsClampedUtc(dateStr, normalized.interval);
    case 'yearly':
      return addYearsClampedUtc(dateStr, normalized.interval);
    default:
      return null;
  }
};

export const isTomorrowWeekend = (now = new Date(), timeZone) => {
  const base = parseValidDate(now) || new Date();
  const tz = timeZone ? resolveReminderTimeZone(timeZone) : getBrowserTimeZone();
  const todayKey = formatDateParts(getZonedParts(base, tz));
  const tomorrowKey = addDaysUtc(todayKey, 1);
  const dow = getUtcDayOfWeek(tomorrowKey);
  return dow === 0 || dow === 6;
};

export const buildQuickReminderIso = (preset, now = new Date(), timeZone) => {
  const base = parseValidDate(now) || new Date();
  const tz = timeZone ? resolveReminderTimeZone(timeZone) : getBrowserTimeZone();

  if (preset === 'in-1h') {
    const next = new Date(base.getTime() + 60 * 60 * 1000);
    next.setSeconds(0, 0);
    return next.toISOString();
  }

  if (preset === 'today-18') {
    const parts = getZonedParts(base, tz);
    return zonedWallTimeToUtcDate(
      { year: parts.year, month: parts.month, day: parts.day, hour: 18, minute: 0 },
      tz,
    ).toISOString();
  }

  if (preset === 'tomorrow-9' || preset === 'next-weekday-9') {
    const parts = getZonedParts(base, tz);
    const todayKey = formatDateParts(parts);
    let targetKey = addDaysUtc(todayKey, 1);
    if (preset === 'next-weekday-9') {
      const dow = getUtcDayOfWeek(targetKey);
      if (dow === 6) targetKey = addDaysUtc(targetKey, 2);
      else if (dow === 0) targetKey = addDaysUtc(targetKey, 1);
    }
    const targetParts = parseDateKeyParts(targetKey);
    return zonedWallTimeToUtcDate(
      {
        year: targetParts.year,
        month: targetParts.month,
        day: targetParts.day,
        hour: 9,
        minute: 0,
      },
      tz,
    ).toISOString();
  }

  return '';
};

export const advanceRecurringReminderIso = (remindAtIso, recurrence, {
  now = new Date(),
  timeZone,
  anchorDate = '',
} = {}) => {
  const remindDate = parseValidDate(remindAtIso);
  const normalized = normalizeTaskRecurrence(recurrence);
  if (!remindDate || !normalized) return null;

  const tz = resolveReminderTimeZone(timeZone);
  const nowDate = parseValidDate(now) || new Date();
  const wallTime = getZonedParts(remindDate, tz);
  const todayKey = formatDateParts(getZonedParts(nowDate, tz));

  const buildCandidateIso = (dateKey) => {
    const parts = parseDateKeyParts(dateKey);
    if (!parts) return null;
    return zonedWallTimeToUtcDate(
      { year: parts.year, month: parts.month, day: parts.day, hour: wallTime.hour, minute: wallTime.minute },
      tz,
    );
  };

  let dateKey = '';
  const validAnchor = parseDateKeyParts(anchorDate) ? String(anchorDate).trim() : '';
  if (validAnchor) {
    dateKey = validAnchor;
    if (normalized.type === 'weekdays') {
      const dow = getUtcDayOfWeek(dateKey);
      if (dow === 6) dateKey = addDaysUtc(dateKey, 2);
      else if (dow === 0) dateKey = addDaysUtc(dateKey, 1);
    }
    const initialCandidate = buildCandidateIso(dateKey);
    if (initialCandidate && initialCandidate.getTime() > nowDate.getTime()) {
      return initialCandidate.toISOString();
    }
    if (normalized.type === 'weekdays' && normalized.interval === 1) {
      const twoDaysAgoKey = addDaysUtc(todayKey, -2);
      if (twoDaysAgoKey && dateKey < twoDaysAgoKey) {
        dateKey = addDaysUtc(todayKey, -1) || dateKey;
      }
    }
  } else {
    dateKey = formatDateParts(wallTime);
    if (normalized.type === 'weekdays' && normalized.interval === 1) {
      const twoDaysAgoKey = addDaysUtc(todayKey, -2);
      if (twoDaysAgoKey && dateKey < twoDaysAgoKey) {
        dateKey = addDaysUtc(todayKey, -1) || dateKey;
      }
    }
  }

  for (let step = 0; step < 4000; step += 1) {
    const nextKey = stepRecurringDateKey(dateKey, normalized);
    if (!nextKey || nextKey === dateKey) return null;
    dateKey = nextKey;
    const candidate = buildCandidateIso(dateKey);
    if (!candidate) return null;
    if (candidate.getTime() > nowDate.getTime()) {
      return candidate.toISOString();
    }
  }

  return null;
};

export const shiftReminderToDueDateIso = (remindAtIso, oldDueDate, newDueDate, timeZone) => {
  const remindDate = parseValidDate(remindAtIso);
  if (!remindDate) return null;
  if (!parseDateKeyParts(oldDueDate) || !parseDateKeyParts(newDueDate)) return null;
  const oldKey = String(oldDueDate).trim();
  const newKey = String(newDueDate).trim();
  if (oldKey === newKey) return null;

  const tz = resolveReminderTimeZone(timeZone);
  const currentLocalDate = parseReminderDateTimeInputs(remindDate.toISOString(), tz).date;
  if (currentLocalDate !== oldKey) return null;

  const shiftedIso = computeNextRecurringReminderIso(remindDate.toISOString(), newKey, tz);
  if (!shiftedIso) return null;
  return { remindAt: shiftedIso, reminderTimezone: tz };
};

export const hasActiveTaskReminder = (todo = {}) => (
  Boolean(todo?.remindAt || todo?.remind_at) && todo?.status !== 'Done'
);

export const getTaskReminderState = (todo = {}, now = new Date()) => {
  const remindAt = todo?.remindAt || todo?.remind_at || '';
  const sentAt = todo?.reminderSentAt || todo?.reminder_sent_at || '';
  const remindDate = parseValidDate(remindAt);
  if (!remindDate) return 'none';
  if (parseValidDate(sentAt)) return 'sent';
  const nowDate = parseValidDate(now) || new Date();
  return remindDate.getTime() <= nowDate.getTime() ? 'due' : 'scheduled';
};

export const formatTaskReminderBadge = (todo = {}, { now = new Date(), timeZone } = {}) => {
  const remindAt = todo?.remindAt || todo?.remind_at || '';
  const remindDate = parseValidDate(remindAt);
  if (!remindDate) return null;

  const tz = timeZone || todo?.reminderTimezone || todo?.reminder_timezone || getBrowserTimeZone();
  const resolvedTz = resolveReminderTimeZone(tz);
  const nowDate = parseValidDate(now) || new Date();
  const state = getTaskReminderState(todo, nowDate);
  const targetParts = getZonedParts(remindDate, resolvedTz);
  const todayParts = getZonedParts(nowDate, resolvedTz);
  const tomorrowUtc = new Date(Date.UTC(todayParts.year, todayParts.month - 1, todayParts.day + 1));
  const targetDateKey = formatDateParts(targetParts);
  const todayDateKey = formatDateParts(todayParts);
  const tomorrowDateKey = formatDateParts({
    year: tomorrowUtc.getUTCFullYear(),
    month: tomorrowUtc.getUTCMonth() + 1,
    day: tomorrowUtc.getUTCDate(),
  });
  const timeText = formatTimeParts(targetParts);

  let dayText;
  if (targetDateKey === todayDateKey) {
    dayText = 'Today';
  } else if (targetDateKey === tomorrowDateKey) {
    dayText = 'Tomorrow';
  } else {
    dayText = new Intl.DateTimeFormat('en-GB', {
      timeZone: resolvedTz,
      day: 'numeric',
      month: 'short',
    }).format(remindDate);
  }

  const recurrenceLabel = getRecurrenceShortLabel(todo?.recurrence);
  const isRecurring = Boolean(recurrenceLabel);
  const stateSuffix = state === 'sent' ? ' · Sent' : state === 'due' ? ' · Due' : '';

  if (isRecurring) {
    const isSent = state === 'sent';
    const isCompleted = String(todo?.status || '').trim().toLowerCase() === 'done';
    const text = isSent
      ? `Last: ${dayText} ${timeText}`
      : isCompleted
        ? `${dayText} ${timeText}`
        : `Next: ${dayText} ${timeText}`;
    const title = isSent
      ? `Repeating reminder (${recurrenceLabel}): last alert sent ${dayText} at ${timeText} (${resolvedTz})${stateSuffix}`
      : isCompleted
        ? `Repeating reminder (${recurrenceLabel}): ${dayText} at ${timeText} (${resolvedTz}) · Task completed`
        : `Repeating reminder (${recurrenceLabel}): next alert ${dayText} at ${timeText} (${resolvedTz})${stateSuffix}`;
    return {
      text,
      compactText: `${dayText} ${timeText}`,
      timeText,
      isRecurring: true,
      recurrenceLabel,
      state,
      title,
    };
  }

  const labelPrefix = state === 'sent'
    ? 'Reminder sent'
    : state === 'due'
      ? 'Reminder due'
      : 'Reminder';

  return {
    text: `${dayText} ${timeText}`,
    compactText: `${dayText} ${timeText}`,
    timeText,
    isRecurring: false,
    recurrenceLabel: '',
    state,
    title: `${labelPrefix}: ${dayText} at ${timeText} (${resolvedTz})${stateSuffix}`,
  };
};

export const computeNextRecurringReminderIso = (remindAtIso, nextDueDateStr, timeZone) => {
  const remindDate = parseValidDate(remindAtIso);
  const dateMatch = ISO_DATE_PATTERN.exec(String(nextDueDateStr || '').trim());
  if (!remindDate || !dateMatch) return null;

  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  if (!isValidCalendarDateParts(year, month, day)) return null;

  const tz = resolveReminderTimeZone(timeZone);
  const wallTime = getZonedParts(remindDate, tz);
  return zonedWallTimeToUtcDate(
    { year, month, day, hour: wallTime.hour, minute: wallTime.minute },
    tz,
  ).toISOString();
};

export const isTaskReminderDue = (todo = {}, {
  now = new Date(),
  windowMinutes = DEFAULT_TASK_REMINDER_WINDOW_MINUTES,
} = {}) => {
  const status = todo?.status || 'Open';
  if (status !== 'Open') return { due: false, reason: 'not_open', remindAtMs: null };

  const remindAtRaw = todo?.remindAt || todo?.remind_at || null;
  const remindDate = parseValidDate(remindAtRaw);
  if (!remindDate) return { due: false, reason: 'missing_remind_at', remindAtMs: null };

  const sentAtRaw = todo?.reminderSentAt || todo?.reminder_sent_at || null;
  if (parseValidDate(sentAtRaw)) return { due: false, reason: 'already_sent', remindAtMs: remindDate.getTime() };

  const nowDate = parseValidDate(now) || new Date();
  const remindAtMs = remindDate.getTime();
  const nowMs = nowDate.getTime();

  if (remindAtMs > nowMs) {
    return { due: false, reason: 'future', remindAtMs };
  }

  const maxLagMs = Math.max(1, Number(windowMinutes) || DEFAULT_TASK_REMINDER_WINDOW_MINUTES) * 60 * 1000;
  if (nowMs - remindAtMs > maxLagMs) {
    return { due: false, reason: 'stale', remindAtMs };
  }

  return { due: true, reason: 'due', remindAtMs };
};
