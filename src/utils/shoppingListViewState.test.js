import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SHOPPING_TODO_MAX_PAGES,
  SHOPPING_TODO_PAGE_SIZE,
  SHOPPING_UNDO_MAX_ITEMS,
  applyShoppingQueueToTodos,
  buildMealPlanShoppingSyncPreview,
  buildShoppingTodoCursorFilter,
  createEmptyShoppingOfflineState,
  fetchPaginatedShoppingTodos,
  filterOpenShoppingTodos,
  findUncertainShoppingCreateMatch,
  findUndoTargetTodo,
  formatShoppingAddSummary,
  formatShoppingUndoSummary,
  getShoppingEmptyState,
  getShoppingOfflineReadinessState,
  getShoppingQuickAddActionLabel,
  getShoppingQuickAddSyncState,
  getShoppingQueueSyncDetail,
  groupCompletedShoppingTodos,
  hasCachedShoppingTodos,
  mergeShoppingItemQuantity,
  mergeUniqueShoppingRows,
  normalizeShoppingOfflineState,
  normalizeBoughtTodoTitle,
  planShoppingListAdds,
  pickNewestShoppingOfflineState,
  pickPreferredShoppingProject,
  pushShoppingUndoItem,
  removeShoppingUndoItem,
} from './shoppingListViewState.js';

test('normalizeShoppingOfflineState returns a safe empty shape for invalid input', () => {
  assert.deepEqual(normalizeShoppingOfflineState(null), createEmptyShoppingOfflineState());
  assert.deepEqual(normalizeShoppingOfflineState('bad-cache'), createEmptyShoppingOfflineState());
});

test('normalizeShoppingOfflineState keeps only valid array and object fields', () => {
  const normalized = normalizeShoppingOfflineState({
    projects: [{ id: 'project-1' }, null, 'bad-project'],
    selectedProjectId: 'project-1',
    todosByProject: {
      'project-1': [{ _id: 'todo-1', title: 'Milk' }, 'bad-todo', null],
      '': [{ _id: 'todo-2' }],
      'project-2': 'bad-list',
    },
    queue: [{ kind: 'create', targetId: 'todo-1' }, 'bad-op'],
    lastSyncedAt: '2026-04-13T00:00:00.000Z',
  });

  assert.deepEqual(normalized, {
    projects: [{ id: 'project-1' }],
    selectedProjectId: 'project-1',
    todosByProject: {
      'project-1': [{ _id: 'todo-1', title: 'Milk' }],
      'project-2': [],
    },
    queue: [{ kind: 'create', targetId: 'todo-1' }],
    lastSyncedAt: '2026-04-13T00:00:00.000Z',
    cacheUpdatedAt: '',
  });
});

test('hasCachedShoppingTodos treats an intentionally empty downloaded list as offline-ready', () => {
  assert.equal(hasCachedShoppingTodos({ todosByProject: { 'project-1': [] } }, 'project-1'), true);
  assert.equal(hasCachedShoppingTodos({ todosByProject: {} }, 'project-1'), false);
});

test('pickNewestShoppingOfflineState keeps the newest phone copy during startup', () => {
  const localState = {
    projects: [{ id: 'project-1' }],
    selectedProjectId: 'project-1',
    todosByProject: { 'project-1': [{ _id: 'new-milk', title: 'Milk' }] },
    cacheUpdatedAt: '2026-08-05T09:05:00.000Z',
  };
  const durableState = {
    projects: [{ id: 'project-1' }],
    selectedProjectId: 'project-1',
    todosByProject: { 'project-1': [] },
    cacheUpdatedAt: '2026-08-05T09:00:00.000Z',
  };

  const selected = pickNewestShoppingOfflineState(localState, durableState);
  assert.equal(selected.todosByProject['project-1'][0].title, 'Milk');
});

test('pickNewestShoppingOfflineState restores IndexedDB when local storage was cleared', () => {
  const durableState = {
    projects: [{ id: 'project-1' }],
    selectedProjectId: 'project-1',
    todosByProject: { 'project-1': [{ _id: 'oats', title: 'Oats' }] },
  };

  const selected = pickNewestShoppingOfflineState(createEmptyShoppingOfflineState(), durableState);
  assert.equal(selected.selectedProjectId, 'project-1');
  assert.equal(selected.todosByProject['project-1'][0].title, 'Oats');
});

test('pickPreferredShoppingProject prefers the shared household list over a private one', () => {
  const project = pickPreferredShoppingProject([
    { id: 'private-owned', user_id: 'user-1', created_at: '2026-04-15T10:00:00.000Z', project_members: [] },
    { id: 'shared-owned', user_id: 'user-1', created_at: '2026-04-15T11:00:00.000Z', project_members: [{ user_id: 'user-2' }] },
    { id: 'shared-with-me', user_id: 'user-3', created_at: '2026-04-15T09:00:00.000Z', project_members: [{ user_id: 'user-1' }] },
  ], 'user-1');

  assert.equal(project?.id, 'shared-owned');
});

test('pickPreferredShoppingProject prefers a shared incoming list before a private owned one when needed', () => {
  const project = pickPreferredShoppingProject([
    { id: 'private-owned', user_id: 'user-1', created_at: '2026-04-15T10:00:00.000Z', project_members: [] },
    { id: 'shared-with-me', user_id: 'user-3', created_at: '2026-04-15T09:00:00.000Z', project_members: [{ user_id: 'user-1' }] },
  ], 'user-1');

  assert.equal(project?.id, 'shared-with-me');
});

