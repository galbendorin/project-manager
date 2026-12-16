import { createOfflineTempId, readLocalJson, readOfflineJson, writeLocalJson } from './offlineState.js';

const SHOPPING_OFFLINE_PREFIX = 'pmworkspace:shopping-offline:v1';

export const generateProjectId = () => {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  return '';
};

export const generateShoppingOperationId = () => generateProjectId();

export const isProjectRelationMissingError = (error, relationName) => {
  const msg = `${error?.message || ''} ${error?.details || ''}`.toLowerCase();
  return msg.includes(relationName.toLowerCase()) && (msg.includes('relation') || msg.includes('relationship'));
};

export const isRowLevelSecurityError = (error, tableName = '') => {
  const msg = `${error?.message || ''} ${error?.details || ''} ${error?.hint || ''}`.toLowerCase();
  return msg.includes('row-level security')
    && (!tableName || msg.includes(tableName.toLowerCase()));
};

export const sortTodos = (items = []) => (
  [...items].sort((left, right) => {
    if (left.status !== right.status) {
      return left.status === 'Done' ? 1 : -1;
    }
    const leftTime = new Date(left.createdAt || 0).getTime();
    const rightTime = new Date(right.createdAt || 0).getTime();
    return rightTime - leftTime;
  })
);

const toShoppingQuantity = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const next = Number(value);
  return Number.isFinite(next) ? next : null;
};

const roundShoppingQuantity = (value) => {
  const next = toShoppingQuantity(value);
  if (next === null) return null;
  return Math.round(next * 100) / 100;
};

const normalizeShoppingUnit = (value = '') => (
  String(value || '')
    .trim()
    .toLowerCase()
);

export const normalizeShoppingTodoTitle = (value = '') => (
  String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
);

export const filterOpenShoppingTodos = (todos = [], query = '') => {
  const items = Array.isArray(todos) ? todos : [];
  const normalizedQuery = normalizeShoppingTodoTitle(query);
  if (!normalizedQuery) return items;
  return items.filter((todo) => normalizeShoppingTodoTitle(todo?.title).includes(normalizedQuery));
};

export const normalizeBoughtTodoTitle = normalizeShoppingTodoTitle;

const getTodoActivityTime = (todo = {}) => (
  new Date(todo.completedAt || todo.updatedAt || todo.createdAt || 0).getTime()
);

const normalizePreviewItem = (item = {}) => {
  const title = String(item?.title || '').trim();
  const titleKey = normalizeShoppingTodoTitle(title);
  if (!titleKey) return null;

  return {
    ...item,
    key: item.key || titleKey,
    title,
    titleKey,
    quantityValue: toShoppingQuantity(item?.quantityValue),
    quantityUnit: String(item?.quantityUnit || '').trim(),
  };
};

const compareShoppingQuantities = (draftItem = {}, matchingTodo = {}) => {
  const draftQuantity = toShoppingQuantity(draftItem.quantityValue);
  const manualQuantity = toShoppingQuantity(matchingTodo.quantityValue);
  const draftUnit = normalizeShoppingUnit(draftItem.quantityUnit);
  const manualUnit = normalizeShoppingUnit(matchingTodo.quantityUnit);

  if (draftQuantity === null && manualQuantity === null) {
    return { status: 'both-missing', differenceValue: null };
  }
  if (draftQuantity === null) {
    return { status: 'draft-missing-quantity', differenceValue: null };
  }
  if (manualQuantity === null) {
    return { status: 'manual-missing-quantity', differenceValue: draftQuantity };
  }
  if (draftUnit && manualUnit && draftUnit !== manualUnit) {
    return { status: 'unit-mismatch', differenceValue: null };
  }

  const differenceValue = roundShoppingQuantity(draftQuantity - manualQuantity);
  if (differenceValue <= 0) {
    return { status: 'manual-covers', differenceValue };
  }
  return { status: 'manual-short', differenceValue };
};

