import test from 'node:test';
import assert from 'node:assert/strict';
import { React, act, create, mockTransport, sourceModules } from './react-source-runtime.mjs';

const textContent = (node) => {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node || !Array.isArray(node.children)) return '';
  return node.children.map(textContent).join('');
};

const findAll = (root, predicate) => {
  const out = [];
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (predicate(node)) out.push(node);
    if (Array.isArray(node.children)) node.children.forEach(visit);
  };
  visit(root);
  return out;
};

function createFakeLifeTransport(userId = 'user-1') {
  let seq = 1;
  const stores = {
    life_profiles: [],
    life_pillars: [],
    life_goals: [],
    life_task_links: [],
    projects: [{ id: 'proj-work', user_id: userId, name: 'Client Alpha' }],
    manual_todos: [],
  };

  const applyFilters = (rows, filters = []) => rows.filter((row) => filters.every((f) => {
    if (f.method === 'eq') return row[f.args[0]] === f.args[1];
    if (f.method === 'is') return (row[f.args[0]] ?? null) === f.args[1];
    return true;
  }));

  const transport = mockTransport((req) => {
    const store = stores[req.table] || [];
    let rows = [];
    let total;
    if (req.operation === 'insert') {
      const list = Array.isArray(req.payload) ? req.payload : [req.payload];
      rows = list.map((item) => {
        const row = {
          id: item.id || `id-${seq++}`,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          archived_at: null,
          completed_at: null,
          ...item,
        };
        store.push(row);
        return { ...row };
      });
    } else if (req.operation === 'upsert') {
      const existing = store.find((row) => row.user_id === req.payload.user_id);
      if (existing) {
        Object.assign(existing, req.payload);
        rows = [{ ...existing }];
      } else {
        const row = {
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          kaizen_lanes: ['Planned', 'Ball on my side', 'Waiting on others', 'Today'],
          ...req.payload,
        };
        store.push(row);
        rows = [{ ...row }];
      }
    } else if (req.operation === 'update') {
      const matched = applyFilters(store, req.filters);
      matched.forEach((row) => Object.assign(row, req.payload));
      rows = matched.map((r) => ({ ...r }));
    } else if (req.operation === 'delete') {
      const matched = new Set(applyFilters(store, req.filters));
      stores[req.table] = store.filter((row) => !matched.has(row));
      rows = [...matched];
    } else {
      const matched = applyFilters(store, req.filters).map((r) => ({ ...r }));
      total = matched.length;
      rows = Array.isArray(req.range) ? matched.slice(req.range[0], req.range[1] + 1) : matched;
    }

    if (req.single) {
      return { data: rows[0] || null, error: null };
    }
    return { data: rows, ...(total !== undefined ? { count: total } : {}), error: null };
  });
  transport.stores = stores;
  return transport;
}

const flush = async () => {
  await act(async () => { await Promise.resolve(); });
  await act(async () => { await Promise.resolve(); });
};

test('TaskLifePillarBadge renders valid pillar pill and hides when missing or invalid', async () => {
  const load = await sourceModules(createFakeLifeTransport());
  const Badge = (await load('src/components/TaskLifePillarBadge.jsx')).default;

  const valid = create(React.createElement(Badge, {
    todo: { meta: { lifePillarId: 'p1', lifePillarName: 'Health', lifePillarColor: '#10b981' } },
  }));
  assert.match(textContent(valid.toJSON()), /Health/);

  const missing = create(React.createElement(Badge, { todo: { meta: {} } }));
  assert.equal(missing.toJSON(), null);

  const badColor = create(React.createElement(Badge, {
    todo: { meta: { lifePillarName: 'Health', lifePillarColor: 'invalid' } },
  }));
  assert.equal(badColor.toJSON(), null);
});