test('pickPreferredShoppingProject keeps the explicitly selected shopping list when it is still available', () => {
  const project = pickPreferredShoppingProject([
    { id: 'private-owned', user_id: 'user-1', created_at: '2026-04-15T10:00:00.000Z', project_members: [] },
    { id: 'shared-owned', user_id: 'user-1', created_at: '2026-04-15T11:00:00.000Z', project_members: [{ user_id: 'user-2' }] },
  ], 'user-1', 'private-owned');

  assert.equal(project?.id, 'private-owned');
});

test('normalizeBoughtTodoTitle keeps duplicate grocery names on one memory key', () => {
  assert.equal(normalizeBoughtTodoTitle('  Eggs  '), 'eggs');
  assert.equal(normalizeBoughtTodoTitle('eggS'), 'eggs');
  assert.equal(normalizeBoughtTodoTitle('Whole   milk'), 'whole milk');
});

test('groupCompletedShoppingTodos collapses repeated bought groceries into one reusable memory row', () => {
  const groups = groupCompletedShoppingTodos([
    {
      _id: 'todo-eggs-older',
      title: 'Eggs',
      status: 'Done',
      createdAt: '2026-04-15T08:00:00.000Z',
      updatedAt: '2026-04-15T08:00:00.000Z',
      completedAt: '2026-04-15T08:00:00.000Z',
    },
    {
      _id: 'todo-milk',
      title: 'Milk',
      status: 'Done',
      createdAt: '2026-04-15T09:00:00.000Z',
      updatedAt: '2026-04-15T09:00:00.000Z',
      completedAt: '2026-04-15T09:00:00.000Z',
    },
    {
      _id: 'todo-eggs-latest',
      title: ' eggs ',
      status: 'Done',
      createdAt: '2026-04-15T10:00:00.000Z',
      updatedAt: '2026-04-15T10:00:00.000Z',
      completedAt: '2026-04-15T10:00:00.000Z',
    },
  ]);

  assert.equal(groups.length, 2);
  assert.equal(groups[0].primaryTodo._id, 'todo-eggs-latest');
  assert.equal(groups[0].count, 2);
  assert.equal(groups[1].primaryTodo._id, 'todo-milk');
  assert.equal(groups[1].count, 1);
});

test('mergeShoppingItemQuantity sums matching quantity units and keeps one row', () => {
  const merged = mergeShoppingItemQuantity(
    { quantityValue: 2, quantityUnit: 'pcs' },
    { quantityValue: 3, quantityUnit: 'pcs' },
  );

  assert.equal(merged.quantityValue, 5);
  assert.equal(merged.quantityUnit, 'pcs');
});

test('planShoppingListAdds merges duplicate incoming groceries into existing open rows', () => {
  const plan = planShoppingListAdds({
    existingTodos: [
      {
        _id: 'todo-eggs-open',
        title: 'Eggs',
        status: 'Open',
        quantityValue: 2,
        quantityUnit: 'pcs',
        updatedAt: '2026-04-16T08:00:00.000Z',
      },
    ],
    incomingItems: [
      { title: ' eggs ', quantityValue: 3, quantityUnit: 'pcs' },
      { title: 'Milk', quantityValue: null, quantityUnit: '' },
    ],
  });

  assert.equal(plan.addedCount, 1);
  assert.equal(plan.mergedCount, 1);
  assert.equal(plan.updates[0].todoId, 'todo-eggs-open');
  assert.equal(plan.updates[0].quantityValue, 5);
  assert.equal(plan.inserts[0].title, 'Milk');
});

test('planShoppingListAdds collapses duplicate incoming groceries before insert', () => {
  const plan = planShoppingListAdds({
    existingTodos: [],
    incomingItems: [
      { title: 'Tomatoes', quantityValue: 2, quantityUnit: 'pcs' },
      { title: ' tomatoes ', quantityValue: 3, quantityUnit: 'pcs' },
    ],
  });

  assert.equal(plan.addedCount, 1);
  assert.equal(plan.mergedCount, 0);
  assert.equal(plan.preparedItems.length, 1);
  assert.equal(plan.inserts[0].title, 'tomatoes');
  assert.equal(plan.inserts[0].quantityValue, 5);
  assert.equal(plan.preparedItems[0].title, 'tomatoes');
  assert.equal(plan.preparedItems[0].quantityValue, 5);
});

test('planShoppingListAdds keeps one operation id for consolidated groceries', () => {
  const plan = planShoppingListAdds({
    existingTodos: [],
    incomingItems: [
      { title: 'Tomatoes', operationId: 'operation-1', quantityValue: 2, quantityUnit: 'pcs' },
      { title: ' tomatoes ', operationId: 'operation-2', quantityValue: 3, quantityUnit: 'pcs' },
    ],
  });

  assert.equal(plan.preparedItems.length, 1);
  assert.equal(plan.preparedItems[0].operationId, 'operation-1');
  assert.equal(plan.inserts[0].operationId, 'operation-1');
});