export const buildMealPlanShoppingSyncPreview = ({
  draftItems = [],
  hiddenDraftItems = [],
  existingTodos = [],
  batchId = '',
} = {}) => {
  const normalizedDraftItems = (Array.isArray(draftItems) ? draftItems : [])
    .map(normalizePreviewItem)
    .filter(Boolean);
  const normalizedHiddenItems = (Array.isArray(hiddenDraftItems) ? hiddenDraftItems : [])
    .map(normalizePreviewItem)
    .filter(Boolean);
  const todos = Array.isArray(existingTodos) ? existingTodos : [];
  const normalizedBatchId = String(batchId || '').trim();
  const draftTitleKeys = new Set(normalizedDraftItems.map((item) => item.titleKey));

  const currentGeneratedItems = todos
    .filter((todo) => (
      todo?.sourceType === 'meal_plan'
      && normalizedBatchId
      && String(todo.sourceBatchId || '') === normalizedBatchId
    ))
    .map((todo) => ({
      ...todo,
      titleKey: normalizeShoppingTodoTitle(todo.title),
      quantityValue: toShoppingQuantity(todo.quantityValue),
      quantityUnit: String(todo.quantityUnit || '').trim(),
    }))
    .filter((todo) => todo.titleKey);
  const completedGeneratedItems = currentGeneratedItems.filter((todo) => todo.status === 'Done');

  const generatedByTitle = new Map();
  for (const item of currentGeneratedItems) {
    if (!generatedByTitle.has(item.titleKey)) {
      generatedByTitle.set(item.titleKey, item);
    }
  }

  const addItems = [];
  const updateItems = [];
  const manualMatches = [];
  const boughtMatches = [];

  for (const item of normalizedDraftItems) {
    const existingGeneratedItem = generatedByTitle.get(item.titleKey) || null;
    if (existingGeneratedItem) {
      updateItems.push({ item, existingItem: existingGeneratedItem });
    } else {
      addItems.push({ item });
    }

    const matchingManualTodos = todos.filter((todo) => (
      normalizeShoppingTodoTitle(todo?.title) === item.titleKey
      && todo?.sourceType !== 'meal_plan'
    ));
    const openManualTodos = matchingManualTodos.filter((todo) => todo.status !== 'Done');
    const completedTodos = todos.filter((todo) => (
      normalizeShoppingTodoTitle(todo?.title) === item.titleKey
      && todo?.status === 'Done'
      && !(
        todo?.sourceType === 'meal_plan'
        && normalizedBatchId
        && String(todo.sourceBatchId || '') === normalizedBatchId
      )
    ));

    if (openManualTodos.length > 0) {
      manualMatches.push({
        item,
        todos: openManualTodos,
        primaryTodo: openManualTodos[0],
        quantityComparison: compareShoppingQuantities(item, openManualTodos[0]),
      });
    }

    if (completedTodos.length > 0) {
      boughtMatches.push({
        item,
        todos: completedTodos,
        primaryTodo: completedTodos[0],
      });
    }
  }

  const removeItems = currentGeneratedItems
    .filter((item) => !draftTitleKeys.has(item.titleKey))
    .map((item) => ({ item }));

  return {
    addItems,
    boughtMatches,
    completedGeneratedItems,
    currentGeneratedItems,
    hiddenItems: normalizedHiddenItems,
    manualMatches,
    removeItems,
    updateItems,
    counts: {
      add: addItems.length,
      boughtMatches: boughtMatches.length,
      completedGenerated: completedGeneratedItems.length,
      generatedCurrent: currentGeneratedItems.length,
      hidden: normalizedHiddenItems.length,
      manualMatches: manualMatches.length,
      remove: removeItems.length,
      update: updateItems.length,
    },
  };
};

export const mergeShoppingItemQuantity = (existingItem = {}, incomingItem = {}) => {
  const existingQuantity = toShoppingQuantity(existingItem.quantityValue);
  const incomingQuantity = toShoppingQuantity(incomingItem.quantityValue);
  const existingUnit = String(existingItem.quantityUnit || '').trim();
  const incomingUnit = String(incomingItem.quantityUnit || '').trim();
  const normalizedExistingUnit = normalizeShoppingUnit(existingUnit);
  const normalizedIncomingUnit = normalizeShoppingUnit(incomingUnit);

  if (incomingQuantity === null) {
    return {
      quantityValue: existingQuantity,
      quantityUnit: existingUnit || incomingUnit || '',
    };
  }

  if (existingQuantity === null) {
    return {
      quantityValue: incomingQuantity,
      quantityUnit: incomingUnit || existingUnit || '',
    };
  }

  if (normalizedExistingUnit && normalizedIncomingUnit && normalizedExistingUnit === normalizedIncomingUnit) {
    return {
      quantityValue: roundShoppingQuantity(existingQuantity + incomingQuantity),
      quantityUnit: incomingUnit || existingUnit || '',
    };
  }

  if (!normalizedExistingUnit && normalizedIncomingUnit) {
    return {
      quantityValue: incomingQuantity,
      quantityUnit: incomingUnit,
    };
  }

  return {
    quantityValue: existingQuantity,
    quantityUnit: existingUnit || incomingUnit || '',
  };
};

