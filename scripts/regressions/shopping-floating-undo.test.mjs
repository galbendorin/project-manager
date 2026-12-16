import test from 'node:test';
import assert from 'node:assert/strict';
import { React, act, create, mockTransport, sourceModules } from './react-source-runtime.mjs';

const textContent = (node) => {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node || !Array.isArray(node.children)) return '';
  return node.children.map(textContent).join('');
};

async function loadUndoBar() {
  const transport = mockTransport(() => {
    throw new Error('ShoppingListUndoBar must not call Supabase directly');
  });
  const load = await sourceModules(transport, {
    window: {
      setTimeout,
      clearTimeout,
    },
  });
  return (await load('src/components/ShoppingListUndoBar.jsx')).default;
}

test('ShoppingListUndoBar renders empty, single-item, multi-item LIFO, sync-button offset, and truncated long titles', async () => {
  const ShoppingListUndoBar = await loadUndoBar();

  let root;
  let undoCount = 0;
  let dismissCount = 0;
  const renderWith = async (props) => {
    await act(async () => {
      const element = React.createElement(ShoppingListUndoBar, {
        onUndo: () => { undoCount += 1; },
        onDismiss: () => { dismissCount += 1; },
        ...props,
      });
      if (root) root.update(element);
      else root = create(element);
    });
  };

  try {
    // 1. Empty state renders nothing
    await renderWith({ items: [] });
    assert.equal(root.toJSON(), null);

    // 2. Single item state
    await renderWith({
      items: [{ id: 't-1', title: 'Milk' }],
      offsetForSyncButton: false,
    });
    const bar1 = root.root.find((node) => node.props['data-shopping-undo-bar'] === 'true');
    assert.ok(bar1);
    assert.ok(textContent(bar1).includes('Marked Milk as bought'));
    const undoBtn1 = root.root.find((node) => node.type === 'button' && node.props['aria-label'] === 'Undo marking Milk as bought');
    assert.ok(undoBtn1);
    assert.ok(undoBtn1.props.className.includes('min-h-[44px]'));
    const wrapper1 = root.toJSON();
    assert.ok(wrapper1.props.className.includes('bottom-[calc(env(safe-area-inset-bottom,0px)+16px)]'));

    await act(async () => { undoBtn1.props.onClick(); });
    assert.equal(undoCount, 1);

    // 3. Multi-item LIFO stack + MobileSyncCenter offset
    await renderWith({
      items: [
        { id: 't-1', title: 'Milk' },
        { id: 't-2', title: 'Eggs' },
        { id: 't-3', title: 'Bread' },
      ],
      offsetForSyncButton: true,
    });
    const wrapperMulti = root.toJSON();
    assert.ok(wrapperMulti.props.className.includes('bottom-36'));
    const barMulti = root.root.find((node) => node.props['data-shopping-undo-bar'] === 'true');
    const multiText = textContent(barMulti);
    assert.ok(multiText.includes('Marked 3 items as bought'));
    assert.ok(multiText.includes('Undo restores Bread'));

    const dismissBtn = root.root.find((node) => node.type === 'button' && node.props['aria-label'] === 'Dismiss');
    assert.ok(dismissBtn.props.className.includes('h-[44px]'));
    assert.ok(dismissBtn.props.className.includes('w-[44px]'));
    await act(async () => { dismissBtn.props.onClick(); });
    assert.equal(dismissCount, 1);

    // 4. Long unbroken 190-character title truncates inside flex container
    const longTitle = 'SuperLongUnbrokenOrganicLactoseFreeGroceryIngredientName'.repeat(4);
    await renderWith({ items: [{ id: 't-long', title: longTitle }] });
    const barLong = root.root.find((node) => node.props['data-shopping-undo-bar'] === 'true');
    const textCol = barLong.findAll((node) => node.type === 'div' && String(node.props.className || '').includes('min-w-0 flex-1'))[0];
    assert.ok(textCol, 'Text container must shrink within flex bar using min-w-0 flex-1');
    const headline = textCol.findAll((node) => node.type === 'p')[0];
    assert.ok(String(headline.props.className || '').includes('truncate'));
    assert.ok(textContent(headline).includes(longTitle));
  } finally {
    if (root) {
      await act(async () => { root.unmount(); });
    }
  }
});