test('planShoppingListAdds still merges repeated adds into one open grocery', () => {
  const plan = planShoppingListAdds({
    existingTodos: [
      {
        _id: 'todo-oats-open',
        title: 'Oats',
        status: 'Open',
        quantityValue: 250,
        quantityUnit: 'g',
        updatedAt: '2026-06-14T08:00:00.000Z',
      },
    ],
    incomingItems: [
      { title: 'oats', quantityValue: 500, quantityUnit: 'g' },
      { title: ' OATS ', quantityValue: 250, quantityUnit: 'g' },
    ],
  });

  assert.equal(plan.addedCount, 0);
  assert.equal(plan.mergedCount, 1);
  assert.equal(plan.updates[0].todoId, 'todo-oats-open');
  assert.equal(plan.updates[0].quantityValue, 1000);
  assert.equal(plan.preparedItems.length, 1);
});

test('planShoppingListAdds keeps prepared items available for live upsert flow', () => {
  const plan = planShoppingListAdds({
    existingTodos: [
      {
        _id: 'todo-eggs-open',
        title: 'Eggs',
        status: 'Open',
        quantityValue: 2,
        quantityUnit: 'pcs',
        updatedAt: '2026-04-16T08:00:00.000Z',
      },
    ],
    incomingItems: [
      { title: ' eggs ', quantityValue: 3, quantityUnit: 'pcs', sourceType: 'meal_plan', meta: { weekStartDate: '2026-04-21' } },
      { title: 'Milk', quantityValue: null, quantityUnit: '', sourceType: '', meta: {} },
    ],
  });

  assert.equal(plan.preparedItems.length, 2);
  assert.deepEqual(
    plan.preparedItems.map((item) => item.title),
    ['eggs', 'Milk'],
  );
  assert.equal(plan.preparedItems[0].quantityValue, 3);
  assert.equal(plan.preparedItems[0].sourceType, 'meal_plan');
  assert.deepEqual(plan.preparedItems[0].meta, { weekStartDate: '2026-04-21' });
});

test('formatShoppingAddSummary reports mixed add and merge outcomes clearly', () => {
  assert.equal(
    formatShoppingAddSummary({ addedCount: 1, mergedCount: 2 }),
    'Added 1 new grocery and merged 2 into the open list.'
  );
  assert.equal(
    formatShoppingAddSummary({ addedCount: 0, mergedCount: 1 }),
    'Merged 1 grocery into the open list.'
  );
  assert.equal(
    formatShoppingAddSummary({ addedCount: 1, mergedCount: 0, queuedCount: 1 }),
    'Saved 1 grocery change offline. It will sync automatically.'
  );
});

test('findUncertainShoppingCreateMatch avoids repeating a confirmed quantity after a dropped response', () => {
  const match = findUncertainShoppingCreateMatch({
    title: 'Oats',
    quantityValue: 500,
    quantityUnit: 'g',
    uncertainCommit: true,
  }, [{
    _id: 'todo-oats',
    title: ' oats ',
    status: 'Open',
    quantityValue: 500,
    quantityUnit: 'g',
  }]);

  assert.equal(match?._id, 'todo-oats');
});

test('findUncertainShoppingCreateMatch retries when the saved quantity cannot confirm the add', () => {
  assert.equal(findUncertainShoppingCreateMatch({
    title: 'Oats',
    quantityValue: 500,
    quantityUnit: 'g',
    uncertainCommit: true,
  }, [{
    _id: 'todo-oats',
    title: 'Oats',
    status: 'Open',
    quantityValue: 250,
    quantityUnit: 'g',
  }]), null);
});

test('getShoppingQueueSyncDetail explains protected shopping adds', () => {
  assert.equal(
    getShoppingQueueSyncDetail([
      {
        kind: 'create',
        record: {
          operationId: '11111111-1111-4111-8111-111111111111',
          title: 'Oats',
        },
      },
    ]),
    'Waiting to save: Oats. These grocery changes are safe on this phone and protected against duplicate add retries.'
  );

  assert.equal(
    getShoppingQueueSyncDetail([{ kind: 'update', targetId: 'todo-1', patch: { title: 'Milk' } }]),
    'Waiting to save: Milk. These grocery changes are safe on this phone and will sync automatically.'
  );

  assert.equal(
    getShoppingQueueSyncDetail([
      { kind: 'create', record: { operationId: 'op-1', title: 'Oats' } },
      { kind: 'update', targetId: 'todo-1', patch: { title: 'Porridge oats' } },
    ]),
    'Waiting to save: Oats, Porridge oats. These grocery changes are safe on this phone and will sync automatically.'
  );

  assert.equal(
    getShoppingQueueSyncDetail([{ kind: 'create', record: { operationId: 'op-1', title: 'Bread' } }], { syncing: true }),
    'Syncing now: Bread. Your queued grocery updates are being pushed to the shared list now.'
  );

  assert.equal(
    getShoppingQueueSyncDetail([
      { kind: 'create', record: { operationId: 'op-1', title: 'Milk' } },
      { kind: 'create', record: { operationId: 'op-2', title: 'Bread' } },
      { kind: 'create', record: { operationId: 'op-3', title: 'Eggs' } },
      { kind: 'create', record: { operationId: 'op-4', title: 'Apples' } },
    ]),
    'Waiting to save: Milk, Bread, Eggs, and 1 more. These grocery changes are safe on this phone and protected against duplicate add retries.'
  );
});

