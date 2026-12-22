import React from 'react';
import { formatTaskReminderBadge } from '../utils/taskReminders';

export default function TaskReminderBadge({ todo, compact = false, now }) {
  const badge = formatTaskReminderBadge(todo, now ? { now } : undefined);
  if (!badge) return null;

  const stateClass = badge.state === 'sent'
    ? 'task-reminder-badge--sent'
    : badge.state === 'due'
      ? 'task-reminder-badge--due'
      : 'task-reminder-badge--scheduled';

  return (
    <span
      className={`task-reminder-badge ${stateClass}${compact ? ' task-reminder-badge--compact' : ''}`}
      title={badge.title}
      aria-label={badge.title}
    >
      <svg
        width="11"
        height="11"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
        <path d="M13.73 21a2 2 0 0 1-3.46 0" />
      </svg>
      <span>{compact ? (badge.compactText || badge.text) : badge.text}{badge.state === 'sent' && !compact ? ' · Sent' : badge.state === 'due' && !compact ? ' · Due' : ''}</span>
    </span>
  );
}
