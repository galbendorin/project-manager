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

async function loadComponents() {
  const transport = mockTransport(() => {
    throw new Error('Reminder UI components must not hit Supabase directly');
  });
  const load = await sourceModules(transport, {
    window: {
      setTimeout,
      clearTimeout,
      document: null,
    },
  });
  const TaskReminderBadge = (await load('src/components/TaskReminderBadge.jsx')).default;
  const TaskCreationFields = (await load('src/components/TaskCreationFields.jsx')).default;
  const TodoDetailDialog = (await load('src/components/TodoDetailDialog.jsx')).default;
  const TodoViewHeaderControls = (await load('src/components/TodoViewHeaderControls.jsx')).default;
  return { TaskReminderBadge, TaskCreationFields, TodoDetailDialog, TodoViewHeaderControls };
}

test('TaskReminderBadge renders scheduled, due, and sent states and hides when unset', async () => {
  const { TaskReminderBadge } = await loadComponents();
  const now = new Date('2026-12-20T12:00:00Z');
  let root;

  await act(async () => {
    root = create(React.createElement(TaskReminderBadge, { todo: { title: 'No reminder' }, now }));
  });
  assert.equal(root.toJSON(), null);

  for (const [todo, expectedClass, expectedText, compact = false] of [
    [{ remindAt: '2026-12-20T15:30:00Z', reminderTimezone: 'Europe/London' }, 'task-reminder-badge--scheduled', 'Today 15:30', false],
    [{ remindAt: '2026-12-20T11:45:00Z', reminderTimezone: 'Europe/London' }, 'task-reminder-badge--due', 'Today 11:45 · Due', false],
    [{ remindAt: '2026-12-20T11:00:00Z', reminderSentAt: '2026-12-20T11:01:00Z', reminderTimezone: 'Europe/London' }, 'task-reminder-badge--sent', 'Today 11:00 · Sent', false],
    [{ remindAt: '2026-12-20T11:00:00Z', reminderSentAt: '2026-12-20T11:01:00Z', reminderTimezone: 'Europe/London', recurrence: { type: 'weekdays', interval: 1 } }, 'task-reminder-badge--sent', 'Last: Today 11:00 · Sent', false],
    [{ remindAt: '2026-12-21T09:00:00Z', reminderTimezone: 'Europe/London', recurrence: { type: 'weekdays', interval: 1 } }, 'task-reminder-badge--scheduled', 'Next: Tomorrow 09:00', false],
    [{ remindAt: '2026-12-21T09:00:00Z', reminderTimezone: 'Europe/London', recurrence: { type: 'weekdays', interval: 1 } }, 'task-reminder-badge--compact', 'Tomorrow 09:00', true],
  ]) {
    await act(async () => {
      root.update(React.createElement(TaskReminderBadge, { todo, now, compact }));
    });
    const json = root.toJSON();
    assert.ok(json.props.className.includes(expectedClass), `expected ${expectedClass} in ${json.props.className}`);
    assert.equal(textContent(json), expectedText);
  }
});

test('TaskCreationFields handles reminder date/time inputs, default date, presets, and clear', async () => {
  const { TaskCreationFields } = await loadComponents();
  let draft = { dueDate: '2026-12-22', repeat: 'none', quadrant: 'do_now', projectId: null, workDay: '' };
  let root;

  const render = async () => {
    await act(async () => {
      const el = React.createElement(TaskCreationFields, {
        draft,
        onChange: (patch) => { draft = { ...draft, ...patch }; },
        today: '2026-12-20',
        projects: [],
        matrix: true,
      });
      if (root) root.update(el);
      else root = create(el);
    });
  };

  await render();
  const timeInput = findAll(root.toJSON(), (n) => n.type === 'input' && n.props['aria-label'] === 'Reminder time for new task')[0];
  await act(async () => {
    timeInput.props.onChange({ target: { value: '09:30' } });
  });
  await render();
  // Defaulted reminder date to draft.dueDate when time picked first
  assert.equal(draft.reminderDateDraft, '2026-12-22');
  assert.equal(draft.reminderTimeDraft, '09:30');
  assert.ok(draft.remindAt);
  assert.ok(draft.reminderTimezone);

  // Click +1h preset
  const plusOneBtn = findAll(root.toJSON(), (n) => n.type === 'button' && textContent(n) === '+1h')[0];
  assert.ok(plusOneBtn);
  await act(async () => {
    plusOneBtn.props.onClick();
  });
  await render();
  assert.ok(draft.remindAt);

  // Click Clear
  const clearBtn = findAll(root.toJSON(), (n) => n.type === 'button' && textContent(n) === 'Clear')[0];
  assert.ok(clearBtn);
  await act(async () => {
    clearBtn.props.onClick();
  });
  await render();
  assert.equal(draft.remindAt, '');
  assert.equal(draft.reminderTimezone, '');
  assert.equal(draft.reminderDateDraft, '');
  assert.equal(draft.reminderTimeDraft, '');
});

