import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePlan } from '../contexts/PlanContext';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { createEmptyProjectSnapshot } from '../hooks/projectData/defaults';
import {
  LEGACY_MANUAL_TODO_SELECT,
  MANUAL_TODO_SELECT,
  SHOPPING_MANUAL_TODO_EXTRA_FIELDS,
  SHOPPING_MANUAL_TODO_SELECT,
  isMissingSchemaFieldError,
  isMissingRelationError as isMissingTodoRelationError,
  mapManualTodoRow,
} from '../hooks/projectData/manualTodoUtils';
import { useShoppingListActions } from '../hooks/useShoppingListActions';
import { useShoppingDurableCreates } from '../hooks/useShoppingDurableCreates';
import { useShoppingTypedDraft } from '../hooks/useShoppingTypedDraft';
import { useShoppingListData } from '../hooks/useShoppingListData';
import { useShoppingListLiveUpdates } from '../hooks/useShoppingListLiveUpdates';
import { useShoppingListOfflineSync } from '../hooks/useShoppingListOfflineSync';
import { useShoppingListVoiceCapture } from '../hooks/useShoppingListVoiceCapture';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { readLocalJson, writeLocalJson } from '../utils/offlineState';
import { normalizeProjectRecord } from '../utils/projectSharing';
import {
  createOfflineShoppingTodo,
  describeShoppingProject,
  findUndoTargetTodo,
  formatSyncTimeLabel,
  formatShoppingAddSummary,
  generateProjectId,
  getShoppingEmptyState,
  getShoppingQuickAddActionLabel,
  getShoppingQuickAddSyncState,
  groupCompletedShoppingTodos,
  isProjectRelationMissingError,
  isRowLevelSecurityError,
  loadShoppingOfflineState,
  loadShoppingOfflineStateAsync,
  mergeTodosById,
  pushShoppingUndoItem,
  removeShoppingUndoItem,
  resolveSharedActorLabel,
  saveShoppingOfflineState,
  sortTodos,
  splitTypedGroceries,
} from '../utils/shoppingListViewState';
import MobileSyncCenter from './MobileSyncCenter';
import ShoppingListItemsPanel from './ShoppingListItemsPanel';
import ShoppingListMobileControls from './ShoppingListMobileControls';
import ShoppingListPageHeader from './ShoppingListPageHeader';
import ShoppingListUndoBar from './ShoppingListUndoBar';
import ProjectShareModal from './ProjectShareModal';
import ShoppingListQuickAdd from './ShoppingListQuickAdd';
import ShoppingTransactionalEntry from './ShoppingTransactionalEntry';
import ShoppingListSidebar from './ShoppingListSidebar';
import ShoppingPendingAdds from './ShoppingPendingAdds';
import { createShoppingAddEntry } from '../utils/shoppingAddEntry';

const SHOPPING_PROJECT_NAME = 'Shopping List';
const SHOPPING_UI_PREFS_KEY = 'pmworkspace:shopping-ui:v1';
const SHOPPING_UNDO_TIMEOUT_MS = 5000;
// Enable only after staging the contribution SQL and integrated account checks.
const DURABLE_CREATES_ENABLED = (import.meta.env.VITE_SHOPPING_DURABLE_CREATES ?? 'true') === 'true';
const ShoppingEntry = DURABLE_CREATES_ENABLED ? ShoppingTransactionalEntry : ShoppingListQuickAdd;


const IconBase = ({ children, className = '', viewBox = '0 0 24 24' }) => (
  <svg
    className={className}
    viewBox={viewBox}
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
);

const Check = ({ className = '' }) => (
  <IconBase className={className}>
    <path d="M5 12.5 9.2 16.7 19 7.5" />
  </IconBase>
);

const ListChecks = ({ className = '' }) => (
  <IconBase className={className}>
    <path d="M10 6h10" />
    <path d="M10 12h10" />
    <path d="M10 18h10" />
    <path d="m4.5 6 1.5 1.5L8.5 5" />
    <path d="m4.5 12 1.5 1.5L8.5 11" />
    <path d="m4.5 18 1.5 1.5L8.5 17" />
  </IconBase>
);

const Loader2 = ({ className = '' }) => (
  <IconBase className={className}>
    <path d="M12 3a9 9 0 1 0 9 9" />
  </IconBase>
);

const Mic = ({ className = '' }) => (
  <IconBase className={className}>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M6 11a6 6 0 0 0 12 0" />
    <path d="M12 17v4" />
  </IconBase>
);

const MicOff = ({ className = '' }) => (
  <IconBase className={className}>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M6 11a6 6 0 0 0 6 6" />
    <path d="M12 17v4" />
    <path d="M4 4 20 20" />
  </IconBase>
);

