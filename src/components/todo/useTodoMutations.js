import { useCallback } from 'react';
import { useTaskTextDrafts } from '../../hooks/useTaskTextDrafts';
import { matrixReference, taskViewIdentity } from '../../utils/todoEisenhower';
import { matchesPreferenceSnapshot } from '../../utils/todoCalendar';
import { mergeManualTodoCollections } from '../../utils/todoCommandCentre';

export function useTodoMutations({
  accessRef,
  allTodoItems,
  currentOwner,
  currentUserId,
  deadlineOperations,
  latestPersonalPlan,
  mountedRef,
  onDeleteTodo,
  onUpdateTodo,
  pendingCompletedTodos,
  projectOptions,
  setAllProjectManualTodos,
  setDeadlineSaves,
  setPlanNotice,
  setPlanningDrafts,
  setSelectedTodo,
  sourceMutationRevision,
}) {
  const applyManualMutationResult = useCallback((result) => {
    const changedTodos = [result?.updatedTodo, result?.followUpTodo].filter(Boolean);
    if (changedTodos.length === 0) return;
    sourceMutationRevision.current += 1;
    setAllProjectManualTodos((currentTodos) => (
      mergeManualTodoCollections(currentTodos, changedTodos)
    ));
  }, [setAllProjectManualTodos, sourceMutationRevision]);

  const handleUpdateTodo = useCallback(async (todoId, key, value, options) => {
    if (!mountedRef.current || !onUpdateTodo || currentOwner.current !== currentUserId) return null;
    const originalTodo = options?.todoOverride || allTodoItems.find((todo) => (todo._id || todo.id) === todoId) || null;
    if (!accessRef.current.canEditTodo(originalTodo) || (key === 'projectId' && !accessRef.current.canAssignTodo(originalTodo, value))) return null;
    const operationScope = deadlineOperations.current;
    if (operationScope.ids.has(todoId)) return null;
    const confirmedDateWrite = key === 'dueDate' && options?.requireConfirmation;
    if (confirmedDateWrite && pendingCompletedTodos[`manual:${todoId}`]) { setPlanNotice('Undo or finish the pending completion before changing this deadline.'); return null; }
    if (confirmedDateWrite) {
      operationScope.ids.add(todoId);
      setDeadlineSaves((previous) => ({ owner: currentUserId, ids: { ...(previous.owner === currentUserId ? previous.ids : {}), [todoId]: true } }));
    }
    try {
    if (options?.moveWorkDay && options.expectedPreference) {
      const preference = latestPersonalPlan.current.preferences[matrixReference(originalTodo)?.task_key];
      const expected = options.expectedPreference;
      const matchingRetry = options.retryPersonalOnly && preference?.planned_day === value && (preference?.planned_start_minute ?? null) === (expected.start ?? null) && (preference?.planned_duration_minutes ?? null) === (expected.duration ?? null);
      if (!matchingRetry && !matchesPreferenceSnapshot(preference, expected)) {
        setPlanNotice('Your personal day changed. Check it before rescheduling.'); return null;
      }
    }
    if (options?.retryPersonalOnly && originalTodo?.dueDate !== value) return null;
    const result = options?.retryPersonalOnly ? { confirmed: true, updatedTodo: originalTodo } : await onUpdateTodo(todoId, key, value, originalTodo, options);
    if (!mountedRef.current || currentOwner.current !== currentUserId || deadlineOperations.current !== operationScope) return result || null;
    applyManualMutationResult(result);
    if (confirmedDateWrite && options?.moveWorkDay && result?.confirmed && result.updatedTodo?.dueDate === value) {
      const saved = await latestPersonalPlan.current.planDay(result.updatedTodo, value, options.expectedPreference);
      if (currentOwner.current !== currentUserId || deadlineOperations.current !== operationScope) return null;
      const identity = taskViewIdentity(result.updatedTodo);
      setPlanningDrafts(previous => {
        const values = previous.owner === currentUserId ? previous.values : {};
        const taskDraft = { ...values[identity] };
        if (saved) delete taskDraft.reschedulePending;
        else taskDraft.reschedulePending = { deadline: value, expectedPreference: options.expectedPreference };
        return { owner: currentUserId, values: { ...values, [identity]: taskDraft } };
      });
      return { ...result, personalPlanConfirmed: saved, personalPlanPending: !saved };
    }
    if (key === 'projectId' && result?.confirmed) {
      const name = projectOptions.find((project) => project.id === result.updatedTodo?.projectId)?.name || 'Other / no project';
      setPlanNotice(`Project saved: ${name}. The task remains in Tasks; project filters may hide it.`);
    }
    return result;
    } finally {
      if (confirmedDateWrite) {
        operationScope.ids.delete(todoId);
        if (deadlineOperations.current === operationScope && currentOwner.current === currentUserId) setDeadlineSaves((previous) => { const ids = { ...previous.ids }; delete ids[todoId]; return { owner: currentUserId, ids }; });
      }
    }
  }, [
    accessRef,
    allTodoItems,
    applyManualMutationResult,
    currentOwner,
    currentUserId,
    deadlineOperations,
    latestPersonalPlan,
    mountedRef,
    onUpdateTodo,
    pendingCompletedTodos,
    projectOptions,
    setDeadlineSaves,
    setPlanNotice,
    setPlanningDrafts,
  ]);

  const textDrafts = useTaskTextDrafts(currentUserId, handleUpdateTodo, (task, saved, field) => {
    const label = field === 'title' ? 'Title' : 'Description';
    const message = `${label} not saved for “${task.title || 'Untitled'}”. Reopen the task to retry; your text is kept.`;
    setPlanNotice(previous => saved ? (previous === message ? '' : previous) : message);
  });

  const handleDeleteTodo = useCallback(async (todoId) => {
    if (!mountedRef.current || !onDeleteTodo || currentOwner.current !== currentUserId) return false;
    const operationScope = deadlineOperations.current;
    if (operationScope.ids.has(todoId)) { setPlanNotice('Wait for the task save before deleting this task.'); return false; }
    operationScope.ids.add(todoId);
    setDeadlineSaves(previous => ({ owner: currentUserId, ids: { ...(previous.owner === currentUserId ? previous.ids : {}), [todoId]: true } }));
    try {
    const originalTodo = allTodoItems.find(todo => (todo._id || todo.id) === todoId);
    if (!accessRef.current.canEditTodo(originalTodo) || !(await textDrafts.prepareDelete(originalTodo))) return false;
    if (deadlineOperations.current !== operationScope || currentOwner.current !== currentUserId || !accessRef.current.canEditTodo(originalTodo)) return false;
    let deleted;
    try { deleted = await onDeleteTodo(todoId); }
    catch { deleted = false; }
    if (currentOwner.current !== currentUserId || deadlineOperations.current !== operationScope) return false;
    if (originalTodo) textDrafts.finishDelete(originalTodo, deleted !== false);
    if (deleted === false) { setPlanNotice('Task not deleted. Reopen it to try again.'); return false; }
    sourceMutationRevision.current += 1;

    setAllProjectManualTodos((currentTodos) => (
      currentTodos.filter((todo) => (todo._id || todo.id) !== todoId)
    ));
    setSelectedTodo((currentTodo) => (
      currentTodo && (currentTodo._id || currentTodo.id) === todoId ? null : currentTodo
    ));
    return true;
    } finally {
      operationScope.ids.delete(todoId);
      if (deadlineOperations.current === operationScope && currentOwner.current === currentUserId) {
        setDeadlineSaves(previous => { const ids = { ...previous.ids }; delete ids[todoId]; return { owner: currentUserId, ids }; });
      }
    }
  }, [
    accessRef,
    allTodoItems,
    currentOwner,
    currentUserId,
    deadlineOperations,
    mountedRef,
    onDeleteTodo,
    setAllProjectManualTodos,
    setDeadlineSaves,
    setPlanNotice,
    setSelectedTodo,
    sourceMutationRevision,
    textDrafts,
  ]);

  return {
    applyManualMutationResult,
    handleUpdateTodo,
    textDrafts,
    handleDeleteTodo,
  };
}