test('getShoppingQuickAddSyncState summarizes the phone-safe shopping state', () => {
  assert.deepEqual(
    getShoppingQuickAddSyncState({ queueCount: 2, isOnline: false }),
    {
      status: 'queue',
      label: 'Saved on this phone',
      detail: '2 changes will sync when signal returns.',
    }
  );

  assert.deepEqual(
    getShoppingQuickAddSyncState({ queueCount: 1, syncing: true }),
    {
      status: 'syncing',
      label: 'Syncing now',
      detail: '1 change going to the shared list.',
    }
  );

  assert.deepEqual(
    getShoppingQuickAddSyncState({ hasFailedItem: true }),
    {
      status: 'error',
      label: 'Needs retry',
      detail: 'One grocery did not save yet. It stays on this phone until you retry.',
    }
  );

  assert.deepEqual(
    getShoppingQuickAddSyncState({ isOnline: true, lastSyncLabel: '10:24' }),
    {
      status: 'ok',
      label: 'Shared list saved',
      detail: 'Last synced at 10:24.',
    }
  );
});

test('getShoppingQuickAddActionLabel exposes only useful recovery actions', () => {
  assert.equal(
    getShoppingQuickAddActionLabel({ hasFailedItem: true, queueCount: 2 }),
    'Retry saved changes',
  );
  assert.equal(
    getShoppingQuickAddActionLabel({ hasFailedItem: true, queueCount: 0 }),
    'Retry item',
  );
  assert.equal(
    getShoppingQuickAddActionLabel({ isOnline: true, queueCount: 3 }),
    'Sync now',
  );
  assert.equal(
    getShoppingQuickAddActionLabel({ isOnline: false, queueCount: 3 }),
    '',
  );
  assert.equal(
    getShoppingQuickAddActionLabel({ syncing: true, hasFailedItem: true, queueCount: 3 }),
    '',
  );
});

test('getShoppingEmptyState explains first-open and offline list states', () => {
  assert.deepEqual(
    getShoppingEmptyState({ isOnline: false, hasSelectedProject: false }),
    {
      status: 'offline',
      title: 'Shopping List needs signal',
      detail: 'Connect once to prepare the shared list on this phone.',
    },
  );

  assert.deepEqual(
    getShoppingEmptyState({ isOnline: false, hasSelectedProject: true, lastSyncLabel: '10:24' }),
    {
      status: 'offline',
      title: 'No groceries cached here yet',
      detail: 'This phone last synced at 10:24, and there are no visible groceries for this list.',
    },
  );

  assert.deepEqual(
    getShoppingEmptyState({ isOnline: true, hasSelectedProject: true, queueCount: 2 }),
    {
      status: 'queue',
      title: 'Saved changes are waiting',
      detail: '2 grocery changes will appear here after syncing.',
    },
  );

  assert.deepEqual(
    getShoppingEmptyState({ isOnline: true, hasSelectedProject: true }),
    {
      status: 'ok',
      title: 'Your shared grocery list is ready',
      detail: 'Add a few groceries above, or use voice to drop in a quick list for the week.',
    },
  );
});

test('getShoppingOfflineReadinessState reports cached and queued shopping work', () => {
  assert.deepEqual(
    getShoppingOfflineReadinessState({
      openCount: 12,
      boughtCount: 4,
      queueCount: 2,
      isOnline: false,
      lastSyncLabel: '10:24',
    }),
    {
      status: 'offline',
      label: 'Phone cache ready',
      detail: '12 open and 4 bought cached here; 2 changes saved on this phone. Last sync 10:24.',
      statusLabel: 'Offline ready',
    }
  );

  assert.deepEqual(
    getShoppingOfflineReadinessState({
      openCount: 1,
      boughtCount: 0,
      queueCount: 1,
      isOnline: true,
    }),
    {
      status: 'queue',
      label: 'Phone cache ready',
      detail: '1 open and 0 bought cached here; 1 change saved on this phone.',
      statusLabel: 'Cached',
    }
  );

  assert.deepEqual(
    getShoppingOfflineReadinessState({
      openCount: 'bad',
      boughtCount: -2,
      queueCount: 0,
      isOnline: true,
    }),
    {
      status: 'ok',
      label: 'Phone cache ready',
      detail: '0 open and 0 bought cached here; no waiting changes.',
      statusLabel: 'Cached',
    }
  );
});

test('applyShoppingQueueToTodos keeps queued local creates visible after a server refresh', () => {
  const visibleTodos = applyShoppingQueueToTodos({
    projectId: 'shopping-project',
    todos: [
      {
        _id: 'server-milk',
        projectId: 'shopping-project',
        title: 'Milk',
        status: 'Open',
        createdAt: '2026-07-15T08:00:00.000Z',
        updatedAt: '2026-07-15T08:00:00.000Z',
      },
    ],
    queue: [
      {
        kind: 'create',
        targetId: 'offline-todo-oats',
        record: {
          localId: 'offline-todo-oats',
          projectId: 'shopping-project',
          userId: 'user-1',
          title: 'Oats',
          status: 'Open',
          quantityValue: 500,
          quantityUnit: 'g',
          createdAt: '2026-07-15T08:01:00.000Z',
          updatedAt: '2026-07-15T08:01:00.000Z',
        },
      },
    ],
  });

  assert.deepEqual(
    visibleTodos.map((todo) => todo._id),
    ['offline-todo-oats', 'server-milk'],
  );
  assert.equal(visibleTodos[0].title, 'Oats');
  assert.equal(visibleTodos[0].quantityValue, 500);
  assert.equal(visibleTodos[0].quantityUnit, 'g');
});

