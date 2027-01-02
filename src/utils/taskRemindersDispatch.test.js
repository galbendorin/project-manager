import test from 'node:test';
import assert from 'node:assert/strict';

import { createTaskRemindersDispatcher } from '../../api/_taskRemindersDispatch.js';

const createStubSupabase = ({
  todos = [],
  projects = [],
  projectMembers = [],
  orgMembers = [],
  subscriptions = [],
  claimRaceIds = new Set(),
  missingReminderSchema = false,
  missingOrgColumn = false,
} = {}) => {
  const claimUpdates = [];

  const buildChain = (table, action = 'select', payload = null) => {
    const filters = [];
    const orderCols = [];
    let rangeBounds = null;
    const chain = {
      eq(col, val) {
        filters.push({ op: 'eq', col, val });
        return chain;
      },
      is(col, val) {
        filters.push({ op: 'is', col, val });
        return chain;
      },
      not(col, op, val) {
        filters.push({ op: 'not', innerOp: op, col, val });
        return chain;
      },
      lte(col, val) {
        filters.push({ op: 'lte', col, val });
        return chain;
      },
      in(col, val) {
        filters.push({ op: 'in', col, val });
        return chain;
      },
      order(col) {
        orderCols.push(col);
        return chain;
      },
      range(from, to) {
        rangeBounds = { from, to };
        return chain;
      },
      select() {
        if (action === 'update') {
          const idFilter = filters.find((f) => f.col === 'id')?.val;
          if (claimRaceIds.has(idFilter)) {
            return Promise.resolve({ data: [], error: null });
          }
          const todo = todos.find((row) => row.id === idFilter);
          if (!todo) return Promise.resolve({ data: [], error: null });
          const remindFilter = filters.find((f) => f.col === 'remind_at')?.val;
          const statusFilter = filters.find((f) => f.col === 'status')?.val;
          const sentFilter = filters.find((f) => f.col === 'reminder_sent_at');
          const updatedAtFilter = filters.find((f) => f.col === 'updated_at');
          if (statusFilter && todo.status !== statusFilter) return Promise.resolve({ data: [], error: null });
          if (remindFilter && todo.remind_at !== remindFilter) return Promise.resolve({ data: [], error: null });
          if (sentFilter && sentFilter.op === 'is' && (todo.reminder_sent_at ?? null) !== sentFilter.val) {
            return Promise.resolve({ data: [], error: null });
          }
          if (sentFilter && sentFilter.op === 'eq' && (todo.reminder_sent_at ?? null) !== sentFilter.val) {
            return Promise.resolve({ data: [], error: null });
          }
          if (updatedAtFilter && updatedAtFilter.op === 'eq' && todo.updated_at !== updatedAtFilter.val) {
            return Promise.resolve({ data: [], error: null });
          }
          if (updatedAtFilter && updatedAtFilter.op === 'is' && (todo.updated_at ?? null) !== updatedAtFilter.val) {
            return Promise.resolve({ data: [], error: null });
          }
          const isReschedule = Object.prototype.hasOwnProperty.call(payload, 'remind_at');
          if (isReschedule) {
            todo.remind_at = payload.remind_at;
          }
          todo.reminder_sent_at = payload.reminder_sent_at;
          claimUpdates.push({
            id: idFilter,
            phase: isReschedule ? 'reschedule' : 'claim',
            value: payload.reminder_sent_at,
            ...(isReschedule ? { remindAt: payload.remind_at } : {}),
          });
          return Promise.resolve({
            data: [{
              id: idFilter,
              updated_at: todo.updated_at,
              recurrence: todo.recurrence,
              reminder_timezone: todo.reminder_timezone,
            }],
            error: null,
          });
        }
        return chain;
      },
      then(resolve, reject) {
        if (action === 'update') {
          const idFilter = filters.find((f) => f.col === 'id')?.val;
          const remindFilter = filters.find((f) => f.col === 'remind_at')?.val;
          const sentFilter = filters.find((f) => f.col === 'reminder_sent_at')?.val;
          const todo = todos.find((row) => row.id === idFilter);
          if (todo && todo.remind_at === remindFilter && todo.reminder_sent_at === sentFilter) {
            todo.reminder_sent_at = payload.reminder_sent_at;
            claimUpdates.push({ id: idFilter, phase: 'rollback', value: payload.reminder_sent_at });
          }
          return Promise.resolve({ data: null, error: null }).then(resolve, reject);
        }

        if (table === 'manual_todos' && missingReminderSchema) {
          return Promise.resolve({
            data: null,
            error: { code: '42703', message: 'column manual_todos.remind_at does not exist' },
          }).then(resolve, reject);
        }
        if (table === 'projects' && missingOrgColumn && chain._selectClause?.includes('organization_id')) {
          return Promise.resolve({
            data: null,
            error: { code: '42703', message: 'column projects.organization_id does not exist' },
          }).then(resolve, reject);
        }
        if (table === 'organization_members') {
          const selectedCols = String(chain._selectClause || '').split(',').map((s) => s.trim());
          if (selectedCols.includes('id') || orderCols.includes('id')) {
            return Promise.resolve({
              data: null,
              error: { code: '42703', message: 'column organization_members.id does not exist' },
            }).then(resolve, reject);
          }
        }

        let rows = [];
        if (table === 'manual_todos') rows = [...todos];
        if (table === 'projects') rows = [...projects];
        if (table === 'project_members') rows = [...projectMembers];
        if (table === 'organization_members') rows = [...orgMembers];
        if (table === 'push_subscriptions') rows = [...subscriptions];

        for (const f of filters) {
          if (f.op === 'eq') rows = rows.filter((r) => r[f.col] === f.val);
          if (f.op === 'is') rows = rows.filter((r) => (r[f.col] ?? null) === f.val);
          if (f.op === 'not' && f.innerOp === 'is') rows = rows.filter((r) => (r[f.col] ?? null) !== f.val);
          if (f.op === 'lte') rows = rows.filter((r) => new Date(r[f.col]).getTime() <= new Date(f.val).getTime());
          if (f.op === 'in') rows = rows.filter((r) => f.val.includes(r[f.col]));
        }
        if (orderCols.length > 0) {
          rows.sort((a, b) => {
            for (const col of orderCols) {
              const cmp = String(a[col] ?? '').localeCompare(String(b[col] ?? ''));
              if (cmp !== 0) return cmp;
            }
            return 0;
          });
        }
        if (rangeBounds) {
          rows = rows.slice(rangeBounds.from, rangeBounds.to + 1);
        }
        return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
      },
    };
    return chain;
  };

  return {
    claimUpdates,
    from(table) {
      return {
        select(clause) {
          const c = buildChain(table, 'select');
          c._selectClause = clause;
          return c;
        },
        update(payload) {
          return buildChain(table, 'update', payload);
        },
      };
    },
  };
};

