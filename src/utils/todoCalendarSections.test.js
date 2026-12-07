import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTodoCalendarSections,
  formatTodoMonthLabel,
  getTodoSectionDefaultDueDate,
} from './todoCalendarSections.js';

test('calendar sections order by date then Matrix importance across projects, keeping saved order for ties', () => {
  const doNowId = '11111111-1111-4111-8111-111111111111';
  const handleSoonId = '22222222-2222-4222-8222-222222222222';
  const optionalId = '33333333-3333-4333-8333-333333333333';
  const tieSecondId = '44444444-4444-4444-8444-444444444444';
  const tieFirstId = '55555555-5555-4555-8555-555555555555';
  const preferences = {
    [`manual:${doNowId}`]: { manual_quadrant: 'urgent_important' },
    [`manual:${handleSoonId}`]: { manual_quadrant: 'urgent_not_important' },
    [`manual:${optionalId}`]: { manual_quadrant: 'not_urgent_not_important' },
  };
  const items = [
    { _id: optionalId, projectName: 'Alpha', kanbanPosition: 1 },
    { _id: handleSoonId, projectId: 'a', projectName: 'Alpha', kanbanPosition: 2 },
    { _id: tieSecondId, projectId: 'a', projectName: 'Alpha', kanbanPosition: 4096 },
    { _id: tieFirstId, projectId: 'z', projectName: 'Zebra', kanbanPosition: 3072 },
    { _id: doNowId, projectName: 'Other', kanbanPosition: 9999 },
  ].map((item) => ({ ...item, title: item._id, status: 'Open', dueDate: '2026-10-09' }));
  const original = items.map((item) => item._id);
  const section = buildTodoCalendarSections(items, { today: '2026-10-07', preferences }).sections.find((item) => item.key === 'this_week');
  assert.deepEqual(
    section.items.map((item) => item._id),
    [doNowId, tieFirstId, tieSecondId, handleSoonId, optionalId],
  );
  assert.deepEqual(items.map((item) => item._id), original);
});

test('multi-day sections sort earlier dates first and break same-day ties by Matrix importance including derived tasks', () => {
  const projZ = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const projA = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const thuOptional = '11111111-1111-4111-8111-111111111111';
  const friDoNow = '22222222-2222-4222-8222-222222222222';
  const thuDoNowDerived = {
    _id: 'action_act-1',
    isDerived: true,
    projectId: projZ,
    projectName: 'Zebra',
    originType: 'register',
    originRegisterType: 'actions',
    originItemId: 'act-1',
    hasStableOriginId: true,
    title: 'Derived urgent action',
    dueDate: '2026-10-08',
    status: 'Open',
  };
  const items = [
    { _id: friDoNow, projectId: projA, projectName: 'Alpha', title: 'Friday urgent', dueDate: '2026-10-09', status: 'Open' },
    { _id: thuOptional, projectId: projA, projectName: 'Alpha', title: 'Thursday optional', dueDate: '2026-10-08', status: 'Open' },
    { _id: '33333333-3333-4333-8333-333333333333', projectId: projA, projectName: 'Alpha', title: 'Thursday default', dueDate: '2026-10-08', status: 'Open' },
    thuDoNowDerived,
  ];
  const preferences = {
    [`manual:${friDoNow}`]: { manual_quadrant: 'urgent_important' },
    [`manual:${thuOptional}`]: { manual_quadrant: 'not_urgent_not_important' },
    [`project:${projZ}:register:actions:act-1`]: { manual_quadrant: 'urgent_important' },
  };
  const thisWeek = buildTodoCalendarSections(items, { today: '2026-10-07', preferences }).sections.find((s) => s.key === 'this_week');
  assert.deepEqual(
    thisWeek.items.map((item) => item.title),
    ['Derived urgent action', 'Thursday default', 'Thursday optional', 'Friday urgent'],
  );
});

test('formatTodoMonthLabel returns month and short year', () => {
  assert.equal(formatTodoMonthLabel('2026-05'), "May '26");
});

test('buildTodoCalendarSections groups future work into calendar month sections', () => {
  const items = [
    { _id: '1', title: 'Overdue', dueDate: '2026-04-03', status: 'Open' },
    { _id: '2', title: 'Today', dueDate: '2026-04-06', status: 'Open' },
    { _id: '2b', title: 'This week', dueDate: '2026-04-09', status: 'Open' },
    { _id: '3', title: 'Next week', dueDate: '2026-04-15', status: 'Open' },
    { _id: '4', title: 'Later April', dueDate: '2026-04-28', status: 'Open' },
    { _id: '5', title: 'May task', dueDate: '2026-05-15', status: 'Open' },
    { _id: '6', title: 'No deadline', dueDate: '', status: 'Open' },
    { _id: '7', title: 'Far future', dueDate: '2027-06-01', status: 'Open' },
  ];

  const result = buildTodoCalendarSections(items, { today: '2026-04-06', showFutureMonths: true });

  assert.deepEqual(
    result.sections.map((section) => section.label),
    ['Passed deadline', 'Today', 'This week', 'Next week', "Apr '26", "May '26", 'Later / no deadline']
  );
  assert.equal(result.futureItemCount, 2);
  assert.equal(result.sections.find((section) => section.key === 'later').items.length, 2);
});

test('buildTodoCalendarSections can hide future month sections while keeping counts', () => {
  const items = [
    { _id: '4', title: 'Later April', dueDate: '2026-04-28', status: 'Open' },
    { _id: '5', title: 'May task', dueDate: '2026-05-15', status: 'Open' },
  ];

  const result = buildTodoCalendarSections(items, { today: '2026-04-06', showFutureMonths: false });

  assert.deepEqual(
    result.sections.map((section) => section.label),
    ['Passed deadline', 'Today', 'This week', 'Next week', 'Later / no deadline']
  );
  assert.equal(result.futureMonthSections.length, 2);
  assert.equal(result.futureItemCount, 2);
});

test('buildTodoCalendarSections respects saved manual task ordering inside a bucket', () => {
  const items = [
    { _id: 'a', title: 'Third', dueDate: '2026-04-09', status: 'Open', kanbanPosition: 3072 },
    { _id: 'b', title: 'First', dueDate: '2026-04-09', status: 'Open', kanbanPosition: 1024 },
    { _id: 'c', title: 'Second', dueDate: '2026-04-09', status: 'Open', kanbanPosition: 2048 },
  ];

  const result = buildTodoCalendarSections(items, { today: '2026-04-06', showFutureMonths: true });
  const thisWeek = result.sections.find((section) => section.key === 'this_week');

  assert.deepEqual(thisWeek.items.map((item) => item._id), ['b', 'c', 'a']);
});

test('getTodoSectionDefaultDueDate returns month-end for month sections', () => {
  assert.equal(getTodoSectionDefaultDueDate('month:2026-05'), '2026-05-31');
});

test('getTodoSectionDefaultDueDate returns today for the today section', () => {
  assert.equal(getTodoSectionDefaultDueDate('today', '2026-05-12'), '2026-05-12');
});