const Plus = ({ className = '' }) => (
  <IconBase className={className}>
    <path d="M12 5v14" />
    <path d="M5 12h14" />
  </IconBase>
);

const Share2 = ({ className = '' }) => (
  <IconBase className={className}>
    <circle cx="18" cy="5" r="2.5" />
    <circle cx="6" cy="12" r="2.5" />
    <circle cx="18" cy="19" r="2.5" />
    <path d="M8.2 11 15.6 6.1" />
    <path d="M8.2 13 15.6 17.9" />
  </IconBase>
);

const ShoppingBasket = ({ className = '' }) => (
  <IconBase className={className}>
    <path d="M5 10h14l-1.2 8.2A2 2 0 0 1 15.8 20H8.2a2 2 0 0 1-1.98-1.8Z" />
    <path d="M9 10 12 5l3 5" />
  </IconBase>
);

const Sparkles = ({ className = '' }) => (
  <IconBase className={className}>
    <path d="m12 3 1.4 3.6L17 8l-3.6 1.4L12 13l-1.4-3.6L7 8l3.6-1.4Z" />
    <path d="m18.5 14 .8 2.1 2.2.9-2.2.8-.8 2.2-.9-2.2-2.1-.8 2.1-.9Z" />
    <path d="m5.5 15 .8 2.1 2.2.9-2.2.8-.8 2.2-.9-2.2-2.1-.8 2.1-.9Z" />
  </IconBase>
);

const Trash2 = ({ className = '' }) => (
  <IconBase className={className}>
    <path d="M4 7h16" />
    <path d="M10 11v5" />
    <path d="M14 11v5" />
    <path d="M6 7l1 11a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-11" />
    <path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
  </IconBase>
);

const ChevronDown = ({ className = '' }) => (
  <IconBase className={className}>
    <path d="m6 9 6 6 6-6" />
  </IconBase>
);

