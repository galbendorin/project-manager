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
    life_inbox_items: [],
    projects: [{ id: 'proj-work', user_id: userId, name: 'Client Alpha' }],
    manual_todos: [],
  };

  const applyFilters = (rows, filters = []) => rows.filter((row) => filters.every((f) => {
    if (f.method === 'eq') return row[f.args[0]] === f.args[1];
    if (f.method === 'is') return (row[f.args[0]] ?? null) === f.args[1];
    if (f.method === 'in') return Array.isArray(f.args[1]) && f.args[1].includes(row[f.args[0]]);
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

test('LifePlanView Kaizen Inbox captures, filters, promotes, drops, and restores items', async () => {
  const userId = 'user-1';
  const transport = createFakeLifeTransport(userId);
  const nowIso = new Date().toISOString();
  transport.stores.life_pillars.push({
    id: 'pillar-health',
    user_id: userId,
    name: 'Health',
    why_statement: 'Energy',
    color: '#10b981',
    cadence: 'monthly',
    linked_project_id: null,
    sort_order: 0,
    archived_at: null,
    created_at: nowIso,
    updated_at: nowIso,
  });

  const load = await sourceModules(transport, { window: { setTimeout, clearTimeout } });
  const LifePlanView = (await load('src/components/LifePlanView.jsx')).default;

  let root;
  await act(async () => {
    root = create(React.createElement(LifePlanView, { currentUserId: userId, onGoToProjects: () => {} }));
  });
  await flush();

  // Switch to Kaizen Inbox tab
  const inboxTab = findAll(root.toJSON(), (n) => n.type === 'button' && n.props.role === 'tab' && textContent(n).includes('Kaizen Inbox'))[0];
  assert.ok(inboxTab);
  await act(async () => { inboxTab.props.onClick(); });
  await flush();

  // Capture two brain dump items
  const dumpInput = findAll(root.toJSON(), (n) => n.type === 'input' && n.props['aria-label'] === 'Brain dump title')[0];
  await act(async () => { dumpInput.props.onChange({ target: { value: 'Schedule blood test' } }); });
  const dumpForm = findAll(root.toJSON(), (n) => n.type === 'form')[0];
  await act(async () => { await dumpForm.props.onSubmit({ preventDefault: () => {} }); });
  await flush();

  const dumpInput2 = findAll(root.toJSON(), (n) => n.type === 'input' && n.props['aria-label'] === 'Brain dump title')[0];
  await act(async () => { dumpInput2.props.onChange({ target: { value: 'Unnecessary committee' } }); });
  const dumpForm2 = findAll(root.toJSON(), (n) => n.type === 'form')[0];
  await act(async () => { await dumpForm2.props.onSubmit({ preventDefault: () => {} }); });
  await flush();

  assert.equal(transport.stores.life_inbox_items.length, 2);

  // Filter "Schedule blood test": Must + Fits my mission (newest item is prepended first)
  const bloodCardForFilter = findAll(root.toJSON(), (n) => n.type === 'article' && textContent(n).includes('Schedule blood test'))[0];
  const mustBtn = findAll(bloodCardForFilter, (n) => n.type === 'button' && textContent(n) === 'Must')[0];
  await act(async () => { await mustBtn.props.onClick(); });
  await flush();
  const bloodCardForFit = findAll(root.toJSON(), (n) => n.type === 'article' && textContent(n).includes('Schedule blood test'))[0];
  const fitBtn = findAll(bloodCardForFit, (n) => n.type === 'button' && textContent(n) === 'Fits my mission')[0];
  await act(async () => { await fitBtn.props.onClick(); });
  await flush();
  const bloodItem = transport.stores.life_inbox_items.find((item) => item.title === 'Schedule blood test');
  assert.equal(bloodItem.motivation, 'must');
  assert.equal(bloodItem.mission_fit, 'aligned');

  // Drop "Unnecessary committee" with a conscious reason
  const committeeCard = findAll(root.toJSON(), (n) => n.type === 'article' && textContent(n).includes('Unnecessary committee'))[0];
  const notDoingBtn = findAll(committeeCard, (n) => n.type === 'button' && textContent(n) === 'Not doing')[0];
  await act(async () => { notDoingBtn.props.onClick(); });
  const reasonInput = findAll(root.toJSON(), (n) => n.type === 'input' && n.props['aria-label'] === 'Reason for dropping')[0];
  await act(async () => { reasonInput.props.onChange({ target: { value: 'Low impact' } }); });
  const dropConfirmBtn = findAll(root.toJSON(), (n) => n.type === 'button' && textContent(n) === 'Drop item')[0];
  const dropForm = findAll(root.toJSON(), (n) => n.type === 'form' && textContent(n).includes('Drop item'))[0];
  assert.ok(dropConfirmBtn);
  await act(async () => { await dropForm.props.onSubmit({ preventDefault: () => {} }); });
  await flush();

  const droppedCommittee = transport.stores.life_inbox_items.find((item) => item.title === 'Unnecessary committee');
  assert.equal(droppedCommittee.status, 'dropped');
  assert.equal(droppedCommittee.drop_reason, 'Low impact');

  // Restore it from Dropped archive
  const restoreBtn = findAll(root.toJSON(), (n) => n.type === 'button' && textContent(n) === 'Restore')[0];
  await act(async () => { await restoreBtn.props.onClick(); });
  await flush();
  assert.equal(droppedCommittee.status, 'inbox');

  // Promote "Schedule blood test" to Monthly Plan
  const bloodCard = findAll(root.toJSON(), (n) => n.type === 'article' && textContent(n).includes('Schedule blood test'))[0];
  const promoteOpenBtn = findAll(bloodCard, (n) => n.type === 'button' && textContent(n) === 'Promote to Monthly Plan')[0];
  await act(async () => { promoteOpenBtn.props.onClick(); });
  const promoteForm = findAll(root.toJSON(), (n) => n.type === 'form' && textContent(n).includes('Create task'))[0];
  await act(async () => { await promoteForm.props.onSubmit({ preventDefault: () => {} }); });
  await flush();

  assert.equal(bloodItem.status, 'promoted');
  assert.equal(bloodItem.motivation, 'must');
  assert.equal(transport.stores.manual_todos.length, 1);
  assert.equal(transport.stores.life_task_links.length, 1);
  assert.equal(transport.stores.life_task_links[0].motivation, 'must');
  assert.equal(transport.stores.manual_todos[0].title, 'Schedule blood test');
});

test('LifePlanView supports Flow Lane editing and Month-End Rollover', async () => {
  const userId = 'user-1';
  const transport = createFakeLifeTransport(userId);
  const now = new Date();
  const curYear = now.getFullYear();
  const curMonth = now.getMonth() + 1;
  const prevDate = new Date(curYear, curMonth - 2, 15);
  const prevYear = prevDate.getFullYear();
  const prevMonth = prevDate.getMonth() + 1;
  const nowIso = now.toISOString();

  transport.stores.life_profiles.push({
    user_id: userId,
    mission: 'Keep it simple',
    vision: '',
    kaizen_lanes: ['Planned', 'Doing', 'Waiting'],
    created_at: nowIso,
    updated_at: nowIso,
  });
  transport.stores.life_pillars.push({
    id: 'pillar-health',
    user_id: userId,
    name: 'Health',
    why_statement: 'Energy',
    color: '#10b981',
    cadence: 'monthly',
    linked_project_id: null,
    sort_order: 0,
    archived_at: null,
    created_at: nowIso,
    updated_at: nowIso,
  });
  transport.stores.manual_todos.push(
    {
      id: 'todo-cur',
      user_id: userId,
      project_id: null,
      title: 'Current task',
      status: 'Open',
      meta: { lifePillarId: 'pillar-health', lifePillarName: 'Health', lifePillarColor: '#10b981' },
      created_at: nowIso,
      updated_at: nowIso,
      completed_at: null,
    },
    {
      id: 'todo-prev-move',
      user_id: userId,
      project_id: null,
      title: 'Carry me over',
      status: 'Open',
      meta: { lifePillarId: 'pillar-health', lifePillarName: 'Health', lifePillarColor: '#10b981' },
      created_at: nowIso,
      updated_at: nowIso,
      completed_at: null,
    },
    {
      id: 'todo-prev-unlink',
      user_id: userId,
      project_id: null,
      title: 'Drop from month',
      status: 'Open',
      meta: { lifePillarId: 'pillar-health', lifePillarName: 'Health', lifePillarColor: '#10b981' },
      created_at: nowIso,
      updated_at: nowIso,
      completed_at: null,
    },
  );
  transport.stores.life_task_links.push(
    { todo_id: 'todo-cur', user_id: userId, pillar_id: 'pillar-health', goal_id: null, plan_year: curYear, plan_month: curMonth, motivation: 'want', kaizen_lane: 'Doing' },
    { todo_id: 'todo-prev-move', user_id: userId, pillar_id: 'pillar-health', goal_id: null, plan_year: prevYear, plan_month: prevMonth, motivation: 'must', kaizen_lane: 'Waiting' },
    { todo_id: 'todo-prev-unlink', user_id: userId, pillar_id: 'pillar-health', goal_id: null, plan_year: prevYear, plan_month: prevMonth, motivation: 'want', kaizen_lane: 'Planned' },
  );

  const load = await sourceModules(transport, { window: { setTimeout, clearTimeout } });
  const LifePlanView = (await load('src/components/LifePlanView.jsx')).default;

  let root;
  await act(async () => {
    root = create(React.createElement(LifePlanView, { currentUserId: userId, onGoToProjects: () => {} }));
  });
  await flush();

  // Switch to Monthly Plan
  const monthlyTab = findAll(root.toJSON(), (n) => n.type === 'button' && n.props.role === 'tab' && textContent(n) === 'Monthly Plan')[0];
  await act(async () => { monthlyTab.props.onClick(); });
  await flush();

  // Verify rollover banner renders
  assert.match(textContent(root.toJSON()), /2 unfinished tasks from/);
  const reviewBtn = findAll(root.toJSON(), (n) => n.type === 'button' && textContent(n) === 'Review rollover')[0];
  await act(async () => { reviewBtn.props.onClick(); });

  // Unlink "Drop from month", leave "Carry me over" as Move
  const dropGroup = findAll(root.toJSON(), (n) => n.props && n.props['aria-label'] === 'Decision for Drop from month')[0];
  const unlinkBtn = findAll(dropGroup, (n) => n.type === 'button' && textContent(n) === 'Unlink')[0];
  await act(async () => { unlinkBtn.props.onClick(); });
  const rolloverForm = findAll(root.toJSON(), (n) => n.type === 'form' && textContent(n).includes('Apply rollover'))[0];
  await act(async () => { await rolloverForm.props.onSubmit({ preventDefault: () => {} }); });
  await flush();

  const movedLink = transport.stores.life_task_links.find((l) => l.todo_id === 'todo-prev-move');
  assert.equal(movedLink.plan_year, curYear);
  assert.equal(movedLink.plan_month, curMonth);
  assert.equal(transport.stores.life_task_links.some((l) => l.todo_id === 'todo-prev-unlink'), false);

  // Switch to By Flow Lane
  const laneToggle = findAll(root.toJSON(), (n) => n.type === 'button' && textContent(n) === 'By Flow Lane')[0];
  await act(async () => { laneToggle.props.onClick(); });
  await flush();
  assert.match(textContent(root.toJSON()), /Carry me over/);

  // Open Edit lanes modal, rename "Planned" -> "Backlog", "Doing" -> "In Motion", remove "Waiting"
  const editLanesBtn = findAll(root.toJSON(), (n) => n.type === 'button' && textContent(n) === 'Edit lanes')[0];
  await act(async () => { editLanesBtn.props.onClick(); });
  const lane1Input = findAll(root.toJSON(), (n) => n.type === 'input' && n.props['aria-label'] === 'Lane 1 name')[0];
  await act(async () => { lane1Input.props.onChange({ target: { value: 'Backlog' } }); });
  const lane2Input = findAll(root.toJSON(), (n) => n.type === 'input' && n.props['aria-label'] === 'Lane 2 name')[0];
  await act(async () => { lane2Input.props.onChange({ target: { value: 'In Motion' } }); });
  const removeWaitingBtn = findAll(root.toJSON(), (n) => n.type === 'button' && n.props['aria-label'] === 'Remove lane Waiting')[0];
  await act(async () => { removeWaitingBtn.props.onClick(); });
  const lanesForm = findAll(root.toJSON(), (n) => n.type === 'form' && textContent(n).includes('Save lanes'))[0];
  await act(async () => { await lanesForm.props.onSubmit({ preventDefault: () => {} }); });
  await flush();

  assert.deepEqual([...transport.stores.life_profiles[0].kaizen_lanes], ['Backlog', 'In Motion']);
  assert.equal(transport.stores.life_task_links.find((l) => l.todo_id === 'todo-cur').kaizen_lane, 'In Motion');
  // Task in removed "Waiting" lane migrates automatically to first lane ("Backlog")
  assert.equal(transport.stores.life_task_links.find((l) => l.todo_id === 'todo-prev-move').kaizen_lane, 'Backlog');

  // Switch back to By Pillar and add a task without touching the lane selector: must use "Backlog"
  const pillarToggle = findAll(root.toJSON(), (n) => n.type === 'button' && textContent(n) === 'By Pillar')[0];
  await act(async () => { pillarToggle.props.onClick(); });
  await flush();
  const addBtn = findAll(root.toJSON(), (n) => n.type === 'button' && textContent(n) === '+ Add task')[0];
  await act(async () => { addBtn.props.onClick(); });
  const taskInput = findAll(root.toJSON(), (n) => n.type === 'input' && n.props['aria-label'] === 'New task for Health')[0];
  await act(async () => { taskInput.props.onChange({ target: { value: 'New lane default task' } }); });
  const addForm = findAll(root.toJSON(), (n) => n.type === 'form' && textContent(n).includes('Save task'))[0];
  await act(async () => { await addForm.props.onSubmit({ preventDefault: () => {} }); });
  await flush();

  const createdTodo = transport.stores.manual_todos.find((t) => t.title === 'New lane default task');
  assert.ok(createdTodo);
  assert.equal(
    transport.stores.life_task_links.find((l) => l.todo_id === createdTodo.id).kaizen_lane,
    'Backlog',
  );
});

test('promoteInboxItem rolls back manual_todos and life_task_links when final inbox update fails', async () => {
  const userId = 'user-1';
  const nowIso = new Date().toISOString();
  let failInboxUpdateOnce = true;
  let seq = 1;
  const stores = {
    life_profiles: [],
    life_pillars: [{
      id: 'pillar-health',
      user_id: userId,
      name: 'Health',
      why_statement: 'Energy',
      color: '#10b981',
      cadence: 'monthly',
      linked_project_id: null,
      sort_order: 0,
      archived_at: null,
      created_at: nowIso,
      updated_at: nowIso,
    }],
    life_goals: [],
    life_task_links: [],
    life_inbox_items: [{
      id: 'inbox-1',
      user_id: userId,
      title: 'Retry-safe task',
      notes: '',
      motivation: 'must',
      mission_fit: 'aligned',
      pillar_id: 'pillar-health',
      drop_reason: '',
      status: 'inbox',
      promoted_todo_id: null,
      created_at: nowIso,
      updated_at: nowIso,
    }],
    projects: [],
    manual_todos: [],
  };

  const applyFilters = (rows, filters = []) => rows.filter((row) => filters.every((f) => {
    if (f.method === 'eq') return row[f.args[0]] === f.args[1];
    if (f.method === 'is') return (row[f.args[0]] ?? null) === f.args[1];
    return true;
  }));

  const transport = mockTransport((req) => {
    const store = stores[req.table] || [];
    if (req.operation === 'update' && req.table === 'life_inbox_items' && failInboxUpdateOnce) {
      failInboxUpdateOnce = false;
      return { data: null, error: { code: 'XX000', message: 'Simulated inbox update error' } };
    }
    let rows = [];
    let total;
    if (req.operation === 'insert') {
      const row = { id: `id-${seq++}`, created_at: nowIso, updated_at: nowIso, archived_at: null, completed_at: null, ...req.payload };
      store.push(row);
      rows = [{ ...row }];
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
    if (req.single) return { data: rows[0] || null, error: null };
    return { data: rows, ...(total !== undefined ? { count: total } : {}), error: null };
  });

  const load = await sourceModules(transport, { window: { setTimeout, clearTimeout } });
  const LifePlanView = (await load('src/components/LifePlanView.jsx')).default;

  let root;
  await act(async () => {
    root = create(React.createElement(LifePlanView, { currentUserId: userId, onGoToProjects: () => {} }));
  });
  await flush();

  const inboxTab = findAll(root.toJSON(), (n) => n.type === 'button' && n.props.role === 'tab' && textContent(n).includes('Kaizen Inbox'))[0];
  await act(async () => { inboxTab.props.onClick(); });
  await flush();

  const openPromoteBtn = findAll(root.toJSON(), (n) => n.type === 'button' && textContent(n) === 'Promote to Monthly Plan')[0];
  await act(async () => { openPromoteBtn.props.onClick(); });
  const form1 = findAll(root.toJSON(), (n) => n.type === 'form' && textContent(n).includes('Create task'))[0];
  await act(async () => { await form1.props.onSubmit({ preventDefault: () => {} }); });
  await flush();

  // First attempt fails inbox update -> both todo and link must be rolled back!
  assert.equal(stores.manual_todos.length, 0);
  assert.equal(stores.life_task_links.length, 0);
  assert.equal(stores.life_inbox_items[0].status, 'inbox');

  // Retry succeeds with exactly 1 todo and 1 link!
  const form2 = findAll(root.toJSON(), (n) => n.type === 'form' && textContent(n).includes('Create task'))[0];
  await act(async () => { await form2.props.onSubmit({ preventDefault: () => {} }); });
  await flush();

  assert.equal(stores.manual_todos.length, 1);
  assert.equal(stores.life_task_links.length, 1);
  assert.equal(stores.life_inbox_items[0].status, 'promoted');
});
