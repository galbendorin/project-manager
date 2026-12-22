import {
  DEFAULT_TASK_REMINDER_TIMEZONE,
  buildReminderIsoFromLocalInputs,
  parseReminderDateTimeInputs,
  resolveReminderTimeZone,
} from './taskReminders.js';

const formatDateKey = ({ year, month, day }) => (
  `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
);

const addDaysToDateKey = (dateKey, offsetDays) => {
  const [year, month, day] = dateKey.split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + offsetDays));
  return formatDateKey({
    year: next.getUTCFullYear(),
    month: next.getUTCMonth() + 1,
    day: next.getUTCDate(),
  });
};

const getZonedTodayKey = (now, timeZone) => {
  const tz = resolveReminderTimeZone(timeZone);
  return parseReminderDateTimeInputs(now.toISOString(), tz).date;
};

const normalizeTimeTokens = (hourRaw, minuteRaw = '00', meridiemRaw = '') => {
  let hour = Number(hourRaw);
  const minute = Number(minuteRaw || 0);
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || minute < 0 || minute > 59) {
    return '';
  }

  const meridiem = String(meridiemRaw || '').toLowerCase();
  if (meridiem) {
    if (hour < 1 || hour > 12) return '';
    if (meridiem === 'pm' && hour < 12) hour += 12;
    if (meridiem === 'am' && hour === 12) hour = 0;
  } else if (hour < 0 || hour > 23) {
    return '';
  }

  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
};

const cleanupTitle = (value) => (
  String(value || '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,;:\-.]+|[\s,;:\-.]+$/g, '')
    .trim()
);

/**
 * Parses natural-language quick capture dictation (e.g. from iPhone Siri / Apple Shortcuts)
 * into a clean task title, optional due date, and optional timed reminder.
 */
export const parseQuickCaptureText = (rawText = '', {
  now = new Date(),
  timeZone = DEFAULT_TASK_REMINDER_TIMEZONE,
} = {}) => {
  const tz = resolveReminderTimeZone(timeZone);
  const original = String(rawText || '').trim().replace(/\s+/g, ' ');
  if (!original) {
    return { title: '', dueDate: '', remindAt: '', reminderTimezone: '' };
  }

  const nowDate = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const todayKey = getZonedTodayKey(nowDate, tz);
  const tomorrowKey = addDaysToDateKey(todayKey, 1);

  // Strip optional leading voice phrasing ("remind me to ...", "add reminder to ...").
  let working = original
    .replace(/^(?:please\s+)?(?:add\s+(?:a\s+)?)?(?:remind\s+me\s+to|reminder\s+to|task\s*:)\s+/i, '')
    .trim();

  // 1. Relative offset: "in 30 minutes", "in 2 hours", "in 1 hr", "in 45 mins"
  const relativeMatch = working.match(/\b(?:in)\s+(\d{1,3})\s*(minutes?|mins?|hours?|hrs?)\b/i);
  if (relativeMatch) {
    const amount = Number(relativeMatch[1]);
    const isHours = /^h/i.test(relativeMatch[2]);
    const offsetMs = amount * (isHours ? 60 : 1) * 60 * 1000;
    if (amount > 0 && offsetMs <= 30 * 24 * 60 * 60 * 1000) {
      const target = new Date(nowDate.getTime() + offsetMs);
      target.setSeconds(0, 0);
      const targetLocal = parseReminderDateTimeInputs(target.toISOString(), tz);
      const title = cleanupTitle(working.replace(relativeMatch[0], ' ')) || original;
      return {
        title,
        dueDate: targetLocal.date,
        remindAt: target.toISOString(),
        reminderTimezone: tz,
      };
    }
  }

  // 2. Explicit day + optional time: "tomorrow at 9:30", "today at 5pm", "2026-12-25 at 08:00"
  const dayTimeMatch = working.match(
    /\b(today|tomorrow|(\d{4}-\d{2}-\d{2}))(?:\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?)?\b/i,
  );
  if (dayTimeMatch) {
    const dayToken = dayTimeMatch[1].toLowerCase();
    const dateKey = dayToken === 'today'
      ? todayKey
      : dayToken === 'tomorrow'
        ? tomorrowKey
        : dayTimeMatch[2];
    const hasTime = Boolean(dayTimeMatch[3]);
    const timeStr = hasTime ? normalizeTimeTokens(dayTimeMatch[3], dayTimeMatch[4], dayTimeMatch[5]) : '';
    const remindAt = timeStr ? buildReminderIsoFromLocalInputs(dateKey, timeStr, tz) : '';
    if (!hasTime || remindAt) {
      const title = cleanupTitle(working.replace(dayTimeMatch[0], ' ')) || original;
      return {
        title,
        dueDate: dateKey,
        remindAt,
        reminderTimezone: remindAt ? tz : '',
      };
    }
  }

  // 3. Explicit time only: "at 14:15", "at 6pm", "at 9:30 am"
  const timeOnlyMatch = working.match(/\bat\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i);
  if (timeOnlyMatch) {
    const timeStr = normalizeTimeTokens(timeOnlyMatch[1], timeOnlyMatch[2], timeOnlyMatch[3]);
    if (timeStr) {
      const todayCandidateIso = buildReminderIsoFromLocalInputs(todayKey, timeStr, tz);
      if (todayCandidateIso) {
        const useTomorrow = new Date(todayCandidateIso).getTime() <= nowDate.getTime();
        const chosenDate = useTomorrow ? tomorrowKey : todayKey;
        const remindAt = useTomorrow
          ? buildReminderIsoFromLocalInputs(tomorrowKey, timeStr, tz)
          : todayCandidateIso;
        const title = cleanupTitle(working.replace(timeOnlyMatch[0], ' ')) || original;
        return {
          title,
          dueDate: chosenDate,
          remindAt,
          reminderTimezone: tz,
        };
      }
    }
  }

  return {
    title: cleanupTitle(working) || original,
    dueDate: '',
    remindAt: '',
    reminderTimezone: '',
  };
};

/**
 * Extracts an optional Life Pillar hint from quick-capture text without changing
 * the return shape of parseQuickCaptureText.
 */
export const extractQuickCapturePillarTag = (rawText = '') => {
  const original = String(rawText || '').trim().replace(/\s+/g, ' ');
  if (!original) {
    return { text: '', pillarHint: '', explicitSyntax: '' };
  }

  const prefixMatch = original.match(/(?:^|\s)pillar:\s*([A-Za-z][A-Za-z0-9 &_-]{0,49})$/i);
  if (prefixMatch) {
    const stripped = original.slice(0, prefixMatch.index).trim().replace(/\s+/g, ' ');
    return {
      text: stripped,
      pillarHint: prefixMatch[1].trim(),
      explicitSyntax: 'pillar_prefix',
    };
  }

  const hashMatch = original.match(/(?:^|\s)#([A-Za-z][A-Za-z0-9_-]{0,40})(?=\s|$)/);
  if (hashMatch) {
    const stripped = (
      `${original.slice(0, hashMatch.index)} ${original.slice(hashMatch.index + hashMatch[0].length)}`
    ).trim().replace(/\s+/g, ' ');
    return {
      text: stripped,
      pillarHint: hashMatch[1].trim(),
      explicitSyntax: 'hashtag',
    };
  }

  return {
    text: original,
    pillarHint: '',
    explicitSyntax: '',
  };
};