export const planShoppingListAdds = ({ existingTodos = [], incomingItems = [] }) => {
  const openTodosByTitle = new Map();

  for (const todo of Array.isArray(existingTodos) ? existingTodos : []) {
    if (!todo?._id || todo.status === 'Done') continue;
    const key = normalizeShoppingTodoTitle(todo.title);
    if (!key) continue;

    const current = openTodosByTitle.get(key);
    if (!current || getTodoActivityTime(todo) > getTodoActivityTime(current)) {
      openTodosByTitle.set(key, todo);
    }
  }

  const consolidatedIncoming = new Map();

  for (const item of Array.isArray(incomingItems) ? incomingItems : []) {
    const title = String(item?.title || '').trim();
    const key = normalizeShoppingTodoTitle(title);
    if (!key) continue;

    const normalizedItem = {
      ...item,
      title,
      operationId: String(item?.operationId || '').trim(),
      quantityValue: toShoppingQuantity(item?.quantityValue),
      quantityUnit: String(item?.quantityUnit || '').trim(),
      sourceType: String(item?.sourceType || '').trim(),
      sourceBatchId: item?.sourceBatchId || null,
      meta: item?.meta && typeof item.meta === 'object' ? item.meta : {},
    };

    const current = consolidatedIncoming.get(key);
    if (!current) {
      consolidatedIncoming.set(key, normalizedItem);
      continue;
    }

    const mergedQuantity = mergeShoppingItemQuantity(current, normalizedItem);
    consolidatedIncoming.set(key, {
      ...current,
      ...normalizedItem,
      quantityValue: mergedQuantity.quantityValue,
      quantityUnit: mergedQuantity.quantityUnit,
      operationId: current.operationId || normalizedItem.operationId,
      sourceType: current.sourceType || normalizedItem.sourceType,
      sourceBatchId: current.sourceBatchId || normalizedItem.sourceBatchId,
      meta: Object.keys(current.meta || {}).length > 0 ? current.meta : normalizedItem.meta,
    });
  }

  const inserts = [];
  const updates = [];
  const preparedItems = Array.from(consolidatedIncoming.values());

  for (const item of consolidatedIncoming.values()) {
    const key = normalizeShoppingTodoTitle(item.title);
    const existingTodo = openTodosByTitle.get(key);

    if (!existingTodo) {
      inserts.push(item);
      continue;
    }

    const mergedQuantity = mergeShoppingItemQuantity(existingTodo, item);
    updates.push({
      todoId: existingTodo._id,
      title: existingTodo.title || item.title,
      quantityValue: mergedQuantity.quantityValue,
      quantityUnit: mergedQuantity.quantityUnit,
    });
  }

  return {
    inserts,
    preparedItems,
    updates,
    addedCount: inserts.length,
    mergedCount: updates.length,
  };
};

export const formatShoppingAddSummary = ({ status, addedCount = 0, mergedCount = 0, queuedCount = 0, failedItems = [] } = {}) => {
  if (status === 'accepted') return 'Saved on this device. Your groceries will sync automatically.';
  if (status === 'acceptance_unknown') return 'Confirmation is delayed. Your draft is kept; retry to check it safely.';
  if (status === 'conflict') return 'This draft changed elsewhere. Its details are kept for review.';
  if (status === 'not_submitted') return 'Not submitted. Review the draft and retry.';
  if (failedItems.length) return `${addedCount} saved on this device. ${failedItems.length} still in the entry box to retry.`;
  if (queuedCount > 0) {
    return queuedCount === 1
      ? 'Saved 1 grocery change offline. It will sync automatically.'
      : `Saved ${queuedCount} grocery changes offline. They will sync automatically.`;
  }
  if (addedCount > 0 && mergedCount > 0) {
    return `Added ${addedCount} new ${addedCount === 1 ? 'grocery' : 'groceries'} and merged ${mergedCount} into the open list.`;
  }
  if (addedCount > 0) {
    return addedCount === 1
      ? 'Added 1 new grocery.'
      : `Added ${addedCount} new groceries.`;
  }
  if (mergedCount > 0) {
    return mergedCount === 1
      ? 'Merged 1 grocery into the open list.'
      : `Merged ${mergedCount} groceries into the open list.`;
  }
  return 'No groceries were added.';
};

export const findUncertainShoppingCreateMatch = (record = {}, todos = []) => {
  if (record?.uncertainCommit !== true) return null;

  const titleKey = normalizeShoppingTodoTitle(record.title);
  if (!titleKey) return null;

  const matchingTodo = (Array.isArray(todos) ? todos : []).find((todo) => (
    todo?.status !== 'Done'
    && normalizeShoppingTodoTitle(todo?.title) === titleKey
  ));
  if (!matchingTodo) return null;

  const requestedQuantity = toShoppingQuantity(record.quantityValue);
  if (requestedQuantity === null) return matchingTodo;

  const savedQuantity = toShoppingQuantity(matchingTodo.quantityValue);
  const requestedUnit = normalizeShoppingUnit(record.quantityUnit);
  const savedUnit = normalizeShoppingUnit(matchingTodo.quantityUnit);

  if (savedQuantity === null || requestedUnit !== savedUnit) return null;
  return savedQuantity >= requestedQuantity ? matchingTodo : null;
};

const getQueuedShoppingChangeTitle = (item = {}) => {
  if (item.kind === 'create') {
    return String(item.record?.title || '').trim();
  }
  if (item.kind === 'update') {
    return String(item.patch?.title || '').trim();
  }
  return '';
};

const formatQueuedShoppingChangeTitles = (queue = []) => {
  const titles = (Array.isArray(queue) ? queue : [])
    .map(getQueuedShoppingChangeTitle)
    .filter(Boolean);

  if (titles.length === 0) return '';

  const visibleTitles = titles.slice(0, 3).join(', ');
  const hiddenCount = titles.length - 3;
  return hiddenCount > 0
    ? `${visibleTitles}, and ${hiddenCount} more`
    : visibleTitles;
};

