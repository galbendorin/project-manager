import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_TASK_REMINDER_TIMEZONE,
  advanceRecurringReminderIso,
  buildQuickReminderIso,
  buildReminderIsoFromLocalInputs,
  computeNextRecurringReminderIso,
  formatTaskReminderBadge,
  getBrowserTimeZone,
  getRecurrenceShortLabel,
  getTaskReminderState,
  hasActiveTaskReminder,
  isTaskReminderDue,
  isTomorrowWeekend,
  normalizeTaskRecurrence,
  parseReminderDateTimeInputs,
  shiftReminderToDueDateIso,
} from './taskReminders.js';

test('parseReminderDateTimeInputs and buildReminderIsoFromLocalInputs handle valid and invalid inputs', () => {
  assert.deepEqual(parseReminderDateTimeInputs('', 'Europe/London'), { date: '', time: '' });
  assert.deepEqual(parseReminderDateTimeInputs('not-a-date', 'Europe/London'), { date: '', time: '' });

  // Winter GMT
  assert.deepEqual(parseReminderDateTimeInputs('2026-12-21T09:15:00.000Z', 'Europe/London'), {
    date: '2026-12-21',
    time: '09:15',
  });
  // Summer BST
  assert.deepEqual(parseReminderDateTimeInputs('2026-07-15T08:30:00.000Z', 'Europe/London'), {
    date: '2026-07-15',
    time: '09:30',
  });

  // Invalid calendar dates (no rollover) and invalid times
  assert.equal(buildReminderIsoFromLocalInputs('2026-02-30', '09:00', 'Europe/London'), '');
  assert.equal(buildReminderIsoFromLocalInputs('2026-12-21', '25:00', 'Europe/London'), '');
  assert.equal(buildReminderIsoFromLocalInputs('2026-12-21', '', 'Europe/London'), '');
  assert.equal(buildReminderIsoFromLocalInputs('', '09:00', 'Europe/London'), '');

  // Explicit timezone round-trip across GMT and BST
  assert.equal(
    buildReminderIsoFromLocalInputs('2026-12-21', '09:15', 'Europe/London'),
    '2026-12-21T09:15:00.000Z',
  );
  assert.equal(
    buildReminderIsoFromLocalInputs('2026-07-15', '09:30', 'Europe/London'),
    '2026-07-15T08:30:00.000Z',
  );
  assert.ok(typeof getBrowserTimeZone() === 'string' && getBrowserTimeZone().length > 0);
  assert.equal(DEFAULT_TASK_REMINDER_TIMEZONE, 'Europe/London');
});

test('buildQuickReminderIso computes +1h, today 18:00, tomorrow 09:00, and next-weekday-9', () => {
  const winterNow = new Date('2026-12-20T14:25:42.000Z'); // Sunday
  assert.equal(buildQuickReminderIso('in-1h', winterNow, 'Europe/London'), '2026-12-20T15:25:00.000Z');
  assert.equal(buildQuickReminderIso('today-18', winterNow, 'Europe/London'), '2026-12-20T18:00:00.000Z');
  assert.equal(buildQuickReminderIso('tomorrow-9', winterNow, 'Europe/London'), '2026-12-21T09:00:00.000Z');
  assert.equal(buildQuickReminderIso('next-weekday-9', winterNow, 'Europe/London'), '2026-12-21T09:00:00.000Z');

  // Friday -> next weekday jumps to Monday
  const fridayNow = new Date('2026-12-25T10:00:00.000Z'); // Friday
  assert.equal(isTomorrowWeekend(fridayNow, 'Europe/London'), true);
  assert.equal(buildQuickReminderIso('next-weekday-9', fridayNow, 'Europe/London'), '2026-12-28T09:00:00.000Z');

  // Saturday -> next weekday jumps to Monday
  const saturdayNow = new Date('2026-12-26T10:00:00.000Z'); // Saturday
  assert.equal(isTomorrowWeekend(saturdayNow, 'Europe/London'), true);
  assert.equal(buildQuickReminderIso('next-weekday-9', saturdayNow, 'Europe/London'), '2026-12-28T09:00:00.000Z');

  // Monday -> tomorrow is Tuesday (not weekend)
  const mondayNow = new Date('2026-12-21T10:00:00.000Z'); // Monday
  assert.equal(isTomorrowWeekend(mondayNow, 'Europe/London'), false);
  assert.equal(buildQuickReminderIso('next-weekday-9', mondayNow, 'Europe/London'), '2026-12-22T09:00:00.000Z');

  // Across UK GMT -> BST boundary
  const preDstNow = new Date('2026-03-28T14:00:00.000Z');
  assert.equal(buildQuickReminderIso('tomorrow-9', preDstNow, 'Europe/London'), '2026-03-29T08:00:00.000Z');
  assert.equal(buildQuickReminderIso('next-weekday-9', preDstNow, 'Europe/London'), '2026-03-30T08:00:00.000Z');
  assert.equal(buildQuickReminderIso('unknown', winterNow, 'Europe/London'), '');
});