test('taskRemindersDispatch skips cleanly when schema columns are not yet deployed', async () => {
  const supabase = createStubSupabase({ missingReminderSchema: true });
  const dispatch = createTaskRemindersDispatcher({
    supabase,
    now: () => new Date('2026-12-20T12:00:00Z'),
    isPushConfigured: () => true,
    sendPush: async () => {},
    deactivatePush: async () => {},
  });
  const result = await dispatch();
  assert.equal(result.ok, true);
  assert.equal(result.skipped, 'reminder_schema_unavailable');
  assert.equal(result.sent, 0);
});

test('taskRemindersDispatch enforces access checks, stale window, claims atomically, and rolls back on failure', async () => {
  const now = new Date('2026-12-20T12:00:00Z');
  const todos = [
    {
      id: 'todo-private-ok',
      user_id: 'user-a',
      assignee_user_id: 'user-a',
      project_id: null,
      title: 'Pick up parcel',
      status: 'Open',
      remind_at: '2026-12-20T11:55:00Z',
      reminder_timezone: 'Europe/London',
      reminder_sent_at: null,
    },
    {
      id: 'todo-stale',
      user_id: 'user-a',
      assignee_user_id: 'user-a',
      project_id: null,
      title: 'Old reminder',
      status: 'Open',
      remind_at: '2026-12-20T08:00:00Z',
      reminder_timezone: 'Europe/London',
      reminder_sent_at: null,
    },
    {
      id: 'todo-unauth-private',
      user_id: 'user-a',
      assignee_user_id: 'user-b',
      project_id: null,
      title: 'Wrong assignee',
      status: 'Open',
      remind_at: '2026-12-20T11:55:00Z',
      reminder_timezone: 'Europe/London',
      reminder_sent_at: null,
    },
    {
      id: 'todo-org-ok',
      user_id: 'user-a',
      assignee_user_id: 'user-b',
      project_id: 'proj-org',
      title: 'Review org deck',
      status: 'Open',
      remind_at: '2026-12-20T11:50:00Z',
      reminder_timezone: 'Europe/London',
      reminder_sent_at: null,
    },
    {
      id: 'todo-unauth-proj',
      user_id: 'user-a',
      assignee_user_id: 'user-c',
      project_id: 'proj-org',
      title: 'No access',
      status: 'Open',
      remind_at: '2026-12-20T11:50:00Z',
      reminder_timezone: 'Europe/London',
      reminder_sent_at: null,
    },
    {
      id: 'todo-fail-rollback',
      user_id: 'user-d',
      assignee_user_id: 'user-d',
      project_id: null,
      title: 'Transient fail',
      status: 'Open',
      remind_at: '2026-12-20T11:58:00Z',
      reminder_timezone: 'Europe/London',
      reminder_sent_at: null,
    },
  ];

  const projects = [{ id: 'proj-org', user_id: 'user-a', name: 'Client Rollout', organization_id: 'org-1' }];
  const orgMembers = [{ organization_id: 'org-1', user_id: 'user-b' }];
  const subscriptions = [
    { id: 's1', user_id: 'user-a', endpoint: 'https://push.test/a', subscription: { endpoint: 'https://push.test/a' }, is_active: true },
    { id: 's2', user_id: 'user-b', endpoint: 'https://push.test/b', subscription: { endpoint: 'https://push.test/b' }, is_active: true },
    { id: 's3', user_id: 'user-d', endpoint: 'https://push.test/d', subscription: { endpoint: 'https://push.test/d' }, is_active: true },
  ];

  const sentPayloads = [];
  const deactivatedEndpoints = [];
  const supabase = createStubSupabase({ todos, projects, orgMembers, subscriptions });
  const dispatch = createTaskRemindersDispatcher({
    supabase,
    now: () => now,
    windowMinutes: 120,
    isPushConfigured: () => true,
    sendPush: async ({ subscription, payload }) => {
      if (subscription.endpoint === 'https://push.test/d') {
        const err = new Error('Gone');
        err.statusCode = 410;
        throw err;
      }
      sentPayloads.push({ endpoint: subscription.endpoint, payload });
      return {};
    },
    deactivatePush: async (endpoint) => {
      deactivatedEndpoints.push(endpoint);
    },
  });

  const result = await dispatch();
  assert.equal(result.ok, true);
  assert.equal(result.skippedStale, 1);
  assert.equal(result.skippedUnauthorized, 2);
  assert.equal(result.claimed, 3);
  assert.equal(result.sent, 2);
  assert.equal(result.failed, 1);
  assert.equal(result.deactivated, 1);
  assert.deepEqual(deactivatedEndpoints, ['https://push.test/d']);

  // Verify deep link payload
  const orgMsg = sentPayloads.find((item) => item.endpoint === 'https://push.test/b');
  assert.equal(orgMsg.payload.data.kind, 'task-reminder');
  assert.equal(orgMsg.payload.data.url, '/?shortcut=tasks&todoId=todo-org-ok');
  assert.equal(orgMsg.payload.body, 'Review org deck (Client Rollout)');

  // Verify transient/gone rollback cleared reminder_sent_at
  const rolledBack = todos.find((t) => t.id === 'todo-fail-rollback');
  assert.equal(rolledBack.reminder_sent_at, null);
  assert.ok(todos.find((t) => t.id === 'todo-private-ok').reminder_sent_at);
});

