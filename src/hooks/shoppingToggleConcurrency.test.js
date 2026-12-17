import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { isOfflineTempId } from '../utils/offlineState.js';
import {
  createOfflineShoppingTodo,
  generateShoppingOperationId,
  planShoppingListAdds,
  sortTodos,
} from '../utils/shoppingListViewState.js';
import { enqueueCreate, enqueueDelete, enqueueUpdate } from '../utils/offlineQueue.js';
import { isLikelyNetworkError } from '../utils/connectivity.js';

const defer = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { resolve, promise };
};

const tick = () => new Promise(setImmediate);

const hookSource = (await readFile(new URL('./useShoppingListActions.js', import.meta.url), 'utf8'))
  .replace(/^import[\s\S]*?from ['"][^'"]+['"];\n/gm, '')
  .replace('export function ', 'function ');

function createStatefulHookRuntime({ initialTodos = [], online = true, onUpdate, durableCreates = { enabled: false } } = {}) {
  let todos = structuredClone(initialTodos);
  let offlineOnline = online;
  let todoError = '';
  let cache = {
    selectedProjectId: 'project-1',
    todosByProject: { 'project-1': structuredClone(initialTodos) },
    queue: [],
    lastSyncedAt: '',
  };
  const pushCalls = [];
  const stateSlots = [];
  const refSlots = [];
  let stateIndex = 0;
  let refIndex = 0;

  const useState = (initial) => {
    const idx = stateIndex++;
    if (!(idx in stateSlots)) {
      stateSlots[idx] = typeof initial === 'function' ? initial() : initial;
    }
    const setState = (updater) => {
      stateSlots[idx] = typeof updater === 'function' ? updater(stateSlots[idx]) : updater;
    };
    return [stateSlots[idx], setState];
  };

  const useRef = (initial) => {
    const idx = refIndex++;
    if (!(idx in refSlots)) {
      refSlots[idx] = { current: initial };
    }
    return refSlots[idx];
  };

  const useCallback = (fn) => fn;
  const useEffect = () => {};

  const supabase = {
    from(table) {
      assert.equal(table, 'manual_todos');
      const request = { patch: null, id: '' };
      const builder = {
        update(patch) {
          request.patch = structuredClone(patch);
          return builder;
        },
        eq(field, value) {
          if (field === 'id') request.id = value;
          return builder;
        },
        select() {
          return builder;
        },
        single() {
          return Promise.resolve().then(() => onUpdate(request));
        },
      };
      return builder;
    },
  };

  const renderActions = vm.runInNewContext(`${hookSource}\nuseShoppingListActions`, {
    useCallback,
    useEffect,
    useRef,
    useState,
    supabase,
    isLikelyNetworkError,
    isOfflineTempId,
    enqueueCreate,
    enqueueDelete,
    enqueueUpdate,
    notifyShoppingListSubscribers: async (payload) => {
      pushCalls.push(structuredClone(payload));
    },
    generateShoppingOperationId,
    planShoppingListAdds,
    isFreshTimestamp: () => true,
    isMissingShoppingUpsertRpcError: () => false,
    upsertShoppingListItem: async () => ({ data: null, error: null }),
  });

  const render = () => {
    stateIndex = 0;
    refIndex = 0;
    return renderActions({
      currentUserId: 'user-1',
      isOnline: offlineOnline,
      selectedProject: { id: 'project-1' },
      todos,
      setTodos: (next) => {
        todos = typeof next === 'function' ? next(todos) : next;
      },
      setTodoError: (msg) => {
        todoError = msg;
      },
      loadShoppingOfflineState: () => structuredClone(cache),
      persistOfflineState: (next) => {
        cache = structuredClone(next);
      },
      sortTodos,
      mergeTodosById: (prev, incoming) => [...prev, ...incoming],
      createOfflineShoppingTodo,
      isMissingSchemaFieldError: () => false,
      legacyManualTodoSelect: 'id,project_id,title,status,created_at,updated_at,completed_at',
      lastSyncedAt: cache.lastSyncedAt,
      mapManualTodoRow: (row) => ({
        _id: row.id,
        projectId: row.project_id,
        title: row.title,
        status: row.status,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        completedAt: row.completed_at,
        quantityValue: row.quantity_value ?? null,
        quantityUnit: row.quantity_unit || '',
        sourceType: '',
        sourceBatchId: null,
        meta: {},
      }),
      manualTodoSelect: 'id,project_id,title,status,created_at,updated_at,completed_at',
      shoppingExtraFields: [],
      durableCreates,
      beginTodoMutation: () => () => {},
    });
  };

  return {
    render,
    setOnline: (value) => { offlineOnline = value; },
    getTodos: () => structuredClone(todos),
    getCache: () => structuredClone(cache),
    getPushCalls: () => structuredClone(pushCalls),
    getTodoError: () => todoError,
  };
}

