import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { isLikelyNetworkError } from '../utils/connectivity';
import { isOfflineTempId } from '../utils/offlineState';
import { enqueueCreate, enqueueDelete, enqueueUpdate } from '../utils/offlineQueue';
import { notifyShoppingListSubscribers } from '../utils/pushNotifications';
import { generateShoppingOperationId, planShoppingListAdds } from '../utils/shoppingListViewState';
import { isFreshTimestamp } from '../utils/refreshThrottle';
import { isMissingShoppingUpsertRpcError, upsertShoppingListItem } from '../utils/shoppingListRpc';

const SHOPPING_ADD_FRESHNESS_MS = 30_000;

const isOfflineBrowser = () => (
  typeof navigator !== 'undefined' && navigator.onLine === false
);

export function useShoppingListActions({
  currentUserId,
  isOnline,
  selectedProject,
  todos: displayedTodos,
  setTodos,
  setTodoError,
  loadShoppingOfflineState,
  persistOfflineState,
  sortTodos,
  mergeTodosById,
  createOfflineShoppingTodo,
  isMissingSchemaFieldError,
  legacyManualTodoSelect,
  lastSyncedAt = '',
  mapManualTodoRow,
  manualTodoSelect,
  shoppingExtraFields = [],
  durableCreates = null,
  beginTodoMutation,
}) {
  const todos = displayedTodos.filter(todo => !todo._shoppingOperationId);
  const todosRef = useRef(todos);
  todosRef.current = todos;
  const actionScope = `${currentUserId || ''}:${selectedProject?.id || ''}`;
  const actionScopeRef = useRef(actionScope);
  actionScopeRef.current = actionScope;

  const [savingItems, setSavingItems] = useState(false);
  const [savingTodoActionsById, setSavingTodoActionsById] = useState({});
  const savingTodoActionsRef = useRef({});
  const [failedTodosById, setFailedTodosById] = useState({});
  const failedTodosRef = useRef({});
  const lastExternalFailedTodoIdRef = useRef('');
  const supportsShoppingFieldsRef = useRef(true);
  const toggleSeqByIdRef = useRef(new Map());
  const toggleQueueByIdRef = useRef(new Map());

  const savingEntries = Object.entries(savingTodoActionsById);
  const [savingTodoId = '', savingTodoAction = ''] = savingEntries[savingEntries.length - 1] || [];
  const failedEntries = Object.entries(failedTodosById);
  const [failedTodoId = '', failedTodoMessage = ''] = failedEntries[failedEntries.length - 1] || [];

  useEffect(() => {
    savingTodoActionsRef.current = {};
    setSavingTodoActionsById({});
    failedTodosRef.current = {};
    setFailedTodosById({});
    lastExternalFailedTodoIdRef.current = '';
  }, [actionScope]);

  const setItemSaving = useCallback((todoId, actionLabel) => {
    if (!todoId) return;
    const next = { ...savingTodoActionsRef.current, [todoId]: actionLabel };
    savingTodoActionsRef.current = next;
    setSavingTodoActionsById(next);
  }, []);

  const clearItemSaving = useCallback((todoId) => {
    if (!todoId || !Object.prototype.hasOwnProperty.call(savingTodoActionsRef.current, todoId)) return;
    const next = { ...savingTodoActionsRef.current };
    delete next[todoId];
    savingTodoActionsRef.current = next;
    setSavingTodoActionsById(next);
  }, []);

  const setItemFailure = useCallback((todoId, message) => {
    if (!todoId) return;
    const resolvedMessage = message || 'Unable to update this grocery right now.';
    lastExternalFailedTodoIdRef.current = todoId;
    const next = { ...failedTodosRef.current, [todoId]: resolvedMessage };
    failedTodosRef.current = next;
    setFailedTodosById(next);
  }, []);

  const clearItemFailure = useCallback((todoId) => {
    if (!todoId || !Object.prototype.hasOwnProperty.call(failedTodosRef.current, todoId)) return;
    const next = { ...failedTodosRef.current };
    delete next[todoId];
    failedTodosRef.current = next;
    setFailedTodosById(next);
    if (lastExternalFailedTodoIdRef.current === todoId) {
      lastExternalFailedTodoIdRef.current = '';
    }
  }, []);

  const setFailedTodoId = useCallback((nextId) => {
    const id = String(nextId || '').trim();
    if (!id) {
      lastExternalFailedTodoIdRef.current = '';
      if (Object.keys(failedTodosRef.current).length > 0) {
        failedTodosRef.current = {};
        setFailedTodosById({});
      }
      return;
    }
    lastExternalFailedTodoIdRef.current = id;
    const existingMessage = failedTodosRef.current[id] || 'Unable to sync this grocery right now.';
    const next = { ...failedTodosRef.current, [id]: existingMessage };
    failedTodosRef.current = next;
    setFailedTodosById(next);
  }, []);

  const setFailedTodoMessage = useCallback((nextMessage) => {
    const message = String(nextMessage || '').trim();
    const targetId = lastExternalFailedTodoIdRef.current;
    if (!message) {
      if (!targetId) {
        if (Object.keys(failedTodosRef.current).length > 0) {
          failedTodosRef.current = {};
          setFailedTodosById({});
        }
        return;
      }
      clearItemFailure(targetId);
      return;
    }
    if (!targetId) return;
    const next = { ...failedTodosRef.current, [targetId]: message };
    failedTodosRef.current = next;
    setFailedTodosById(next);
  }, [clearItemFailure]);

  const getSelectClause = useCallback(() => (
    supportsShoppingFieldsRef.current ? manualTodoSelect : legacyManualTodoSelect
  ), [legacyManualTodoSelect, manualTodoSelect]);

  const loadLatestOpenTodos = useCallback(async (projectId) => {
    if (!projectId) return [];

    const pageSize = 1000;
    const maxPages = 50;
    const quoteValue = (value) => (
      `"${String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
    );
    const buildCursorFilter = ({ createdAt, id }) => {
      const quotedCreatedAt = quoteValue(createdAt);
      const quotedId = quoteValue(id);
      return `created_at.lt.${quotedCreatedAt},and(created_at.eq.${quotedCreatedAt},id.lt.${quotedId})`;
    };
    const fetchPage = (clause, cursor) => {
      let query = supabase
        .from('manual_todos')
        .select(clause, { count: 'exact' })
        .eq('project_id', projectId)
        .neq('status', 'Done')
        .order('created_at', { ascending: false })
        .order('id', { ascending: false });
      const supportsKeyset = typeof query?.limit === 'function' && typeof query?.or === 'function';
      if (supportsKeyset) {
        if (cursor) {
          query = query.or(buildCursorFilter(cursor));
        }
        query = query.limit(pageSize);
      }
      return Promise.resolve(query).then((result) => ({ ...result, supportsKeyset }));
    };

    const collected = [];
    const seenIds = new Set();
    let cursor = null;

    for (let page = 0; page < maxPages; page += 1) {
      let selectClause = getSelectClause();
      let result = await fetchPage(selectClause, cursor);

      if (result.error && supportsShoppingFieldsRef.current && isMissingSchemaFieldError(result.error, shoppingExtraFields)) {
        supportsShoppingFieldsRef.current = false;
        selectClause = legacyManualTodoSelect;
        result = await fetchPage(selectClause, cursor);
      }

      if (result.error) {
        throw result.error;
      }

      const rows = Array.isArray(result.data) ? result.data : [];
      for (const row of rows) {
        if (row?.id) {
          if (seenIds.has(row.id)) continue;
          seenIds.add(row.id);
        }
        collected.push(row);
      }

      if (!result.supportsKeyset || rows.length === 0) {
        return collected.map(mapManualTodoRow);
      }

      const total = typeof result.count === 'number' && Number.isFinite(result.count) && result.count >= 0
        ? result.count
        : null;
      if (total !== null) {
        if (rows.length >= total) return collected.map(mapManualTodoRow);
      } else if (rows.length < pageSize) {
        return collected.map(mapManualTodoRow);
      }

      const lastRow = rows[rows.length - 1];
      const nextCreatedAt = lastRow?.created_at == null ? '' : String(lastRow.created_at);
      const nextId = lastRow?.id == null ? '' : String(lastRow.id);
      if (!nextCreatedAt || !nextId || (cursor && cursor.createdAt === nextCreatedAt && cursor.id === nextId)) {
        throw new Error('Shopping List could not confirm open items right now.');
      }
      cursor = { createdAt: nextCreatedAt, id: nextId };
    }

    throw new Error('Shopping List has too many open items to confirm right now.');
  }, [getSelectClause, isMissingSchemaFieldError, legacyManualTodoSelect, mapManualTodoRow, shoppingExtraFields]);

  const queueShoppingPlan = useCallback((plan, baseTodos, { uncertainCommit = false } = {}) => {
    if (!selectedProject?.id) return plan;

    const timestamp = new Date().toISOString();
    let nextTodos = [...(Array.isArray(baseTodos) ? baseTodos : [])];
    const cachedState = loadShoppingOfflineState(currentUserId);
    let nextQueue = cachedState.queue || [];

    for (const update of plan.updates || []) {
      nextTodos = nextTodos.map((todo) => (
        todo._id === update.todoId
          ? {
            ...todo,
            quantityValue: update.quantityValue,
            quantityUnit: update.quantityUnit,
            updatedAt: timestamp,
          }
          : todo
      ));
      nextQueue = enqueueUpdate(nextQueue, update.todoId, {
        quantityValue: update.quantityValue,
        quantityUnit: update.quantityUnit,
        updatedAt: timestamp,
      });
    }

    const offlineItems = (plan.inserts || []).map((item) => createOfflineShoppingTodo({
      title: item.title,
      projectId: selectedProject.id,
      userId: currentUserId,
      quantityValue: item.quantityValue,
      quantityUnit: item.quantityUnit,
      sourceType: item.sourceType,
      sourceBatchId: item.sourceBatchId,
      meta: item.meta,
    }));

    const insertOperationIdByTitle = new Map(
      (plan.inserts || []).map((item) => [item.title, item.operationId || generateShoppingOperationId()])
    );

    nextTodos = sortTodos([...nextTodos, ...offlineItems]);
    nextQueue = offlineItems.reduce((queue, todo) => enqueueCreate(queue, {
      localId: todo._id,
      operationId: insertOperationIdByTitle.get(todo.title) || generateShoppingOperationId(),
      projectId: todo.projectId,
      userId: todo.assigneeUserId,
      title: todo.title,
      status: todo.status,
      completedAt: todo.completedAt || null,
      quantityValue: todo.quantityValue,
      quantityUnit: todo.quantityUnit,
      sourceType: todo.sourceType,
      sourceBatchId: todo.sourceBatchId,
      meta: todo.meta,
      createdAt: todo.createdAt,
      updatedAt: todo.updatedAt,
      uncertainCommit: Boolean(uncertainCommit),
    }), nextQueue);

    setTodos(nextTodos);
    persistOfflineState({
      ...cachedState,
      selectedProjectId: selectedProject.id,
      todosByProject: {
        ...(cachedState.todosByProject || {}),
        [selectedProject.id]: nextTodos,
      },
      queue: nextQueue,
    });

    return {
      ...plan,
      queuedCount: (plan.updates?.length || 0) + offlineItems.length,
    };
  }, [
    createOfflineShoppingTodo,
    currentUserId,
    loadShoppingOfflineState,
    persistOfflineState,
    selectedProject?.id,
    setTodos,
    sortTodos,
  ]);

  const queueTodoPatch = useCallback((todoId, patch, fallbackTodo = null) => {
    if (!selectedProject?.id || !todoId) return;
    const projectId = selectedProject.id;
    const cachedState = loadShoppingOfflineState(currentUserId);
    const existingCachedTodos = cachedState.todosByProject?.[projectId];
    const baseTodos = Array.isArray(existingCachedTodos) && existingCachedTodos.length > 0
      ? existingCachedTodos
      : todosRef.current;
    let matched = false;
    let nextTodos = (Array.isArray(baseTodos) ? baseTodos : []).map((item) => {
      if (item._id !== todoId) return item;
      matched = true;
      return { ...item, ...patch };
    });
    if (!matched && fallbackTodo) {
      nextTodos = [...nextTodos, { ...fallbackTodo, ...patch }];
    }
    nextTodos = sortTodos(nextTodos);
    persistOfflineState({
      ...cachedState,
      selectedProjectId: projectId,
      todosByProject: {
        ...(cachedState.todosByProject || {}),
        [projectId]: nextTodos,
      },
      queue: enqueueUpdate(cachedState.queue || [], todoId, patch),
    });
  }, [
    currentUserId,
    loadShoppingOfflineState,
    persistOfflineState,
    selectedProject?.id,
    sortTodos,
  ]);

  const addItemsAction = useCallback(async (titles, options = {}) => {
    const normalizedItems = (titles || [])
      .map((item) => {
        if (typeof item === 'string') {
          return {
          title: String(item || '').trim(),
          operationId: generateShoppingOperationId(),
          quantityValue: null,
            quantityUnit: '',
            sourceType: '',
            sourceBatchId: null,
            meta: {},
          };
        }

        return {
          title: String(item?.title || '').trim(),
          operationId: String(item?.operationId || '').trim() || generateShoppingOperationId(),
          quantityValue: (
            item?.quantityValue === null || item?.quantityValue === undefined || item?.quantityValue === ''
              ? null
              : (Number.isFinite(Number(item?.quantityValue)) ? Number(item.quantityValue) : null)
          ),
          quantityUnit: String(item?.quantityUnit || '').trim(),
          sourceType: String(item?.sourceType || '').trim(),
          sourceBatchId: item?.sourceBatchId || null,
          meta: item?.meta && typeof item.meta === 'object' ? item.meta : {},
        };
      })
      .filter((item) => item.title);

    if (!selectedProject?.id || normalizedItems.length === 0) return;

    if (durableCreates?.enabled) {
      setSavingItems(true);
      setTodoError('');
      try {
        const result = await durableCreates.add(normalizedItems, options);
        if (result.failedItems.length) setTodoError('Some groceries could not be saved on this device. They are still in the entry box.');
        return result;
      } catch {
        setTodoError('Unable to save on this device. Your draft is still available; please try again.');
        return { addedCount: 0, mergedCount: 0, queuedCount: 0, failedItems: normalizedItems };
      } finally { setSavingItems(false); }
    }

    const initialPlan = planShoppingListAdds({
      existingTodos: todos,
      incomingItems: normalizedItems,
    });

    if (initialPlan.addedCount === 0 && initialPlan.mergedCount === 0) {
      return initialPlan;
    }

    setSavingItems(true);
    setTodoError('');

    if (!isOnline) {
      const queuedPlan = queueShoppingPlan(initialPlan, todos);
      setSavingItems(false);
      return queuedPlan;
    }

    const hasFreshLocalList = isFreshTimestamp(lastSyncedAt, Date.now(), SHOPPING_ADD_FRESHNESS_MS);
    let latestOpenTodos = [];
    if (!hasFreshLocalList) {
      try {
        latestOpenTodos = await loadLatestOpenTodos(selectedProject.id);
      } catch (nextError) {
        if (isLikelyNetworkError(nextError, { online: isOnline && !isOfflineBrowser() })) {
          const queuedPlan = queueShoppingPlan(initialPlan, todos);
          setSavingItems(false);
          return queuedPlan;
        }
        setTodoError(nextError?.message || 'Unable to confirm the latest groceries right now.');
        setSavingItems(false);
        return null;
      }
    }

    const effectiveExistingTodos = !hasFreshLocalList && latestOpenTodos.length > 0
      ? mergeTodosById(todos, latestOpenTodos)
      : todos;
    const addPlan = planShoppingListAdds({
      existingTodos: effectiveExistingTodos,
      incomingItems: normalizedItems,
    });

    if (addPlan.addedCount === 0 && addPlan.mergedCount === 0) {
      setSavingItems(false);
      return addPlan;
    }

    const rpcResults = await Promise.all((addPlan.preparedItems || []).map(async (item) => {
      try {
        const { data, error } = await upsertShoppingListItem({
          supabaseClient: supabase,
          projectId: selectedProject.id,
          item,
          operationId: item.operationId,
        });

        return { data, error, item };
      } catch (error) {
        return { data: null, error, item };
      }
    }));

    const failedResults = rpcResults.filter((result) => {
      const savedRow = Array.isArray(result?.data) ? result.data[0] : result?.data;
      return result?.error || !savedRow;
    });
    const failedResult = failedResults[0] || null;

    if (failedResult) {
      const savedRows = rpcResults
        .filter((result) => !failedResults.includes(result))
        .map((result) => {
          const savedRow = Array.isArray(result.data) ? result.data[0] : result.data;
          return mapManualTodoRow(savedRow);
        });
      const nextBaseTodos = mergeTodosById(effectiveExistingTodos, savedRows);
      const networkFailure = failedResults.every((result) => (
        isLikelyNetworkError(result.error, { online: isOnline && !isOfflineBrowser() })
      ));

      if (networkFailure) {
        const failedPlan = planShoppingListAdds({
          existingTodos: nextBaseTodos,
          incomingItems: failedResults.map((result) => result.item).filter(Boolean),
        });
        const queuedPlan = queueShoppingPlan(failedPlan, nextBaseTodos, { uncertainCommit: true });
        if (savedRows.length > 0) {
          await notifyShoppingListSubscribers({
            projectId: selectedProject.id,
            itemTitles: savedRows.map((item) => item.title),
          });
        }
        setSavingItems(false);
        return {
          ...addPlan,
          queuedCount: queuedPlan?.queuedCount || 0,
        };
      }

      let serverTodos = [];
      try {
        serverTodos = await loadLatestOpenTodos(selectedProject.id);
      } catch {
        serverTodos = [];
      }

      if (serverTodos.length > 0) {
        setTodos((previous) => {
          const nextTodos = mergeTodosById(previous, serverTodos);
          const cachedState = loadShoppingOfflineState(currentUserId);
          persistOfflineState({
            ...cachedState,
            selectedProjectId: selectedProject.id,
            todosByProject: {
              ...(cachedState.todosByProject || {}),
              [selectedProject.id]: nextTodos,
            },
            lastSyncedAt: new Date().toISOString(),
          });
          return nextTodos;
        });
      }

      setTodoError(
        isMissingShoppingUpsertRpcError(failedResult.error)
          ? 'Shopping List needs the latest SQL migration before groceries can be merged safely.'
          : (failedResult.error?.message || 'Unable to add groceries right now.')
      );
      setSavingItems(false);
      return savedRows.length > 0 ? addPlan : null;
    }

    const savedRows = rpcResults.map((result) => {
      const savedRow = Array.isArray(result.data) ? result.data[0] : result.data;
      return mapManualTodoRow(savedRow);
    });

    setTodos((previous) => {
      const nextTodos = mergeTodosById(previous, savedRows);
      const cachedState = loadShoppingOfflineState(currentUserId);
      persistOfflineState({
        ...cachedState,
        selectedProjectId: selectedProject.id,
        todosByProject: {
          ...(cachedState.todosByProject || {}),
          [selectedProject.id]: nextTodos,
        },
        lastSyncedAt: new Date().toISOString(),
      });
      return nextTodos;
    });
    await notifyShoppingListSubscribers({
      projectId: selectedProject.id,
      itemTitles: savedRows.map((item) => item.title),
    });
    setSavingItems(false);
    return addPlan;
  }, [
    currentUserId,
    durableCreates,
    isOnline,
    lastSyncedAt,
    loadLatestOpenTodos,
    loadShoppingOfflineState,
    mapManualTodoRow,
    mergeTodosById,
    persistOfflineState,
    queueShoppingPlan,
    selectedProject,
    setTodoError,
    setTodos,
    todos,
  ]);

  const toggleTodoStatusAction = useCallback(async (todo) => {
    if (!todo?._id || !selectedProject?.id) {
      return { ok: false, message: 'Unable to update this grocery right now.' };
    }
    const nextStatus = todo.status === 'Done' ? 'Open' : 'Done';
    const actionLabel = nextStatus === 'Done' ? 'complete' : 'reopen';
    if (todo._shoppingOperationId) {
      if (savingTodoActionsRef.current[todo._id] === actionLabel) {
        return { ok: true, duplicate: true, status: nextStatus, todo };
      }
      const capturedScope = actionScopeRef.current;
      clearItemFailure(todo._id);
      setItemSaving(todo._id, actionLabel);
      try {
        const result = await durableCreates.edit(todo, { status: nextStatus });
        if (result.cancelled) return { ok: false, cancelled: true };
        if (result.ok) {
          if (actionScopeRef.current === capturedScope) {
            clearItemFailure(todo._id);
          }
          return { ok: true, status: nextStatus, todo: { ...todo, status: nextStatus } };
        }
        const message = result.message || 'Unable to update this grocery right now.';
        if (actionScopeRef.current === capturedScope) {
          setItemFailure(todo._id, message);
        }
        return { ok: false, message };
      } finally {
        if (actionScopeRef.current === capturedScope) {
          clearItemSaving(todo._id);
        }
      }
    }
    if (durableCreates?.enabled && isOfflineTempId(todo._id)) {
      const message = 'This older addition must finish syncing before it can be changed.';
      setItemFailure(todo._id, message);
      return { ok: false, message };
    }
    if (savingTodoActionsRef.current[todo._id] === actionLabel) {
      return { ok: true, duplicate: true, status: nextStatus, todo };
    }

    const projectId = selectedProject.id;
    const capturedScope = actionScopeRef.current;
    const seq = (toggleSeqByIdRef.current.get(todo._id) || 0) + 1;
    toggleSeqByIdRef.current.set(todo._id, seq);

    const completedAt = nextStatus === 'Done' ? new Date().toISOString() : null;
    const updatedAt = new Date().toISOString();

    clearItemFailure(todo._id);
    setItemSaving(todo._id, actionLabel);

    const previousTodo = todosRef.current.find((item) => item._id === todo._id) || todo;
    const optimisticTodo = {
      ...previousTodo,
      status: nextStatus,
      completedAt,
      updatedAt,
    };
    const nextOptimisticTodos = sortTodos(todosRef.current.map((item) => (
      item._id === todo._id ? optimisticTodo : item
    )));
    todosRef.current = nextOptimisticTodos;
    setTodos((previousItems) => {
      const list = Array.isArray(previousItems) ? previousItems : todosRef.current;
      const nextTodos = sortTodos(list.map((item) => (
        item._id === todo._id ? optimisticTodo : item
      )));
      todosRef.current = nextTodos;
      return nextTodos;
    });

    if (!isOnline || isOfflineTempId(todo._id)) {
      queueTodoPatch(todo._id, {
        status: nextStatus,
        completedAt,
        updatedAt,
      }, optimisticTodo);
      if (toggleSeqByIdRef.current.get(todo._id) === seq) {
        clearItemSaving(todo._id);
      }
      return { ok: true, status: nextStatus, todo: optimisticTodo, queued: true };
    }

    const executeNetworkToggle = async () => {
      const isLatest = () => (
        actionScopeRef.current === capturedScope
        && toggleSeqByIdRef.current.get(todo._id) === seq
      );

      let data = null;
      let error = null;
      try {
        let selectClause = getSelectClause();
        ({ data, error } = await supabase
          .from('manual_todos')
          .update({
            status: nextStatus,
            completed_at: completedAt,
            updated_at: updatedAt,
          })
          .eq('id', todo._id)
          .select(selectClause)
          .single());

        if (error && supportsShoppingFieldsRef.current && isMissingSchemaFieldError(error, shoppingExtraFields)) {
          supportsShoppingFieldsRef.current = false;
          selectClause = legacyManualTodoSelect;
          ({ data, error } = await supabase
            .from('manual_todos')
            .update({
              status: nextStatus,
              completed_at: completedAt,
              updated_at: updatedAt,
            })
            .eq('id', todo._id)
            .select(selectClause)
            .single());
        }
      } catch (caughtError) {
        error = caughtError || new Error('Unable to update this grocery right now.');
      }

      if (!isLatest()) {
        return { ok: false, stale: true };
      }

      if (error) {
        if (isLikelyNetworkError(error, { online: isOnline && !isOfflineBrowser() })) {
          queueTodoPatch(todo._id, {
            status: nextStatus,
            completedAt,
            updatedAt,
          }, optimisticTodo);
          clearItemSaving(todo._id);
          return { ok: true, status: nextStatus, todo: optimisticTodo, queued: true };
        }
        setTodos((previousItems) => {
          if (!isLatest()) return previousItems;
          const list = Array.isArray(previousItems) ? previousItems : todosRef.current;
          const nextTodos = sortTodos(list.map((item) => (
            item._id === todo._id ? previousTodo : item
          )));
          todosRef.current = nextTodos;
          return nextTodos;
        });
        const errorMessage = isOfflineBrowser()
          ? 'Your connection dropped before this grocery was saved. Please try again.'
          : (error.message || 'Unable to update this grocery right now.');
        setItemFailure(todo._id, errorMessage);
        clearItemSaving(todo._id);
        return { ok: false, message: errorMessage };
      }

      const savedTodo = mapManualTodoRow(data);
      setTodos((previousItems) => {
        if (!isLatest()) return previousItems;
        const list = Array.isArray(previousItems) ? previousItems : todosRef.current;
        const nextTodos = sortTodos(list.map((item) => (
          item._id === todo._id ? savedTodo : item
        )));
        todosRef.current = nextTodos;
        const cachedState = loadShoppingOfflineState(currentUserId);
        persistOfflineState({
          ...cachedState,
          selectedProjectId: projectId || cachedState.selectedProjectId,
          todosByProject: {
            ...(cachedState.todosByProject || {}),
            [projectId]: nextTodos,
          },
          lastSyncedAt: new Date().toISOString(),
        });
        return nextTodos;
      });
      clearItemSaving(todo._id);
      clearItemFailure(todo._id);

      if (nextStatus === 'Done' && isLatest()) {
        await notifyShoppingListSubscribers({
          projectId,
          itemTitles: [savedTodo?.title || todo.title],
          eventType: 'bought',
        });
      }

      return { ok: true, status: nextStatus, todo: savedTodo };
    };

    const previousChain = toggleQueueByIdRef.current.get(todo._id) || Promise.resolve();
    const taskPromise = previousChain.catch(() => {}).then(executeNetworkToggle);
    toggleQueueByIdRef.current.set(todo._id, taskPromise);
    taskPromise.finally(() => {
      if (toggleQueueByIdRef.current.get(todo._id) === taskPromise) {
        toggleQueueByIdRef.current.delete(todo._id);
      }
    });
    return taskPromise;
  }, [
    clearItemFailure,
    clearItemSaving,
    currentUserId,
    durableCreates,
    getSelectClause,
    isMissingSchemaFieldError,
    isOnline,
    legacyManualTodoSelect,
    loadShoppingOfflineState,
    mapManualTodoRow,
    persistOfflineState,
    queueTodoPatch,
    selectedProject?.id,
    setItemFailure,
    setItemSaving,
    setTodos,
    shoppingExtraFields,
    sortTodos,
  ]);

  const deleteTodoAction = useCallback(async (todoId) => {
    const pendingTodo = displayedTodos.find(item => item._id === todoId);
    if (pendingTodo?._shoppingOperationId) {
      const result = await durableCreates.edit(pendingTodo, { cancel: true });
      if (!result.ok) setTodoError(result.message);
      return;
    }
    if (durableCreates?.enabled && isOfflineTempId(todoId)) {
      setTodoError('This older addition must finish syncing before it can be removed.');
      return;
    }
    const projectId = selectedProject?.id || '';
    const capturedScope = actionScopeRef.current;
    const seq = (toggleSeqByIdRef.current.get(todoId) || 0) + 1;
    toggleSeqByIdRef.current.set(todoId, seq);
    clearItemFailure(todoId);
    clearItemSaving(todoId);

    const deletedTodo = todosRef.current.find((item) => item._id === todoId) || null;
    const nextAfterDelete = todosRef.current.filter((item) => item._id !== todoId);
    todosRef.current = nextAfterDelete;
    setTodos(nextAfterDelete);

    const buildCachedAfterDelete = (cachedState) => {
      const cachedProjectTodos = cachedState.todosByProject?.[projectId];
      const baseList = Array.isArray(cachedProjectTodos) && cachedProjectTodos.length > 0
        ? cachedProjectTodos
        : nextAfterDelete;
      return (Array.isArray(baseList) ? baseList : []).filter((item) => item._id !== todoId);
    };

    if (!isOnline || isOfflineTempId(todoId)) {
      const cachedState = loadShoppingOfflineState(currentUserId);
      const nextTodos = buildCachedAfterDelete(cachedState);
      persistOfflineState({
        ...cachedState,
        selectedProjectId: projectId || cachedState.selectedProjectId,
        todosByProject: {
          ...(cachedState.todosByProject || {}),
          [projectId]: nextTodos,
        },
        queue: enqueueDelete(cachedState.queue || [], todoId),
      });
      return;
    }

    const { error } = await supabase
      .from('manual_todos')
      .delete()
      .eq('id', todoId);

    if (actionScopeRef.current !== capturedScope) return;

    if (error) {
      if (isLikelyNetworkError(error, { online: isOnline && !isOfflineBrowser() })) {
        const cachedState = loadShoppingOfflineState(currentUserId);
        const nextTodos = buildCachedAfterDelete(cachedState);
        persistOfflineState({
          ...cachedState,
          selectedProjectId: projectId || cachedState.selectedProjectId,
          todosByProject: {
            ...(cachedState.todosByProject || {}),
            [projectId]: nextTodos,
          },
          queue: enqueueDelete(cachedState.queue || [], todoId),
        });
        return;
      }
      if (deletedTodo) {
        setTodos((previousItems) => {
          const list = Array.isArray(previousItems) ? previousItems : todosRef.current;
          const restored = list.some((item) => item._id === todoId)
            ? list
            : sortTodos([...list, deletedTodo]);
          todosRef.current = restored;
          return restored;
        });
      }
      setTodoError(error.message || 'Unable to remove this grocery right now.');
      return;
    }

    const cachedState = loadShoppingOfflineState(currentUserId);
    const nextTodos = buildCachedAfterDelete(cachedState);
    persistOfflineState({
      ...cachedState,
      selectedProjectId: projectId || cachedState.selectedProjectId,
      todosByProject: {
        ...(cachedState.todosByProject || {}),
        [projectId]: nextTodos,
      },
      lastSyncedAt: new Date().toISOString(),
    });
    if (deletedTodo?.title) {
      await notifyShoppingListSubscribers({
        projectId,
        itemTitles: [deletedTodo.title],
        eventType: 'deleted',
      });
    }
  }, [
    clearItemFailure,
    clearItemSaving,
    currentUserId,
    durableCreates,
    displayedTodos,
    isOnline,
    loadShoppingOfflineState,
    persistOfflineState,
    selectedProject?.id,
    setTodoError,
    setTodos,
    sortTodos,
  ]);

  const updateTodoTitleAction = useCallback(async (todo, nextTitle) => {
    const title = String(nextTitle || '').trim();
    if (!todo?._id) {
      return { ok: false, message: 'Choose a grocery to update.' };
    }
    if (!title) {
      return { ok: false, message: 'Enter a grocery name before saving.' };
    }
    if (todo._shoppingOperationId) return durableCreates.edit(todo, { title });
    if (durableCreates?.enabled && isOfflineTempId(todo._id)) {
      return { ok: false, message: 'This older addition must finish syncing before it can be changed.' };
    }
    if (title === todo.title) {
      return { ok: true };
    }

    const projectId = selectedProject?.id || '';
    const updatedAt = new Date().toISOString();
    const previousTodo = todosRef.current.find((item) => item._id === todo._id) || todo;
    const optimisticTodo = {
      ...previousTodo,
      title,
      updatedAt,
    };
    const optimisticTodos = sortTodos(todosRef.current.map((item) => (
      item._id === todo._id ? optimisticTodo : item
    )));

    clearItemFailure(todo._id);
    setItemSaving(todo._id, 'edit');
    todosRef.current = optimisticTodos;
    setTodos(optimisticTodos);

    if (!isOnline || isOfflineTempId(todo._id)) {
      queueTodoPatch(todo._id, {
        title,
        updatedAt,
      }, optimisticTodo);
      clearItemSaving(todo._id);
      return { ok: true };
    }

    let selectClause = getSelectClause();
    let { data, error } = await supabase
      .from('manual_todos')
      .update({
        title,
        updated_at: updatedAt,
      })
      .eq('id', todo._id)
      .select(selectClause)
      .single();

    if (error && supportsShoppingFieldsRef.current && isMissingSchemaFieldError(error, shoppingExtraFields)) {
      supportsShoppingFieldsRef.current = false;
      selectClause = legacyManualTodoSelect;
      ({ data, error } = await supabase
        .from('manual_todos')
        .update({
          title,
          updated_at: updatedAt,
        })
        .eq('id', todo._id)
        .select(selectClause)
        .single());
    }

    if (error) {
      if (isLikelyNetworkError(error, { online: isOnline && !isOfflineBrowser() })) {
        queueTodoPatch(todo._id, {
          title,
          updatedAt,
        }, optimisticTodo);
        clearItemSaving(todo._id);
        return { ok: true, queued: true };
      }
      setTodos((previousItems) => {
        const list = Array.isArray(previousItems) ? previousItems : todosRef.current;
        const nextTodos = sortTodos(list.map((item) => (
          item._id === todo._id ? previousTodo : item
        )));
        todosRef.current = nextTodos;
        return nextTodos;
      });
      clearItemSaving(todo._id);
      return {
        ok: false,
        message: isOfflineBrowser()
          ? 'Your connection dropped before this grocery name was saved. Please try again.'
          : (error.message || 'Unable to update this grocery right now.'),
      };
    }

    const savedTodo = mapManualTodoRow(data);
    setTodos((previousItems) => {
      const list = Array.isArray(previousItems) ? previousItems : todosRef.current;
      const nextTodos = sortTodos(list.map((item) => (
        item._id === todo._id ? savedTodo : item
      )));
      todosRef.current = nextTodos;
      const cachedState = loadShoppingOfflineState(currentUserId);
      persistOfflineState({
        ...cachedState,
        selectedProjectId: projectId || cachedState.selectedProjectId,
        todosByProject: {
          ...(cachedState.todosByProject || {}),
          [projectId]: nextTodos,
        },
        lastSyncedAt: new Date().toISOString(),
      });
      return nextTodos;
    });

    clearItemSaving(todo._id);
    return { ok: true };
  }, [
    clearItemFailure,
    clearItemSaving,
    currentUserId,
    durableCreates,
    getSelectClause,
    isMissingSchemaFieldError,
    isOnline,
    legacyManualTodoSelect,
    loadShoppingOfflineState,
    mapManualTodoRow,
    persistOfflineState,
    queueTodoPatch,
    selectedProject?.id,
    setItemSaving,
    setTodos,
    shoppingExtraFields,
    sortTodos,
  ]);

  const runMutation = useCallback(async (action, args) => {
    const finish = beginTodoMutation?.();
    try { return await action(...args); } finally { finish?.(); }
  }, [beginTodoMutation]);
  const addItems = useCallback((...args) => runMutation(addItemsAction, args), [runMutation, addItemsAction]);
  const toggleTodoStatus = useCallback((...args) => runMutation(toggleTodoStatusAction, args), [runMutation, toggleTodoStatusAction]);
  const deleteTodo = useCallback((...args) => runMutation(deleteTodoAction, args), [runMutation, deleteTodoAction]);
  const updateTodoTitle = useCallback((...args) => runMutation(updateTodoTitleAction, args), [runMutation, updateTodoTitleAction]);

  const retryTodoAction = useCallback((todo) => {
    if (todo?._id) {
      clearItemFailure(todo._id);
    }
    return toggleTodoStatus(todo);
  }, [clearItemFailure, toggleTodoStatus]);

  return {
    addItems,
    clearItemFailure,
    deleteTodo,
    failedTodoId,
    failedTodoMessage,
    failedTodosById,
    retryTodoAction,
    savingItems,
    savingTodoAction,
    savingTodoActionsById,
    savingTodoId,
    setFailedTodoId,
    setFailedTodoMessage,
    toggleTodoStatus,
    updateTodoTitle,
  };
}