test('TodoDetailDialog edits/clears reminders for manual tasks, shows inline enable alerts, and hides editor for derived items', async () => {
  const { TodoDetailDialog } = await loadComponents();
  const updates = [];
  let enableCalls = 0;

  const baseTodo = {
    _id: 'todo-1',
    title: 'Submit VAT return',
    status: 'Open',
    dueDate: '2026-12-21',
    isDerived: false,
    remindAt: '2026-12-21T09:00:00.000Z',
    reminderTimezone: 'Europe/London',
    reminderSentAt: '',
  };

  let root;
  const render = async (overrides = {}) => {
    await act(async () => {
      const el = React.createElement(TodoDetailDialog, {
        todo: baseTodo,
        canEdit: true,
        projectOptions: [],
        onClose: () => {},
        onDeleteTodo: () => {},
        onUpdateTodo: (id, field, value) => { updates.push({ id, field, value }); },
        recurrenceOptions: [{ value: 'none', label: 'One-time' }],
        statusClass: () => '',
        reminderAlerts: {
          supported: true,
          enabled: false,
          busy: false,
          message: '',
          enableAlerts: async () => { enableCalls += 1; },
        },
        ...overrides,
      });
      if (root) root.update(el);
      else root = create(el);
    });
  };

  await render();
  const json = root.toJSON();
  const enableBtn = findAll(json, (n) => n.type === 'button' && textContent(n) === 'Enable phone alerts')[0];
  assert.ok(enableBtn, 'expected inline Enable phone alerts button');
  await act(async () => {
    enableBtn.props.onClick();
  });
  assert.equal(enableCalls, 1);

  const timeInput = findAll(root.toJSON(), (n) => n.type === 'input' && n.props['aria-label'] === 'Reminder time')[0];
  await act(async () => {
    timeInput.props.onChange({ target: { value: '14:15' } });
  });
  assert.equal(updates.at(-1).id, 'todo-1');
  assert.equal(updates.at(-1).field, 'reminder');
  assert.ok(updates.at(-1).value.remindAt);
  assert.ok(updates.at(-1).value.reminderTimezone);

  const clearBtn = findAll(root.toJSON(), (n) => n.type === 'button' && textContent(n) === 'Clear reminder')[0];
  await act(async () => {
    clearBtn.props.onClick();
  });
  const cleared = updates.at(-1);
  assert.equal(cleared.id, 'todo-1');
  assert.equal(cleared.field, 'reminder');
  assert.equal(cleared.value.remindAt, '');
  assert.equal(cleared.value.reminderTimezone, '');

  // Derived items omit Reminder editor section
  await render({ todo: { ...baseTodo, isDerived: true, source: 'Action Log' } });
  const derivedReminderSection = findAll(root.toJSON(), (n) => n.type === 'section' && n.props['aria-label'] === 'Reminder');
  assert.equal(derivedReminderSection.length, 0);

  // Editing a reminder whose saved timezone differs from the browser timezone (e.g. America/New_York in Europe/London)
  // saves in the same timezone used to display it.
  const nyUpdates = [];
  await render({
    todo: {
      ...baseTodo,
      remindAt: '2026-12-21T14:00:00.000Z', // 09:00 EST
      reminderTimezone: 'America/New_York',
    },
    onUpdateTodo: (id, field, value) => { nyUpdates.push({ id, field, value }); },
  });
  const nyTimeInput = findAll(root.toJSON(), (n) => n.type === 'input' && n.props['aria-label'] === 'Reminder time')[0];
  assert.equal(nyTimeInput.props.value, '09:00');
  await act(async () => {
    nyTimeInput.props.onChange({ target: { value: '09:30' } });
  });
  assert.equal(nyUpdates.at(-1).value.reminderTimezone, 'America/New_York');
  assert.equal(nyUpdates.at(-1).value.remindAt, '2026-12-21T14:30:00.000Z');

  // Recurring manual task displays repeating summary note inside Reminder section
  await render({
    todo: {
      ...baseTodo,
      recurrence: { type: 'weekdays', interval: 1 },
    },
    recurrenceLabel: () => 'Weekdays',
  });
  const reminderSection = findAll(root.toJSON(), (n) => n.type === 'section' && n.props['aria-label'] === 'Reminder')[0];
  assert.match(textContent(reminderSection), /Repeats Weekdays at 09:00 · Next:/);

  // Completed recurring task hides the repeating "Next:" summary note
  await render({
    todo: {
      ...baseTodo,
      status: 'Done',
      recurrence: { type: 'weekdays', interval: 1 },
    },
    recurrenceLabel: () => 'Weekdays',
  });
  const doneReminderSection = findAll(root.toJSON(), (n) => n.type === 'section' && n.props['aria-label'] === 'Reminder')[0];
  assert.doesNotMatch(textContent(doneReminderSection), /Repeats Weekdays/);
});