test('computeNextRecurringReminderIso preserves wall-clock time across DST changes', () => {
  // GMT -> BST
  assert.equal(
    computeNextRecurringReminderIso('2026-03-27T09:00:00.000Z', '2026-03-30', 'Europe/London'),
    '2026-03-30T08:00:00.000Z',
  );
  // BST -> GMT
  assert.equal(
    computeNextRecurringReminderIso('2026-10-23T08:00:00.000Z', '2026-10-26', 'Europe/London'),
    '2026-10-26T09:00:00.000Z',
  );
  // Invalid timezone falls back to Europe/London
  assert.equal(
    computeNextRecurringReminderIso('2026-03-27T09:00:00.000Z', '2026-03-30', 'Invalid/Zone'),
    '2026-03-30T08:00:00.000Z',
  );
  assert.equal(computeNextRecurringReminderIso('', '2026-03-30', 'Europe/London'), null);
  assert.equal(computeNextRecurringReminderIso('2026-03-27T09:00:00.000Z', 'bad-date', 'Europe/London'), null);
});

test('advanceRecurringReminderIso handles weekdays, overdue fast-forward, weekly/monthly, and DST', () => {
  assert.deepEqual(normalizeTaskRecurrence('weekday'), { type: 'weekdays', interval: 1 });
  assert.deepEqual(normalizeTaskRecurrence({ type: 'ANNUAL', interval: 2 }), { type: 'yearly', interval: 2 });
  assert.equal(normalizeTaskRecurrence('none'), null);
  assert.equal(getRecurrenceShortLabel({ type: 'weekdays', interval: 1 }), 'Weekdays');

  // Mon 09:00 -> Tue 09:00
  assert.equal(
    advanceRecurringReminderIso('2026-12-21T09:00:00.000Z', { type: 'weekdays', interval: 1 }, {
      now: new Date('2026-12-21T09:05:00.000Z'),
      timeZone: 'Europe/London',
    }),
    '2026-12-22T09:00:00.000Z',
  );

  // Fri 09:00 -> Mon 09:00 (skips weekend)
  assert.equal(
    advanceRecurringReminderIso('2026-12-25T09:00:00.000Z', { type: 'weekdays', interval: 1 }, {
      now: new Date('2026-12-25T09:10:00.000Z'),
      timeZone: 'Europe/London',
    }),
    '2026-12-28T09:00:00.000Z',
  );

  // Multi-week overdue: before today's 09:00 -> stays today 09:00
  assert.equal(
    advanceRecurringReminderIso('2026-12-01T09:00:00.000Z', { type: 'weekdays', interval: 1 }, {
      now: new Date('2026-12-22T08:00:00.000Z'), // Tuesday 08:00
      timeZone: 'Europe/London',
    }),
    '2026-12-22T09:00:00.000Z',
  );

  // Multi-week overdue: after today's 09:00 -> jumps to tomorrow 09:00
  assert.equal(
    advanceRecurringReminderIso('2026-12-01T09:00:00.000Z', { type: 'weekdays', interval: 1 }, {
      now: new Date('2026-12-22T10:00:00.000Z'), // Tuesday 10:00
      timeZone: 'Europe/London',
    }),
    '2026-12-23T09:00:00.000Z',
  );

  // Anchor date in the past skips forward strictly past now
  assert.equal(
    advanceRecurringReminderIso('2026-12-10T09:00:00.000Z', { type: 'weekdays', interval: 1 }, {
      now: new Date('2026-12-22T10:00:00.000Z'),
      timeZone: 'Europe/London',
      anchorDate: '2026-12-11',
    }),
    '2026-12-23T09:00:00.000Z',
  );

  // Anchor date 16+ years overdue still fast-jumps past 4,000-step cap
  assert.equal(
    advanceRecurringReminderIso('2010-01-01T09:00:00.000Z', { type: 'weekdays', interval: 1 }, {
      now: new Date('2026-12-22T09:05:00.000Z'),
      timeZone: 'Europe/London',
      anchorDate: '2010-01-04',
    }),
    '2026-12-23T09:00:00.000Z',
  );

  // Weekly cadence + GMT->BST transition
  assert.equal(
    advanceRecurringReminderIso('2026-03-27T09:00:00.000Z', { type: 'weekly', interval: 1 }, {
      now: new Date('2026-03-27T09:05:00.000Z'),
      timeZone: 'Europe/London',
    }),
    '2026-04-03T08:00:00.000Z',
  );

  // Monthly clamped (31 Jan -> 28 Feb)
  assert.equal(
    advanceRecurringReminderIso('2026-01-31T09:00:00.000Z', { type: 'monthly', interval: 1 }, {
      now: new Date('2026-01-31T09:05:00.000Z'),
      timeZone: 'Europe/London',
    }),
    '2026-02-28T09:00:00.000Z',
  );

  // Invalid recurrence returns null
  assert.equal(advanceRecurringReminderIso('2026-12-21T09:00:00.000Z', null), null);
});

