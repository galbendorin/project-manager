import React, { useEffect, useRef, useState } from 'react';
import { formatDate, getCurrentDate } from '../utils/helpers';
import {
  buildQuickReminderIso,
  buildReminderIsoFromLocalInputs,
  formatTaskReminderBadge,
  getBrowserTimeZone,
  isTomorrowWeekend,
  normalizeTaskRecurrence,
  parseReminderDateTimeInputs,
} from '../utils/taskReminders';
import TaskCardChecklistPanel from './TaskCardChecklistPanel';
import TaskRecurrenceIndicator from './TaskRecurrenceIndicator';
import TaskReminderBadge from './TaskReminderBadge';
import TaskLifePillarBadge from './TaskLifePillarBadge';
const Field = ({ label, children }) => <label className="task-field"><span>{label}</span>{children}</label>;
const Value = ({ children }) => <div className="task-read-value">{children}</div>;
export default function TodoDetailDialog({
  todo, isMobile = false, canEdit, projectOptions = [], onClose, onDeleteTodo,
  onUpdateTodo, recurrenceOptions = [], recurrenceLabel, statusClass,
  planningControls, sourcePlanControls, projectAssignmentControls,
  descriptionDraft, onDescriptionChange, onSaveDescription,
  titleDraft, onTitleChange, onSaveTitle,
  checklists = [], checklistCanEdit = false, checklistsAvailable = true,
  checklistsLoading = false, checklistMessage = '', checklistsSaving = false,
  onRetryChecklists, onAddChecklist, onAddChecklistItems, onDeleteChecklist,
  onDeleteChecklistItem, onMoveChecklistItem, onRenameChecklist,
  onRenameChecklistItem, onToggleChecklistItem,
  onChangeStatus, statusSaving = false,
  reminderAlerts = null,
}) {
  const dialog = useRef(null), onCloseRef = useRef(onClose);
  const reminderTz = todo?.reminderTimezone || getBrowserTimeZone();
  const initialReminderInputs = parseReminderDateTimeInputs(todo?.remindAt, reminderTz);
  const [reminderDate, setReminderDate] = useState(initialReminderInputs.date);
  const [reminderTime, setReminderTime] = useState(initialReminderInputs.time);
  useEffect(() => {
    const parts = parseReminderDateTimeInputs(todo?.remindAt, todo?.reminderTimezone || getBrowserTimeZone());
    setReminderDate(parts.date);
    setReminderTime(parts.time);
  }, [todo?._id, todo?.remindAt, todo?.reminderTimezone]);
  const requestClose = () => {
    if (canEdit) {
      if (!todo?.planLink && !todo?.meta?.projectPlanLink) void onSaveTitle?.();
      void onSaveDescription?.();
    }
    onClose();
  };
  onCloseRef.current = requestClose;
  useEffect(() => {
    if (typeof document === 'undefined' || !dialog.current) return undefined;
    const origin = document.activeElement;
    dialog.current.focus({ preventScroll: true });
    const keydown = (event) => {
      if (event.defaultPrevented) return;
      if (event.key === 'Escape' && !event.target?.matches?.('select,input[type="date"],input[type="time"]')) { event.preventDefault(); onCloseRef.current?.(); }
      if (event.key !== 'Tab') return;
      const controls = [...dialog.current.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),summary,a[href]')].filter(node => node.getClientRects().length && !node.closest('[hidden]'));
      const first = controls[0], last = controls[controls.length - 1];
      if (!first) return;
      if (event.shiftKey && (document.activeElement === dialog.current || document.activeElement === first || !dialog.current.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !dialog.current.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', keydown);
    return () => { document.removeEventListener('keydown', keydown); if (origin?.isConnected) origin.focus({ preventScroll: true }); else document.querySelector('.pm-task-ui button[aria-pressed="true"]')?.focus({ preventScroll: true }); };
  }, []);
  if (!todo) return null;
  const completed = todo.status === 'Done';
  const editSchedule = canEdit && !todo.planLink && !todo.meta?.projectPlanLink;
  const update = (field, value) => onUpdateTodo(todo._id, field, value);
  const removable = canEdit && !todo.isDerived && !completed && !todo.planLink && !todo.meta?.projectPlanLink;
  const saveReminderInputs = (nextDate, nextTime) => {
    setReminderDate(nextDate);
    setReminderTime(nextTime);
    if (!nextDate && !nextTime) {
      void update('reminder', { remindAt: '', reminderTimezone: '' });
      return;
    }
    if (nextDate && nextTime) {
      const tz = reminderTz;
      const remindAt = buildReminderIsoFromLocalInputs(nextDate, nextTime, tz);
      if (remindAt) {
        void update('reminder', { remindAt, reminderTimezone: tz });
      }
    }
  };
  const applyReminderPreset = (preset) => {
    const tz = getBrowserTimeZone();
    const remindAt = buildQuickReminderIso(preset, new Date(), tz);
    if (!remindAt) return;
    const parts = parseReminderDateTimeInputs(remindAt, tz);
    setReminderDate(parts.date);
    setReminderTime(parts.time);
    void update('reminder', { remindAt, reminderTimezone: tz });
  };
  const clearReminder = () => {
    setReminderDate('');
    setReminderTime('');
    void update('reminder', { remindAt: '', reminderTimezone: '' });
  };
  return <div className={`pm-task-dialog task-dialog-overlay ${isMobile ? 'task-dialog-phone' : ''}`}>
    <button type="button" className="task-dialog-backdrop" onClick={requestClose} aria-label="Close task details" />
    <div ref={dialog} role="dialog" aria-modal="true" aria-label="Task details" tabIndex={-1} className="task-dialog-window">
      <header className="task-dialog-header">
        <div className="task-dialog-heading"><h2 className={completed ? 'line-through' : ''}>{todo.title || 'Untitled'}</h2><div className="task-context"><span className={todo.isDerived ? '' : 'task-manual-context'}>{todo.isDerived ? `Read-only source: ${todo.source || 'Derived item'}` : canEdit ? 'Editable manual task' : 'Read-only task'}</span><span className={`task-status ${statusClass?.(todo.status) || ""}`}>{todo.status || 'Open'}</span><TaskRecurrenceIndicator recurrence={todo.recurrence} /><TaskReminderBadge todo={todo} /><TaskLifePillarBadge todo={todo} /></div></div>
        <div className="task-dialog-header-actions"><button type="button" onClick={requestClose}>Close</button></div>
      </header>
      <div className="task-dialog-body">
        <Field label="Title">{editSchedule ? <input type="text" value={titleDraft?.value ?? todo.title ?? ''} onChange={e => onTitleChange ? onTitleChange(e.target.value) : update('title', e.target.value)} onBlur={() => { void onSaveTitle?.(); }} onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent?.isComposing) { e.preventDefault(); e.currentTarget.blur(); } }} /> : <Value>{todo.title || 'Untitled'}</Value>}</Field>
        {editSchedule && titleDraft && ['dirty','saving','error','invalid'].includes(titleDraft.status) ? <div className="task-description-feedback" role={['error','invalid'].includes(titleDraft.status) ? 'alert' : 'status'}>
          {titleDraft.status === 'invalid' ? 'Enter a task title. Your changes are kept.' : titleDraft.status === 'error' ? <>Title not saved. Your text is kept. <button type="button" onClick={() => { void onSaveTitle?.(); }}>Retry</button></> : titleDraft.status === 'saving' ? 'Saving title…' : titleDraft.status === 'dirty' ? 'Unsaved title — leave the field to save.' : 'Saves when you leave this field.'}
        </div> : null}
        <Field label="Description">{canEdit ? <textarea value={descriptionDraft?.value ?? todo.description ?? ''} rows={isMobile ? 2 : 3} onChange={e => onDescriptionChange ? onDescriptionChange(e.target.value) : update('description', e.target.value)} onBlur={() => { void onSaveDescription?.(); }} placeholder="Add more detail…" /> : <Value>{todo.description || 'No description'}</Value>}</Field>
        {canEdit && descriptionDraft && ['dirty','saving','error'].includes(descriptionDraft.status) ? <div className="task-description-feedback" role={descriptionDraft.status === 'error' ? 'alert' : 'status'}>
          {descriptionDraft.status === 'error' ? <>Description not saved. Your text is kept. <button type="button" onClick={() => { void onSaveDescription?.(); }}>Retry</button></> : descriptionDraft.status === 'saving' ? 'Saving description…' : descriptionDraft.status === 'dirty' ? 'Unsaved description — leave the field to save.' : 'Saves when you leave this field.'}
        </div> : null}
        <section aria-label="Project and dates" className="task-project-dates"><div>{projectAssignmentControls || <Field label="Project">{editSchedule ? <select value={todo.projectId || 'other'} onChange={e => update('projectId', e.target.value === 'other' ? null : e.target.value)}><option value="other">Other</option>{projectOptions.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select> : <Value>{todo.projectName || 'Other'}</Value>}</Field>}</div><div>{planningControls || <Field label="Due date">{canEdit ? <input type="date" value={todo.dueDate || ''} onChange={e => update('dueDate', e.target.value)} /> : <Value>{todo.dueDate ? formatDate(todo.dueDate) : 'No deadline'}</Value>}</Field>}</div></section>
        {!todo.isDerived ? (
          <section aria-label="Reminder" className="task-reminder-editor">
            <div className="task-reminder-editor-head">
              <span>Reminder</span>
              <TaskReminderBadge todo={todo} />
            </div>
            {(() => {
              const badge = !completed && todo.remindAt ? formatTaskReminderBadge(todo) : null;
              if (!badge?.isRecurring) return null;
              return (
                <p className="text-[11px] text-slate-600">
                  Repeats {badge.recurrenceLabel} at {badge.timeText} · {badge.text}
                </p>
              );
            })()}
            {editSchedule ? (
              <>
                <div className="task-reminder-editor-inputs">
                  <Field label="Date">
                    <input
                      aria-label="Reminder date"
                      type="date"
                      value={reminderDate}
                      onChange={e => saveReminderInputs(e.target.value, reminderTime)}
                    />
                  </Field>
                  <Field label="Time">
                    <input
                      aria-label="Reminder time"
                      type="time"
                      value={reminderTime}
                      onChange={e => saveReminderInputs(reminderDate || todo.dueDate || getCurrentDate(), e.target.value)}
                    />
                  </Field>
                </div>
                <div className="task-reminder-presets">
                  <button type="button" onClick={() => applyReminderPreset('in-1h')}>+1h</button>
                  {(() => {
                    const useNextWeekday = normalizeTaskRecurrence(todo.recurrence)?.type === 'weekdays' && isTomorrowWeekend(new Date(), getBrowserTimeZone());
                    return (
                      <button type="button" onClick={() => applyReminderPreset(useNextWeekday ? 'next-weekday-9' : 'tomorrow-9')}>
                        {useNextWeekday ? 'Next weekday 09:00' : 'Tomorrow 09:00'}
                      </button>
                    );
                  })()}
                  {(todo.remindAt || reminderDate || reminderTime) ? (
                    <button type="button" onClick={clearReminder}>Clear reminder</button>
                  ) : null}
                </div>
                {todo.remindAt && reminderAlerts && reminderAlerts.supported && !reminderAlerts.enabled ? (
                  <div className="task-reminder-bar">
                    <div className="task-reminder-bar-copy">
                      <span className="task-reminder-bar-status">Phone alerts are off on this device.</span>
                      {reminderAlerts.message ? <span className="task-reminder-bar-note">{reminderAlerts.message}</span> : null}
                    </div>
                    <button
                      type="button"
                      className="task-reminder-bar-action"
                      disabled={reminderAlerts.busy}
                      onClick={() => { void reminderAlerts.enableAlerts(); }}
                    >
                      {reminderAlerts.busy ? 'Enabling…' : 'Enable phone alerts'}
                    </button>
                  </div>
                ) : null}
                {todo.remindAt && reminderAlerts && !reminderAlerts.supported ? (
                  <p className="text-[11px] text-slate-500">Add PM Workspace to your iPhone Home Screen to receive push reminders.</p>
                ) : null}
              </>
            ) : (
              <Value>{todo.remindAt ? <TaskReminderBadge todo={todo} /> : 'No reminder set'}</Value>
            )}
          </section>
        ) : null}
        <div className="task-property-fields">
          <Field label="Owner">{canEdit ? <input type="text" value={todo.owner || ''} onChange={e => update('owner', e.target.value)} /> : <Value>{todo.owner || 'Unassigned'}</Value>}</Field>
          <Field label="Repeat">{editSchedule ? <select value={todo.recurrence?.type || 'none'} onChange={e => update('recurrence', e.target.value === 'none' ? null : { type: e.target.value, interval: 1 })}>{recurrenceOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select> : <Value>{recurrenceLabel?.(todo.recurrence) || 'One-time'}</Value>}</Field>
          <Field label="Status">{editSchedule ? <select aria-label="Task status" disabled={statusSaving} value={todo.status || 'Open'} onChange={e => (onChangeStatus ? onChangeStatus(todo, e.target.value) : update('status', e.target.value))}>{['Open','Done'].map(s => <option key={s}>{s}</option>)}</select> : <Value>{todo.status || 'Open'}</Value>}</Field>
        </div>
        {statusSaving ? <p role="status" className="task-description-feedback">Saving status…</p> : null}
        <TaskCardChecklistPanel presentation="editor" canEdit={checklistCanEdit} checklists={checklists} checklistsAvailable={checklistsAvailable} checklistsLoading={checklistsLoading} checklistMessage={checklistMessage} checklistsSaving={checklistsSaving} onRetryChecklists={onRetryChecklists} onAddChecklist={onAddChecklist} onAddChecklistItems={onAddChecklistItems} onDeleteChecklist={onDeleteChecklist} onDeleteChecklistItem={onDeleteChecklistItem} onMoveChecklistItem={onMoveChecklistItem} onRenameChecklist={onRenameChecklist} onRenameChecklistItem={onRenameChecklistItem} onToggleChecklistItem={onToggleChecklistItem} />
        <div className="task-dialog-secondary">
        {sourcePlanControls ? <details className="task-detail-disclosure" open={Boolean(todo.planLink || todo.meta?.projectPlanLink)}><summary>Project Plan</summary>{sourcePlanControls}</details> : null}
        <details className="task-detail-disclosure"><summary>Activity</summary><dl className="task-activity">{[['Created',todo.createdAt],['Last updated',todo.updatedAt],...(todo.completedAt ? [['Completed',todo.completedAt]] : [])].map(([label,date]) => <div key={label}><dt>{label}</dt><dd>{date ? new Date(date).toLocaleString('en-GB') : 'Unknown'}</dd></div>)}</dl></details>
        {removable ? <div className="task-dialog-delete"><button type="button" className="task-danger-action" aria-label="Delete task" onClick={() => { onDeleteTodo(todo._id); onClose(); }}>Delete<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" width="16" height="16" aria-hidden="true"><path d="M3 6h18M9 6V4h6v2M6 6l1 14h10l1-14M10 10v6M14 10v6" /></svg></button></div> : null}
        </div>
      </div>
    </div>
  </div>;
}
