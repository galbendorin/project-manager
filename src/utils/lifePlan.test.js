import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_KAIZEN_LANES,
  DEFAULT_LIFE_PILLAR_COLOR,
  MAX_KAIZEN_LANES,
  STARTER_LIFE_PILLARS,
  buildLifePillarTodoMeta,
  buildYearlyDoneSummary,
  computeMonthlyCoverage,
  extractLifePillarMeta,
  filterLinkableTodos,
  formatPlanMonthLabel,
  getCurrentYearMonth,
  getUnfinishedLinksForMonth,
  groupMonthlyItemsByLane,
  isValidLifeColor,
  matchLifePillarByNameOrId,
  normalizeKaizenLanes,
  normalizeLifeColor,
  shiftYearMonth,
  stripLifePillarTodoMeta,
} from './lifePlan.js';

test('color validation, starter pillars, and year-month shifting behave deterministically', () => {
  assert.equal(isValidLifeColor('#10b981'), true);
  assert.equal(isValidLifeColor('#10B981'), true);
  assert.equal(isValidLifeColor('emerald'), false);
  assert.equal(isValidLifeColor('#fff'), false);
  assert.equal(normalizeLifeColor('bad'), DEFAULT_LIFE_PILLAR_COLOR);

  assert.ok(STARTER_LIFE_PILLARS.length >= 10);
  assert.ok(STARTER_LIFE_PILLARS.every((p) => p.name && isValidLifeColor(p.color)));

  assert.deepEqual(getCurrentYearMonth(new Date(2026, 11, 22, 10, 0)), { year: 2026, month: 12 });
  assert.deepEqual(shiftYearMonth(2026, 12, 1), { year: 2027, month: 1 });
  assert.deepEqual(shiftYearMonth(2026, 1, -1), { year: 2025, month: 12 });
  assert.equal(formatPlanMonthLabel(2026, 12), 'December 2026');
  assert.equal(formatPlanMonthLabel(2026, 1, { short: true }), 'Jan 2026');
});

test('lifePillar meta helpers preserve reserved keys and validate hex color', () => {
  const existing = {
    projectPlanLink: { projectId: 'p1', taskId: 42 },
    recurrenceSourceTodoId: 'src-1',
    customFlag: true,
  };
  const merged = buildLifePillarTodoMeta(existing, { id: 'pil-1', name: 'Health', color: '#10B981' });
  assert.deepEqual(merged, {
    projectPlanLink: { projectId: 'p1', taskId: 42 },
    recurrenceSourceTodoId: 'src-1',
    customFlag: true,
    lifePillarId: 'pil-1',
    lifePillarName: 'Health',
    lifePillarColor: '#10b981',
  });
  assert.deepEqual(extractLifePillarMeta({ meta: merged }), {
    id: 'pil-1',
    name: 'Health',
    color: '#10b981',
  });
  assert.equal(extractLifePillarMeta({ meta: { lifePillarName: 'Health', lifePillarColor: 'not-hex' } }), null);
  assert.equal(extractLifePillarMeta({ meta: {} }), null);

  const stripped = stripLifePillarTodoMeta(merged);
  assert.deepEqual(stripped, existing);
});

test('computeMonthlyCoverage counts monthly target pillars, open/done totals, and ignores archived pillars', () => {
  const pillars = [
    { id: 'p-health', name: 'Health', color: '#10b981', cadence: 'monthly', sortOrder: 0, archivedAt: '' },
    { id: 'p-family', name: 'Family', color: '#eab308', cadence: 'monthly', sortOrder: 1, archivedAt: '' },
    { id: 'p-soc', name: 'Society', color: '#22c55e', cadence: 'quarterly', sortOrder: 2, archivedAt: '' },
    { id: 'p-arch', name: 'Old', color: '#64748b', cadence: 'monthly', sortOrder: 3, archivedAt: '2026-10-01T00:00:00Z' },
  ];
  const todosById = new Map([
    ['t1', { _id: 't1', title: 'Run 5k', status: 'Done', dueDate: '2026-12-05' }],
    ['t2', { _id: 't2', title: 'Book GP', status: 'Open', dueDate: '2026-12-10' }],
    ['t3', { _id: 't3', title: 'Old task', status: 'Open', dueDate: '2026-12-11' }],
    ['t4', { _id: 't4', title: 'Nov task', status: 'Open', dueDate: '2026-11-11' }],
  ]);
  const links = [
    { todoId: 't1', pillarId: 'p-health', planYear: 2026, planMonth: 12, motivation: 'want' },
    { todoId: 't2', pillarId: 'p-health', planYear: 2026, planMonth: 12, motivation: 'must' },
    { todoId: 't3', pillarId: 'p-arch', planYear: 2026, planMonth: 12, motivation: 'want' },
    { todoId: 't4', pillarId: 'p-family', planYear: 2026, planMonth: 11, motivation: 'want' },
  ];

  const coverage = computeMonthlyCoverage({ pillars, links, todosById, year: 2026, month: 12 });
  assert.equal(coverage.totalActivePillars, 3);
  assert.equal(coverage.monthlyTargetPillars.length, 2);
  assert.equal(coverage.coveredMonthlyPillars.length, 1);
  assert.equal(coverage.uncoveredMonthlyPillars[0].id, 'p-family');
  assert.equal(coverage.totalPlannedTasks, 2);
  assert.equal(coverage.totalDoneTasks, 1);
  // Open task sorts before done task inside pillar block
  assert.deepEqual(
    coverage.itemsByPillarId.get('p-health').map((entry) => entry.todo._id),
    ['t2', 't1'],
  );
});