export const getShoppingQueueSyncDetail = (queue = [], { syncing = false } = {}) => {
  const queuedItems = Array.isArray(queue) ? queue : [];
  const queuedAdds = queuedItems.filter((item) => item?.kind === 'create');
  const protectedAdds = queuedAdds.filter((item) => String(item?.record?.operationId || '').trim());
  const titleList = formatQueuedShoppingChangeTitles(queuedItems);
  const titlePrefix = titleList
    ? `${syncing ? 'Syncing now' : 'Waiting to save'}: ${titleList}. `
    : '';

  if (syncing) {
    return `${titlePrefix}Your queued grocery updates are being pushed to the shared list now.`;
  }

  if (protectedAdds.length > 0 && protectedAdds.length === queuedItems.length) {
    return `${titlePrefix}These grocery changes are safe on this phone and protected against duplicate add retries.`;
  }

  return `${titlePrefix}These grocery changes are safe on this phone and will sync automatically.`;
};

export const getShoppingQuickAddSyncState = ({
  isOnline = true,
  queueCount = 0,
  syncing = false,
  hasFailedItem = false,
  lastSyncLabel = '',
} = {}) => {
  const safeQueueCount = Math.max(0, Number.isFinite(Number(queueCount)) ? Number(queueCount) : 0);
  const changeLabel = `${safeQueueCount} change${safeQueueCount === 1 ? '' : 's'}`;

  if (hasFailedItem) {
    return {
      status: 'error',
      label: 'Needs retry',
      detail: 'One grocery did not save yet. It stays on this phone until you retry.',
    };
  }

  if (syncing && safeQueueCount > 0) {
    return {
      status: 'syncing',
      label: 'Syncing now',
      detail: `${changeLabel} going to the shared list.`,
    };
  }

  if (safeQueueCount > 0) {
    return {
      status: 'queue',
      label: 'Saved on this phone',
      detail: isOnline
        ? `${changeLabel} ready to sync.`
        : `${changeLabel} will sync when signal returns.`,
    };
  }

  if (!isOnline) {
    return {
      status: 'offline',
      label: 'Offline ready',
      detail: 'Add and tick groceries from this phone.',
    };
  }

  if (lastSyncLabel) {
    return {
      status: 'ok',
      label: 'Shared list saved',
      detail: `Last synced at ${lastSyncLabel}.`,
    };
  }

  return {
    status: 'ok',
    label: 'Ready',
    detail: 'This list stays available once it has loaded on this phone.',
  };
};

export const getShoppingQuickAddActionLabel = ({
  isOnline = true,
  queueCount = 0,
  syncing = false,
  hasFailedItem = false,
} = {}) => {
  const safeQueueCount = Math.max(0, Number.isFinite(Number(queueCount)) ? Number(queueCount) : 0);

  if (syncing) return '';
  if (hasFailedItem) return safeQueueCount > 0 ? 'Retry saved changes' : 'Retry item';
  if (isOnline && safeQueueCount > 0) return 'Sync now';
  return '';
};

export const getShoppingEmptyState = ({
  isOnline = true,
  hasSelectedProject = true,
  queueCount = 0,
  lastSyncLabel = '',
} = {}) => {
  const safeQueueCount = Math.max(0, Number.isFinite(Number(queueCount)) ? Number(queueCount) : 0);

  if (!hasSelectedProject) {
    return {
      status: isOnline ? 'queue' : 'offline',
      title: isOnline ? 'Shopping List is getting ready' : 'Shopping List needs signal',
      detail: isOnline
        ? 'Once the shared list is ready, groceries you add here will appear for everyone.'
        : 'Connect once to prepare the shared list on this phone.',
    };
  }

  if (!isOnline) {
    return {
      status: 'offline',
      title: 'No groceries cached here yet',
      detail: lastSyncLabel
        ? `This phone last synced at ${lastSyncLabel}, and there are no visible groceries for this list.`
        : 'Connect once to load your shared groceries, then this phone can keep them available.',
    };
  }

  if (safeQueueCount > 0) {
    return {
      status: 'queue',
      title: 'Saved changes are waiting',
      detail: `${safeQueueCount} grocery change${safeQueueCount === 1 ? '' : 's'} will appear here after syncing.`,
    };
  }

  return {
    status: 'ok',
    title: 'Your shared grocery list is ready',
    detail: 'Add a few groceries above, or use voice to drop in a quick list for the week.',
  };
};

export const getShoppingOfflineReadinessState = ({
  openCount = 0,
  boughtCount = 0,
  queueCount = 0,
  isOnline = true,
  lastSyncLabel = '',
} = {}) => {
  const safeOpenCount = Math.max(0, Number.isFinite(Number(openCount)) ? Number(openCount) : 0);
  const safeBoughtCount = Math.max(0, Number.isFinite(Number(boughtCount)) ? Number(boughtCount) : 0);
  const safeQueueCount = Math.max(0, Number.isFinite(Number(queueCount)) ? Number(queueCount) : 0);
  const openLabel = `${safeOpenCount} open`;
  const boughtLabel = `${safeBoughtCount} bought`;
  const queueLabel = safeQueueCount > 0
    ? `${safeQueueCount} change${safeQueueCount === 1 ? '' : 's'} saved on this phone`
    : 'no waiting changes';
  const lastSyncText = lastSyncLabel ? ` Last sync ${lastSyncLabel}.` : '';

  return {
    status: !isOnline ? 'offline' : (safeQueueCount > 0 ? 'queue' : 'ok'),
    label: 'Phone cache ready',
    detail: `${openLabel} and ${boughtLabel} cached here; ${queueLabel}.${lastSyncText}`,
    statusLabel: !isOnline ? 'Offline ready' : 'Cached',
  };
};

