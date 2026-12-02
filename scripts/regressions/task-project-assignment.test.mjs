import test from 'node:test';
import assert from 'node:assert/strict';
import { React, act, create, mountHook, mockTransport, sourceModules } from './react-source-runtime.mjs';
const owner = '11111111-1111-4111-8111-111111111111';
const projectId = '22222222-2222-4222-8222-222222222222';
const id = '33333333-3333-4333-8333-333333333333';
const todo = { _id: id, projectId: null, title: 'Synthetic task', status: 'Open', updatedAt: '2026-10-07T09:00:00Z', description: 'Keep notes', dueDate: '2026-10-11' };
const projects = [{ id: projectId, name: 'Synthetic IKO project' }];

test('responsive task editor retains dirty project choice and checklist composer across layout changes', async () => {
  const load = await sourceModules(mockTransport(() => ({ data: [] })));
  const Dialog = (await load('src/components/TodoDetailDialog.jsx')).default;
  const Assignment = (await load('src/components/TaskProjectAssignment.jsx')).default;
  const props = {
    todo, canEdit: true, checklistCanEdit: true, projectOptions: projects,
    checklists: [{ id: 'synthetic-checklist', title: 'Checklist', items: [] }],
    recurrenceOptions: [{ value: 'none', label: 'One-time' }],
    onClose() {}, onUpdateTodo() {}, onAddChecklistItems: async () => false,
    projectAssignmentControls: React.createElement(Assignment, { todo, projects, canEdit: true, onUpdateTodo: async () => null }),
  };
  let root;
  await act(async () => { root = create(React.createElement(Dialog, props)); });
  const composer = () => root.root.findAllByType('input').find(node => node.props.placeholder === 'Add item or paste rows');
  try {
    const assignment = root.root.findByType(Assignment);
    await act(async () => assignment.findByType('select').props.onChange({ target: { value: projectId } }));
    await act(async () => composer().props.onChange({ target: { value: 'Retain unfinished checklist item' } }));
    for (const isMobile of [true, false, true]) {
      await act(async () => root.update(React.createElement(Dialog, { ...props, isMobile })));
      assert.equal(root.root.findByType(Assignment), assignment);
      assert.equal(assignment.findByType('select').props.value, projectId);
      assert.equal(composer().props.value, 'Retain unfinished checklist item');
    }
    await act(async () => root.root.findAllByType('button').find(node => node.children.includes('Add')).props.onClick());
    assert.equal(composer().props.value, 'Retain unfinished checklist item');
    assert.ok(root.root.findAllByProps({ role: 'alert' }).length);
  } finally { await act(async () => root.unmount()); }
});