test('buildYearlyDoneSummary includes archived pillars and computes want/must balance accurately', () => {
  const pillars = [
    { id: 'p-health', name: 'Health', color: '#10b981', archivedAt: '' },
    { id: 'p-arch', name: 'Retired Goal', color: '#64748b', archivedAt: '2026-11-01T00:00:00Z' },
  ];
  const todosById = new Map([
    ['t1', { _id: 't1', title: 'Half marathon', status: 'Done', completedAt: '2026-06-15T09:00:00Z' }],
    ['t2', { _id: 't2', title: 'Annual checkup', status: 'Done', completedAt: '2026-02-10T09:00:00Z' }],
    ['t3', { _id: 't3', title: 'Old milestone', status: 'Done', completedAt: '2026-09-20T09:00:00Z' }],
    ['t4', { _id: 't4', title: 'Still open', status: 'Open', completedAt: '' }],
    ['t5', { _id: 't5', title: 'Done in 2025', status: 'Done', completedAt: '2025-12-30T09:00:00Z' }],
  ]);
  const links = [
    { todoId: 't1', pillarId: 'p-health', planYear: 2026, planMonth: 6, motivation: 'want' },
    { todoId: 't2', pillarId: 'p-health', planYear: 2026, planMonth: 2, motivation: 'must' },
    { todoId: 't3', pillarId: 'p-arch', planYear: 2026, planMonth: 9, motivation: 'want' },
    { todoId: 't4', pillarId: 'p-health', planYear: 2026, planMonth: 12, motivation: 'want' },
    { todoId: 't5', pillarId: 'p-health', planYear: 2025, planMonth: 12, motivation: 'want' },
  ];

  const summary = buildYearlyDoneSummary({ pillars, links, todosById, year: 2026 });
  assert.equal(summary.totalCompleted, 3);
  assert.equal(summary.wantCount, 2);
  assert.equal(summary.mustCount, 1);
  assert.equal(summary.byPillar[0].pillar.id, 'p-health');
  assert.equal(summary.byPillar[0].count, 2);
  assert.equal(summary.byPillar[0].percent, 67);
  assert.equal(summary.byPillar[1].pillar.id, 'p-arch');
  assert.equal(summary.byPillar[1].pillar.name, 'Retired Goal');
  assert.deepEqual(summary.byMonth.map((b) => b.month), [9, 6, 2]);
});

test('filterLinkableTodos excludes done, already-linked, and Shopping List tasks', () => {
  const result = filterLinkableTodos({
    todos: [
      { _id: 't1', title: 'Open normal', status: 'Open', projectId: 'proj-work', dueDate: '2026-12-25' },
      { _id: 't2', title: 'Done task', status: 'Done', projectId: null },
      { _id: 't3', title: 'Already linked', status: 'Open', projectId: null },
      { _id: 't4', title: 'Buy milk', status: 'Open', projectId: 'proj-shop' },
      { _id: 't5', title: 'Open personal', status: 'Open', projectId: null, dueDate: '2026-12-20' },
    ],
    linkedTodoIds: new Set(['t3']),
    shoppingProjectIds: new Set(['proj-shop']),
  });
  assert.deepEqual(result.map((t) => t._id), ['t5', 't1']);
});