test('applyShoppingQueueToTodos reapplies queued edits and deletes over server rows', () => {
  const visibleTodos = applyShoppingQueueToTodos({
    projectId: 'shopping-project',
    todos: [
      {
        _id: 'server-oats',
        projectId: 'shopping-project',
        title: 'Oats',
        status: 'Open',
        quantityValue: 250,
        quantityUnit: 'g',
        createdAt: '2026-07-15T08:00:00.000Z',
        updatedAt: '2026-07-15T08:00:00.000Z',
      },
      {
        _id: 'server-milk',
        projectId: 'shopping-project',
        title: 'Milk',
        status: 'Open',
        createdAt: '2026-07-15T08:00:00.000Z',
        updatedAt: '2026-07-15T08:00:00.000Z',
      },
    ],
    queue: [
      {
        kind: 'update',
        targetId: 'server-oats',
        patch: {
          title: 'Porridge oats',
          quantityValue: 750,
          quantityUnit: 'g',
          updatedAt: '2026-07-15T08:02:00.000Z',
        },
      },
      {
        kind: 'delete',
        targetId: 'server-milk',
      },
    ],
  });

  assert.equal(visibleTodos.length, 1);
  assert.equal(visibleTodos[0]._id, 'server-oats');
  assert.equal(visibleTodos[0].title, 'Porridge oats');
  assert.equal(visibleTodos[0].quantityValue, 750);
});

test('buildMealPlanShoppingSyncPreview flags manual matches without treating them as generated updates', () => {
  const preview = buildMealPlanShoppingSyncPreview({
    batchId: 'batch-1',
    draftItems: [
      { key: 'oats::g', title: 'Oats', quantityValue: 500, quantityUnit: 'g' },
    ],
    existingTodos: [
      {
        _id: 'todo-oats-manual',
        title: 'oats',
        status: 'Open',
        quantityValue: null,
        quantityUnit: '',
        sourceType: '',
        sourceBatchId: null,
      },
    ],
  });

  assert.equal(preview.counts.add, 1);
  assert.equal(preview.counts.update, 0);
  assert.equal(preview.counts.manualMatches, 1);
  assert.equal(preview.manualMatches[0].item.title, 'Oats');
  assert.equal(preview.manualMatches[0].primaryTodo._id, 'todo-oats-manual');
  assert.equal(preview.manualMatches[0].quantityComparison.status, 'manual-missing-quantity');
});

test('buildMealPlanShoppingSyncPreview separates generated updates, removals, hidden items, and bought matches', () => {
  const preview = buildMealPlanShoppingSyncPreview({
    batchId: 'batch-1',
    draftItems: [
      { key: 'eggs::pcs', title: 'Eggs', quantityValue: 6, quantityUnit: 'pcs' },
      { key: 'milk::ml', title: 'Milk', quantityValue: 500, quantityUnit: 'ml' },
    ],
    hiddenDraftItems: [
      { key: 'quorn::g', title: 'Quorn pieces', quantityValue: 300, quantityUnit: 'g' },
    ],
    existingTodos: [
      {
        _id: 'todo-eggs-generated',
        title: 'eggs',
        status: 'Open',
        quantityValue: 4,
        quantityUnit: 'pcs',
        sourceType: 'meal_plan',
        sourceBatchId: 'batch-1',
      },
      {
        _id: 'todo-quorn-generated',
        title: 'Quorn pieces',
        status: 'Open',
        quantityValue: 300,
        quantityUnit: 'g',
        sourceType: 'meal_plan',
        sourceBatchId: 'batch-1',
      },
      {
        _id: 'todo-milk-bought',
        title: 'milk',
        status: 'Done',
        quantityValue: 500,
        quantityUnit: 'ml',
        sourceType: '',
        sourceBatchId: null,
      },
    ],
  });

  assert.equal(preview.counts.add, 1);
  assert.equal(preview.addItems[0].item.title, 'Milk');
  assert.equal(preview.counts.update, 1);
  assert.equal(preview.updateItems[0].item.title, 'Eggs');
  assert.equal(preview.counts.remove, 1);
  assert.equal(preview.removeItems[0].item.title, 'Quorn pieces');
  assert.equal(preview.counts.hidden, 1);
  assert.equal(preview.hiddenItems[0].title, 'Quorn pieces');
  assert.equal(preview.counts.boughtMatches, 1);
  assert.equal(preview.boughtMatches[0].primaryTodo._id, 'todo-milk-bought');
  assert.equal(preview.counts.completedGenerated, 0);
});

test('buildMealPlanShoppingSyncPreview reports bought generated rows separately from shopping history', () => {
  const preview = buildMealPlanShoppingSyncPreview({
    batchId: 'batch-1',
    draftItems: [
      { key: 'eggs::pcs', title: 'Eggs', quantityValue: 6, quantityUnit: 'pcs' },
    ],
    existingTodos: [
      {
        _id: 'todo-eggs-generated-done',
        title: 'Eggs',
        status: 'Done',
        quantityValue: 6,
        quantityUnit: 'pcs',
        sourceType: 'meal_plan',
        sourceBatchId: 'batch-1',
      },
    ],
  });

  assert.equal(preview.counts.update, 1);
  assert.equal(preview.counts.completedGenerated, 1);
  assert.equal(preview.counts.boughtMatches, 0);
});