export default function ShoppingListView({ currentUserId }) {
  const { canCreateProject, limits, refreshProjectCount } = usePlan();
  const isMobile = useMediaQuery('(max-width: 768px)');
  const isOnline = useOnlineStatus();
  const [shareOpen, setShareOpen] = useState(false);
  const [showBought, setShowBought] = useState(false);
  const [editingTodoId, setEditingTodoId] = useState('');
  const [editingTitle, setEditingTitle] = useState('');
  const [editingError, setEditingError] = useState('');
  const [editingTodoSnapshot, setEditingTodoSnapshot] = useState(null);
  const failedAddDraftRef = useRef(null);
  const [desktopCompact, setDesktopCompact] = useState(() => {
    const prefs = readLocalJson(SHOPPING_UI_PREFS_KEY, {});
    return prefs?.desktopCompact ?? true;
  });
  const [offlineQueue, setOfflineQueue] = useState(() => {
    const cachedState = loadShoppingOfflineState(currentUserId);
    return Array.isArray(cachedState.queue) ? cachedState.queue : [];
  });
  const [lastSyncedAt, setLastSyncedAt] = useState(() => {
    const cachedState = loadShoppingOfflineState(currentUserId);
    return cachedState.lastSyncedAt || '';
  });
  const supportsProjectMembersRef = useRef(true);
  const ensuringProjectRef = useRef(false);
  const isCompactDesktop = !isMobile && desktopCompact;
  const shouldCollapseBought = isMobile || isCompactDesktop;
  const persistOfflineState = useCallback((nextState) => {
    const savedState = saveShoppingOfflineState(currentUserId, nextState);
    setOfflineQueue(Array.isArray(savedState.queue) ? savedState.queue : []);
    setLastSyncedAt(savedState.lastSyncedAt || '');
    return savedState;
  }, [currentUserId]);

  const {
    loadProjects,
    loadTodos: loadBaseTodos,
    beginTodoMutation,
    beginTodoRefresh,
    loadingProjects,
    loadingTodos,
    offlineStateHydrated,
    projectError,
    projects,
    selectedProject,
    selectedProjectId,
    setSelectedProjectId,
    setTodoError,
    setTodos,
    todoError,
    todos: baseTodos,
  } = useShoppingListData({
    canCreateProject,
    createEmptyProjectSnapshot,
    currentUserId,
    generateProjectId,
    isMissingSchemaFieldError,
    isMissingTodoRelationError: isMissingTodoRelationError,
    isOnline,
    isProjectRelationMissingError,
    isRowLevelSecurityError,
    legacyManualTodoSelect: LEGACY_MANUAL_TODO_SELECT,
    limits,
    loadShoppingOfflineState,
    loadShoppingOfflineStateAsync,
    manualTodoSelect: SHOPPING_MANUAL_TODO_SELECT,
    mapManualTodoRow,
    normalizeProjectRecord,
    persistOfflineState,
    refreshProjectCount,
    shoppingProjectName: SHOPPING_PROJECT_NAME,
    shoppingExtraFields: SHOPPING_MANUAL_TODO_EXTRA_FIELDS,
    sortTodos,
    supportsProjectMembersRef,
    ensuringProjectRef,
  });
  const durableCreates = useShoppingDurableCreates({ currentUserId, isOnline, enabled: DURABLE_CREATES_ENABLED,
    selectedProjectId, baseTodos, setTodos, persistOfflineState, beginTodoRefresh });
  const transactionalEntryRef = useRef(null);
  const { value: draftTitle, set: setDraftTitle, prepare: prepareDraft, clearAccepted: clearAcceptedDraft,
    restoreFailed: restoreFailedDraft, error: draftError } = useShoppingTypedDraft({ userId: currentUserId, projectId: selectedProjectId,
    enabled: false, active: !DURABLE_CREATES_ENABLED });
  const { refresh: refreshDurable, retry: retryDurable } = durableCreates;
  const addScope = useMemo(() => ({ owner: currentUserId, project: selectedProjectId, workspace: durableCreates.sessionKey }),
    [currentUserId, selectedProjectId, durableCreates.sessionKey]);
  const addScopeRef = useRef(addScope);
  addScopeRef.current = addScope;
  const setActionError = useCallback(message => { if (addScopeRef.current === addScope) setTodoError(message); }, [addScope, setTodoError]);
  const todos = useMemo(() => {
    const projected = durableCreates.todos;
    return editingTodoSnapshot?._shoppingOperationId && editingTodoSnapshot.projectId === selectedProjectId
      && !projected.some(todo => todo._id === editingTodoSnapshot._id)
      ? [...projected, editingTodoSnapshot] : projected;
  }, [durableCreates.todos, editingTodoSnapshot, selectedProjectId]);
  const setSharedTodos = useCallback(next => setTodos(previous => {
    const rows = typeof next === 'function' ? next(previous) : next;
    return rows.filter(todo => !todo._shoppingOperationId);
  }), [setTodos]);
  const loadTodos = useCallback(() => Promise.all([loadBaseTodos(), refreshDurable()]), [loadBaseTodos, refreshDurable]);
  const openTodos = useMemo(() => todos.filter((todo) => todo.status !== 'Done'), [todos]);
  const completedTodos = useMemo(() => todos.filter((todo) => todo.status === 'Done'), [todos]);
  const completedTodoGroups = useMemo(
    () => groupCompletedShoppingTodos(completedTodos),
    [completedTodos]
  );
  const canShareProject = Boolean(selectedProject?.isOwned && supportsProjectMembersRef.current);
  useEffect(() => {
    if (!shouldCollapseBought) {
      setShowBought(true);
    }
  }, [shouldCollapseBought]);

  useEffect(() => {
    writeLocalJson(SHOPPING_UI_PREFS_KEY, { desktopCompact });
  }, [desktopCompact]);

  useEffect(() => {
    failedAddDraftRef.current = null;
    setEditingTodoSnapshot(null);
  }, [currentUserId, selectedProjectId]);

  const {
    liveUpdateMessage,
    pushSupported,
    pushEnabled,
    pushPermission,
    pushBusy,
    pushMessage,
    handleEnablePushAlerts,
    handleDisablePushAlerts,
    handleTestPushAlert,
  } = useShoppingListLiveUpdates({
    currentUserId,
    isOnline,
    selectedProject,
    loadTodos,
    persistOfflineState,
    setTodos,
    loadShoppingOfflineState,
    mergeTodosById,
    sortTodos,
    resolveSharedActorLabel,
  });

  useEffect(() => {
    if (!currentUserId || !offlineStateHydrated) return;
    const cachedState = loadShoppingOfflineState(currentUserId);
    persistOfflineState({
      ...cachedState,
      projects,
      selectedProjectId,
      todosByProject: selectedProjectId
        ? {
          ...(cachedState.todosByProject || {}),
          [selectedProjectId]: baseTodos,
        }
        : (cachedState.todosByProject || {}),
    });
  }, [currentUserId, offlineStateHydrated, persistOfflineState, projects, selectedProjectId, baseTodos]);

  const {
    addItems: addRawItems,
    clearItemFailure,
    deleteTodo,
    failedTodoId,
    failedTodoMessage,
    failedTodosById,
    savingItems,
    savingTodoAction,
    savingTodoActionsById,
    savingTodoId,
    setFailedTodoId,
    setFailedTodoMessage,
    toggleTodoStatus,
    updateTodoTitle,
  } = useShoppingListActions({
    durableCreates,
    currentUserId,
    isOnline,
    selectedProject,
    todos,
    setTodos: setSharedTodos,
    beginTodoMutation,
    setTodoError: setActionError,
    loadShoppingOfflineState,
    persistOfflineState,
    sortTodos,
    mergeTodosById,
    createOfflineShoppingTodo,
    isMissingSchemaFieldError,
    legacyManualTodoSelect: MANUAL_TODO_SELECT,
    lastSyncedAt,
    mapManualTodoRow,
    manualTodoSelect: SHOPPING_MANUAL_TODO_SELECT,
    shoppingExtraFields: SHOPPING_MANUAL_TODO_EXTRA_FIELDS,
  });
  const addItems = useMemo(() => createShoppingAddEntry({ addItems: (items, options) => DURABLE_CREATES_ENABLED
    ? (transactionalEntryRef.current?.add(items) || Promise.resolve({ status: 'not_submitted' })) : addRawItems(items, options),
    isCurrent: () => addScopeRef.current === addScope,
    restoreFailed: failedItems => {
      if (DURABLE_CREATES_ENABLED) { restoreFailedDraft(failedItems); return; }
      setDraftTitle(current => {
      if (addScopeRef.current !== addScope) return current;
      const failedText = failedItems.map(item => item.title).join('\n');
      const text = current.trim() ? `${current}\n${failedText}` : failedText;
      failedAddDraftRef.current = { text, items: [...splitTypedGroceries(current), ...failedItems] };
      return text;
      });
    },
  }), [addRawItems, addScope, setDraftTitle, restoreFailedDraft]);
  const {
    isListening,
    interimText,
    voiceMessage,
    setVoiceMessage,
    voiceSupported,
    startListening,
    stopListening,
  } = useShoppingListVoiceCapture({
    addItems,
    setDraftTitle: useCallback(text => {
      if (DURABLE_CREATES_ENABLED) void transactionalEntryRef.current?.review(text);
      else setDraftTitle(text);
    }, [setDraftTitle]),
    currentUserId,
    sessionKey: addScope,
  });

  const handleAddSubmit = useCallback(async (event) => {
    event.preventDefault();
    let items = failedAddDraftRef.current?.text === draftTitle
      ? failedAddDraftRef.current.items : splitTypedGroceries(draftTitle);
    if (items.length === 0) return;
    let generation = null;
    if (DURABLE_CREATES_ENABLED) {
      try { const draft = prepareDraft(); items = draft.items; generation = draft.generation; }
      catch { setVoiceMessage('Unable to save this draft on your device. Keep the page open and retry.'); return; }
    }
    const submittedTitle = draftTitle;
    setVoiceMessage(items.length === 1 ? `Adding ${items[0].title || items[0]}...` : `Adding ${items.length} groceries...`);
    const summary = await addItems(items, { restoreFailed: false, draftGeneration: generation, onAccepted: () => {
      if (addScopeRef.current !== addScope) return;
      clearAcceptedDraft(generation);
      failedAddDraftRef.current = null;
    } });
    if (summary?.cancelled) return;
    if (summary?.failedItems?.length) {
      setVoiceMessage('Unable to save on this device. Your groceries are still in the entry box.');
      return;
    }
    if (!summary) {
      setVoiceMessage('Unable to add right now. Please try again.');
      return;
    }
    failedAddDraftRef.current = null;
    if (!DURABLE_CREATES_ENABLED) setDraftTitle(current => current === submittedTitle ? '' : current);
    setVoiceMessage(formatShoppingAddSummary(summary));
  }, [addItems, draftTitle, setVoiceMessage, addScope, prepareDraft, clearAcceptedDraft, setDraftTitle]);

  const handleAddAgainTodo = useCallback(async (todo) => {
    const summary = await addItems([{
      title: todo?.title || '',
      quantityValue: todo?.quantityValue ?? null,
      quantityUnit: todo?.quantityUnit || '',
      sourceType: '',
      sourceBatchId: null,
      meta: {},
    }]);
    if (summary?.cancelled) return;
    setVoiceMessage(formatShoppingAddSummary(summary));
  }, [addItems, setVoiceMessage]);

  const [undoItems, setUndoItems] = useState([]);
  const undoItemsRef = useRef([]);
  undoItemsRef.current = undoItems;
  const undoTimerRef = useRef(null);
  const todosRef = useRef(todos);
  todosRef.current = todos;

  const clearUndoTimer = useCallback(() => {
    if (undoTimerRef.current && typeof window !== 'undefined') {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
  }, []);

  const clearUndoItems = useCallback(() => {
    clearUndoTimer();
    undoItemsRef.current = [];
    setUndoItems([]);
  }, [clearUndoTimer]);

  const scheduleUndoAutoDismiss = useCallback(() => {
    clearUndoTimer();
    if (typeof window === 'undefined') return;
    undoTimerRef.current = window.setTimeout(() => {
      undoTimerRef.current = null;
      undoItemsRef.current = [];
      setUndoItems([]);
    }, SHOPPING_UNDO_TIMEOUT_MS);
  }, [clearUndoTimer]);

  useEffect(() => {
    clearUndoItems();
    return () => clearUndoTimer();
  }, [addScope, clearUndoItems, clearUndoTimer]);

  const removeFromUndoItems = useCallback((target) => {
    const next = removeShoppingUndoItem(undoItemsRef.current, target);
    if (next === undoItemsRef.current) return;
    undoItemsRef.current = next;
    setUndoItems(next);
    if (next.length === 0) {
      clearUndoTimer();
    }
  }, [clearUndoTimer]);

  const handleStartEditingTodo = useCallback((todo) => {
    setEditingTodoId(todo._id);
    setEditingTodoSnapshot(todo);
    setEditingTitle(todo.title || '');
    setEditingError('');
  }, []);

  const handleCancelEditingTodo = useCallback(() => {
    setEditingTodoId('');
    setEditingTodoSnapshot(null);
    setEditingTitle('');
    setEditingError('');
  }, []);

  const handleEditingTitleChange = useCallback((value) => {
    setEditingTitle(value);
    if (editingError) {
      setEditingError('');
    }
  }, [editingError]);

  const handleSaveEditingTodo = useCallback(async (todo) => {
    const result = await updateTodoTitle(editingTodoSnapshot?._id === todo._id ? editingTodoSnapshot : todo, editingTitle);
    if (result?.cancelled || addScopeRef.current !== addScope) return;
    if (result?.ok) {
      const label = String(editingTitle || '').trim() || todo.title;
      setVoiceMessage(`Updated ${label}.`);
      handleCancelEditingTodo();
      return;
    }
    setEditingError(result?.message || 'Unable to update this grocery right now.');
  }, [editingTitle, editingTodoSnapshot, handleCancelEditingTodo, setVoiceMessage, updateTodoTitle, addScope]);

  useEffect(() => {
    if (!editingTodoId) return;
    if (!todos.some((todo) => todo._id === editingTodoId)) {
      handleCancelEditingTodo();
    }
  }, [editingTodoId, handleCancelEditingTodo, todos]);

  useEffect(() => {
    handleCancelEditingTodo();
  }, [handleCancelEditingTodo, selectedProjectId]);

  const resolvedRowIdsRef = useRef(durableCreates.resolvedRowIdsByOperationId);
  resolvedRowIdsRef.current = durableCreates.resolvedRowIdsByOperationId;

  const remapUndoItemId = useCallback((oldId, newId) => {
    const prevId = String(oldId || '').trim();
    const nextId = String(newId || '').trim();
    if (!prevId || !nextId || prevId === nextId) return;
    if (!undoItemsRef.current.some((entry) => entry?.id === prevId)) return;
    const updated = undoItemsRef.current.map((entry) => (
      entry?.id === prevId ? { ...entry, id: nextId } : entry
    ));
    undoItemsRef.current = updated;
    setUndoItems(updated);
  }, []);

  const handleToggleTodo = useCallback((todo) => {
    if (!todo?._id) return;
    const currentScope = addScopeRef.current;

    if (todo.status === 'Done') {
      removeFromUndoItems(todo);
      void toggleTodoStatus(todo);
      return;
    }

    const isDurablePending = Boolean(todo._shoppingOperationId);
    if (!isDurablePending) {
      const nextUndoItems = pushShoppingUndoItem(undoItemsRef.current, {
        id: todo._id,
        operationId: '',
        title: todo.title,
        completedAt: new Date().toISOString(),
      });
      undoItemsRef.current = nextUndoItems;
      setUndoItems(nextUndoItems);
      scheduleUndoAutoDismiss();
    }

    void Promise.resolve(toggleTodoStatus(todo)).then((result) => {
      if (addScopeRef.current !== currentScope) return;
      if (isDurablePending) {
        if (!result?.ok || result.duplicate) return;
        const operationId = todo._shoppingOperationId || '';
        const promotedId = operationId ? resolvedRowIdsRef.current?.get?.(operationId) : '';
        const nextUndoItems = pushShoppingUndoItem(undoItemsRef.current, {
          id: promotedId || result.todo?._id || todo._id,
          operationId,
          title: todo.title,
          completedAt: new Date().toISOString(),
        });
        undoItemsRef.current = nextUndoItems;
        setUndoItems(nextUndoItems);
        scheduleUndoAutoDismiss();
        return;
      }
      if (result && !result.ok && !result.stale) {
        removeFromUndoItems(todo);
        return;
      }
      if (result?.ok && result.todo?._id && result.todo._id !== todo._id) {
        remapUndoItemId(todo._id, result.todo._id);
      }
    });
  }, [remapUndoItemId, removeFromUndoItems, scheduleUndoAutoDismiss, toggleTodoStatus]);

  const handleUndoRecentBought = useCallback(() => {
    const currentList = undoItemsRef.current;
    if (currentList.length === 0) return;

    const latest = currentList[currentList.length - 1];
    const remaining = currentList.slice(0, -1);
    undoItemsRef.current = remaining;
    setUndoItems(remaining);
    if (remaining.length > 0) {
      scheduleUndoAutoDismiss();
    } else {
      clearUndoTimer();
    }

    const liveTodo = findUndoTargetTodo(todosRef.current, latest, {
      resolvedRowIdsByOperationId: resolvedRowIdsRef.current,
    });
    if (!liveTodo) return;

    void toggleTodoStatus(liveTodo);
    setVoiceMessage(`Moved ${liveTodo.title} back to open.`);
  }, [clearUndoTimer, scheduleUndoAutoDismiss, setVoiceMessage, toggleTodoStatus]);

  const handleDeleteTodo = useCallback((todoId) => {
    removeFromUndoItems(todoId);
    return deleteTodo(todoId);
  }, [deleteTodo, removeFromUndoItems]);

  const handleRetryTodo = useCallback((todo) => {
    if (todo?._id) {
      clearItemFailure(todo._id);
    }
    handleToggleTodo(todo);
  }, [clearItemFailure, handleToggleTodo]);

  const {
    syncingQueue: legacySyncingQueue,
    queuedTodoIds: legacyQueuedTodoIds,
    retryShoppingSync: retryLegacyShoppingSync,
    shoppingSyncSummary: legacyShoppingSyncSummary,
    syncCenterItems: legacySyncCenterItems,
  } = useShoppingListOfflineSync({
    currentUserId,
    isOnline,
    selectedProjectId: selectedProject?.id || '',
    loadShoppingOfflineState,
    persistOfflineState,
    setTodos,
    sortTodos,
    offlineQueue,
    additionalPendingCount: durableCreates.pendingCount,
    lastSyncedAt,
    todos,
    failedTodoId,
    failedTodoMessage,
    setFailedTodoId,
    setFailedTodoMessage,
    retryTodoAction: handleRetryTodo,
    formatSyncTimeLabel,
    onTargetIdRemapped: remapUndoItemId,
  });
  const syncingQueue = legacySyncingQueue || durableCreates.busy;
  const queuedTodoIds = useMemo(() => new Set([...legacyQueuedTodoIds, ...durableCreates.records.map(record => record.localId)]),
    [legacyQueuedTodoIds, durableCreates.records]);
  const retryShoppingSync = useCallback(() => Promise.all([retryLegacyShoppingSync(), retryDurable()]), [retryLegacyShoppingSync, retryDurable]);
  const durablePendingCount = durableCreates.pendingCount;
  const shoppingSyncSummary = durablePendingCount
    ? `${durablePendingCount} grocery change${durablePendingCount === 1 ? '' : 's'} saved on this device${offlineQueue.length ? ` · ${legacyShoppingSyncSummary}` : ''}`
    : legacyShoppingSyncSummary;
  const syncCenterItems = durablePendingCount ? [...legacySyncCenterItems, {
    id: 'durable-additions', label: `${durablePendingCount} pending grocery change${durablePendingCount === 1 ? '' : 's'}`, detail: 'Additions, edits and cancellations stay saved until confirmed.',
    status: durableCreates.busy ? 'syncing' : 'queue', statusLabel: durableCreates.busy ? 'Syncing' : 'Saved on device',
    actionLabel: 'Retry sync', onAction: durableCreates.retry,
  }] : legacySyncCenterItems;
  const quickAddSyncState = useMemo(() => getShoppingQuickAddSyncState({
    isOnline,
    queueCount: offlineQueue.length + durablePendingCount,
    syncing: syncingQueue,
    hasFailedItem: Boolean(failedTodoId),
    lastSyncLabel: formatSyncTimeLabel(lastSyncedAt),
  }), [
    failedTodoId,
    isOnline,
    lastSyncedAt,
    offlineQueue.length,
    durablePendingCount,
    syncingQueue,
  ]);
  const quickAddActionLabel = useMemo(() => getShoppingQuickAddActionLabel({
    isOnline,
    queueCount: offlineQueue.length + durablePendingCount,
    syncing: syncingQueue,
    hasFailedItem: Boolean(failedTodoId),
  }), [failedTodoId, isOnline, offlineQueue.length, durablePendingCount, syncingQueue]);
  const quickAddSyncStateWithAction = useMemo(() => {
    if (!quickAddActionLabel) return quickAddSyncState;

    const failedTodo = failedTodoId ? todos.find((todo) => todo._id === failedTodoId) : null;
    const action = offlineQueue.length + durablePendingCount > 0
      ? retryShoppingSync
      : (failedTodo ? () => handleRetryTodo(failedTodo) : null);

    return {
      ...quickAddSyncState,
      actionLabel: quickAddActionLabel,
      onAction: action || undefined,
      actionDisabled: syncingQueue || (!offlineQueue.length && !durablePendingCount && !failedTodo),
    };
  }, [
    failedTodoId,
    offlineQueue.length,
    quickAddActionLabel,
    durablePendingCount,
    quickAddSyncState,
    retryShoppingSync,
    handleRetryTodo,
    syncingQueue,
    todos,
  ]);
  const shoppingEmptyState = useMemo(() => getShoppingEmptyState({
    isOnline,
    hasSelectedProject: Boolean(selectedProject),
    queueCount: offlineQueue.length + durablePendingCount,
    lastSyncLabel: formatSyncTimeLabel(lastSyncedAt),
  }), [isOnline, lastSyncedAt, offlineQueue.length, durablePendingCount, selectedProject]);
  const showMobileSyncCenter = !isOnline || syncingQueue || offlineQueue.length > 0 || Boolean(failedTodoId);

  if (loadingProjects) {
    return (
      <div className="flex min-h-[360px] items-center justify-center px-4 py-10 text-sm font-medium text-slate-500">
        Preparing Shopping List...
      </div>
    );
  }

  return (
    <>
      <div className="px-3 pb-24 pt-4 sm:px-6 sm:pb-10 lg:px-8 lg:py-8">
        <div className="mx-auto max-w-7xl">
          <div className={isMobile ? 'space-y-4' : 'grid gap-6 lg:grid-cols-[320px_minmax(0,1fr)] xl:grid-cols-[360px_minmax(0,1fr)]'}>
            {!isMobile ? (
              <ShoppingListSidebar
                canShareProject={canShareProject}
                describeShoppingProject={describeShoppingProject}
                handleDisablePushAlerts={handleDisablePushAlerts}
                handleEnablePushAlerts={handleEnablePushAlerts}
                handleTestPushAlert={handleTestPushAlert}
                onOpenShare={() => setShareOpen(true)}
                projectError={projectError}
                projects={projects}
                pushBusy={pushBusy}
                pushEnabled={pushEnabled}
                pushMessage={pushMessage}
                pushPermission={pushPermission}
                pushSupported={pushSupported}
                selectedProject={selectedProject}
                selectedProjectId={selectedProjectId}
                setSelectedProjectId={setSelectedProjectId}
                shoppingProjectName={SHOPPING_PROJECT_NAME}
                ShareIcon={Share2}
                ShoppingBasketIcon={ShoppingBasket}
              />
            ) : null}

            <main className={isMobile ? 'min-w-0' : 'order-1 min-w-0 lg:order-2'}>
              <div className="pm-home-panel rounded-[24px] p-4 sm:rounded-[30px] sm:p-6">
                <ShoppingListPageHeader
                  canShareProject={canShareProject}
                  onOpenShare={() => setShareOpen(true)}
                  selectedProject={selectedProject}
                  shoppingProjectName={SHOPPING_PROJECT_NAME}
                  sparklesIcon={Sparkles}
                />

                {isMobile ? (
                  <ShoppingListMobileControls
                    canShareProject={canShareProject}
                    describeShoppingProject={describeShoppingProject}
                    handleDisablePushAlerts={handleDisablePushAlerts}
                    handleEnablePushAlerts={handleEnablePushAlerts}
                    handleTestPushAlert={handleTestPushAlert}
                    onOpenShare={() => setShareOpen(true)}
                    projectError={projectError}
                    projects={projects}
                    pushBusy={pushBusy}
                    pushEnabled={pushEnabled}
                    pushMessage={pushMessage}
                    pushPermission={pushPermission}
                    pushSupported={pushSupported}
                    selectedProject={selectedProject}
                    selectedProjectId={selectedProjectId}
                    setSelectedProjectId={setSelectedProjectId}
                    shoppingProjectName={SHOPPING_PROJECT_NAME}
                  />
                ) : null}

                <ShoppingEntry
                  key={`${currentUserId}:${selectedProjectId}`}
                  entryRef={transactionalEntryRef}
                  projectId={selectedProjectId}
                  onAccepted={retryDurable}
                  AddIcon={Plus}
                  LoaderIcon={Loader2}
                  MicIcon={Mic}
                  MicOffIcon={MicOff}
                  draftTitle={draftTitle}
                  handleAddSubmit={handleAddSubmit}
                  interimText={interimText}
                  isListening={isListening}
                  isMobile={isMobile}
                  savingItems={savingItems || (durableCreates.enabled && !durableCreates.ready)}
                  selectedProject={selectedProject}
                  setDraftTitle={setDraftTitle}
                  startListening={startListening}
                  stopListening={stopListening}
                  syncState={quickAddSyncStateWithAction}
                  voiceMessage={voiceMessage}
                  voiceSupported={voiceSupported}
                />

                {todoError || durableCreates.error || draftError ? (
                  <div className="mt-5 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
                    {todoError || durableCreates.error || draftError}
                  </div>
                ) : null}

                <ShoppingPendingAdds records={durableCreates.records} batches={durableCreates.batches} errors={durableCreates.errors}
                  busy={durableCreates.busy} onRetry={durableCreates.retry} onEdit={durableCreates.edit} />

                {liveUpdateMessage ? (
                  <div className="mt-5 rounded-2xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm text-indigo-700 shadow-sm">
                    {liveUpdateMessage}
                  </div>
                ) : null}

                <div className="mt-6">
                  <ShoppingListItemsPanel
                    CheckIcon={Check}
                    ChevronDownIcon={ChevronDown}
                    ListChecksIcon={ListChecks}
                    LoaderIcon={Loader2}
                    ShoppingBasketIcon={ShoppingBasket}
                    TrashIcon={Trash2}
                    completedTodoGroups={completedTodoGroups}
                    completedTodos={completedTodos}
                    deleteTodo={handleDeleteTodo}
                    desktopCompact={desktopCompact}
                    editingError={editingError}
                    editingTitle={editingTitle}
                    editingTodoId={editingTodoId}
                    emptyState={shoppingEmptyState}
                    failedTodoId={failedTodoId}
                    failedTodoMessage={failedTodoMessage}
                    failedTodosById={failedTodosById}
                    handleCancelEditingTodo={handleCancelEditingTodo}
                    handleSaveEditingTodo={handleSaveEditingTodo}
                    handleStartEditingTodo={handleStartEditingTodo}
                    handleToggleTodo={handleToggleTodo}
                    isCompactDesktop={isCompactDesktop}
                    isMobile={isMobile}
                    isOnline={isOnline}
                    loadingTodos={loadingTodos}
                    offlineQueue={offlineQueue}
                    openTodos={openTodos}
                    onAddAgain={handleAddAgainTodo}
                    queuedTodoIds={queuedTodoIds}
                    retryShoppingSync={retryShoppingSync}
                    retryTodoAction={handleRetryTodo}
                    savingTodoAction={savingTodoAction}
                    savingTodoActionsById={savingTodoActionsById}
                    savingTodoId={savingTodoId}
                    selectedProjectId={selectedProjectId}
                    setDesktopCompact={setDesktopCompact}
                    setEditingTitle={handleEditingTitleChange}
                    shouldCollapseBought={shouldCollapseBought}
                    showBought={showBought}
                    setShowBought={setShowBought}
                    shoppingSyncSummary={shoppingSyncSummary}
                    syncingQueue={syncingQueue}
                    todos={todos}
                  />
                </div>
              </div>
            </main>
          </div>
        </div>
      </div>

      <ProjectShareModal
        isOpen={shareOpen && Boolean(selectedProject)}
        project={selectedProject}
        onClose={() => setShareOpen(false)}
        onMembershipChanged={loadProjects}
      />
      <MobileSyncCenter
        shouldShow={showMobileSyncCenter}
        title="Shopping sync"
        summary={shoppingSyncSummary}
        queueCount={offlineQueue.length}
        items={syncCenterItems}
      />
      <ShoppingListUndoBar
        items={undoItems}
        offsetForSyncButton={showMobileSyncCenter}
        onUndo={handleUndoRecentBought}
        onDismiss={clearUndoItems}
      />
    </>
  );
}