test('taskRemindersDispatch Option B auto-reschedules recurring tasks on send and self-heals stale/already-sent rows', async () => {
  // Friday 2026-12-25 09:05Z (weekdays task due 09:00Z -> next is Mon 2026-12-28 09:00Z)
  const now = new Date('2026-12-25T09:05:00.000Z');
  const todos = [
    {
      id: 'rec-due-weekdays',
      user_id: 'user-a',
      assignee_user_id: 'user-a',
      project_id: null,
      title: 'ANAF',
      status: 'Open',
      due_date: '2026-12-25',
      recurrence: { type: 'weekdays', interval: 1 },
      remind_at: '2026-12-25T09:00:00.000Z',
      reminder_timezone: 'Europe/London',
      reminder_sent_at: null,
    },
    {
      id: 'rec-due-fail',
      user_id: 'user-b',
      assignee_user_id: 'user-b',
      project_id: null,
      title: 'Transient fail recurring',
      status: 'Open',
      due_date: '2026-12-25',
      recurrence: { type: 'weekdays', interval: 1 },
      remind_at: '2026-12-25T09:00:00.000Z',
      reminder_timezone: 'Europe/London',
      reminder_sent_at: null,
    },
    {
      id: 'rec-stale-unsent',
      user_id: 'user-a',
      assignee_user_id: 'user-a',
      project_id: null,
      title: 'Missed recurring',
      status: 'Open',
      due_date: '2026-12-10',
      recurrence: { type: 'weekdays', interval: 1 },
      remind_at: '2026-12-10T09:00:00.000Z',
      reminder_timezone: 'Europe/London',
      reminder_sent_at: null,
    },
    {
      id: 'rec-already-sent',
      user_id: 'user-a',
      assignee_user_id: 'user-a',
      project_id: null,
      title: 'Already sent recurring',
      status: 'Open',
      due_date: '2026-12-24',
      recurrence: { type: 'weekdays', interval: 1 },
      remind_at: '2026-12-24T09:00:00.000Z',
      reminder_timezone: 'Europe/London',
      reminder_sent_at: '2026-12-24T09:01:00.000Z',
    },
    {
      id: 'rec-unauth',
      user_id: 'user-a',
      assignee_user_id: 'user-c',
      project_id: null,
      title: 'Unauthorized recurring',
      status: 'Open',
      due_date: '2026-12-24',
      recurrence: { type: 'weekdays', interval: 1 },
      remind_at: '2026-12-24T09:00:00.000Z',
      reminder_timezone: 'Europe/London',
      reminder_sent_at: '2026-12-24T09:01:00.000Z',
    },
    {
      id: 'one-time-sent',
      user_id: 'user-a',
      assignee_user_id: 'user-a',
      project_id: null,
      title: 'One-time task',
      status: 'Open',
      due_date: '2026-12-25',
      recurrence: null,
      remind_at: '2026-12-25T09:00:00.000Z',
      reminder_timezone: 'Europe/London',
      reminder_sent_at: null,
    },
  ];
  const subscriptions = [
    { id: 's1', user_id: 'user-a', endpoint: 'https://push.test/a', subscription: { endpoint: 'https://push.test/a' }, is_active: true },
    { id: 's2', user_id: 'user-b', endpoint: 'https://push.test/b', subscription: { endpoint: 'https://push.test/b' }, is_active: true },
  ];
  const sentBodies = [];
  const supabase = createStubSupabase({ todos, subscriptions });
  const dispatch = createTaskRemindersDispatcher({
    supabase,
    now: () => now,
    windowMinutes: 120,
    isPushConfigured: () => true,
    sendPush: async ({ subscription, payload }) => {
      if (subscription.endpoint === 'https://push.test/b') {
        const err = new Error('Server error');
        err.statusCode = 500;
        throw err;
      }
      sentBodies.push(payload.body);
      return {};
    },
    deactivatePush: async () => {},
  });

  const result = await dispatch();
  assert.equal(result.ok, true);
  assert.equal(result.sent, 2);
  assert.equal(result.failed, 1);
  assert.equal(result.rescheduled, 3);
  assert.equal(result.advancedStale, 2);
  assert.equal(result.skippedUnauthorized, 1);
  assert.deepEqual(sentBodies.sort(), ['ANAF', 'One-time task']);

  // Recurring due task fired AND auto-rescheduled to Monday 09:00Z with cleared reminder_sent_at
  const dueRec = todos.find((t) => t.id === 'rec-due-weekdays');
  assert.equal(dueRec.remind_at, '2026-12-28T09:00:00.000Z');
  assert.equal(dueRec.reminder_sent_at, null);

  // Transient failure rolled back sent_at WITHOUT advancing remind_at
  const failedRec = todos.find((t) => t.id === 'rec-due-fail');
  assert.equal(failedRec.remind_at, '2026-12-25T09:00:00.000Z');
  assert.equal(failedRec.reminder_sent_at, null);

  // Stale unsent recurring fast-forwarded without sending an old push
  const staleRec = todos.find((t) => t.id === 'rec-stale-unsent');
  assert.equal(staleRec.remind_at, '2026-12-28T09:00:00.000Z');
  assert.equal(staleRec.reminder_sent_at, null);

  // Already-sent open recurring self-healed to Monday 09:00Z
  const alreadySentRec = todos.find((t) => t.id === 'rec-already-sent');
  assert.equal(alreadySentRec.remind_at, '2026-12-28T09:00:00.000Z');
  assert.equal(alreadySentRec.reminder_sent_at, null);

  // Unauthorized recurring task was NOT touched
  const unauthRec = todos.find((t) => t.id === 'rec-unauth');
  assert.equal(unauthRec.remind_at, '2026-12-24T09:00:00.000Z');
  assert.equal(unauthRec.reminder_sent_at, '2026-12-24T09:01:00.000Z');

  // One-time task stays marked sent and does NOT reschedule
  const oneTime = todos.find((t) => t.id === 'one-time-sent');
  assert.equal(oneTime.remind_at, '2026-12-25T09:00:00.000Z');
  assert.ok(oneTime.reminder_sent_at);
});

