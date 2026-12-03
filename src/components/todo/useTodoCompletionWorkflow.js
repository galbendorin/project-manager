import { useCallback, useRef } from 'react';
import { supabase } from '../../lib/supabase';
import { getCurrentDate, getNextRecurringDueDate } from '../../utils/helpers';
import { getTodoCompletionDescriptor } from '../../hooks/projectData/todoCompletion';
import { buildCrossProjectTodoUpdateData } from '../../utils/crossProjectTodoCompletion';
import { taskViewIdentity } from '../../utils/todoEisenhower';
import {
  completeRecurringManualTodoAtomic,
  deriveRecurringFollowUpId,
  ensureRecurringManualTodoFollowUp,
  isValidRecurringUuid,
  recoverRecurringManualTodoFollowUp,
} from '../../hooks/projectData/recurringFollowUp';
import {
  LEGACY_MANUAL_TODO_SELECT,
  MANUAL_TODO_SELECT,
  isMissingSchemaFieldError,
  mapManualTodoRow,
  normalizeTodoRecurrence,
} from '../../hooks/projectData/manualTodoUtils';
import {
  DESKTOP_COMPLETE_DELAY_MS,
  MOBILE_COMPLETE_DELAY_MS,
  resolveTodoTargetProjectId,
} from './todoViewHelpers';