const makeTodo = (id, title, createdAt) => ({
  _id: id,
  projectId: 'project-1',
  title,
  status: 'Open',
  createdAt,
  updatedAt: createdAt,
  completedAt: null,
  quantityValue: null,
  quantityUnit: '',
  sourceType: '',
  sourceBatchId: null,
  meta: {},
});

test('rapidly toggling 3 distinct groceries completes all 3 concurrently without clobbering optimistic or saved state', async () => {
  const gates = {
    'todo-1': defer(),
    'todo-2': defer(),
    'todo-3': defer(),
  };
  const initialTodos = [
    makeTodo('todo-1', 'Milk', '2026-12-16T10:03:00.000Z'),
    makeTodo('todo-2', 'Eggs', '2026-12-16T10:02:00.000Z'),
    makeTodo('todo-3', 'Bread', '2026-12-16T10:01:00.000Z'),
  ];
  const titlesById = new Map(initialTodos.map((t) => [t._id, t]));

  const harness = createStatefulHookRuntime({
    initialTodos,
    onUpdate: async (req) => {
      await gates[req.id].promise;
      const item = titlesById.get(req.id);
      return {
        data: {
          id: item._id,
          project_id: item.projectId,
          title: item.title,
          status: req.patch.status,
          created_at: item.createdAt,
          updated_at: req.patch.updated_at,
          completed_at: req.patch.completed_at,
        },
        error: null,
      };
    },
  });

  const actions = harness.render();
  const p1 = actions.toggleTodoStatus(initialTodos[0]);
  const p2 = actions.toggleTodoStatus(initialTodos[1]);
  const p3 = actions.toggleTodoStatus(initialTodos[2]);

  // Optimistically all 3 are immediately Done without waiting for any server response.
  assert.deepEqual(
    harness.getTodos().map((t) => [t._id, t.status]),
    [
      ['todo-1', 'Done'],
      ['todo-2', 'Done'],
      ['todo-3', 'Done'],
    ],
  );
  const savingState = harness.render();
  assert.deepEqual({ ...savingState.savingTodoActionsById }, {
    'todo-1': 'complete',
    'todo-2': 'complete',
    'todo-3': 'complete',
  });

  // Settle out of order (Bread first, then Milk, then Eggs).
  gates['todo-3'].resolve();
  gates['todo-1'].resolve();
  gates['todo-2'].resolve();

  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(r3.ok, true);
  assert.deepEqual(
    harness.getTodos().map((t) => [t._id, t.status]),
    [
      ['todo-1', 'Done'],
      ['todo-2', 'Done'],
      ['todo-3', 'Done'],
    ],
  );
  assert.deepEqual({ ...harness.render().savingTodoActionsById }, {});
  assert.equal(harness.getPushCalls().length, 3);
});