test('LifePlanView seeds starter pillars, saves mission, creates and completes monthly task, and displays Yearly Done Wall', async () => {
  const transport = createFakeLifeTransport('user-1');
  const load = await sourceModules(transport, {
    window: { setTimeout, clearTimeout },
  });
  const LifePlanView = (await load('src/components/LifePlanView.jsx')).default;

  let root;
  await act(async () => {
    root = create(React.createElement(LifePlanView, { currentUserId: 'user-1', onGoToProjects: () => {} }));
  });
  await flush();

  // Empty state renders Load starter life pillars
  assert.match(textContent(root.toJSON()), /Start your Life Plan board/);
  const loadStartersBtn = findAll(root.toJSON(), (n) => n.type === 'button' && textContent(n) === 'Load starter life pillars')[0];
  assert.ok(loadStartersBtn);

  await act(async () => {
    await loadStartersBtn.props.onClick();
  });
  await flush();
  assert.match(textContent(root.toJSON()), /Health/);
  assert.match(textContent(root.toJSON()), /Family/);

  // Edit & save Mission / Deviza
  const editMissionBtn = findAll(root.toJSON(), (n) => n.type === 'button' && textContent(n) === 'Set mission')[0];
  await act(async () => { editMissionBtn.props.onClick(); });
  const missionInput = findAll(root.toJSON(), (n) => n.type === 'textarea' && n.props['aria-label'] === 'Mission statement')[0];
  await act(async () => { missionInput.props.onChange({ target: { value: 'Live with purpose and calm' } }); });
  const missionForm = findAll(root.toJSON(), (n) => n.type === 'form')[0];
  await act(async () => { await missionForm.props.onSubmit({ preventDefault: () => {} }); });
  await flush();
  assert.match(textContent(root.toJSON()), /Live with purpose and calm/);

  // Switch to Monthly Plan
  const monthlyTab = findAll(root.toJSON(), (n) => n.type === 'button' && textContent(n) === 'Monthly Plan')[0];
  await act(async () => { monthlyTab.props.onClick(); });
  await flush();
  assert.match(textContent(root.toJSON()), /monthly pillars covered/);

  // Add task to Health pillar
  const addTaskBtn = findAll(root.toJSON(), (n) => n.type === 'button' && textContent(n) === '+ Add task')[0];
  await act(async () => { addTaskBtn.props.onClick(); });
  const taskInput = findAll(root.toJSON(), (n) => n.type === 'input' && n.props['aria-label'] === 'New task for Health')[0];
  await act(async () => { taskInput.props.onChange({ target: { value: 'Book annual health check' } }); });
  const addForm = findAll(root.toJSON(), (n) => n.type === 'form')[0];
  await act(async () => { await addForm.props.onSubmit({ preventDefault: () => {} }); });
  await flush();

  assert.match(textContent(root.toJSON()), /Book annual health check/);
  assert.equal(transport.stores.manual_todos.length, 1);
  assert.equal(transport.stores.manual_todos[0].meta.lifePillarName, 'Health');
  assert.equal(transport.stores.life_task_links.length, 1);

  // Mark task complete
  const completeBtn = findAll(root.toJSON(), (n) => n.type === 'button' && n.props['aria-label'] === 'Complete Book annual health check')[0];
  assert.ok(completeBtn);
  await act(async () => { await completeBtn.props.onClick(); });
  await flush();
  assert.equal(transport.stores.manual_todos[0].status, 'Done');

  // Switch to Yearly Done Wall and verify accomplishment + life balance bar
  const doneTab = findAll(root.toJSON(), (n) => n.type === 'button' && textContent(n) === 'Yearly Done Wall')[0];
  await act(async () => { doneTab.props.onClick(); });
  await flush();
  const doneText = textContent(root.toJSON());
  assert.match(doneText, /Done Wall/);
  assert.match(doneText, /Life balance by pillar/);
  assert.match(doneText, /Book annual health check/);
  assert.match(doneText, /Health/);
});

test('LifePlanView paginates manual_todos past 500 rows so older linked active and done tasks remain visible', async () => {
  const userId = 'user-1';
  const transport = createFakeLifeTransport(userId);
  const now = new Date();
  const planYear = now.getFullYear();
  const planMonth = now.getMonth() + 1;
  const completedAt = now.toISOString();

  transport.stores.life_pillars.push({
    id: 'pillar-health',
    user_id: userId,
    name: 'Health',
    why_statement: 'Stay energetic',
    color: '#10b981',
    cadence: 'monthly',
    linked_project_id: 'proj-work',
    sort_order: 0,
    archived_at: null,
    created_at: completedAt,
    updated_at: completedAt,
  });

  // Seed 548 newer filler rows first so linked tasks sit on page 2 ([500, 999]).
  for (let i = 0; i < 548; i += 1) {
    transport.stores.manual_todos.push({
      id: `filler-${i}`,
      user_id: userId,
      project_id: 'proj-work',
      title: `Filler task ${i}`,
      status: 'Open',
      meta: {},
      created_at: completedAt,
      updated_at: completedAt,
      completed_at: null,
    });
  }
  transport.stores.manual_todos.push(
    {
      id: 'older-active',
      user_id: userId,
      project_id: 'proj-work',
      title: 'Older active pillar task',
      status: 'Open',
      meta: { lifePillarId: 'pillar-health', lifePillarName: 'Health', lifePillarColor: '#10b981' },
      created_at: '2026-01-02T09:00:00.000Z',
      updated_at: '2026-01-02T09:00:00.000Z',
      completed_at: null,
    },
    {
      id: 'older-done',
      user_id: userId,
      project_id: 'proj-work',
      title: 'Older completed pillar win',
      status: 'Done',
      meta: { lifePillarId: 'pillar-health', lifePillarName: 'Health', lifePillarColor: '#10b981' },
      created_at: '2026-01-01T09:00:00.000Z',
      updated_at: completedAt,
      completed_at: completedAt,
    },
  );
  transport.stores.life_task_links.push(
    {
      todo_id: 'older-active',
      user_id: userId,
      pillar_id: 'pillar-health',
      goal_id: null,
      plan_year: planYear,
      plan_month: planMonth,
      motivation: 'want',
      kaizen_lane: 'Planned',
    },
    {
      todo_id: 'older-done',
      user_id: userId,
      pillar_id: 'pillar-health',
      goal_id: null,
      plan_year: planYear,
      plan_month: planMonth,
      motivation: 'must',
      kaizen_lane: 'Planned',
    },
  );

  const load = await sourceModules(transport, {
    window: { setTimeout, clearTimeout },
  });
  const LifePlanView = (await load('src/components/LifePlanView.jsx')).default;

  let root;
  await act(async () => {
    root = create(React.createElement(LifePlanView, { currentUserId: userId, onGoToProjects: () => {} }));
  });
  await flush();
  await flush();

  const todoRanges = transport.calls
    .filter((call) => call.table === 'manual_todos' && call.operation === 'select')
    .map((call) => call.range);
  assert.deepEqual(todoRanges, [[0, 499], [500, 999]]);

  const monthlyTab = findAll(root.toJSON(), (n) => n.type === 'button' && textContent(n) === 'Monthly Plan')[0];
  await act(async () => { monthlyTab.props.onClick(); });
  await flush();
  assert.match(textContent(root.toJSON()), /Older active pillar task/);

  const doneTab = findAll(root.toJSON(), (n) => n.type === 'button' && textContent(n) === 'Yearly Done Wall')[0];
  await act(async () => { doneTab.props.onClick(); });
  await flush();
  assert.match(textContent(root.toJSON()), /Older completed pillar win/);
});