test('recurrence display distinguishes supported schedules from one-time and unsupported metadata', async () => {
  const load = await sourceModules(mockTransport(() => ({ data: [] })));
  const Repeat = (await load('src/components/TaskRecurrenceIndicator.jsx')).default;
  for (const type of ['weekdays','weekly','monthly','yearly',null,'none','unsupported','constructor','__proto__']) {
    let root;
    await act(async () => { root = create(React.createElement(Repeat, { recurrence: type ? { type } : null, compact: true })); });
    try {
      if (['weekdays','weekly','monthly','yearly'].includes(type)) assert.equal(root.root.findByProps({ 'aria-label': `Repeats ${type}` }).props['aria-label'], `Repeats ${type}`);
      else assert.equal(root.toJSON(), null);
    } finally { await act(async () => root.unmount()); }
  }
});
async function fixture(save) {
  const load = await sourceModules(mockTransport(() => ({ data: [] })));
  const Assignment = (await load('src/components/TaskProjectAssignment.jsx')).default;
  let root; let saved = todo; const calls = [];
  function Parent() {
    const [task, setTask] = React.useState(todo);
    return React.createElement(Assignment, { todo: task, projects, canEdit: true, onUpdateTodo: async (...args) => {
      calls.push(args); const result = await save(...args);
      if (result?.confirmed) { saved = result.updatedTodo; setTask(saved); }
      return result;
    } });
  }
  await act(async () => { root = create(React.createElement(Parent)); });
  return { root, calls, Assignment, get saved() { return saved; }, select: () => root.root.findByType('select'), button: () => root.root.findByType('button'), async choose() { await act(async () => root.root.findByType('select').props.onChange({ target: { value: projectId } })); }, async close() { await act(async () => root.unmount()); } };
}
test('Save project persists an Other task without creating a Project Plan row', async () => {
  const f = await fixture(async (_id, _key, value) => ({ confirmed: true, updatedTodo: { ...todo, projectId: value } }));
  try {
    await f.choose(); assert.equal(f.calls.length, 0);
    await act(async () => f.button().props.onClick());
    assert.equal(f.calls.length, 1); assert.equal(f.calls[0][1], 'projectId'); assert.equal(f.calls[0][3].requireConfirmation, true);
    assert.equal(f.saved.projectId, projectId); assert.equal(f.saved.description, todo.description); assert.equal(f.saved.dueDate, todo.dueDate);
    assert.equal(f.root.root.findAllByType('button').length, 0); assert.match(f.root.root.findByProps({ role: 'status' }).children.join(''), /Project saved: Synthetic IKO project/);
    await act(async () => f.root.update(React.createElement(f.Assignment, { todo: f.saved, projects, canEdit: true, onUpdateTodo: async () => null })));
    assert.equal(f.select().props.value, projectId);
  } finally { await f.close(); }
});
test('failed or unconfirmed project saves retain the selected destination and show retry guidance', async () => {
  for (const result of [null, { confirmed: false, updatedTodo: { ...todo, projectId } }, { confirmed: true, updatedTodo: { ...todo, projectId: null } }]) {
    const f = await fixture(async () => result);
    try { await f.choose(); await act(async () => f.button().props.onClick()); assert.equal(f.select().props.value, projectId); assert.ok(f.root.root.findByProps({ role: 'alert' })); assert.equal(f.button().props.disabled, false); }
    finally { await f.close(); }
  }
});
test('pending Save project submits once and ignores an acknowledgement after editor close', async () => {
  let finish;
  const f = await fixture(() => new Promise((resolve) => { finish = resolve; }));
  await f.choose(); let saving;
  await act(async () => { saving = f.button().props.onClick(); });
  await act(async () => f.button().props.onClick()); assert.equal(f.calls.length, 1); assert.equal(f.select().props.disabled, true);
  await f.close(); await act(async () => { finish({ confirmed: true, updatedTodo: { ...todo, projectId } }); await saving; });
});
test('completed, derived and plan-linked tasks cannot change project through assignment', async () => {
  const load = await sourceModules(mockTransport(() => ({ data: [] })));
  const Assignment = (await load('src/components/TaskProjectAssignment.jsx')).default;
  for (const task of [{ ...todo, status: 'Done' }, { ...todo, isDerived: true }, { ...todo, planLink: { projectId } }]) {
    let root; await act(async () => { root = create(React.createElement(Assignment, { todo: task, projects, canEdit: true })); });
    assert.equal(root.root.findAllByType('select').length, 0); await act(async () => root.unmount());
  }
});
test('actual update hook confirms destination, clears old board column and refuses offline or stale saves', async () => {
  let response = { data: { id, project_id: projectId, title: todo.title, description: todo.description, due_date: todo.dueDate, status: 'Open', kanban_column_id: null } };
  const transport = mockTransport(() => response);
  const load = await sourceModules(transport, { window: { setTimeout, clearTimeout } });
  const hook = await mountHook((await load('src/hooks/projectData/useProjectTodos.js')).useProjectTodos, { userId: owner, projectId, isOnline: true, now: () => '2026-10-07T10:00:00Z', setOfflinePendingSync() {} });
  try {
    let result; await act(async () => { result = await hook.value.updateTodo(id, 'projectId', projectId, todo, { requireConfirmation: true }); });
    assert.equal(result.confirmed, true); assert.equal(result.updatedTodo.projectId, projectId);
    assert.equal(transport.calls[0].payload.kanban_column_id, null);
    assert.ok(transport.calls[0].filters.some((f) => f.method === 'is' && f.args[0] === 'project_id' && f.args[1] === null));
    assert.ok(transport.calls[0].filters.some((f) => f.args[0] === 'updated_at' && f.args[1] === todo.updatedAt));
    response = { data: { id, project_id: null } }; assert.equal(await hook.value.updateTodo(id, 'projectId', projectId, todo, { requireConfirmation: true }), null);
    response = { data: null, error: { code: 'PGRST116', message: 'Stale task' } }; assert.equal(await hook.value.updateTodo(id, 'projectId', projectId, todo, { requireConfirmation: true }), null);
    await hook.update({ userId: owner, projectId, isOnline: false, now: () => '', setOfflinePendingSync() {} });
    const before = transport.calls.length; assert.equal(await hook.value.updateTodo(id, 'projectId', projectId, todo, { requireConfirmation: true }), null); assert.equal(transport.calls.length, before);
  } finally { await hook.close(); }
});
test('legacy task schema can assign twice without writing an unavailable Kanban column', async () => {
  const transport = mockTransport((request) => Object.hasOwn(request.payload, 'kanban_column_id')
    ? { data: null, error: { message: 'column kanban_column_id does not exist' } }
    : { data: { id, project_id: request.payload.project_id, title: todo.title, status: 'Open', updated_at: '2026-10-07T10:00:00Z' } });
  const load = await sourceModules(transport, { window: { setTimeout, clearTimeout } });
  const hook = await mountHook((await load('src/hooks/projectData/useProjectTodos.js')).useProjectTodos, { userId: owner, projectId, isOnline: true, now: () => '2026-10-07T10:00:00Z', setOfflinePendingSync() {} });
  try {
    let first; await act(async () => { first = await hook.value.updateTodo(id, 'projectId', projectId, todo, { requireConfirmation: true }); });
    assert.equal(first.confirmed, true);
    let second; await act(async () => { second = await hook.value.updateTodo(id, 'projectId', null, first.updatedTodo, { requireConfirmation: true }); });
    assert.equal(second.confirmed, true); assert.equal(second.updatedTodo.projectId, null);
    assert.equal(transport.calls.length, 3); assert.equal(Object.hasOwn(transport.calls[2].payload, 'kanban_column_id'), false);
  } finally { await hook.close(); }
});
test('assignment confirms in the task page when the current project filter removes the moved card', async () => {
  const currentProject = { id: '44444444-4444-4444-8444-444444444444', name: 'Current project', tasks: [], registers: {}, tracker: [] };
  const storage = { getItem: (key) => key === 'pmworkspace:todo-command-state:v1' ? '{"scope":"project","focusView":"all"}' : null, setItem() {}, removeItem() {} };
  const window = { localStorage: storage, sessionStorage: storage, setTimeout, clearTimeout, setInterval, clearInterval, requestAnimationFrame: (fn) => setTimeout(fn, 0), addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
  const document = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };
  const load = await sourceModules(mockTransport((r) => r.table === 'projects' ? { data: [currentProject, ...projects], count: 2 } : { data: [], count: 0 }), { window, document, navigator: { onLine: true } });
  const TodoView = (await load('src/components/TodoView.jsx')).default;
  const Bucket = (await load('src/components/TodoBucketSection.jsx')).default;
  const Assignment = (await load('src/components/TaskProjectAssignment.jsx')).default;
  const Modal = (await load('src/components/TodoDetailDialog.jsx')).default;
  const empty = []; let assigned; let root;
  function Parent() {
    const [todos, setTodos] = React.useState([todo]);
    return React.createElement(TodoView, { todos, currentProject, currentUserId: owner, projectData: currentProject.tasks, registers: currentProject.registers, tracker: empty, isExternalView: false, onUpdateTodo: async (_id, _key, value) => { assigned = { ...todo, projectId: value }; setTodos([assigned]); return { confirmed: true, updatedTodo: assigned }; } });
  }
  await act(async () => { root = create(React.createElement(Parent)); });
  try {
    const bucket = root.root.findAllByType(Bucket).find((b) => b.props.displayItems.length);
    await act(async () => bucket.props.setSelectedMobileTodo(bucket.props.displayItems[0]));
    await act(async () => root.root.findByType(Assignment).findByType('select').props.onChange({ target: { value: projectId } }));
    await act(async () => root.root.findByType(Assignment).findByType('button').props.onClick());
    assert.equal(assigned._id, id); assert.equal(assigned.projectId, projectId);
    assert.equal(root.root.findAllByType(Modal).length, 0);
    assert.equal(root.root.findAllByType(Bucket).flatMap((b) => Array.from(b.props.displayItems)).length, 0);
    assert.ok(root.root.findAll((node) => node.props.role === 'status').some((node) => node.children.join('').includes('Project saved: Synthetic IKO project.')));
  } finally { await act(async () => root.unmount()); }
});