test('normalizeKaizenLanes deduplicates case-insensitively, trims, caps at MAX_KAIZEN_LANES, and falls back to defaults', () => {
  assert.deepEqual(normalizeKaizenLanes([]), [...DEFAULT_KAIZEN_LANES]);
  assert.deepEqual(normalizeKaizenLanes(null), [...DEFAULT_KAIZEN_LANES]);
  assert.deepEqual(
    normalizeKaizenLanes(['  Planned ', 'planned', 'Today', '', 'Waiting', 'Focus']),
    ['Planned', 'Today', 'Waiting', 'Focus'],
  );
  const many = Array.from({ length: 12 }, (_, idx) => `Lane ${idx + 1}`);
  assert.equal(normalizeKaizenLanes(many).length, MAX_KAIZEN_LANES);
});

test('matchLifePillarByNameOrId supports exact, normalized alphanumeric, and unique prefix matching while excluding archived pillars', () => {
  const pillars = [
    { id: 'p-health', name: 'Health', archivedAt: '' },
    { id: 'p-growth', name: 'Personal Growth', archivedAt: '' },
    { id: 'p-fin', name: 'Finance', archivedAt: '' },
    { id: 'p-fam', name: 'Family', archivedAt: '' },
    { id: 'p-arch', name: 'Old Hobby', archivedAt: '2026-10-01T00:00:00Z' },
  ];

  assert.equal(matchLifePillarByNameOrId(pillars, { pillarId: 'p-health' })?.id, 'p-health');
  assert.equal(matchLifePillarByNameOrId(pillars, { pillarId: 'p-arch' }), null);
  assert.equal(matchLifePillarByNameOrId(pillars, { pillarName: 'health' })?.id, 'p-health');
  assert.equal(matchLifePillarByNameOrId(pillars, { pillarName: 'personal-growth' })?.id, 'p-growth');
  assert.equal(matchLifePillarByNameOrId(pillars, { pillarName: 'PersonalGrowth' })?.id, 'p-growth');
  assert.equal(matchLifePillarByNameOrId(pillars, { pillarName: 'fin' })?.id, 'p-fin');
  // Ambiguous prefix ("f" matches Finance and Family) must return null.
  assert.equal(matchLifePillarByNameOrId(pillars, { pillarName: 'f' }), null);
  assert.equal(matchLifePillarByNameOrId(pillars, { pillarName: 'Old Hobby' }), null);
});

test('getUnfinishedLinksForMonth and groupMonthlyItemsByLane organize rollover and flow lanes cleanly', () => {
  const pillars = [
    { id: 'p-health', name: 'Health', color: '#10b981', cadence: 'monthly', sortOrder: 0, archivedAt: '' },
    { id: 'p-career', name: 'Career', color: '#a855f7', cadence: 'monthly', sortOrder: 1, archivedAt: '' },
  ];
  const todosById = new Map([
    ['t1', { _id: 't1', title: 'Book GP', status: 'Open', dueDate: '2026-11-10' }],
    ['t2', { _id: 't2', title: 'Run 5k', status: 'Done', dueDate: '2026-11-05' }],
    ['t3', { _id: 't3', title: 'Update CV', status: 'Open', dueDate: '2026-11-20' }],
    ['t4', { _id: 't4', title: 'Legacy lane task', status: 'Open', dueDate: '2026-11-25' }],
  ]);
  const links = [
    { todoId: 't1', pillarId: 'p-health', planYear: 2026, planMonth: 11, kaizenLane: 'Today' },
    { todoId: 't2', pillarId: 'p-health', planYear: 2026, planMonth: 11, kaizenLane: 'Planned' },
    { todoId: 't3', pillarId: 'p-career', planYear: 2026, planMonth: 11, kaizenLane: 'Ball on my side' },
    { todoId: 't4', pillarId: 'p-career', planYear: 2026, planMonth: 11, kaizenLane: 'Old Custom Lane' },
  ];

  const unfinished = getUnfinishedLinksForMonth({ pillars, links, todosById, year: 2026, month: 11 });
  assert.deepEqual(unfinished.map((e) => e.todo._id), ['t1', 't3', 't4']);

  const coverage = computeMonthlyCoverage({ pillars, links, todosById, year: 2026, month: 11 });
  const grouped = groupMonthlyItemsByLane({ coverage, lanes: DEFAULT_KAIZEN_LANES });
  assert.equal(grouped.totalOpen, 3);
  assert.deepEqual(grouped.doneItems.map((e) => e.todo._id), ['t2']);
  assert.deepEqual(grouped.overflowItems.map((e) => e.todo._id), ['t4']);
  assert.deepEqual(
    grouped.laneGroups.find((g) => g.lane === 'Today').items.map((e) => e.todo._id),
    ['t1'],
  );
  assert.deepEqual(
    grouped.laneGroups.find((g) => g.lane === 'Ball on my side').items.map((e) => e.todo._id),
    ['t3'],
  );
});