test('single-item server failure reverts only that item while keeping sibling concurrent check-offs Done', async () => {
  const gates = {
    'todo-1': defer(),
    'todo-2': defer(),
  };
  const initialTodos = [
    makeTodo('todo-1', 'Milk', '2026-12-16T10:02:00.000Z'),
    makeTodo('todo-2', 'Eggs', '2026-12-16T10:01:00.000Z'),
  ];
  const byId = new Map(initialTodos.map((t) => [t._id, t]));

  const harness = createStatefulHookRuntime({
    initialTodos,
    onUpdate: async (req) => {
      await gates[req.id].promise;
      if (req.id === 'todo-1') {
        return { data: null, error: { message: 'Simulated save error' } };
      }
      const item = byId.get(req.id);
      return {
        data: {
          id: item._id,
          project_id: item.projectId,
          title: item.title,
          status: req.patch.status,
          created_at: item.createdAt,
          updated_at: req.patch.updated_at,
          completed_at: req.patch.completed_at,
        },
        error: null,
      };
    },
  });

  const actions = harness.render();
  const p1 = actions.toggleTodoStatus(initialTodos[0]);
  const p2 = actions.toggleTodoStatus(initialTodos[1]);

  gates['todo-2'].resolve();
  gates['todo-1'].resolve();

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.ok, false);
  assert.equal(r1.message, 'Simulated save error');
  assert.equal(r2.ok, true);

  assert.deepEqual(
    harness.getTodos().map((t) => [t._id, t.status]),
    [
      ['todo-1', 'Open'],
      ['todo-2', 'Done'],
    ],
  );
  const afterState = harness.render();
  assert.deepEqual({ ...afterState.failedTodosById }, { 'todo-1': 'Simulated save error' });
  assert.equal(afterState.failedTodoId, 'todo-1');
  assert.equal(afterState.failedTodoMessage, 'Simulated save error');
});

test('rapid Done then immediate Undo on the same item serializes DB writes and suppresses stale Done response and push alert', async () => {
  const firstRequestGate = defer();
  const requests = [];
  const initialTodos = [
    makeTodo('todo-milk', 'Milk', '2026-12-16T10:01:00.000Z'),
  ];

  const harness = createStatefulHookRuntime({
    initialTodos,
    onUpdate: async (req) => {
      requests.push(req.patch.status);
      if (requests.length === 1) {
        await firstRequestGate.promise;
      }
      return {
        data: {
          id: 'todo-milk',
          project_id: 'project-1',
          title: 'Milk',
          status: req.patch.status,
          created_at: initialTodos[0].createdAt,
          updated_at: req.patch.updated_at,
          completed_at: req.patch.completed_at,
        },
        error: null,
      };
    },
  });

  // 1. Mark Milk as Done
  const donePromise = harness.render().toggleTodoStatus(initialTodos[0]);
  await tick();
  assert.deepEqual(requests, ['Done']);
  assert.equal(harness.getTodos()[0].status, 'Done');

  // 2. Immediately click Undo while the Done request is still in flight
  const currentMilkDone = harness.getTodos()[0];
  const undoPromise = harness.render().toggleTodoStatus(currentMilkDone);
  await tick();

  // Second DB write must wait behind the in-flight first request so the server ends in 'Open'.
  assert.deepEqual(requests, ['Done']);
  assert.equal(harness.getTodos()[0].status, 'Open');

  firstRequestGate.resolve();
  const [doneResult, undoResult] = await Promise.all([donePromise, undoPromise]);

  assert.deepEqual(requests, ['Done', 'Open']);
  assert.equal(doneResult.stale, true);
  assert.equal(doneResult.ok, false);
  assert.equal(undoResult.ok, true);
  assert.equal(undoResult.status, 'Open');
  assert.equal(harness.getTodos()[0].status, 'Open');
  assert.equal(harness.getPushCalls().length, 0, 'Superseded Done must not send bought notification');
  assert.deepEqual({ ...harness.render().savingTodoActionsById }, {});
});