test('shiftReminderToDueDateIso moves anchored reminders and preserves custom-date reminders', () => {
  assert.deepEqual(
    shiftReminderToDueDateIso('2026-03-27T09:00:00.000Z', '2026-03-27', '2026-03-30', 'Europe/London'),
    { remindAt: '2026-03-30T08:00:00.000Z', reminderTimezone: 'Europe/London' },
  );
  // Reminder on a different day than oldDueDate is NOT shifted
  assert.equal(
    shiftReminderToDueDateIso('2026-03-26T09:00:00.000Z', '2026-03-27', '2026-03-30', 'Europe/London'),
    null,
  );
  // Cleared or unchanged due date does NOT shift
  assert.equal(shiftReminderToDueDateIso('2026-03-27T09:00:00.000Z', '2026-03-27', '', 'Europe/London'), null);
  assert.equal(shiftReminderToDueDateIso('2026-03-27T09:00:00.000Z', '2026-03-27', '2026-03-27', 'Europe/London'), null);
});

test('hasActiveTaskReminder, getTaskReminderState, and formatTaskReminderBadge reflect lifecycle states', () => {
  const now = new Date('2026-12-20T12:00:00.000Z');

  assert.equal(hasActiveTaskReminder({ remindAt: '', status: 'Open' }), false);
  assert.equal(hasActiveTaskReminder({ remindAt: '2026-12-20T15:00:00Z', status: 'Done' }), false);
  assert.equal(hasActiveTaskReminder({ remindAt: '2026-12-20T15:00:00Z', status: 'Open' }), true);

  assert.equal(getTaskReminderState({}, now), 'none');
  assert.equal(getTaskReminderState({ remindAt: '2026-12-20T15:00:00Z' }, now), 'scheduled');
  assert.equal(getTaskReminderState({ remindAt: '2026-12-20T11:50:00Z' }, now), 'due');
  assert.equal(getTaskReminderState({ remindAt: '2026-12-20T11:50:00Z', reminderSentAt: '2026-12-20T11:55:00Z' }, now), 'sent');

  const todayBadge = formatTaskReminderBadge(
    { remindAt: '2026-12-20T15:30:00Z', reminderTimezone: 'Europe/London' },
    { now },
  );
  assert.equal(todayBadge.text, 'Today 15:30');
  assert.equal(todayBadge.isRecurring, false);
  assert.equal(todayBadge.state, 'scheduled');

  const tomorrowBadge = formatTaskReminderBadge(
    { remindAt: '2026-12-21T09:00:00Z', reminderTimezone: 'Europe/London' },
    { now },
  );
  assert.equal(tomorrowBadge.text, 'Tomorrow 09:00');

  const recurringBadge = formatTaskReminderBadge(
    { remindAt: '2026-12-21T09:00:00Z', reminderTimezone: 'Europe/London', recurrence: { type: 'weekdays', interval: 1 } },
    { now },
  );
  assert.equal(recurringBadge.isRecurring, true);
  assert.equal(recurringBadge.recurrenceLabel, 'Weekdays');
  assert.equal(recurringBadge.text, 'Next: Tomorrow 09:00');
  assert.equal(recurringBadge.compactText, 'Tomorrow 09:00');
  assert.match(recurringBadge.title, /Repeating reminder \(Weekdays\): next alert Tomorrow at 09:00/);

  const recurringSentBadge = formatTaskReminderBadge(
    {
      remindAt: '2026-12-20T11:00:00Z',
      reminderSentAt: '2026-12-20T11:01:00Z',
      reminderTimezone: 'Europe/London',
      recurrence: { type: 'weekdays', interval: 1 },
    },
    { now },
  );
  assert.equal(recurringSentBadge.state, 'sent');
  assert.equal(recurringSentBadge.text, 'Last: Today 11:00');
  assert.match(recurringSentBadge.title, /last alert sent Today at 11:00/);

  const recurringDoneBadge = formatTaskReminderBadge(
    {
      status: 'Done',
      remindAt: '2026-12-21T09:00:00Z',
      reminderTimezone: 'Europe/London',
      recurrence: { type: 'weekdays', interval: 1 },
    },
    { now },
  );
  assert.equal(recurringDoneBadge.text, 'Tomorrow 09:00');
  assert.match(recurringDoneBadge.title, /Task completed/);

  const sentBadge = formatTaskReminderBadge(
    { remindAt: '2026-12-20T11:00:00Z', reminderSentAt: '2026-12-20T11:01:00Z', reminderTimezone: 'Europe/London' },
    { now },
  );
  assert.equal(sentBadge.state, 'sent');
  assert.match(sentBadge.title, /Sent/);

  const futureDateBadge = formatTaskReminderBadge(
    { remindAt: '2026-12-28T10:00:00Z', reminderTimezone: 'Europe/London' },
    { now },
  );
  assert.equal(futureDateBadge.text, '28 Dec 10:00');
  assert.equal(formatTaskReminderBadge({}, { now }), null);
});