test('TodoViewHeaderControls renders 6 focus buttons and shows phone alerts bar only in Reminders view', async () => {
  const { TodoViewHeaderControls } = await loadComponents();
  const noop = () => {};
  let testCalls = 0;

  const baseProps = {
    activeFilterCount: 0,
    bucketFilter: [],
    bucketOptions: [],
    clearAllFilters: noop,
    focusCounts: { today: 1, tomorrow: 0, mine: 2, 'next-seven-days': 3, reminders: 4, all: 5 },
    focusView: 'today',
    futureItemCount: 0,
    futureMonthCount: 0,
    isMobile: false,
    loadingAllProjects: false,
    ownerFilter: [],
    ownerOptions: [],
    onFocusViewChange: noop,
    onScopeChange: noop,
    projectFilter: [],
    projectSelectOptions: [],
    recurrenceFilter: [],
    recurrenceOptions: [],
    scope: 'all',
    searchQuery: '',
    setBucketFilter: noop,
    setOwnerFilter: noop,
    setProjectFilter: noop,
    setRecurrenceFilter: noop,
    setSearchQuery: noop,
    setShowFutureMonths: noop,
    setShowMobileFilters: noop,
    setSourceFilter: noop,
    setViewMode: noop,
    showFutureMonths: false,
    showMobileFilters: false,
    sourceFilter: [],
    sourceOptions: [],
    viewMode: 'list',
    visibleOpenTodos: [],
    reminderAlerts: {
      supported: true,
      enabled: true,
      busy: false,
      message: '',
      enableAlerts: noop,
      sendTestAlert: async () => { testCalls += 1; },
    },
  };

  let root;
  await act(async () => {
    root = create(React.createElement(TodoViewHeaderControls, baseProps));
  });
  const focusButtons = findAll(root.toJSON(), (n) => n.type === 'div' && n.props['aria-label'] === 'Task focus')[0].children;
  assert.equal(focusButtons.length, 6);
  assert.ok(focusButtons.some((btn) => textContent(btn).includes('Reminders') && textContent(btn).includes('4')));
  assert.equal(findAll(root.toJSON(), (n) => n.props?.['aria-label'] === 'Phone reminder alerts').length, 0);

  await act(async () => {
    root.update(React.createElement(TodoViewHeaderControls, { ...baseProps, focusView: 'reminders' }));
  });
  const alertBar = findAll(root.toJSON(), (n) => n.props?.['aria-label'] === 'Phone reminder alerts')[0];
  assert.ok(alertBar, 'expected phone reminder alerts bar in Reminders view');
  const testBtn = findAll(alertBar, (n) => n.type === 'button' && textContent(n) === 'Send test reminder')[0];
  assert.ok(testBtn);
  await act(async () => {
    testBtn.props.onClick();
  });
  assert.equal(testCalls, 1);
});