test('taskRemindersDispatch skips recurring reschedule if task updated_at changed mid-send', async () => {
  const now = new Date('2026-12-25T09:05:00.000Z');
  const todos = [
    {
      id: 'rec-race-edit',
      user_id: 'user-a',
      assignee_user_id: 'user-a',
      project_id: null,
      title: 'ANAF switched to one-time',
      status: 'Open',
      due_date: '2026-12-25',
      recurrence: { type: 'weekdays', interval: 1 },
      remind_at: '2026-12-25T09:00:00.000Z',
      reminder_timezone: 'Europe/London',
      reminder_sent_at: null,
      updated_at: '2026-12-25T08:00:00.000Z',
    },
  ];
  const subscriptions = [
    { id: 's1', user_id: 'user-a', endpoint: 'https://push.test/a', subscription: { endpoint: 'https://push.test/a' }, is_active: true },
  ];
  const supabase = createStubSupabase({ todos, subscriptions });
  const dispatch = createTaskRemindersDispatcher({
    supabase,
    now: () => now,
    windowMinutes: 120,
    isPushConfigured: () => true,
    sendPush: async () => {
      // Simulate user switching repeat from Weekdays to One-time while push is in flight.
      todos[0].recurrence = null;
      todos[0].updated_at = '2026-12-25T09:05:01.000Z';
      return {};
    },
    deactivatePush: async () => {},
  });

  const result = await dispatch();
  assert.equal(result.sent, 1);
  assert.equal(result.rescheduled, 0);
  assert.equal(result.skippedRace, 1);
  assert.equal(todos[0].recurrence, null);
  assert.equal(todos[0].remind_at, '2026-12-25T09:00:00.000Z');
  assert.ok(todos[0].reminder_sent_at);
});