export const groupCompletedShoppingTodos = (items = []) => {
  const groups = new Map();

  for (const todo of Array.isArray(items) ? items : []) {
    if (!todo?._id) continue;

    const titleKey = normalizeBoughtTodoTitle(todo.title);
    if (!titleKey) continue;

    const existing = groups.get(titleKey);
    if (!existing) {
      groups.set(titleKey, {
        key: titleKey,
        title: todo.title,
        primaryTodo: todo,
        todos: [todo],
        count: 1,
      });
      continue;
    }

    const nextTodos = [...existing.todos, todo];
    const nextPrimary = getTodoActivityTime(todo) > getTodoActivityTime(existing.primaryTodo)
      ? todo
      : existing.primaryTodo;

    groups.set(titleKey, {
      ...existing,
      title: nextPrimary.title,
      primaryTodo: nextPrimary,
      todos: nextTodos,
      count: nextTodos.length,
    });
  }

  return [...groups.values()].sort((left, right) => (
    getTodoActivityTime(right.primaryTodo) - getTodoActivityTime(left.primaryTodo)
  ));
};

export const mergeTodosById = (existingItems = [], incomingItems = []) => {
  const merged = new Map();

  for (const item of existingItems || []) {
    if (item?._id) merged.set(item._id, item);
  }

  for (const item of incomingItems || []) {
    if (!item?._id) continue;
    const current = merged.get(item._id) || {};
    merged.set(item._id, { ...current, ...item });
  }

  return sortTodos(Array.from(merged.values()));
};

const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value || {}, key);

const todoFromQueuedShoppingCreate = (operation = {}, projectId = '') => {
  const record = operation.record || {};
  const localId = operation.targetId || record.localId || record._id || record.id || '';
  const title = String(record.title || '').trim();
  if (!localId || !title) return null;

  const timestamp = record.updatedAt || record.createdAt || new Date().toISOString();
  return {
    _id: localId,
    projectId: record.projectId || projectId || null,
    title,
    dueDate: record.dueDate || '',
    owner: record.owner || '',
    assigneeUserId: record.userId || record.assigneeUserId || null,
    status: record.status === 'Done' ? 'Done' : 'Open',
    recurrence: record.recurrence || null,
    quantityValue: toShoppingQuantity(record.quantityValue),
    quantityUnit: record.quantityUnit || '',
    sourceType: record.sourceType || '',
    sourceBatchId: record.sourceBatchId || null,
    meta: record.meta && typeof record.meta === 'object' ? record.meta : {},
    createdAt: record.createdAt || timestamp,
    updatedAt: timestamp,
    completedAt: record.completedAt || '',
  };
};

export const applyShoppingQueueToTodos = ({ todos = [], queue = [], projectId = '' } = {}) => {
  const visibleTodos = new Map();
  const normalizedProjectId = String(projectId || '').trim();

  for (const todo of Array.isArray(todos) ? todos : []) {
    if (todo?._id) {
      visibleTodos.set(todo._id, todo);
    }
  }

  for (const operation of Array.isArray(queue) ? queue : []) {
    if (!operation || typeof operation !== 'object') continue;

    if (operation.kind === 'create') {
      const recordProjectId = String(operation.record?.projectId || '').trim();
      if (normalizedProjectId && recordProjectId && recordProjectId !== normalizedProjectId) {
        continue;
      }

      const queuedTodo = todoFromQueuedShoppingCreate(operation, normalizedProjectId);
      if (queuedTodo) {
        visibleTodos.set(queuedTodo._id, {
          ...(visibleTodos.get(queuedTodo._id) || {}),
          ...queuedTodo,
        });
      }
      continue;
    }

    const targetId = operation.targetId;
    if (!targetId || !visibleTodos.has(targetId)) continue;

    if (operation.kind === 'delete') {
      visibleTodos.delete(targetId);
      continue;
    }

    if (operation.kind === 'update') {
      const currentTodo = visibleTodos.get(targetId);
      const patch = operation.patch || {};
      visibleTodos.set(targetId, {
        ...currentTodo,
        ...(hasOwn(patch, 'title') ? { title: patch.title } : {}),
        ...(hasOwn(patch, 'status') ? { status: patch.status } : {}),
        ...(hasOwn(patch, 'completedAt') ? { completedAt: patch.completedAt || '' } : {}),
        ...(hasOwn(patch, 'quantityValue') ? { quantityValue: toShoppingQuantity(patch.quantityValue) } : {}),
        ...(hasOwn(patch, 'quantityUnit') ? { quantityUnit: patch.quantityUnit || '' } : {}),
        updatedAt: patch.updatedAt || currentTodo.updatedAt,
      });
    }
  }

  return sortTodos(Array.from(visibleTodos.values()));
};