export function useTodoCompletionWorkflow({
  accessRef,
  activeSession,
  allProjectsDataRef,
  allTodoItemsRef,
  applyManualMutationResultRef,
  currentOwner,
  currentProjectRef,
  currentUserId,
  deadlineOperations,
  handleUpdateTodo,
  handleUpdateTodoRef,
  isExternalView,
  isMobile,
  isWorkspaceMountedRef,
  mountedRef,
  onCompleteTodo,
  onCompleteTodoRef,
  onRetryRecurringFollowUpRef,
  onUpdateTodoRef,
  pendingCompletedTodos,
  setAllProjectsData,
  setPlanNotice,
  setStatusSavingId,
  sourceMutationRevision,
  textDrafts,
  textDraftsRef,
}) {
  const supportsAtomicRecurringRpcRef = useRef(true);

  const retryRecurringRecovery = useCallback(async (pendingRecord, expectedScope = null) => {
    if (!pendingRecord?.id || (mountedRef.current && !accessRef.current.canEditTodo(pendingRecord.sourceTodo))) {
      return { ok: false, cancelled: true };
    }
    const organizationIds = pendingRecord.organizationIds ?? expectedScope?.organizationIds ?? accessRef.current.getTaskOrganizationIds(pendingRecord.sourceTodo);
    const scopeToken = activeSession.getTaskScope(organizationIds, expectedScope || activeSession.getScope());
    if (!scopeToken) {
      return { ok: false, cancelled: true };
    }

    activeSession.setRecurringRecoveryRetrying(pendingRecord.id, true, scopeToken);

    try {
      const hostAlive = (
        typeof isWorkspaceMountedRef.current === 'function'
          ? isWorkspaceMountedRef.current()
          : mountedRef.current
      );

      let result;
      if (hostAlive && typeof onRetryRecurringFollowUpRef.current === 'function') {
        result = await onRetryRecurringFollowUpRef.current(pendingRecord, { sessionScope: scopeToken });
      } else {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          result = { ok: false, error: new Error('Reconnect to save the next recurring task.') };
        } else {
          result = await recoverRecurringManualTodoFollowUp({
            client: supabase,
            userId: scopeToken.userId,
            parentTodoId: pendingRecord.parentTodoId || pendingRecord.sourceTodo?._id || null,
            followUpId: pendingRecord.id,
            sourceTodo: pendingRecord.sourceTodo,
            normalizedRecurrence: pendingRecord.normalizedRecurrence,
            nextRecurringDueDate: pendingRecord.nextRecurringDueDate,
            fallbackDate: pendingRecord.fallbackDate || getCurrentDate(),
            completedAt: pendingRecord.completedAt || pendingRecord.sourceTodo?.completedAt || null,
            supportsAtomicRpc: supportsAtomicRecurringRpcRef.current,
            onMissingAtomicRpc: () => {
              supportsAtomicRecurringRpcRef.current = false;
            },
            isCurrent: () => scopeToken.isCurrent(),
          });
        }
      }

      if (!scopeToken.isCurrent() || result?.cancelled) {
        return { ok: false, cancelled: true };
      }

      if (!result?.ok) {
        if (result?.staleCompletion) {
          activeSession.clearRecurringFollowUpId(pendingRecord.parentTodoId);
          activeSession.clearRecurringRecovery(pendingRecord.id);
        } else {
          activeSession.setRecurringRecoveryRetrying(pendingRecord.id, false, scopeToken);
        }
        activeSession.setAlert(
          result?.error?.message || `Could not save the next recurring task for “${pendingRecord.title || 'Untitled'}”. Try again.`,
          scopeToken
        );
        return {
          ok: false,
          staleCompletion: Boolean(result?.staleCompletion),
          error: result?.error,
        };
      }

      activeSession.clearRecurringFollowUpId(pendingRecord.parentTodoId);
      activeSession.clearRecurringRecovery(pendingRecord.id);
      activeSession.clearAlert();

      if (mountedRef.current && (result.updatedTodo || result.followUpTodo)) {
        applyManualMutationResultRef.current({
          updatedTodo: result.updatedTodo,
          followUpTodo: result.followUpTodo,
        });
        setPlanNotice(
          result.followUpTodo
            ? `Saved next occurrence for “${result.followUpTodo.title || 'Untitled'}”.`
            : `Confirmed completion for “${result.updatedTodo?.title || pendingRecord.title || 'Untitled'}”.`
        );
      } else if (result.updatedTodo || result.followUpTodo) {
        activeSession.notifyManualResult({
          updatedTodo: result.updatedTodo,
          followUpTodo: result.followUpTodo,
        }, scopeToken);
      }

      return { ok: true, updatedTodo: result.updatedTodo, followUpTodo: result.followUpTodo };
    } catch (error) {
      if (scopeToken.isCurrent()) {
        activeSession.setRecurringRecoveryRetrying(pendingRecord.id, false, scopeToken);
        activeSession.setAlert(
          error?.message || `Could not save the next recurring task for “${pendingRecord.title || 'Untitled'}”. Try again.`,
          scopeToken
        );
      }
      return { ok: false, error };
    }
  }, [
    accessRef,
    activeSession,
    applyManualMutationResultRef,
    isWorkspaceMountedRef,
    mountedRef,
    onRetryRecurringFollowUpRef,
    setPlanNotice,
  ]);

  const completeCrossProjectTodo = useCallback(async (todo, sessionScope = activeSession.getScope(), explicitProjectId = null) => {
    if (!sessionScope || !sessionScope.isCurrent()) return { ok: false, cancelled: true };
    const targetProjectId = explicitProjectId || resolveTodoTargetProjectId(todo);
    if (!targetProjectId || (!todo?.isDerived && !todo?.planLink && !todo?.meta?.projectPlanLink)) {
      return {
        ok: false,
        error: `Could not complete “${todo?.title || 'Untitled'}”: the source project could not be verified. Reload Tasks and try again.`,
      };
    }

    return activeSession.enqueueProjectMutation(targetProjectId, async (queueScope) => {
      if (!queueScope.isCurrent()) return { ok: false, cancelled: true };

      let targetProject = activeSession.getConfirmedProject(targetProjectId)
        || allProjectsDataRef.current.find((project) => project.id === targetProjectId)
        || null;

      if (!targetProject) {
        const { data: fetchedProject, error: fetchError } = await supabase
          .from('projects')
          .select('id, name, tasks, registers, tracker, version')
          .eq('id', targetProjectId)
          .single();
        if (!queueScope.isCurrent()) return { ok: false, cancelled: true };
        if (fetchError || !fetchedProject) {
          return {
            ok: false,
            error: `Could not complete “${todo.title || 'Untitled'}”: the source project could not be loaded. Reload Tasks and try again.`,
          };
        }
        targetProject = fetchedProject;
      }

      const nowIso = new Date().toISOString();
      if ((todo.planLink || todo.meta?.projectPlanLink) && !Number.isInteger(targetProject.version)) {
        return {
          ok: false,
          error: `Could not complete “${todo.title || 'Untitled'}”: the source project version could not be checked. Reload Tasks and try again.`,
        };
      }

      const completion = getTodoCompletionDescriptor(todo, getCurrentDate(), nowIso);
      const prepared = buildCrossProjectTodoUpdateData(targetProject, completion, nowIso);
      if (!prepared) {
        return {
          ok: false,
          error: `Could not complete “${todo.title || 'Untitled'}”: the linked source could not be verified. Reload Tasks and try again.`,
        };
      }

      let updateQuery = supabase
        .from('projects')
        .update(prepared.updateData)
        .eq('id', targetProjectId);

      if (Number.isInteger(targetProject.version)) {
        updateQuery = updateQuery.eq('version', targetProject.version);
      }

      const { data, error } = await updateQuery
        .select('version')
        .maybeSingle();

      if (!queueScope.isCurrent()) return { ok: false, cancelled: true };

      if (error) {
        return {
          ok: false,
          error: `Could not complete “${todo.title || 'Untitled'}”: ${error.message || 'save failed'}. Try again.`,
        };
      }

      if (Number.isInteger(targetProject.version) && !data) {
        return {
          ok: false,
          error: `Could not complete “${todo.title || 'Untitled'}”: this project changed in another session. Reload Tasks and try again.`,
        };
      }

      const confirmedProject = {
        ...prepared.nextProject,
        version: Number.isInteger(data?.version) ? data.version : targetProject.version,
      };
      activeSession.setConfirmedProject(targetProjectId, confirmedProject, queueScope);

      if (mountedRef.current) {
        sourceMutationRevision.current += 1;
        setAllProjectsData((prev) => prev.map((project) => (
          project.id === targetProjectId ? confirmedProject : project
        )));
      } else {
        activeSession.notifyProjectConfirmed(confirmedProject, queueScope);
      }

      return { ok: true };
    }, sessionScope);
  }, [activeSession, allProjectsDataRef, mountedRef, setAllProjectsData, sourceMutationRevision]);

  const directCompleteManualTodo = useCallback(async (sourceTodo, followUpId, sessionScope) => {
    if (!sessionScope || !sessionScope.isCurrent()) return { ok: false, cancelled: true };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        ok: false,
        error: `Could not complete “${sourceTodo.title || 'Untitled'}” while offline. Reconnect and try again.`,
      };
    }

    const nowIso = new Date().toISOString();
    const fallbackDate = getCurrentDate();
    const normalizedRecurrence = normalizeTodoRecurrence(sourceTodo.recurrence);
    const nextRecurringDueDate = normalizedRecurrence
      ? getNextRecurringDueDate(sourceTodo.dueDate, normalizedRecurrence, fallbackDate)
      : '';
    const effectiveFollowUpId = normalizedRecurrence
      ? (isValidRecurringUuid(followUpId) ? followUpId : deriveRecurringFollowUpId(sourceTodo._id))
      : null;

    if (normalizedRecurrence && supportsAtomicRecurringRpcRef.current) {
      const rpcResult = await completeRecurringManualTodoAtomic({
        client: supabase,
        todoId: sourceTodo._id,
        followUpId: effectiveFollowUpId,
        fallbackDate,
        completedAt: sourceTodo.completedAt || nowIso,
        isCurrent: () => sessionScope.isCurrent(),
      });
      if (rpcResult.cancelled || !sessionScope.isCurrent()) {
        return { ok: false, cancelled: true };
      }
      if (rpcResult.ok) {
        return {
          updatedTodo: rpcResult.updatedTodo,
          followUpTodo: rpcResult.followUpTodo,
          confirmed: true,
          atomic: true,
        };
      }
      if (!rpcResult.missingRpc) {
        return {
          ok: false,
          error: `Could not complete “${sourceTodo.title || 'Untitled'}”. Check your connection and try again.`,
        };
      }
      supportsAtomicRecurringRpcRef.current = false;
    }

    if (!sessionScope.isCurrent()) return { ok: false, cancelled: true };

    const extendedFields = ['description', 'kanban_column_id', 'kanban_position'];
    let supportsExtendedFields = true;
    const runUpdate = (selectClause) => supabase
      .from('manual_todos')
      .update({
        status: 'Done',
        completed_at: sourceTodo.completedAt || nowIso,
        updated_at: nowIso,
      })
      .eq('id', sourceTodo._id)
      .select(`${selectClause}, user_id`)
      .single();

    let { data: updatedRow, error: updateError } = await runUpdate(MANUAL_TODO_SELECT);
    if (!sessionScope.isCurrent()) return { ok: false, cancelled: true };

    if (updateError && isMissingSchemaFieldError(updateError, extendedFields)) {
      supportsExtendedFields = false;
      ({ data: updatedRow, error: updateError } = await runUpdate(LEGACY_MANUAL_TODO_SELECT));
      if (!sessionScope.isCurrent()) return { ok: false, cancelled: true };
    }

    if (updateError || !updatedRow || updatedRow.id !== sourceTodo._id) {
      return {
        ok: false,
        error: `Could not complete “${sourceTodo.title || 'Untitled'}”. Check your connection and try again.`,
      };
    }

    const updatedTodo = mapManualTodoRow(updatedRow);
    let followUpPending = null;
    if (normalizedRecurrence && effectiveFollowUpId) {
      const followUpResult = await ensureRecurringManualTodoFollowUp({
        client: supabase,
        userId: sessionScope.userId,
        followUpId: effectiveFollowUpId,
        sourceTodo: updatedTodo,
        normalizedRecurrence,
        nextRecurringDueDate,
        supportsExtendedFields,
        onSchemaFallback: () => {
          supportsExtendedFields = false;
        },
        isCurrent: () => sessionScope.isCurrent(),
      });
      if (!sessionScope.isCurrent() || followUpResult.cancelled) return { ok: false, cancelled: true };
      if (!followUpResult.ok) {
        followUpPending = {
          id: effectiveFollowUpId,
          parentTodoId: sourceTodo._id,
          userId: sessionScope.userId,
          sourceTodo: updatedTodo,
          normalizedRecurrence,
          nextRecurringDueDate,
          fallbackDate,
          completedAt: updatedTodo.completedAt || nowIso,
          title: updatedTodo.title || 'Untitled',
          dueDate: nextRecurringDueDate || '',
        };
      } else {
        return {
          updatedTodo,
          followUpTodo: followUpResult.followUpTodo,
          confirmed: true,
        };
      }
    }

    return {
      updatedTodo,
      followUpTodo: null,
      confirmed: true,
      ...(followUpPending ? { followUpError: true, followUpPending } : {}),
    };
  }, []);

  const persistCompletedTodo = useCallback(async (todo, sessionScope = activeSession.getScope(), preFlushPromise = null) => {
    if (!sessionScope || !sessionScope.isCurrent()) return { ok: false, cancelled: true };

    let effectiveTodo = todo;
    if (mountedRef.current) {
      const latestItem = allTodoItemsRef.current.find((item) => taskViewIdentity(item) === taskViewIdentity(todo));
      if (latestItem && latestItem.status !== 'Done') {
        effectiveTodo = latestItem;
      }
    }

    if (mountedRef.current && !accessRef.current.canEditTodo(effectiveTodo)) return { ok: false, cancelled: true };
    if (!effectiveTodo.isDerived) {
      if (preFlushPromise) {
        const flushed = await preFlushPromise;
        if (!sessionScope.isCurrent()) return { ok: false, cancelled: true };
        if (!flushed?.ok) {
          return {
            ok: false,
            error: flushed?.reason === 'invalid-title'
              ? `Enter a task title before marking “${effectiveTodo.title || 'Untitled'}” Done.`
              : `Could not mark “${effectiveTodo.title || 'Untitled'}” Done because title or description edits did not save.`,
          };
        }
        if (flushed.todo) effectiveTodo = flushed.todo;
      } else if (mountedRef.current && textDraftsRef.current.hasUnsaved(effectiveTodo)) {
        const flushed = await textDraftsRef.current.flushBeforeComplete(effectiveTodo);
        if (!sessionScope.isCurrent()) return { ok: false, cancelled: true };
        if (!flushed?.ok) {
          return {
            ok: false,
            error: flushed?.reason === 'invalid-title'
              ? `Enter a task title before marking “${effectiveTodo.title || 'Untitled'}” Done.`
              : `Could not mark “${effectiveTodo.title || 'Untitled'}” Done because title or description edits did not save.`,
          };
        }
        if (flushed.todo) effectiveTodo = flushed.todo;
      }
    }

    const hostAlive = (
      typeof isWorkspaceMountedRef.current === 'function'
        ? isWorkspaceMountedRef.current()
        : mountedRef.current
    );

    if (!effectiveTodo?.isDerived && !effectiveTodo?.planLink && !effectiveTodo?.meta?.projectPlanLink) {
      const followUpOperationId = effectiveTodo.recurrence
        ? activeSession.getOrCreateRecurringFollowUpId(effectiveTodo._id)
        : null;

      let result = null;
      if (mountedRef.current) {
        result = await handleUpdateTodoRef.current(effectiveTodo._id, 'status', 'Done', {
          todoOverride: effectiveTodo,
          followUpOperationId,
          sessionScope,
        });
      } else if (hostAlive && typeof onUpdateTodoRef.current === 'function') {
        result = await onUpdateTodoRef.current(effectiveTodo._id, 'status', 'Done', effectiveTodo, {
          followUpOperationId,
          sessionScope,
        });
      } else {
        result = await directCompleteManualTodo(effectiveTodo, followUpOperationId, sessionScope);
      }

      if (!sessionScope.isCurrent()) return { ok: false, cancelled: true };
      if (!result || result.ok === false) {
        return {
          ok: false,
          error: result?.error || `Could not complete “${effectiveTodo.title || 'Untitled'}”. Check your connection and try again.`,
        };
      }

      if (!mountedRef.current && (result.updatedTodo || result.followUpTodo)) {
        activeSession.notifyManualResult(result, sessionScope);
      }

      if (result.followUpPending) {
        activeSession.recordRecurringRecovery({
          ...result.followUpPending,
          error: `Completed “${effectiveTodo.title || 'Untitled'}”, but its next recurring occurrence did not save. Retry without creating a duplicate.`,
          organizationIds: sessionScope.organizationIds ?? [],
          retry: () => retryRecurringRecovery(result.followUpPending, sessionScope),
        }, sessionScope);
      } else {
        activeSession.clearRecurringFollowUpId(effectiveTodo._id);
      }

      return { ok: true };
    }

    const targetProjectId = resolveTodoTargetProjectId(effectiveTodo);
    if (!targetProjectId) {
      return { ok: false, error: `Could not complete “${effectiveTodo?.title || 'Untitled'}”. Reload its source project and try again.` };
    }

    const isCurrentProject = Boolean(
      hostAlive
      && currentProjectRef.current?.id
      && targetProjectId === currentProjectRef.current.id
    );

    if (!isCurrentProject) {
      return await completeCrossProjectTodo(effectiveTodo, sessionScope, targetProjectId);
    }

    if (typeof onCompleteTodoRef.current === 'function') {
      const result = await onCompleteTodoRef.current(effectiveTodo);
      if (!sessionScope.isCurrent()) return { ok: false, cancelled: true };
      if (result?.ok === false) {
        return {
          ok: false,
          error: result.error || `Could not complete “${effectiveTodo.title || 'Untitled'}”. Try again.`,
        };
      }
      return { ok: true };
    }

    return await completeCrossProjectTodo(effectiveTodo, sessionScope, targetProjectId);
  }, [
    accessRef,
    activeSession,
    allTodoItemsRef,
    completeCrossProjectTodo,
    currentProjectRef,
    directCompleteManualTodo,
    handleUpdateTodoRef,
    isWorkspaceMountedRef,
    mountedRef,
    onCompleteTodoRef,
    onUpdateTodoRef,
    retryRecurringRecovery,
    textDraftsRef,
  ]);

  const handleCompleteTodo = useCallback((todo, bucketKey, displayIndex) => {
    if (!accessRef.current.canEditTodo(todo) || isExternalView || !onCompleteTodo) return;
    if (todo.planLinkUnavailable) {
      activeSession.setAlert('The linked plan task is unavailable. Reload its source project before completing it.');
      return;
    }
    if (!todo.isDerived && deadlineOperations.current.ids.has(todo._id)) {
      setPlanNotice('Wait for the deadline save before completing this task.');
      return;
    }

    const key = taskViewIdentity(todo);
    if (Object.prototype.hasOwnProperty.call(pendingCompletedTodos, key)) {
      activeSession.cancel(key);
      return;
    }

    if (!todo.isDerived && textDrafts.hasInvalidTitle(todo)) {
      activeSession.setAlert(`Enter a task title before marking “${todo.title || 'Untitled'}” Done.`);
      return;
    }

    const taskScope = activeSession.getTaskScope(accessRef.current.getTaskOrganizationIds(todo));
    if (!taskScope) return;
    activeSession.clearAlert();
    let preFlushPromise = null;
    if (!todo.isDerived && textDrafts.hasUnsaved(todo)) {
      preFlushPromise = textDrafts.flushBeforeComplete(todo);
      const scopeAtSchedule = taskScope;
      void preFlushPromise.then((flushed) => {
        if (!flushed?.ok && scopeAtSchedule?.isCurrent() && activeSession.isPending(key)) {
          activeSession.cancel(key);
          activeSession.setAlert(
            flushed?.reason === 'invalid-title'
              ? `Enter a task title before marking “${todo.title || 'Untitled'}” Done.`
              : `Could not mark “${todo.title || 'Untitled'}” Done because title or description edits did not save.`,
            scopeAtSchedule
          );
        }
      });
    }

    activeSession.schedule({
      key,
      todo: { ...todo, completedAt: '' },
      bucketKey,
      displayIndex,
      delayMs: isMobile ? MOBILE_COMPLETE_DELAY_MS : DESKTOP_COMPLETE_DELAY_MS,
      scope: taskScope,
      commit: (scopeToken) => persistCompletedTodo(todo, scopeToken, preFlushPromise),
    });
  }, [
    accessRef,
    activeSession,
    deadlineOperations,
    isExternalView,
    isMobile,
    onCompleteTodo,
    pendingCompletedTodos,
    persistCompletedTodo,
    setPlanNotice,
    textDrafts,
  ]);

  const handleDetailStatusChange = useCallback(async (todo, nextStatus) => {
    if (!accessRef.current.canEditTodo(todo) || todo.status === nextStatus) return null;
    if (nextStatus !== 'Done') {
      return handleUpdateTodo(todo._id, 'status', nextStatus);
    }

    const scopeSnapshot = activeSession.getTaskScope(accessRef.current.getTaskOrganizationIds(todo));
    if (!scopeSnapshot || !scopeSnapshot.isCurrent()) return null;

    const key = taskViewIdentity(todo);
    activeSession.cancel(key);
    activeSession.clearAlert();
    setStatusSavingId(todo._id);

    try {
      let effectiveTodo = todo;
      if (!todo.isDerived) {
        const flushed = await textDrafts.flushBeforeComplete(todo);
        if (!scopeSnapshot.isCurrent() || !mountedRef.current || currentOwner.current !== currentUserId) return null;
        if (!flushed?.ok) {
          activeSession.setAlert(
            flushed?.reason === 'invalid-title'
              ? `Enter a task title before marking “${todo.title || 'Untitled'}” Done.`
              : `Could not mark “${todo.title || 'Untitled'}” Done because title or description edits did not save. Retry saving your edits first.`,
            scopeSnapshot
          );
          return null;
        }
        if (flushed.todo) effectiveTodo = flushed.todo;
      }

      const followUpOperationId = effectiveTodo.recurrence
        ? activeSession.getOrCreateRecurringFollowUpId(effectiveTodo._id)
        : null;
      const result = await handleUpdateTodo(effectiveTodo._id, 'status', 'Done', {
        todoOverride: effectiveTodo,
        followUpOperationId,
        sessionScope: scopeSnapshot,
      });

      if (!scopeSnapshot.isCurrent() || !mountedRef.current || currentOwner.current !== currentUserId) return null;
      if (!result) {
        activeSession.setAlert(
          `Could not mark “${effectiveTodo.title || 'Untitled'}” Done. Check your connection and try again.`,
          scopeSnapshot
        );
        return null;
      }

      if (result.followUpPending) {
        activeSession.recordRecurringRecovery({
          ...result.followUpPending,
          error: `Completed “${effectiveTodo.title || 'Untitled'}”, but its next recurring occurrence did not save. Retry without creating a duplicate.`,
          organizationIds: scopeSnapshot.organizationIds ?? [],
          retry: () => retryRecurringRecovery(result.followUpPending, scopeSnapshot),
        }, scopeSnapshot);
      } else {
        activeSession.clearRecurringFollowUpId(effectiveTodo._id);
      }

      return result;
    } finally {
      if (mountedRef.current) {
        setStatusSavingId((previous) => (previous === todo._id ? '' : previous));
      }
    }
  }, [
    accessRef,
    activeSession,
    currentOwner,
    currentUserId,
    handleUpdateTodo,
    mountedRef,
    retryRecurringRecovery,
    setStatusSavingId,
    textDrafts,
  ]);

  return {
    retryRecurringRecovery,
    handleCompleteTodo,
    handleDetailStatusChange,
  };
}