test('taskRemindersDispatch excludes recent in-flight claims from already-sent recovery so failed sends roll back and retry', async () => {
  const now = new Date('2026-12-25T09:05:00.000Z');
  const todos = [
    {
      id: 'rec-in-flight',
      user_id: 'user-a',
      assignee_user_id: 'user-a',
      project_id: null,
      title: 'ANAF overlapping claim',
      status: 'Open',
      due_date: '2026-12-25',
      recurrence: { type: 'weekdays', interval: 1 },
      remind_at: '2026-12-25T09:00:00.000Z',
      reminder_timezone: 'Europe/London',
      reminder_sent_at: null,
      updated_at: '2026-12-25T08:00:00.000Z',
    },
  ];
  const subscriptions = [
    { id: 's1', user_id: 'user-a', endpoint: 'https://push.test/a', subscription: { endpoint: 'https://push.test/a' }, is_active: true },
  ];
  const supabase = createStubSupabase({ todos, subscriptions });
  let overlapResult = null;
  let dispatchRef = null;

  dispatchRef = createTaskRemindersDispatcher({
    supabase,
    now: () => now,
    windowMinutes: 120,
    sentRecoveryGraceMinutes: 5,
    isPushConfigured: () => true,
    sendPush: async () => {
      if (!overlapResult) {
        // Trigger a second overlapping dispatch while the first sendPush is still pending.
        overlapResult = await dispatchRef();
        const err = new Error('Transient failure');
        err.statusCode = 500;
        throw err;
      }
      return {};
    },
    deactivatePush: async () => {},
  });

  const firstResult = await dispatchRef();
  assert.equal(overlapResult.rescheduled, 0);
  assert.equal(overlapResult.advancedStale, 0);
  assert.equal(firstResult.failed, 1);
  assert.equal(firstResult.rescheduled, 0);
  // First invocation rolled back cleanly and did NOT advance remind_at past today's window.
  assert.equal(todos[0].remind_at, '2026-12-25T09:00:00.000Z');
  assert.equal(todos[0].reminder_sent_at, null);
});