export const formatSharedActorLabel = (value = '') => {
  const email = String(value || '').trim().toLowerCase();
  const localPart = email.split('@')[0] || '';
  if (!localPart) return '';
  return localPart
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
};

export const resolveSharedActorLabel = (row = {}, project, currentUserId) => {
  const actorId = row.user_id || row.assignee_user_id || '';
  if (!actorId || actorId === currentUserId) return '';
  if (actorId === project?.user_id) return 'Owner';

  const matchingMember = (project?.project_members || []).find((member) => member?.user_id === actorId);
  const memberLabel = formatSharedActorLabel(matchingMember?.member_email);
  return memberLabel || 'Someone';
};

export const splitTypedGroceries = (value = '') => (
  String(value || '')
    .split(/\s*[,;\n]\s*/)
    .map((item) => item.trim())
    .filter(Boolean)
);

export const describeShoppingProject = (project, index) => {
  if (project.isOwned) return 'Your Shopping List';
  const createdAt = project.created_at ? new Date(project.created_at) : null;
  if (createdAt && !Number.isNaN(createdAt.getTime())) {
    return `Shared List · ${createdAt.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`;
  }
  return `Shared List ${index + 1}`;
};

const getProjectShareScore = (project = {}, currentUserId = null) => {
  const members = Array.isArray(project?.project_members) ? project.project_members : [];
  const isOwned = Boolean(project?.user_id && currentUserId && project.user_id === currentUserId);
  const isShared = members.length > 0;

  if (isOwned && isShared) return 4;
  if (!isOwned && isShared) return 3;
  if (isOwned) return 2;
  return 1;
};

export const pickPreferredShoppingProject = (projects = [], currentUserId = null, preferredProjectId = '') => {
  const candidates = Array.isArray(projects) ? projects.filter(Boolean) : [];
  if (candidates.length === 0) return null;

  const normalizedPreferredProjectId = String(preferredProjectId || '').trim();
  if (normalizedPreferredProjectId) {
    const preferredProject = candidates.find((project) => project?.id === normalizedPreferredProjectId);
    if (preferredProject) {
      return preferredProject;
    }
  }

  return [...candidates].sort((left, right) => {
    const scoreDifference = getProjectShareScore(right, currentUserId) - getProjectShareScore(left, currentUserId);
    if (scoreDifference !== 0) return scoreDifference;

    const leftTime = new Date(left.created_at || left.createdAt || 0).getTime();
    const rightTime = new Date(right.created_at || right.createdAt || 0).getTime();
    return leftTime - rightTime;
  })[0] || null;
};

export const buildShoppingOfflineKey = (userId = 'anon') => `${SHOPPING_OFFLINE_PREFIX}:${userId}`;

export const createEmptyShoppingOfflineState = () => ({
  projects: [],
  selectedProjectId: '',
  todosByProject: {},
  queue: [],
  lastSyncedAt: '',
  cacheUpdatedAt: '',
});

export const normalizeShoppingOfflineState = (state) => {
  const baseState = createEmptyShoppingOfflineState();
  const rawState = state && typeof state === 'object' && !Array.isArray(state) ? state : {};
  const rawTodosByProject = (
    rawState.todosByProject && typeof rawState.todosByProject === 'object' && !Array.isArray(rawState.todosByProject)
      ? rawState.todosByProject
      : {}
  );

  const todosByProject = Object.fromEntries(
    Object.entries(rawTodosByProject)
      .filter(([projectId]) => String(projectId || '').trim())
      .map(([projectId, items]) => [
        projectId,
        Array.isArray(items) ? items.filter((item) => item && typeof item === 'object') : [],
      ])
  );

  return {
    ...baseState,
    ...rawState,
    projects: Array.isArray(rawState.projects) ? rawState.projects.filter((item) => item && typeof item === 'object') : [],
    selectedProjectId: typeof rawState.selectedProjectId === 'string' ? rawState.selectedProjectId : '',
    todosByProject,
    queue: Array.isArray(rawState.queue) ? rawState.queue.filter((item) => item && typeof item === 'object') : [],
    lastSyncedAt: typeof rawState.lastSyncedAt === 'string' ? rawState.lastSyncedAt : '',
    cacheUpdatedAt: typeof rawState.cacheUpdatedAt === 'string' ? rawState.cacheUpdatedAt : '',
  };
};

export const hasCachedShoppingTodos = (state, projectId) => {
  const normalizedProjectId = String(projectId || '').trim();
  if (!normalizedProjectId) return false;

  return Object.prototype.hasOwnProperty.call(state?.todosByProject || {}, normalizedProjectId);
};

const hasShoppingOfflineContent = (state) => Boolean(
  state?.projects?.length
  || state?.selectedProjectId
  || Object.keys(state?.todosByProject || {}).length
  || state?.queue?.length
  || state?.lastSyncedAt
);