test('rapid offline check-offs preserve all updated todos and queued patches without overwriting earlier taps', async () => {
  const initialTodos = [
    makeTodo('todo-1', 'Milk', '2026-12-16T10:03:00.000Z'),
    makeTodo('todo-2', 'Eggs', '2026-12-16T10:02:00.000Z'),
    makeTodo('todo-3', 'Bread', '2026-12-16T10:01:00.000Z'),
  ];

  const harness = createStatefulHookRuntime({
    initialTodos,
    online: false,
    onUpdate: async () => {
      throw new Error('Offline mode must not hit Supabase');
    },
  });

  const actions = harness.render();
  const r1 = await actions.toggleTodoStatus(initialTodos[0]);
  const r2 = await actions.toggleTodoStatus(initialTodos[1]);
  const r3 = await actions.toggleTodoStatus(initialTodos[2]);

  assert.equal(r1.ok && r1.queued, true);
  assert.equal(r2.ok && r2.queued, true);
  assert.equal(r3.ok && r3.queued, true);

  assert.deepEqual(
    harness.getTodos().map((t) => [t._id, t.status]),
    [
      ['todo-1', 'Done'],
      ['todo-2', 'Done'],
      ['todo-3', 'Done'],
    ],
  );

  const cache = harness.getCache();
  assert.deepEqual(
    cache.todosByProject['project-1'].map((t) => [t._id, t.status]),
    [
      ['todo-1', 'Done'],
      ['todo-2', 'Done'],
      ['todo-3', 'Done'],
    ],
  );
  assert.deepEqual(
    cache.queue.map((op) => [op.kind, op.targetId, op.patch.status]),
    [
      ['update', 'todo-1', 'Done'],
      ['update', 'todo-2', 'Done'],
      ['update', 'todo-3', 'Done'],
    ],
  );
});

test('durable pending item toggle tracks saving state, suppresses duplicate in-flight taps, and surfaces failure cleanly', async () => {
  const editCalls = [];
  let gate = defer();
  let nextResult = { ok: true, queued: true };

  const pendingTodo = {
    _id: 'local-pending-oats',
    projectId: 'project-1',
    title: 'Oats',
    status: 'Open',
    _shoppingOperationId: 'op-oats',
    _shoppingRevision: '0',
    quantityValue: 1,
    quantityUnit: 'bag',
    sourceType: '',
    sourceBatchId: null,
    meta: {},
  };

  const harness = createStatefulHookRuntime({
    initialTodos: [],
    durableCreates: {
      enabled: true,
      edit: async (todo, patch) => {
        editCalls.push({ id: todo._id, patch });
        await gate.promise;
        return nextResult;
      },
    },
    onUpdate: async () => {
      throw new Error('Durable edit must not hit ordinary manual_todos update');
    },
  });

  // 1. Start completing a durable pending grocery
  let settled = false;
  const firstPromise = harness.render().toggleTodoStatus(pendingTodo).then((res) => {
    settled = true;
    return res;
  });
  await tick();

  assert.equal(settled, false, 'Durable completion must stay pending until durableCreates.edit resolves');
  assert.equal(editCalls.length, 1);
  assert.deepEqual({ ...harness.render().savingTodoActionsById }, { 'local-pending-oats': 'complete' });

  // 2. Duplicate same-direction click while in-flight is suppressed cleanly
  const dupResult = await harness.render().toggleTodoStatus(pendingTodo);
  assert.equal(dupResult.duplicate, true);
  assert.equal(dupResult.ok, true);
  assert.equal(editCalls.length, 1);

  gate.resolve();
  const firstResult = await firstPromise;
  assert.equal(firstResult.ok, true);
  assert.equal(firstResult.status, 'Done');
  assert.deepEqual({ ...harness.render().savingTodoActionsById }, {});

  // 3. Durable failure sets failedTodosById and clears saving state
  gate = defer();
  nextResult = { ok: false, message: 'Conflict during durable save' };
  const failPromise = harness.render().toggleTodoStatus(pendingTodo);
  await tick();
  assert.deepEqual({ ...harness.render().savingTodoActionsById }, { 'local-pending-oats': 'complete' });
  gate.resolve();
  const failResult = await failPromise;
  assert.equal(failResult.ok, false);
  assert.equal(failResult.message, 'Conflict during durable save');
  assert.deepEqual({ ...harness.render().savingTodoActionsById }, {});
  assert.deepEqual({ ...harness.render().failedTodosById }, { 'local-pending-oats': 'Conflict during durable save' });
});