test('filterOpenShoppingTodos filters loaded item titles case-insensitively and preserves order', () => {
  const openItems = [
    { _id: 'todo-1', title: 'Whole milk', quantityValue: 2, quantityUnit: 'l' },
    { _id: 'offline-2', title: 'Sourdough Bread', quantityValue: 1, quantityUnit: 'loaf' },
    { _id: 'todo-3', title: 'Oat Milk', quantityValue: 1, quantityUnit: 'carton', meta: { note: 'bread' } },
    { _id: 'pending-4', title: 'Almond   milk', _shoppingOperationId: 'op-4' },
  ];

  assert.deepEqual(filterOpenShoppingTodos(openItems, ''), openItems);
  assert.deepEqual(filterOpenShoppingTodos(openItems, '   '), openItems);
  assert.deepEqual(
    filterOpenShoppingTodos(openItems, '  MILK ').map((todo) => todo._id),
    ['todo-1', 'todo-3', 'pending-4'],
  );
  assert.deepEqual(
    filterOpenShoppingTodos(openItems, 'bread').map((todo) => todo._id),
    ['offline-2'],
  );
  assert.deepEqual(filterOpenShoppingTodos(openItems, 'carton'), []);
  assert.deepEqual(filterOpenShoppingTodos(openItems, 'avocado'), []);
});

test('mergeUniqueShoppingRows deduplicates rows by id or _id while preserving first-seen order', () => {
  assert.deepEqual(
    mergeUniqueShoppingRows([
      { id: '1', title: 'Milk' },
      { id: '2', title: 'Eggs' },
      { id: '1', title: 'Milk duplicate' },
      { _id: '3', title: 'Bread' },
      { _id: '3', title: 'Bread duplicate' },
      { title: 'Keyless' },
      null,
    ]),
    [
      { id: '1', title: 'Milk' },
      { id: '2', title: 'Eggs' },
      { _id: '3', title: 'Bread' },
      { title: 'Keyless' },
    ],
  );
});

test('buildShoppingTodoCursorFilter quotes reserved PostgREST characters and preserves verbatim timestamps', () => {
  assert.equal(
    buildShoppingTodoCursorFilter({
      createdAt: '2026-12-10T10:05:00.123456+00:00',
      id: 'row-42',
    }),
    'created_at.lt."2026-12-10T10:05:00.123456+00:00",and(created_at.eq."2026-12-10T10:05:00.123456+00:00",id.lt."row-42")',
  );
  assert.equal(
    buildShoppingTodoCursorFilter({
      createdAt: '2026\\12"10',
      id: 'id"1',
    }),
    'created_at.lt."2026\\\\12\\"10",and(created_at.eq."2026\\\\12\\"10",id.lt."id\\"1")',
  );
});

const parseKeysetCursorFilter = (raw) => {
  if (!raw) return null;
  const match = String(raw).match(/^created_at\.lt\."([^"]+)",and\(created_at\.eq\."([^"]+)",id\.lt\."([^"]+)"\)$/);
  if (!match || match[1] !== match[2]) throw new Error(`Unexpected cursor filter: ${raw}`);
  return { createdAt: match[1], id: match[3] };
};