const getShoppingCacheTime = (state) => {
  const parsed = new Date(state?.cacheUpdatedAt || 0).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
};

export const pickNewestShoppingOfflineState = (localState, durableState) => {
  const normalizedLocal = normalizeShoppingOfflineState(localState);
  const normalizedDurable = normalizeShoppingOfflineState(durableState);
  const localTime = getShoppingCacheTime(normalizedLocal);
  const durableTime = getShoppingCacheTime(normalizedDurable);

  if (localTime || durableTime) {
    return durableTime > localTime ? normalizedDurable : normalizedLocal;
  }

  return hasShoppingOfflineContent(normalizedLocal) ? normalizedLocal : normalizedDurable;
};

export const loadShoppingOfflineState = (userId) => (
  normalizeShoppingOfflineState(readLocalJson(buildShoppingOfflineKey(userId), createEmptyShoppingOfflineState()))
);

export const loadShoppingOfflineStateAsync = async (userId) => {
  const key = buildShoppingOfflineKey(userId);
  const localState = loadShoppingOfflineState(userId);
  const durableState = normalizeShoppingOfflineState(
    await readOfflineJson(key, createEmptyShoppingOfflineState(), { hydrateLocal: false })
  );
  const currentState = loadShoppingOfflineState(userId);
  // The durable read may finish after a local edit, sync acknowledgement or
  // clear. A timestamp on that older result cannot supersede an intervening write.
  if (JSON.stringify(currentState) !== JSON.stringify(localState)) return currentState;
  return pickNewestShoppingOfflineState(currentState, durableState);
};

export const saveShoppingOfflineState = (userId, state) => {
  const nextState = {
    ...normalizeShoppingOfflineState(state),
    cacheUpdatedAt: new Date().toISOString(),
  };
  writeLocalJson(buildShoppingOfflineKey(userId), nextState);
  return nextState;
};

export const createOfflineShoppingTodo = ({
  title,
  projectId,
  userId,
  status = 'Open',
  completedAt = '',
  quantityValue = null,
  quantityUnit = '',
  sourceType = '',
  sourceBatchId = null,
  meta = {},
}) => {
  const normalizedQuantityValue = (
    quantityValue === null || quantityValue === undefined || quantityValue === ''
      ? null
      : (Number.isFinite(Number(quantityValue)) ? Number(quantityValue) : null)
  );
  const timestamp = new Date().toISOString();
  return {
    _id: createOfflineTempId('offline-todo'),
    projectId,
    title,
    dueDate: '',
    owner: '',
    assigneeUserId: userId,
    status,
    recurrence: null,
    quantityValue: normalizedQuantityValue,
    quantityUnit,
    sourceType,
    sourceBatchId,
    meta: meta && typeof meta === 'object' ? meta : {},
    createdAt: timestamp,
    updatedAt: timestamp,
    completedAt,
  };
};

export const formatSyncTimeLabel = (value) => {
  if (!value) return '';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
};

export const SHOPPING_TODO_PAGE_SIZE = 1000;
export const SHOPPING_TODO_MAX_PAGES = 50;