test('durable pending completion defers Undo until committed and resolves promoted identity without title matching', async (t) => {
  const { readFile } = await import('node:fs/promises');
  const vm = await import('node:vm');
  const { IDBFactory } = await import('fake-indexeddb');
  const { createShoppingCreateJournal } = await import('../../src/utils/shoppingCreateJournal.js');
  const { createShoppingCreateWorkspace, projectShoppingCreates, shoppingCreateErrorMessage, shoppingCreatePendingState } = await import('../../src/utils/shoppingCreateWorkspace.js');
  const { shoppingCreateProgress } = await import('../../src/utils/shoppingCreateOperation.js');
  const { createShoppingInputBatches } = await import('../../src/utils/shoppingInputBatches.js');
  const { memoryStorage } = await import('../investigations/shopping-input-test-fixture.mjs');
  const viewState = await import('../../src/utils/shoppingListViewState.js');

  const ShoppingListUndoBar = await loadUndoBar();
  const durableHookSrc = (await readFile(new URL('../../src/hooks/useShoppingDurableCreates.js', import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*?from ['"][^'"]+['"];\n/gm, '')
    .replace(/import\.meta\.env/g, '{}')
    .replace('export function ', 'function ');
  const actionsHookSrc = (await readFile(new URL('../../src/hooks/useShoppingListActions.js', import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*?from ['"][^'"]+['"];\n/gm, '')
    .replace('export function ', 'function ');

  const rowId = 'server-row-oats';
  let serverRows = [];
  const receipts = new Map();
  const intents = new Map();
  let online = false;
  let editGate = null;
  let baseTodos = [];
  let workspaceOnChange = () => {};

  const transport = {
    async readProject() {
      return structuredClone(serverRows);
    },
    async rpc(name, args) {
      if (name === 'apply_shopping_list_add_v3') {
        let receipt = receipts.get(args.target_operation_id);
        if (!receipt) {
          const row = {
            id: rowId,
            project_id: 'project-1',
            title: args.target_title,
            status: 'Open',
            quantity_value: args.target_quantity_value,
            quantity_unit: args.target_quantity_unit,
            source_type: '',
            meta: {},
            created_at: '2026-12-16T10:00:00.000Z',
            updated_at: '2026-12-16T10:00:00.000Z',
          };
          serverRows = [row];
          receipt = {
            outcome: 'applied',
            operation_id: args.target_operation_id,
            project_id: 'project-1',
            user_id: 'user-1',
            confirmed_revision: '0',
            row_exists: true,
            current_item: structuredClone(row),
            contribution: { kind: 'inserted', row_id: row.id, revision: '1', before: null, after: structuredClone(row) },
          };
          receipts.set(args.target_operation_id, receipt);
        }
        return { data: structuredClone(receipt), error: null };
      }
      if (name === 'reconcile_shopping_contribution_v1') {
        if (intents.has(args.target_intent_id)) {
          return { data: structuredClone(intents.get(args.target_intent_id)), error: null };
        }
        const receipt = receipts.get(args.target_operation_id);
        const updated = {
          ...receipt.current_item,
          title: args.target_title,
          status: args.target_status,
          updated_at: '2026-12-16T10:01:00.000Z',
        };
        serverRows = [updated];
        const result = {
          outcome: 'applied',
          operation_id: args.target_operation_id,
          desired_revision: args.target_desired_revision,
          confirmed_revision: args.target_desired_revision,
          latest_received_revision: args.target_desired_revision,
          replayed: false,
          contribution: { kind: 'inserted', row_id: updated.id, revision: args.target_desired_revision, before: null, after: structuredClone(updated) },
          affected_items: [structuredClone(updated)],
          removed_row_ids: [],
        };
        intents.set(args.target_intent_id, result);
        return { data: structuredClone(result), error: null };
      }
      throw new Error(`Unexpected RPC ${name}`);
    },
  };

  const journal = createShoppingCreateJournal({ userId: 'user-1', getCurrentUserId: () => 'user-1', indexedDB: new IDBFactory() });
  const batchStorage = memoryStorage();
  const baseWorkspace = createShoppingCreateWorkspace({
    journal,
    transport,
    getCurrentUserId: () => 'user-1',
    getSelectedProjectId: () => 'project-1',
    isOnline: () => online,
    onChange: (next) => { workspaceOnChange(next); },
    onRefresh: (_pid, rows) => {
      baseTodos = viewState.sortTodos(rows.map((r) => ({
        _id: r.id,
        projectId: r.project_id,
        title: r.title,
        status: r.status,
        quantityValue: r.quantity_value ?? null,
        quantityUnit: r.quantity_unit || '',
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })));
    },
    inputBatches: createShoppingInputBatches({ userId: 'user-1', getCurrentUserId: () => 'user-1', storage: () => batchStorage }),
  });
  const workspace = {
    ...baseWorkspace,
    edit: async (todo, patch) => {
      if (editGate) await editGate.promise;
      return baseWorkspace.edit(todo, patch);
    },
  };
  t.after(() => workspace.close());

  const makeDurableHook = vm.runInNewContext(`${durableHookSrc}\nuseShoppingDurableCreates`, {
    useCallback: React.useCallback,
    useEffect: React.useEffect,
    useMemo: React.useMemo,
    useRef: React.useRef,
    useState: React.useState,
    AbortController,
    window: { addEventListener() {}, removeEventListener() {} },
    BroadcastChannel: undefined,
    supabase: { auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) } },
    createShoppingCreateJournal: () => journal,
    createShoppingSessionTransport: () => transport,
    shoppingCreateProgress,
    createShoppingCreateWorkspace: (opts) => {
      workspaceOnChange = opts.onChange;
      return workspace;
    },
    projectShoppingCreates,
    shoppingCreateErrorMessage,
    shoppingCreatePendingState,
    applyShoppingQueueToTodos: viewState.applyShoppingQueueToTodos,
    loadShoppingOfflineState: () => ({ todosByProject: {}, queue: [] }),
    sortTodos: viewState.sortTodos,
    mapManualTodoRow: (r) => r,
  });

  const makeActionsHook = vm.runInNewContext(`${actionsHookSrc}\nuseShoppingListActions`, {
    useCallback: React.useCallback,
    useEffect: React.useEffect,
    useRef: React.useRef,
    useState: React.useState,
    supabase: { from: () => { throw new Error('Expected durable path'); } },
    isLikelyNetworkError: () => false,
    isOfflineTempId: (id) => String(id).startsWith('offline-'),
    enqueueCreate: (q) => q,
    enqueueDelete: (q) => q,
    enqueueUpdate: (q) => q,
    notifyShoppingListSubscribers: async () => {},
    generateShoppingOperationId: () => 'op-generated',
    planShoppingListAdds: viewState.planShoppingListAdds,
    isFreshTimestamp: () => true,
    isMissingShoppingUpsertRpcError: () => false,
    upsertShoppingListItem: async () => ({ data: null, error: null }),
  });

  let exposed = null;
  let root = null;
  const Harness = () => {
    const [undoItems, setUndoItems] = React.useState([]);
    const durable = makeDurableHook({
      currentUserId: 'user-1',
      isOnline: online,
      enabled: true,
      selectedProjectId: 'project-1',
      baseTodos,
      setTodos: (next) => { baseTodos = typeof next === 'function' ? next(baseTodos) : next; },
      persistOfflineState: () => {},
      beginTodoRefresh: () => () => true,
    });
    const actions = makeActionsHook({
      currentUserId: 'user-1',
      isOnline: online,
      selectedProject: { id: 'project-1' },
      todos: durable.todos,
      setTodos: () => {},
      setTodoError: () => {},
      loadShoppingOfflineState: () => ({ todosByProject: {}, queue: [] }),
      persistOfflineState: () => {},
      sortTodos: viewState.sortTodos,
      mergeTodosById: viewState.mergeTodosById,
      createOfflineShoppingTodo: viewState.createOfflineShoppingTodo,
      isMissingSchemaFieldError: () => false,
      legacyManualTodoSelect: '',
      lastSyncedAt: '',
      mapManualTodoRow: (r) => r,
      manualTodoSelect: '',
      shoppingExtraFields: [],
      durableCreates: durable,
      beginTodoMutation: () => () => {},
    });

    const handleToggleTodo = async (todo) => {
      const isDurablePending = Boolean(todo._shoppingOperationId);
      const result = await actions.toggleTodoStatus(todo);
      if (isDurablePending && result?.ok && !result.duplicate) {
        const operationId = todo._shoppingOperationId;
        const promotedId = durable.resolvedRowIdsByOperationId?.get?.(operationId);
        setUndoItems((prev) => viewState.pushShoppingUndoItem(prev, {
          id: promotedId || todo._id,
          operationId,
          title: todo.title,
        }));
      }
      return result;
    };

    const handleUndo = () => {
      const latest = undoItems[undoItems.length - 1];
      if (!latest) return;
      setUndoItems((prev) => prev.slice(0, -1));
      const target = viewState.findUndoTargetTodo(durable.todos, latest, {
        resolvedRowIdsByOperationId: durable.resolvedRowIdsByOperationId,
      });
      if (target) void actions.toggleTodoStatus(target);
    };

    exposed = { durable, actions, undoItems, handleToggleTodo, handleUndo };
    return React.createElement(ShoppingListUndoBar, {
      items: undoItems,
      onUndo: handleUndo,
      onDismiss: () => setUndoItems([]),
    });
  };

  await act(async () => {
    root = create(React.createElement(Harness));
  });
  t.after(async () => {
    await act(async () => { root.unmount(); });
  });

  for (let i = 0; i < 40 && !exposed.durable.ready; i += 1) {
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  }
  assert.equal(exposed.durable.ready, true);

  await act(async () => {
    await exposed.durable.add([{ title: 'Oat Milk', quantityValue: 1, quantityUnit: 'carton' }]);
  });
  for (let i = 0; i < 40 && exposed.durable.todos.length === 0; i += 1) {
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  }
  const pendingTodo = exposed.durable.todos[0];
  const operationId = pendingTodo._shoppingOperationId;
  assert.ok(operationId);

  // Hold durable edit in flight: Undo bar must NOT show a no-op entry before commit completes
  let releaseEdit;
  editGate = { promise: new Promise((resolve) => { releaseEdit = resolve; }) };
  let togglePromise;
  await act(async () => {
    togglePromise = exposed.handleToggleTodo(pendingTodo);
  });
  assert.equal(root.root.findAll((node) => node.props['data-shopping-undo-bar'] === 'true').length, 0);

  await act(async () => {
    releaseEdit();
    await togglePromise;
  });
  for (let i = 0; i < 40 && exposed.durable.todos[0]?.status !== 'Done'; i += 1) {
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  }
  assert.equal(exposed.durable.todos[0].status, 'Done');
  const bar = root.root.find((node) => node.props['data-shopping-undo-bar'] === 'true');
  assert.ok(textContent(bar).includes('Marked Oat Milk as bought'));

  // Clicking Undo now reopens the committed pending durable grocery cleanly
  await act(async () => {
    const undoBtn = bar.find((node) => node.type === 'button' && node.props['aria-label'] === 'Undo marking Oat Milk as bought');
    undoBtn.props.onClick();
  });
  for (let i = 0; i < 40 && exposed.durable.todos[0]?.status !== 'Open'; i += 1) {
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  }
  assert.equal(exposed.durable.todos[0].status, 'Open');

  // Mark bought again and promote online -> resolvedRowIdsByOperationId maps operationId -> rowId
  await act(async () => {
    await exposed.handleToggleTodo(exposed.durable.todos[0]);
  });
  online = true;
  editGate = null;
  await act(async () => {
    root.update(React.createElement(Harness, { step: 'online' }));
  });
  await act(async () => {
    await exposed.durable.retry();
  });
  for (let i = 0; i < 50 && !exposed.durable.resolvedRowIdsByOperationId.get(operationId); i += 1) {
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  }
  assert.equal(exposed.durable.resolvedRowIdsByOperationId.get(operationId), rowId);

  // If shared update reopened server row while an older Done item has same title, findUndoTargetTodo returns null
  const withHistoricalSameTitle = [
    { _id: 'historical-oat', title: 'Oat Milk', status: 'Done', completedAt: '2026-12-01T10:00:00.000Z' },
    { _id: rowId, title: 'Oat Milk', status: 'Open', updatedAt: '2026-12-16T10:05:00.000Z' },
  ];
  assert.equal(
    viewState.findUndoTargetTodo(
      withHistoricalSameTitle,
      { id: pendingTodo._id, operationId, title: 'Oat Milk' },
      { resolvedRowIdsByOperationId: exposed.durable.resolvedRowIdsByOperationId },
    ),
    null,
  );
});