test('fetchPaginatedShoppingTodos handles keyset cursor pagination, concurrent mutations, non-keyset mocks, cancellation, and fail-closed errors', async () => {
  assert.equal(SHOPPING_TODO_PAGE_SIZE, 1000);
  assert.equal(SHOPPING_TODO_MAX_PAGES, 50);

  const makeKeysetBuilder = (execute) => {
    const state = { orFilter: null, limit: null };
    const builder = {
      or(filter) { state.orFilter = filter; return builder; },
      limit(n) { state.limit = n; return builder; },
      then(resolve, reject) { return Promise.resolve().then(() => execute(state)).then(resolve, reject); },
    };
    return builder;
  };

  // 1. Single page
  const single = await fetchPaginatedShoppingTodos({
    pageSize: 5,
    createQuery: () => makeKeysetBuilder(() => ({
      data: [
        { id: '1', created_at: '2026-12-10T10:02:00Z' },
        { id: '2', created_at: '2026-12-10T10:01:00Z' },
      ],
      error: null,
      count: 2,
    })),
  });
  assert.equal(single.cancelled, false);
  assert.equal(single.error, null);
  assert.deepEqual(single.data.map((r) => r.id), ['1', '2']);

  // 2. Multi-page with smaller server cap, equal-timestamp tie-break, per-page remaining count, and concurrent Done flip/delete on page 1
  let dataset = [
    { id: 'item-5', status: 'Open', created_at: '2026-12-10T10:05:00.000000+00:00' },
    { id: 'item-4', status: 'Open', created_at: '2026-12-10T10:04:00.000000+00:00' },
    { id: 'item-3', status: 'Open', created_at: '2026-12-10T10:03:00.000000+00:00' },
    { id: 'item-2', status: 'Done', created_at: '2026-12-10T10:03:00.000000+00:00' },
    { id: 'item-1', status: 'Done', created_at: '2026-12-10T10:01:00.000000+00:00' },
  ];
  const capFilters = [];
  let capCalls = 0;
  const multiCap = await fetchPaginatedShoppingTodos({
    pageSize: 10,
    createQuery: () => makeKeysetBuilder(({ orFilter, limit }) => {
      capCalls += 1;
      assert.equal(limit, 10);
      capFilters.push(orFilter);
      const cursor = parseKeysetCursorFilter(orFilter);
      const sorted = [...dataset].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
      const matching = cursor
        ? sorted.filter((row) => row.created_at < cursor.createdAt || (row.created_at === cursor.createdAt && row.id < cursor.id))
        : sorted;
      const pageRows = matching.slice(0, 2);
      if (capCalls === 1) {
        dataset = dataset
          .map((row) => (row.id === 'item-5' ? { ...row, status: 'Done' } : row))
          .filter((row) => row.id !== 'item-4');
      }
      return { data: pageRows, error: null, count: matching.length };
    }),
  });
  assert.equal(capFilters.length, 3);
  assert.equal(capFilters[0], null);
  assert.equal(capFilters[1], 'created_at.lt."2026-12-10T10:04:00.000000+00:00",and(created_at.eq."2026-12-10T10:04:00.000000+00:00",id.lt."item-4")');
  assert.equal(capFilters[2], 'created_at.lt."2026-12-10T10:03:00.000000+00:00",and(created_at.eq."2026-12-10T10:03:00.000000+00:00",id.lt."item-2")');
  assert.deepEqual(multiCap.data.map((r) => r.id), ['item-5', 'item-4', 'item-3', 'item-2', 'item-1']);

  // 3. Multi-page without count (stops when rows.length < pageSize)
  const pagesNoCount = [
    [
      { id: 'a', created_at: '2026-12-10T10:02:00Z' },
      { id: 'b', created_at: '2026-12-10T10:01:00Z' },
    ],
    [{ id: 'b', created_at: '2026-12-10T10:01:00Z' }],
  ];
  let noCountIndex = 0;
  const noCount = await fetchPaginatedShoppingTodos({
    pageSize: 2,
    createQuery: () => makeKeysetBuilder(() => ({ data: pagesNoCount[noCountIndex++] || [], error: null, count: null })),
  });
  assert.deepEqual(noCount.data.map((r) => r.id), ['a', 'b']);

  // 4. Minimal non-keyset mock compatibility
  const nonKeyset = await fetchPaginatedShoppingTodos({
    createQuery: () => Promise.resolve({ data: [{ id: 'x' }], error: null }),
  });
  assert.deepEqual(nonKeyset.data, [{ id: 'x' }]);

  // 5. Cancellation mid-pagination via isCurrent()
  let active = true;
  let cancelCalls = 0;
  const cancelled = await fetchPaginatedShoppingTodos({
    pageSize: 2,
    isCurrent: () => active,
    createQuery: () => makeKeysetBuilder(() => {
      cancelCalls += 1;
      active = false;
      return {
        data: [
          { id: '1', created_at: '2026-12-10T10:02:00Z' },
          { id: '2', created_at: '2026-12-10T10:01:00Z' },
        ],
        error: null,
        count: 6,
      };
    }),
  });
  assert.equal(cancelCalls, 1);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.data, null);

  // 6. Fail-closed on missing or stalled cursor when more pages remain
  const missingCursor = await fetchPaginatedShoppingTodos({
    pageSize: 2,
    createQuery: () => makeKeysetBuilder(() => ({
      data: [{ id: '1' }, { id: '2' }],
      error: null,
      count: 6,
    })),
  });
  assert.equal(missingCursor.data, null);
  assert.match(missingCursor.error.message, /cursor/i);

  const stalledCursor = await fetchPaginatedShoppingTodos({
    pageSize: 2,
    createQuery: () => makeKeysetBuilder(() => ({
      data: [
        { id: '1', created_at: '2026-12-10T10:02:00Z' },
        { id: '2', created_at: '2026-12-10T10:01:00Z' },
      ],
      error: null,
      count: 6,
    })),
  });
  assert.equal(stalledCursor.data, null);
  assert.match(stalledCursor.error.message, /cursor/i);

  // 7. Fail-closed maxPages overflow
  let seq = 10;
  const overflow = await fetchPaginatedShoppingTodos({
    pageSize: 2,
    maxPages: 2,
    createQuery: () => makeKeysetBuilder(() => {
      const n1 = seq--;
      const n2 = seq--;
      return {
        data: [
          { id: crypto.randomUUID(), created_at: `2026-12-10T10:${String(n1).padStart(2, '0')}:00Z` },
          { id: crypto.randomUUID(), created_at: `2026-12-10T10:${String(n2).padStart(2, '0')}:00Z` },
        ],
        error: null,
        count: 100,
      };
    }),
  });
  assert.equal(overflow.cancelled, false);
  assert.equal(overflow.data, null);
  assert.match(overflow.error.message, /too many items/i);
});

