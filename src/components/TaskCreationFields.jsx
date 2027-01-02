import React from 'react';
import { getTodoCreationDueDate } from '../utils/todoCalendarSections';
import { MATRIX_QUADRANTS } from '../utils/todoEisenhower';
import {
  buildQuickReminderIso,
  buildReminderIsoFromLocalInputs,
  getBrowserTimeZone,
  isTomorrowWeekend,
  parseReminderDateTimeInputs,
} from '../utils/taskReminders';

export default function TaskCreationFields({ draft, onChange, today, projects = [], showProject = true, matrix = false }) {
  const tomorrow = getTodoCreationDueDate('today', today, 'tomorrow');
  const friday = getTodoCreationDueDate('this_week', today);
  const browserTz = getBrowserTimeZone();
  const useNextWeekdayPreset = draft.repeat === 'weekdays' && isTomorrowWeekend(new Date(), browserTz);
  const reminderTz = draft.reminderTimezone || browserTz;
  const parsedReminder = parseReminderDateTimeInputs(draft.remindAt, reminderTz);
  const reminderDateValue = draft.reminderDateDraft ?? parsedReminder.date;
  const reminderTimeValue = draft.reminderTimeDraft ?? parsedReminder.time;

  const changeDeadline = value => {
    const dueDate = value === 'none' ? '' : value;
    onChange({ dueDate, ...(!draft.workDayExplicit ? { workDay: dueDate || draft.fallbackDay || '' } : {}) });
  };
  const changeReminder = (nextDate, nextTime) => {
    const tz = draft.reminderTimezone || getBrowserTimeZone();
    const remindAt = nextDate && nextTime ? buildReminderIsoFromLocalInputs(nextDate, nextTime, tz) : '';
    onChange({
      reminderDateDraft: nextDate,
      reminderTimeDraft: nextTime,
      remindAt,
      reminderTimezone: remindAt ? tz : '',
    });
  };
  const applyPreset = (preset) => {
    const tz = getBrowserTimeZone();
    const remindAt = buildQuickReminderIso(preset, new Date(), tz);
    if (!remindAt) return;
    const parts = parseReminderDateTimeInputs(remindAt, tz);
    onChange({
      reminderDateDraft: parts.date,
      reminderTimeDraft: parts.time,
      remindAt,
      reminderTimezone: tz,
    });
  };
  const clearReminder = () => {
    onChange({
      reminderDateDraft: '',
      reminderTimeDraft: '',
      remindAt: '',
      reminderTimezone: '',
    });
  };

  return <div className="task-creation-fields">
    <label>Due date
      <select aria-label="Due date shortcut" value="" onChange={event => { if (event.target.value !== 'custom') changeDeadline(event.target.value); }}>
        <option value="">Choose date…</option><option value={today}>Today</option><option value={tomorrow}>Tomorrow</option><option value={friday}>Friday ({friday})</option><option value="custom">Choose a date below</option><option value="none">No deadline</option>
      </select>
      <input aria-label="Due date for new task" type="date" value={draft.dueDate || ''} onChange={event => changeDeadline(event.target.value)} />
    </label>
    {showProject ? <label>Project<select aria-label="Project for new task" value={draft.projectId || 'other'} onChange={event => onChange({ projectId: event.target.value === 'other' ? null : event.target.value })}><option value="other">Other / no project</option>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label> : null}
    <label>Repeat<select aria-label="Repeat for new task" value={draft.repeat || 'none'} onChange={event => onChange({ repeat: event.target.value })}>{[['none','One-time'],['weekdays','Weekdays'],['weekly','Weekly'],['monthly','Monthly'],['yearly','Yearly']].map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    {matrix ? <>
      <label>Quadrant<select aria-label="Quadrant for new task" value={draft.quadrant} onChange={event => onChange({ quadrant: event.target.value })}>{MATRIX_QUADRANTS.map((quadrant,index) => <option key={quadrant.id} value={quadrant.id}>{`Q${index + 1} · ${quadrant.title}`}</option>)}</select></label>
      <label>Personal work day<input aria-label="Personal work day for new task" type="date" value={draft.workDay || ''} onChange={event => onChange({ workDay: event.target.value, workDayExplicit: true })} /></label>
      {draft.dueDate && draft.dueDate < today ? <p>This deadline is overdue. Your chosen quadrant stays unchanged.</p> : null}
    </> : null}
    <div className="task-reminder-creation">
      <span className="task-reminder-creation-label">Remind me (optional)</span>
      <div className="task-reminder-editor-inputs">
        <label>Reminder date<input aria-label="Reminder date for new task" type="date" value={reminderDateValue} onChange={event => changeReminder(event.target.value, reminderTimeValue)} /></label>
        <label>Reminder time<input aria-label="Reminder time for new task" type="time" value={reminderTimeValue} onChange={event => changeReminder(reminderDateValue || draft.dueDate || today, event.target.value)} /></label>
      </div>
      <div className="task-reminder-presets">
        <button type="button" onClick={() => applyPreset('in-1h')}>+1h</button>
        <button type="button" onClick={() => applyPreset(useNextWeekdayPreset ? 'next-weekday-9' : 'tomorrow-9')}>{useNextWeekdayPreset ? 'Next weekday 09:00' : 'Tomorrow 09:00'}</button>
        {(reminderDateValue || reminderTimeValue || draft.remindAt) ? <button type="button" onClick={clearReminder}>Clear</button> : null}
      </div>
    </div>
  </div>;
}
