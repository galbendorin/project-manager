import test from 'node:test';
import assert from 'node:assert/strict';

import { extractQuickCapturePillarTag, parseQuickCaptureText } from './quickCaptureParser.js';

const now = new Date('2026-12-20T14:00:00.000Z'); // Sunday 14:00 GMT in Europe/London

test('parseQuickCaptureText handles tomorrow/today with explicit 24h and 12h times', () => {
  assert.deepEqual(
    parseQuickCaptureText('Call dentist tomorrow at 9:30', { now, timeZone: 'Europe/London' }),
    {
      title: 'Call dentist',
      dueDate: '2026-12-21',
      remindAt: '2026-12-21T09:30:00.000Z',
      reminderTimezone: 'Europe/London',
    },
  );
  assert.deepEqual(
    parseQuickCaptureText('Review PR tomorrow at 9am', { now, timeZone: 'Europe/London' }),
    {
      title: 'Review PR',
      dueDate: '2026-12-21',
      remindAt: '2026-12-21T09:00:00.000Z',
      reminderTimezone: 'Europe/London',
    },
  );
  assert.deepEqual(
    parseQuickCaptureText('Submit report today at 17:00', { now, timeZone: 'Europe/London' }),
    {
      title: 'Submit report',
      dueDate: '2026-12-20',
      remindAt: '2026-12-20T17:00:00.000Z',
      reminderTimezone: 'Europe/London',
    },
  );
});

test('parseQuickCaptureText handles relative offsets and rolls past time-of-day to tomorrow', () => {
  assert.deepEqual(
    parseQuickCaptureText('Buy flowers in 2 hours', { now, timeZone: 'Europe/London' }),
    {
      title: 'Buy flowers',
      dueDate: '2026-12-20',
      remindAt: '2026-12-20T16:00:00.000Z',
      reminderTimezone: 'Europe/London',
    },
  );
  assert.deepEqual(
    parseQuickCaptureText('Check oven in 30 minutes', { now, timeZone: 'Europe/London' }),
    {
      title: 'Check oven',
      dueDate: '2026-12-20',
      remindAt: '2026-12-20T14:30:00.000Z',
      reminderTimezone: 'Europe/London',
    },
  );
  assert.deepEqual(
    parseQuickCaptureText('Call mum at 6pm', { now, timeZone: 'Europe/London' }),
    {
      title: 'Call mum',
      dueDate: '2026-12-20',
      remindAt: '2026-12-20T18:00:00.000Z',
      reminderTimezone: 'Europe/London',
    },
  );
  // 08:00 has already passed at 14:00, so it rolls forward to tomorrow morning.
  assert.deepEqual(
    parseQuickCaptureText('Remind me to take vitamins at 8am', { now, timeZone: 'Europe/London' }),
    {
      title: 'take vitamins',
      dueDate: '2026-12-21',
      remindAt: '2026-12-21T08:00:00.000Z',
      reminderTimezone: 'Europe/London',
    },
  );
});

test('parseQuickCaptureText leaves plain text without reminder time', () => {
  assert.deepEqual(
    parseQuickCaptureText('Draft project brief', { now, timeZone: 'Europe/London' }),
    {
      title: 'Draft project brief',
      dueDate: '',
      remindAt: '',
      reminderTimezone: '',
    },
  );
  assert.deepEqual(
    parseQuickCaptureText('   ', { now, timeZone: 'Europe/London' }),
    {
      title: '',
      dueDate: '',
      remindAt: '',
      reminderTimezone: '',
    },
  );
});

test('extractQuickCapturePillarTag parses pillar: prefix and #hashtag while ignoring ticket numbers', () => {
  assert.deepEqual(
    extractQuickCapturePillarTag('Read Atomic Habits tomorrow at 8pm pillar: Personal Growth'),
    {
      text: 'Read Atomic Habits tomorrow at 8pm',
      pillarHint: 'Personal Growth',
      explicitSyntax: 'pillar_prefix',
    },
  );
  assert.deepEqual(
    extractQuickCapturePillarTag('Book physio #Health tomorrow at 9:30'),
    {
      text: 'Book physio tomorrow at 9:30',
      pillarHint: 'Health',
      explicitSyntax: 'hashtag',
    },
  );
  assert.deepEqual(
    extractQuickCapturePillarTag('Review PR #123 tomorrow'),
    {
      text: 'Review PR #123 tomorrow',
      pillarHint: '',
      explicitSyntax: '',
    },
  );
  assert.deepEqual(
    extractQuickCapturePillarTag('   '),
    {
      text: '',
      pillarHint: '',
      explicitSyntax: '',
    },
  );
});