const quotePostgrestValue = (value) => (
  `"${String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
);

export const buildShoppingTodoCursorFilter = ({ createdAt, id } = {}) => {
  const quotedCreatedAt = quotePostgrestValue(createdAt);
  const quotedId = quotePostgrestValue(id);
  return `created_at.lt.${quotedCreatedAt},and(created_at.eq.${quotedCreatedAt},id.lt.${quotedId})`;
};

export const mergeUniqueShoppingRows = (rows = []) => {
  const unique = [];
  const seenIds = new Set();

  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue;
    const rawId = row.id ?? row._id;
    const rowId = rawId === null || rawId === undefined ? '' : String(rawId);
    if (rowId) {
      if (seenIds.has(rowId)) continue;
      seenIds.add(rowId);
    }
    unique.push(row);
  }

  return unique;
};

export const fetchPaginatedShoppingTodos = async ({
  createQuery,
  pageSize = SHOPPING_TODO_PAGE_SIZE,
  maxPages = SHOPPING_TODO_MAX_PAGES,
  isCurrent = () => true,
} = {}) => {
  const safePageSize = Number.isSafeInteger(pageSize) && pageSize > 0 ? pageSize : SHOPPING_TODO_PAGE_SIZE;
  const safeMaxPages = Number.isSafeInteger(maxPages) && maxPages > 0 ? maxPages : SHOPPING_TODO_MAX_PAGES;
  const collected = [];
  let cursor = null;

  for (let page = 0; page < safeMaxPages; page += 1) {
    if (!isCurrent()) return { data: null, error: null, cancelled: true };

    let query = createQuery();
    const supportsKeyset = typeof query?.limit === 'function' && typeof query?.or === 'function';
    if (supportsKeyset) {
      if (cursor) {
        query = query.or(buildShoppingTodoCursorFilter(cursor));
      }
      query = query.limit(safePageSize);
    }

    const result = await query;
    const { data, error, count } = result || {};
    if (!isCurrent()) return { data: null, error: null, cancelled: true };
    if (error) return { data: null, error, cancelled: false };

    const rows = Array.isArray(data) ? data : [];
    collected.push(...rows);

    if (!supportsKeyset || rows.length === 0) {
      return { data: mergeUniqueShoppingRows(collected), error: null, cancelled: false };
    }

    const total = typeof count === 'number' && Number.isFinite(count) && count >= 0 ? count : null;
    if (total !== null) {
      if (rows.length >= total) {
        return { data: mergeUniqueShoppingRows(collected), error: null, cancelled: false };
      }
    } else if (rows.length < safePageSize) {
      return { data: mergeUniqueShoppingRows(collected), error: null, cancelled: false };
    }

    const lastRow = rows[rows.length - 1];
    const nextCreatedAt = lastRow?.created_at == null ? '' : String(lastRow.created_at);
    const nextId = lastRow?.id == null ? '' : String(lastRow.id);
    if (!nextCreatedAt || !nextId || (cursor && cursor.createdAt === nextCreatedAt && cursor.id === nextId)) {
      return {
        data: null,
        error: new Error('Shopping List could not confirm pagination cursor.'),
        cancelled: false,
      };
    }
    cursor = { createdAt: nextCreatedAt, id: nextId };
  }

  return {
    data: null,
    error: new Error('Shopping List has too many items to load cleanly right now.'),
    cancelled: false,
  };
};

export const SHOPPING_UNDO_MAX_ITEMS = 10;

const normalizeUndoEntry = (entry = null) => {
  const id = String(entry?.id || '').trim();
  if (!id) return null;
  const operationId = String(entry?.operationId || '').trim();
  const title = String(entry?.title || '').trim() || 'Grocery item';
  const completedAt = String(entry?.completedAt || '');
  return {
    id,
    operationId,
    title,
    completedAt,
  };
};

export const pushShoppingUndoItem = (items = [], entry = null, maxItems = SHOPPING_UNDO_MAX_ITEMS) => {
  const current = Array.isArray(items) ? items : [];
  const normalized = normalizeUndoEntry(entry);
  if (!normalized) return current;

  const limit = Number.isSafeInteger(maxItems) && maxItems > 0 ? maxItems : SHOPPING_UNDO_MAX_ITEMS;
  const deduplicated = current.filter((item) => {
    if (!item) return false;
    if (item.id === normalized.id) return false;
    if (normalized.operationId && item.operationId === normalized.operationId) return false;
    return true;
  });

  const next = [...deduplicated, normalized];
  return next.length > limit ? next.slice(next.length - limit) : next;
};

export const removeShoppingUndoItem = (items = [], target = '') => {
  const current = Array.isArray(items) ? items : [];
  const targetId = typeof target === 'string'
    ? String(target || '').trim()
    : String(target?.id || target?._id || '').trim();
  const targetOperationId = typeof target === 'string'
    ? ''
    : String(target?.operationId || target?._shoppingOperationId || '').trim();

  if (!targetId && !targetOperationId) return current;

  const next = current.filter((item) => {
    if (!item) return false;
    if (targetId && item.id === targetId) return false;
    if (targetOperationId && item.operationId === targetOperationId) return false;
    return true;
  });

  return next.length === current.length ? current : next;
};

export const formatShoppingUndoSummary = (items = []) => {
  const current = Array.isArray(items) ? items.filter(Boolean) : [];
  if (current.length === 0) return null;

  const latest = current[current.length - 1];
  const latestTitle = String(latest?.title || '').trim() || 'Grocery item';
  if (current.length === 1) {
    return {
      count: 1,
      latest: { ...latest, title: latestTitle },
      headline: `Marked ${latestTitle} as bought`,
      detail: '',
    };
  }

  return {
    count: current.length,
    latest: { ...latest, title: latestTitle },
    headline: `Marked ${current.length} items as bought`,
    detail: `Undo restores ${latestTitle}`,
  };
};

export const findUndoTargetTodo = (todos = [], entry = null) => {
  if (!entry || !Array.isArray(todos) || todos.length === 0) return null;
  const doneTodos = todos.filter((todo) => todo && todo.status === 'Done');
  if (doneTodos.length === 0) return null;

  const entryId = String(entry.id || '').trim();
  if (entryId) {
    const exactMatch = doneTodos.find((todo) => todo._id === entryId);
    if (exactMatch) return exactMatch;
  }

  const operationId = String(entry.operationId || '').trim();
  if (operationId) {
    const operationMatch = doneTodos.find((todo) => todo._shoppingOperationId === operationId);
    if (operationMatch) return operationMatch;
  }

  const titleKey = normalizeShoppingTodoTitle(entry.title);
  if (titleKey) {
    const titleMatches = doneTodos
      .filter((todo) => normalizeShoppingTodoTitle(todo.title) === titleKey)
      .sort((left, right) => {
        const leftTime = getTodoActivityTime(left);
        const rightTime = getTodoActivityTime(right);
        return (Number.isFinite(rightTime) ? rightTime : 0) - (Number.isFinite(leftTime) ? leftTime : 0);
      });
    if (titleMatches.length > 0) return titleMatches[0];
  }

  return null;
};