test('All Projects shows both workspaces and gates organisation tasks by the live role', async () => {
  const organizationId = '55555555-5555-4555-8555-555555555555';
  const currentProject = { id: projectId, name: 'Personal project', tasks: [], registers: {}, tracker: [] };
  const org = { id: '66666666-6666-4666-8666-666666666666', name: 'Organisation project', organization_id: organizationId, tasks: [] };
  const sharedTask = { id, project_id: org.id, title: 'Shared task', status: 'Open' };
  const privateTask = { id: '77777777-7777-4777-8777-777777777777', project_id: projectId, title: 'Personal task', status: 'Open' };
  const read = { projects: [currentProject, org], manual_todos: [sharedTask, privateTask] };
  const storage = { getItem: key => key === 'pmworkspace:todo-command-state:v1' ? '{"scope":"all","focusView":"all"}' : null, setItem() {}, removeItem() {} };
  const window = { localStorage: storage, sessionStorage: storage, setTimeout, clearTimeout, setInterval, clearInterval, addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
  const transport = mockTransport(({ table }) => ({ data: read[table] || [], count: read[table]?.length ?? 0 }));
  const document = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };
  const load = await sourceModules(transport, { window, document, navigator: { onLine: true } });
  const TodoView = (await load('src/components/TodoView.jsx')).default;
  const Bucket = (await load('src/components/TodoBucketSection.jsx')).default;
  const Dialog = (await load('src/components/TodoDetailDialog.jsx')).default;
  const empty = [];
  const writes = [];
  const screen = role => React.createElement(TodoView, {
    currentProject, currentUserId: owner, todos: empty, projectData: empty, tracker: empty,
    registers: currentProject.registers, isExternalView: false, organizationAccessConfirmed: true,
    organizationMemberships: role ? [{ organizationId, role }] : empty,
    onUpdateTodo: async (...args) => { writes.push(args); return null; },
    onDeleteTodo: async (...args) => { writes.push(args); return false; },
  });
  let root;
  await act(async () => { root = create(screen('viewer')); });
  try {
    const buckets = () => root.root.findAllByType(Bucket);
    const tasks = () => buckets().flatMap(node => [...node.props.displayItems]);
    assert.deepEqual(tasks().map(task => task.title).sort(), ['Personal task', 'Shared task']);
    const source = buckets().find(node => node.props.displayItems.some(task => task._id === id));
    const shared = tasks().find(task => task._id === id);
    const personal = tasks().find(task => task.title === 'Personal task');
    assert.equal(source.props.canEditTodo(shared), false);
    assert.equal(source.props.canEditTodo(personal), true);
    await act(async () => source.props.setSelectedMobileTodo(shared));
    assert.equal(root.root.findByType(Dialog).props.canEdit, false);
    await act(async () => {
      await root.root.findByType(Dialog).props.onUpdateTodo(id, 'title', 'Changed');
      await root.root.findByType(Dialog).props.onDeleteTodo(id);
    });
    assert.deepEqual(writes, []);
    await act(async () => root.update(screen('member')));
    assert.equal(root.root.findByType(Dialog).props.canEdit, true);
    assert.equal(root.root.findByType(Dialog).props.checklistCanEdit, false);
    await act(async () => root.update(screen(null)));
    assert.deepEqual(tasks().map(task => task.title), ['Personal task']);
    assert.equal(root.root.findAllByType(Dialog).length, 0);
  } finally {
    await act(async () => root.unmount());
  }
});

