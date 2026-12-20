import { useEffect } from 'react';
import { buildTodoCalendarSections } from '../../utils/todoCalendarSections';
import {
  calculateTodoReorderPosition,
  getStoredTodoOrder,
  TODO_ORDER_STEP,
} from '../../utils/todoManualOrdering';
import { preferenceSnapshot } from '../../utils/todoCalendar';
import {
  DEFAULT_MATRIX_QUADRANT,
  MATRIX_QUADRANT_RANK,
  matrixPriorityForTask,
  matrixReference,
  validCalendarDay,
} from '../../utils/todoEisenhower';
import {
  TODO_FOCUS_VIEWS,
  mergeManualTodoCollections,
} from '../../utils/todoCommandCentre';
import { buildTodoCardKey } from '../../hooks/useTodoKanbanBoard';
import { dueHint, isMatrixCreation } from './todoViewHelpers';
import { getBrowserTimeZone } from '../../utils/taskReminders';

export function useTodoQuickAdd({
  activeFilterCount,
  cardOrderOverrides,
  creationDraft,
  creationRecords,
  currentOwner,
  currentProject,
  currentUserId,
  focusView,
  isExternalView,
  latestPersonalPlan,
  mergedOpenTodos,
  onAddTodo,
  personalPlan,
  personalPlanTodos,
  projectOptions,
  quickAddContext,
  quickAddDraftVersions,
  quickAddInputRefs,
  quickAddOperations,
  quickAddUiScope,
  quickAddValues,
  scope,
  searchQuery,
  setAllProjectManualTodos,
  setBucketFilter,
  setCreationDrafts,
  setCreationOpen,
  setCreationRevision,
  setFocusView,
  setOwnerFilter,
  setQuickAddStatus,
  setQuickAddValues,
  setRecurrenceFilter,
  setScope,
  setSearchQuery,
  setSelectedTodo,
  setShowFutureMonths,
  setSourceFilter,
  sourceMutationRevision,
  today,
}) {
  const handleQuickAddSubmit = async (bucketKey, reviewLatest = false) => {
    const rawTitle = quickAddValues[bucketKey] || '';
    const title = rawTitle.trim();
    const operation = quickAddOperations.current;
    const uiScope = quickAddUiScope.current;
    const draftVersion = quickAddDraftVersions.current[bucketKey] || 0;
    const records = creationRecords.current;
    let record = records.records.get(bucketKey);
    if ((!title && !record) || !onAddTodo || isExternalView || currentOwner.current !== currentUserId || operation.pending.has(bucketKey)) return;
    if (isMatrixCreation(bucketKey) && typeof navigator !== 'undefined' && !navigator.onLine) {
      setQuickAddStatus(previous => ({ context: quickAddContext, values: { ...(previous.context === quickAddContext ? previous.values : {}), [bucketKey]: { error: 'Reconnect to save a Matrix task and its personal plan. Your draft is kept.' } } }));
      return;
    }
    operation.pending.add(bucketKey);
    const publishStatus = (value) => {
      if (quickAddOperations.current !== operation || quickAddUiScope.current !== uiScope) return;
      setQuickAddStatus((previous) => ({ context: uiScope.context, values: { ...(previous.context === uiScope.context ? previous.values : {}), [bucketKey]: value } }));
    };
    publishStatus({ saving: true });
    if (record?.task) {
      if (reviewLatest) {
        const preference = latestPersonalPlan.current.preferences[matrixReference(record.task)?.task_key];
        record.expectedPreference = preferenceSnapshot(preference);
      }
      record.stage = 'planning'; record.failed = false;
      setCreationRevision(value => value + 1);
      return;
    }
    const draft = record?.draft || creationDraft(bucketKey);
    if ((draft.dueDate && !validCalendarDay(draft.dueDate)) || (draft.workDay && !validCalendarDay(draft.workDay)) || (draft.projectId && !projectOptions.some(project => project.id === draft.projectId))) {
      operation.pending.delete(bucketKey);
      publishStatus({ error: 'Choose a valid date and an available project. Your draft is kept.' });
      return;
    }
    const destinationProjectId = draft.projectId || null;
    const targetSectionKey = buildTodoCalendarSections([{ dueDate: draft.dueDate, status: 'Open' }], { today, showFutureMonths: true }).sections.find(item => item.items.length)?.key || 'later';
    // Include filtered-out tasks so adding at the end never disturbs their order.
    const section = buildTodoCalendarSections(mergedOpenTodos.map((item) => {
      const position = cardOrderOverrides[buildTodoCardKey(item)];
      return Number.isFinite(Number(position)) ? { ...item, boardPosition: Number(position) } : item;
    }), { today, showFutureMonths: true, preferences: personalPlan.preferences }).sections.find((item) => item.key === targetSectionKey);
    const targetRank = isMatrixCreation(bucketKey)
      ? (MATRIX_QUADRANT_RANK[draft.quadrant] ?? MATRIX_QUADRANT_RANK[DEFAULT_MATRIX_QUADRANT])
      : MATRIX_QUADRANT_RANK[DEFAULT_MATRIX_QUADRANT];
    const items = (section?.items || []).filter((item) => (
      (item.dueDate || '') === (draft.dueDate || '')
      && matrixPriorityForTask(item, personalPlan.preferences).rank === targetRank
    ));
    // A new title may shift fallback indices for derived tasks without an order.
    const appendPosition = Math.max(
      calculateTodoReorderPosition(items, items.length),
      items.some((item) => getStoredTodoOrder(item) === null) ? (items.length + 2) * TODO_ORDER_STEP : -Infinity,
    );
    if (!record) {
      record = { id: crypto.randomUUID(), draft, title, rawTitle, draftVersion, uiScope, operation, bucketKey,
        confirmedMode: isMatrixCreation(bucketKey) || typeof navigator === 'undefined' || navigator.onLine,
        payload: {
          title,
          projectId: destinationProjectId,
          dueDate: draft.dueDate || '',
          recurrence: draft.repeat === 'none' ? null : { type: draft.repeat, interval: 1 },
          kanbanPosition: appendPosition,
          ...(draft.remindAt ? {
            remindAt: draft.remindAt,
            reminderTimezone: draft.reminderTimezone || getBrowserTimeZone(),
          } : {}),
        } };
      records.records.set(bucketKey, record);
    }
    try {
      const addedTodo = await onAddTodo(record.payload, { requireConfirmation: record.confirmedMode, operationId: record.id });
      if (quickAddOperations.current !== operation || currentOwner.current !== currentUserId) return;
      if (!addedTodo) {
        record.uncertain = true;
        publishStatus({ error: 'Task was not added. Your text is kept; try again.' });
        return;
      }
      sourceMutationRevision.current += 1;
      setAllProjectManualTodos((currentTodos) => mergeManualTodoCollections(currentTodos, [addedTodo]));
      if (addedTodo.creationConfirmed && matrixReference(addedTodo)) {
        record.task = addedTodo; record.stage = 'planning'; record.failed = false;
        setCreationRevision(value => value + 1);
        return;
      }
      records.records.delete(bucketKey);
      if (quickAddUiScope.current !== uiScope) return;
      const originalDraftIsCurrent = quickAddUiScope.current === record.uiScope && (quickAddDraftVersions.current[bucketKey] || 0) === record.draftVersion;
      setQuickAddValues((previous) => originalDraftIsCurrent && previous[bucketKey] === record.rawTitle ? { ...previous, [bucketKey]: '' } : previous);
      if (originalDraftIsCurrent) setCreationDrafts(previous => { const values = { ...previous.values }; delete values[bucketKey]; return { ...previous, values }; });
      const filterHint = activeFilterCount || searchQuery || focusView !== TODO_FOCUS_VIEWS.all
        ? ' Current filters may hide it.' : '';
      publishStatus({ task: addedTodo, message: `Added “${record.title}”.${filterHint} Personal day is not confirmed${String(addedTodo._id).startsWith('offline-') ? '; task queued until reconnect' : ''}.` });
      window.requestAnimationFrame(() => {
        if (quickAddOperations.current === operation && quickAddUiScope.current === record.uiScope) quickAddInputRefs.current.get(bucketKey)?.focus();
      });
    } catch (failure) {
      const definitelyAbsent = failure?.definiteRejection && !record.uncertain;
      if (definitelyAbsent && !record.task) records.records.delete(bucketKey);
      else record.uncertain = true;
      publishStatus({ error: definitelyAbsent ? 'Task was rejected. Check the project and dates, then retry your retained draft.' : `Unable to confirm “${record.title}”. Retry this attempt; any newer draft is kept.` });
    } finally {
      if (!record.task) operation.pending.delete(bucketKey);
      if (quickAddOperations.current === operation) setQuickAddStatus((previous) => {
        const values = { ...previous.values };
        if (!record.task && values[bucketKey]?.saving) delete values[bucketKey];
        return { ...previous, values };
      });
    }
  };

  // Newly created tasks must enter the unfiltered candidate set and finish the
  // preference read before writing. Never bypass ready/covered-key protection.
  useEffect(() => {
    const records = creationRecords.current;
    if (records.owner !== currentUserId || !personalPlan.ready || personalPlan.offline) return;
    for (const record of records.records.values()) {
      if (!record.task || record.stage !== 'planning' || record.failed || record.processing) continue;
      const task = personalPlanTodos.find(item => item._id === record.task._id);
      if (!task) continue;
      const taskKey = matrixReference(task)?.task_key;
      if (taskKey && !personalPlan.isKeyCovered(taskKey)) continue;
      record.processing = true;
      if (!record.expectedPreference) {
        const preference = personalPlan.preferences[matrixReference(task)?.task_key];
        record.expectedPreference = preferenceSnapshot(preference);
      }
      const quadrant = isMatrixCreation(record.bucketKey) ? record.draft.quadrant : undefined;
      void personalPlan.planTask(task, { day: record.draft.workDay || null, quadrant }, record.expectedPreference).then(saved => {
        if (creationRecords.current !== records || currentOwner.current !== records.owner) return;
        record.processing = false;
        record.operation.pending.delete(record.bucketKey);
        if (saved) {
          records.records.delete(record.bucketKey);
          if (quickAddUiScope.current === record.uiScope && (quickAddDraftVersions.current[record.bucketKey] || 0) === record.draftVersion) {
            setQuickAddValues(previous => previous[record.bucketKey] === record.rawTitle ? { ...previous, [record.bucketKey]: '' } : previous);
            setCreationDrafts(previous => { const values = { ...previous.values }; delete values[record.bucketKey]; return { ...previous, values }; });
          }
        } else record.failed = true;
        if (quickAddUiScope.current !== record.uiScope) return;
        const name = projectOptions.find(project => project.id === task.projectId)?.name || 'Other / no project';
        setQuickAddStatus(previous => ({ context: record.uiScope.context, values: { ...(previous.context === record.uiScope.context ? previous.values : {}), [record.bucketKey]: saved
          ? { task, message: `Added “${record.title}” · ${name} · ${dueHint(task.dueDate)}. Personal plan saved. Filters may hide it.` }
          : { task, retry: true, error: `“${record.title}” was added. Personal plan was not saved. Retry only the unfinished personal plan.` } } }));
      });
    }
  });

  const showCreatedTask = task => {
    // Review a saved task without leaving the chosen project workspace.
    setSourceFilter([]); setOwnerFilter([]); setRecurrenceFilter([]); setBucketFilter([]); setSearchQuery('');
    if (scope === 'project' && task.projectId && task.projectId !== currentProject?.id) setScope('all');
    setFocusView(TODO_FOCUS_VIEWS.all); setShowFutureMonths(true);
    setCreationOpen(false); setSelectedTodo(task);
  };

  return {
    handleQuickAddSubmit,
    showCreatedTask,
  };
}