test('pushShoppingUndoItem and removeShoppingUndoItem maintain deduplicated LIFO stack capped to maxItems', () => {
  assert.equal(SHOPPING_UNDO_MAX_ITEMS, 10);

  let stack = [];
  assert.equal(pushShoppingUndoItem(stack, null), stack);
  assert.equal(pushShoppingUndoItem(stack, { title: 'No ID' }), stack);

  stack = pushShoppingUndoItem(stack, { id: 'todo-1', title: 'Milk' });
  stack = pushShoppingUndoItem(stack, { id: 'todo-2', operationId: 'op-2', title: 'Eggs' });
  stack = pushShoppingUndoItem(stack, { id: 'todo-3', title: 'Bread' });
  assert.deepEqual(stack.map((item) => item.id), ['todo-1', 'todo-2', 'todo-3']);

  // Deduplicating by ID moves entry to latest position
  stack = pushShoppingUndoItem(stack, { id: 'todo-1', title: 'Whole milk' });
  assert.deepEqual(stack.map((item) => item.id), ['todo-2', 'todo-3', 'todo-1']);
  assert.equal(stack[2].title, 'Whole milk');

  // Deduplicating by operationId updates entry when local ID changes
  stack = pushShoppingUndoItem(stack, { id: 'server-2', operationId: 'op-2', title: 'Eggs' });
  assert.deepEqual(stack.map((item) => item.id), ['todo-3', 'todo-1', 'server-2']);

  // Removal by ID string or object target
  const withoutTodo1 = removeShoppingUndoItem(stack, 'todo-1');
  assert.deepEqual(withoutTodo1.map((item) => item.id), ['todo-3', 'server-2']);
  const withoutOp2 = removeShoppingUndoItem(withoutTodo1, { operationId: 'op-2' });
  assert.deepEqual(withoutOp2.map((item) => item.id), ['todo-3']);

  // Cap trims oldest items
  let capped = [];
  for (let i = 1; i <= 12; i += 1) {
    capped = pushShoppingUndoItem(capped, { id: `todo-${i}`, title: `Item ${i}` });
  }
  assert.equal(capped.length, 10);
  assert.equal(capped[0].id, 'todo-3');
  assert.equal(capped[9].id, 'todo-12');
});

test('formatShoppingUndoSummary returns empty, single-item, and multi-item LIFO copy', () => {
  assert.equal(formatShoppingUndoSummary([]), null);

  assert.deepEqual(
    formatShoppingUndoSummary([{ id: 'todo-1', title: 'Milk' }]),
    {
      count: 1,
      latest: { id: 'todo-1', title: 'Milk' },
      headline: 'Marked Milk as bought',
      detail: '',
    },
  );

  assert.deepEqual(
    formatShoppingUndoSummary([
      { id: 'todo-1', title: 'Milk' },
      { id: 'todo-2', title: 'Eggs' },
      { id: 'todo-3', title: 'Bread' },
    ]),
    {
      count: 3,
      latest: { id: 'todo-3', title: 'Bread' },
      headline: 'Marked 3 items as bought',
      detail: 'Undo restores Bread',
    },
  );
});

test('findUndoTargetTodo resolves strictly by _id, operationId, or resolvedRowIdsByOperationId and never matches unrelated titles', () => {
  const todos = [
    { _id: 'todo-open', title: 'Milk', status: 'Open', updatedAt: '2026-12-16T12:00:00.000Z' },
    { _id: 'todo-reopened', title: 'Eggs', status: 'Open', updatedAt: '2026-12-16T12:05:00.000Z' },
    { _id: 'todo-old-done', title: 'Eggs', status: 'Done', completedAt: '2026-12-16T10:00:00.000Z' },
    { _id: 'todo-promoted-done', title: 'Oat Milk', status: 'Done', completedAt: '2026-12-16T11:30:00.000Z' },
    { _id: 'local-pending', _shoppingOperationId: 'op-bread', title: 'Bread', status: 'Done' },
  ];

  // Exact _id match for Done item
  assert.equal(findUndoTargetTodo(todos, { id: 'todo-old-done', title: 'Eggs' })?._id, 'todo-old-done');

  // Matches operationId while still pending projection
  assert.equal(
    findUndoTargetTodo(todos, { id: 'other-id', operationId: 'op-bread', title: 'Bread' })?._id,
    'local-pending',
  );

  // Resolves promoted server row via confirmed resolvedRowIdsByOperationId (Map and plain object)
  const resolvedMap = new Map([['op-oat', 'todo-promoted-done']]);
  assert.equal(
    findUndoTargetTodo(
      todos,
      { id: 'local-id-gone', operationId: 'op-oat', title: 'Oat Milk' },
      { resolvedRowIdsByOperationId: resolvedMap },
    )?._id,
    'todo-promoted-done',
  );
  assert.equal(
    findUndoTargetTodo(
      todos,
      { id: 'local-id-gone', operationId: 'op-oat', title: 'Oat Milk' },
      { resolvedRowIdsByOperationId: { 'op-oat': 'todo-promoted-done' } },
    )?._id,
    'todo-promoted-done',
  );

  // Never matches an unrelated historical Done item with the same title if the item was already reopened via shared update
  assert.equal(
    findUndoTargetTodo(todos, { id: 'todo-reopened', title: 'Eggs' }),
    null,
  );
  assert.equal(
    findUndoTargetTodo(
      todos,
      { id: 'local-pending-eggs', operationId: 'op-eggs-reopened', title: 'Eggs' },
      { resolvedRowIdsByOperationId: new Map([['op-eggs-reopened', 'todo-reopened']]) },
    ),
    null,
  );

  // Never matches an already Open item
  assert.equal(findUndoTargetTodo(todos, { id: 'todo-open', title: 'Milk' }), null);
});

