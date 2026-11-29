import React from 'react';
import TaskCreationFields from '../TaskCreationFields';
import { matrixReference } from '../../utils/todoEisenhower';
import { dueHint } from './todoViewHelpers';

export const renderTodoCreationControls = ({
  bucketKey,
  creationDraft,
  creationRecords,
  currentQuickAddStatus,
  handleQuickAddSubmit,
  onChangeCreationDraft,
  personalPlan,
  projectOptions,
  quickAddValues,
  scope,
  showCreatedTask,
  today,
}) => (
  <>
    {quickAddValues[bucketKey]?.trim() ? <TaskCreationFields draft={creationDraft(bucketKey)} onChange={patch => onChangeCreationDraft(bucketKey, patch)} today={today} projects={projectOptions} showProject={scope === 'all'} /> : null}
    {currentQuickAddStatus[bucketKey]?.retry ? <button type="button" className="min-h-11 px-3 text-xs font-semibold underline" onClick={() => handleQuickAddSubmit(bucketKey)}>Retry personal plan</button> : null}
    {currentQuickAddStatus[bucketKey]?.retry ? <p className="text-xs">Current personal day: {personalPlan.preferences[matrixReference(currentQuickAddStatus[bucketKey].task)?.task_key]?.planned_day || 'not set'}. Requested: {creationRecords.current.records.get(bucketKey)?.draft.workDay || 'not set'}. <button type="button" className="min-h-11 px-3 underline" onClick={() => handleQuickAddSubmit(bucketKey, true)}>Replace with my requested plan</button></p> : null}
    {currentQuickAddStatus[bucketKey]?.task ? <button type="button" className="min-h-11 px-3 text-xs font-semibold underline" onClick={() => showCreatedTask(currentQuickAddStatus[bucketKey].task)}>Show task</button> : null}
  </>
);

export const renderTodoQuadrantCreation = ({
  quadrant,
  creationDraft,
  currentQuickAddStatus,
  handleQuickAddSubmit,
  openCreation,
  projectOptions,
  quickAddValues,
  setQuickAddInputRef,
  setQuickAddValue,
  showCreatedTask,
}) => {
  const key = `matrix:${quadrant.id}`;
  const draft = creationDraft(key), status = currentQuickAddStatus[key];
  const projectName = projectOptions.find(project => project.id === draft.projectId)?.name || 'No project';
  const savedTask = status?.task && !status.error && !status.saving && !quickAddValues[key]?.trim();
  const errorFeedback = /^Reconnect/i.test(status?.error || '') ? 'Offline — reconnect to save.' : /valid date|available project|check the project and dates/i.test(status?.error || '') ? 'Check project and dates.' : 'Not confirmed — retry this attempt.';
  const feedback = status?.saving ? 'Saving…' : status?.retry ? 'Task added. Personal plan needs retry.' : status?.error ? errorFeedback : savedTask ? `Added: ${status.task.title}` : `${projectName} · ${dueHint(draft.dueDate)}`;
  return (
    <form aria-label={`Add task to ${quadrant.title}`} onSubmit={event => { event.preventDefault(); void handleQuickAddSubmit(key); }}>
      <div className="task-quadrant-add-row"><input aria-label={`New task in ${quadrant.title}`} aria-describedby={`quadrant-entry-${quadrant.id}`} placeholder="Add a task…" value={quickAddValues[key] || ''} onChange={event => setQuickAddValue(key, event.target.value)} ref={element => setQuickAddInputRef(key, element)} /><button type="button" className="task-quadrant-options" aria-label={`Task options in ${quadrant.title}`} title="Project, dates and repeat" onClick={() => openCreation(key)}><svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M3 6h14M3 14h14"/><circle cx="7" cy="6" r="2" fill="currentColor" stroke="none"/><circle cx="13" cy="14" r="2" fill="currentColor" stroke="none"/></svg><span className="task-quadrant-options-label">Options</span></button><button type={savedTask ? 'button' : 'submit'} className={`task-quadrant-submit ${savedTask ? 'is-confirmed' : ''}`} onClick={savedTask ? () => showCreatedTask(status.task) : undefined} disabled={status?.saving || (!savedTask && !quickAddValues[key]?.trim() && !status?.retry)} aria-label={savedTask ? `Show newly added task in ${quadrant.title}` : status?.retry ? `Retry personal plan in ${quadrant.title}` : `Save new task in ${quadrant.title}`} title={savedTask ? 'Added. Show task' : status?.retry ? 'Retry unfinished save' : 'Add task'}>{savedTask ? <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m4 10 4 4 8-8"/></svg> : <span aria-hidden="true">+</span>}</button></div>
      <div id={`quadrant-entry-${quadrant.id}`} className={`task-quadrant-add-options ${status?.error ? 'task-overdue' : savedTask ? 'is-confirmed' : ''}`} title={status?.error || status?.message || `${projectName} · ${dueHint(draft.dueDate)}${draft.workDay ? ` · Work: ${draft.workDay}` : ''}`}><span>{feedback}</span></div>
      {status ? <p role={status.error ? 'alert' : 'status'} className="sr-only">{status.saving ? 'Saving task and personal plan…' : status.error || status.message}</p> : null}
    </form>
  );
};