test('isTaskReminderDue enforces open, unsent, non-future, and staleness window rules', () => {
  const now = new Date('2026-12-20T12:00:00.000Z');

  assert.equal(isTaskReminderDue({ status: 'Done', remind_at: '2026-12-20T11:55:00Z' }, { now }).reason, 'not_open');
  assert.equal(isTaskReminderDue({ status: 'Open' }, { now }).reason, 'missing_remind_at');
  assert.equal(
    isTaskReminderDue({ status: 'Open', remind_at: '2026-12-20T11:55:00Z', reminder_sent_at: '2026-12-20T11:56:00Z' }, { now }).reason,
    'already_sent',
  );
  assert.equal(isTaskReminderDue({ status: 'Open', remind_at: '2026-12-20T12:01:00Z' }, { now }).reason, 'future');
  assert.equal(isTaskReminderDue({ status: 'Open', remind_at: '2026-12-20T09:59:00Z' }, { now, windowMinutes: 120 }).reason, 'stale');

  const exactDue = isTaskReminderDue({ status: 'Open', remind_at: '2026-12-20T12:00:00Z' }, { now, windowMinutes: 120 });
  assert.equal(exactDue.due, true);
  assert.equal(exactDue.reason, 'due');

  const withinWindow = isTaskReminderDue({ status: 'Open', remind_at: '2026-12-20T10:15:00Z' }, { now, windowMinutes: 120 });
  assert.equal(withinWindow.due, true);
});