test('organisation Tasks only offer supported project moves, ordering, and add destinations', async () => {
  const orgId = 'first-org';
  const secondOrgId = 'second-org';
  const personal = { id: projectId, name: 'Personal project', tasks: [], registers: {}, tracker: [] };
  const orgProject = { ...personal, id: '66666666-6666-4666-8666-666666666666', name: 'Team project', organization_id: orgId,
    registers: { actions: [{ _id: 'derived-action', description: 'Derived action', status: 'Open' }] } };
  const teamDestination = { ...personal, id: '77777777-7777-4777-8777-777777777777', name: 'Same organisation', organization_id: orgId };
  const otherDestination = { ...personal, id: '88888888-8888-4888-8888-888888888888', name: 'Another organisation', organization_id: secondOrgId };
  const projects = [personal, orgProject, teamDestination, otherDestination];
  const teamTask = { id, project_id: orgProject.id, title: 'Team task', status: 'Open' };
  const unassigned = { id: '99999999-9999-4999-8999-999999999999', project_id: null, title: 'Other task', status: 'Open' };
  let savedState = { scope: 'all', focusView: 'all' };
  const storage = { getItem: key => key === 'pmworkspace:todo-command-state:v1' ? JSON.stringify(savedState) : null, setItem() {}, removeItem() {} };
  const window = { localStorage: storage, sessionStorage: storage, setTimeout, clearTimeout, setInterval, clearInterval, addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
  const document = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };
  const transport = mockTransport(({ table }) => {
    const data = table === 'projects' ? projects : table === 'manual_todos' ? [teamTask, unassigned] : [];
    return { data, count: data.length };
  });
  const load = await sourceModules(transport, { window, document, navigator: { onLine: true } });
  const TodoView = (await load('src/components/TodoView.jsx')).default;
  const Bucket = (await load('src/components/TodoBucketSection.jsx')).default;
  const Timeline = (await load('src/components/TodoBoardView.jsx')).default;
  const Header = (await load('src/components/TodoViewHeaderControls.jsx')).default;
  const Assignment = (await load('src/components/TaskProjectAssignment.jsx')).default;
  const Plan = (await load('src/components/TaskPlanSourceControls.jsx')).default;
  const Details = (await load('src/components/TodoDetailDialog.jsx')).default;
  const writes = [];
  const quickAdds = [];
  const empty = [];
  const noop = () => {};
  const props = {
    currentProject: personal, currentUserId: owner, todos: empty, projectData: empty, tracker: empty,
    registers: personal.registers, organizationAccessConfirmed: true,
    onMoveToPlan: noop,
    onAddTodo: async payload => { quickAdds.push(payload); return null; },
    onUpdateTodo: async (...args) => { writes.push(args); return null; },
  };
  const screen = (role, project = personal) => React.createElement(TodoView, {
    ...props, currentProject: project, registers: project.registers,
    organizationMemberships: [{ organizationId: orgId, role }, { organizationId: secondOrgId, role: 'admin' }],
  });
  let root;
  await act(async () => { root = create(screen('member')); });
  const buckets = () => root.root.findAllByType(Bucket);
  const choose = async title => {
    const bucket = buckets().find(item => item.props.displayItems.some(task => task.title === title));
    await act(async () => bucket.props.setSelectedMobileTodo(bucket.props.displayItems.find(task => task.title === title)));
  };
  try {
    await choose('Other task');
    assert.deepEqual(Array.from(root.root.findByType(Plan).props.projects, item => item.id), [personal.id]);
    assert.deepEqual(Array.from(root.root.findByType(Assignment).props.projects, item => item.id), [personal.id]);
    await choose('Team task');
    assert.equal(root.root.findAllByType(Plan).length, 0);
    const assignment = root.root.findByType(Assignment);
    assert.equal(assignment.props.allowUnassigned, false);
    assert.deepEqual(Array.from(assignment.props.projects, item => item.id), [orgProject.id, teamDestination.id]);
    const details = root.root.findByType(Details);
    await act(async () => {
      for (const destination of [null, personal.id, otherDestination.id]) {
        assert.equal(await details.props.onUpdateTodo(id, 'projectId', destination), null);
      }
    });
    assert.equal(writes.length, 0);
    await act(async () => { await details.props.onUpdateTodo(id, 'projectId', teamDestination.id); });
    assert.equal(writes[0][2], teamDestination.id);

    await act(async () => root.update(screen('viewer')));
    await act(async () => root.root.findByType(Header).props.setProjectFilter([orgProject.id]));
    const bucket = buckets().find(item => item.props.displayItems.some(task => task.title === 'Team task'));
    await act(async () => bucket.props.setQuickAddValue(bucket.props.bucket.key, 'New personal task'));
    assert.equal(root.root.findByProps({ 'aria-label': 'Project for new task' }).props.value, 'other');
    await act(async () => bucket.props.handleQuickAddSubmit(bucket.props.bucket.key));
    assert.equal(quickAdds.length, 1);
    assert.equal(quickAdds[0].projectId, null);

    await act(async () => root.unmount());
    root = null;
    savedState = { scope: 'project', focusView: 'all' };
    await act(async () => { root = create(screen('member', orgProject)); });
    const derivedBucket = buckets().find(item => item.props.displayItems.some(task => task.title === 'Derived action'));
    const derived = derivedBucket.props.displayItems.find(task => task.title === 'Derived action');
    assert.equal(derivedBucket.props.canReorderTodo(derived), false);
    await act(async () => root.root.findByType(Header).props.setViewMode('timeline'));
    assert.equal(root.root.findByType(Timeline).props.canReorderTodo(derived), false);
    assert.equal(transport.calls.some(request => request.table === 'task_board_cards' && request.operation === 'upsert'), false);
  } finally {
    if (root) await act(async () => root.unmount());
  }
});
