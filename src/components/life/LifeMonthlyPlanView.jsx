import React, { useMemo, useState } from 'react';
import TaskReminderBadge from '../TaskReminderBadge';
import { buildReminderIsoFromLocalInputs, getBrowserTimeZone } from '../../utils/taskReminders';
import {
  DEFAULT_KAIZEN_LANES,
  filterLinkableTodos,
  formatPlanMonthLabel,
  getCurrentYearMonth,
  groupMonthlyItemsByLane,
  shiftYearMonth,
} from '../../utils/lifePlan';
import LifeLanesEditorModal from './LifeLanesEditorModal';
import LifeMonthRolloverModal from './LifeMonthRolloverModal';

function MonthlyPillarBlock({
  pillar,
  items,
  year,
  month,
  goals,
  allPillars,
  kaizenLanes,
  projects,
  projectsById,
  linkableTodos,
  saving,
  onCreateTask,
  onLinkTask,
  onUpdateLink,
  onUnlinkTask,
  onToggleDone,
}) {
  const defaultLane = kaizenLanes[0] || DEFAULT_KAIZEN_LANES[0];
  const [showAdd, setShowAdd] = useState(false);
  const [showLink, setShowLink] = useState(false);
  const [title, setTitle] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [reminderDate, setReminderDate] = useState('');
  const [reminderTime, setReminderTime] = useState('');
  const [motivation, setMotivation] = useState('want');
  const [kaizenLane, setKaizenLane] = useState(defaultLane);
  const [goalId, setGoalId] = useState('');
  const [projectId, setProjectId] = useState(pillar.linkedProjectId || '');
  const [selectedExistingId, setSelectedExistingId] = useState('');
  const [localError, setLocalError] = useState('');

  const effectiveKaizenLane = useMemo(() => {
    const matched = kaizenLanes.find((lane) => lane.toLowerCase() === String(kaizenLane || '').trim().toLowerCase());
    return matched || defaultLane;
  }, [defaultLane, kaizenLane, kaizenLanes]);

  const pillarGoals = useMemo(
    () => goals.filter((goal) => goal.pillarId === pillar.id && goal.year === year && goal.status !== 'dropped'),
    [goals, pillar.id, year],
  );

  const doneCount = items.filter((entry) => entry.todo.status === 'Done').length;

  const handleAddSubmit = async (event) => {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) {
      setLocalError('Enter a task title.');
      return;
    }
    let remindAt = '';
    let reminderTimezone = '';
    if (reminderDate || reminderTime) {
      reminderTimezone = getBrowserTimeZone();
      remindAt = buildReminderIsoFromLocalInputs(reminderDate, reminderTime, reminderTimezone);
      if (!remindAt) {
        setLocalError('Enter both a valid reminder date and time.');
        return;
      }
    }
    setLocalError('');
    const created = await onCreateTask({
      pillarId: pillar.id,
      goalId: goalId || null,
      year,
      month,
      title: trimmed,
      dueDate,
      remindAt,
      reminderTimezone,
      motivation,
      kaizenLane: effectiveKaizenLane,
      projectId: projectId || null,
    });
    if (created) {
      setTitle('');
      setDueDate('');
      setReminderDate('');
      setReminderTime('');
      setGoalId('');
      setMotivation('want');
      setKaizenLane(defaultLane);
      setShowAdd(false);
    }
  };

  const handleLinkSubmit = async (event) => {
    event.preventDefault();
    if (!selectedExistingId) return;
    const ok = await onLinkTask({
      todoId: selectedExistingId,
      pillarId: pillar.id,
      year,
      month,
      motivation: 'want',
      kaizenLane: defaultLane,
    });
    if (ok) {
      setSelectedExistingId('');
      setShowLink(false);
    }
  };

  return (
    <section
      id={`life-pillar-${pillar.id}`}
      className="rounded-2xl border border-slate-200 bg-white shadow-sm"
      style={{ borderLeftWidth: '5px', borderLeftColor: pillar.color }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 p-4 pb-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="break-words text-base font-bold text-slate-950">{pillar.name}</h3>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
              {doneCount}/{items.length} done
            </span>
            {items.length === 0 && (pillar.cadence || 'monthly') === 'monthly' ? (
              <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                Uncovered
              </span>
            ) : null}
          </div>
          {pillar.whyStatement ? (
            <p className="mt-1 break-words text-xs text-slate-500">{pillar.whyStatement}</p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => { setShowAdd((open) => !open); setShowLink(false); }}
            className="min-h-[40px] rounded-xl bg-indigo-700 px-3 text-xs font-semibold text-white hover:bg-indigo-800"
          >
            {showAdd ? 'Close' : '+ Add task'}
          </button>
          {linkableTodos.length > 0 ? (
            <button
              type="button"
              onClick={() => { setShowLink((open) => !open); setShowAdd(false); }}
              className="pm-subtle-button min-h-[40px] rounded-xl px-3 text-xs font-semibold"
            >
              {showLink ? 'Cancel' : 'Link existing'}
            </button>
          ) : null}
        </div>
      </div>

      {showAdd ? (
        <form onSubmit={handleAddSubmit} className="space-y-3 border-t border-slate-100 bg-slate-50/70 p-4">
          {localError ? (
            <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {localError}
            </p>
          ) : null}
          <input
            type="text"
            aria-label={`New task for ${pillar.name}`}
            value={title}
            maxLength={280}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={`Add task for ${pillar.name} in ${formatPlanMonthLabel(year, month, { short: true })}…`}
            className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
            autoFocus
          />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <label className="block space-y-1">
              <span className="text-[11px] font-semibold text-slate-600">Due date</span>
              <input
                type="date"
                value={dueDate}
                onChange={(event) => setDueDate(event.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] font-semibold text-slate-600">Flow lane</span>
              <select
                aria-label="Task flow lane"
                value={effectiveKaizenLane}
                onChange={(event) => setKaizenLane(event.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
              >
                {kaizenLanes.map((lane) => (
                  <option key={lane} value={lane}>{lane}</option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] font-semibold text-slate-600">Motivation</span>
              <select
                aria-label="Task motivation"
                value={motivation}
                onChange={(event) => setMotivation(event.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
              >
                <option value="want">Want</option>
                <option value="must">Must</option>
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] font-semibold text-slate-600">Project</span>
              <select
                aria-label="Task project"
                value={projectId}
                onChange={(event) => setProjectId(event.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
              >
                <option value="">Other / personal</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>{project.name}</option>
                ))}
              </select>
            </label>
            {pillarGoals.length > 0 ? (
              <label className="block space-y-1">
                <span className="text-[11px] font-semibold text-slate-600">Goal link</span>
                <select
                  aria-label="Linked goal"
                  value={goalId}
                  onChange={(event) => setGoalId(event.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
                >
                  <option value="">No specific goal</option>
                  {pillarGoals.map((goal) => (
                    <option key={goal.id} value={goal.id}>{goal.title}</option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-[11px] font-semibold text-slate-600">iPhone reminder date (optional)</span>
              <input
                type="date"
                value={reminderDate}
                onChange={(event) => setReminderDate(event.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] font-semibold text-slate-600">iPhone reminder time (optional)</span>
              <input
                type="time"
                value={reminderTime}
                onChange={(event) => setReminderTime(event.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
              />
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={saving || !title.trim()}
              className="pm-toolbar-primary min-h-[44px] rounded-xl px-4 text-sm font-semibold text-white disabled:opacity-55"
            >
              {saving ? 'Saving…' : 'Save task'}
            </button>
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="pm-subtle-button min-h-[44px] rounded-xl px-4 text-sm font-semibold"
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {showLink ? (
        <form onSubmit={handleLinkSubmit} className="flex flex-col gap-2 border-t border-slate-100 bg-slate-50/70 p-4 sm:flex-row">
          <select
            aria-label={`Select existing task for ${pillar.name}`}
            value={selectedExistingId}
            onChange={(event) => setSelectedExistingId(event.target.value)}
            className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
          >
            <option value="">Choose an existing open task…</option>
            {linkableTodos.map((todo) => (
              <option key={todo._id} value={todo._id}>
                {todo.title}{todo.dueDate ? ` (${todo.dueDate})` : ''}
              </option>
            ))}
          </select>
          <button
            type="submit"
            disabled={saving || !selectedExistingId}
            className="min-h-[44px] shrink-0 rounded-xl bg-indigo-700 px-4 text-sm font-semibold text-white disabled:opacity-55"
          >
            Link
          </button>
        </form>
      ) : null}

      <div className="border-t border-slate-100 px-4 py-3">
        {items.length === 0 ? (
          <p className="text-xs text-slate-400">
            No tasks planned for {pillar.name} in {formatPlanMonthLabel(year, month)}.
          </p>
        ) : (
          <ul className="space-y-2">
            {items.map(({ link, todo }) => {
              const done = todo.status === 'Done';
              const projectName = todo.projectId ? (projectsById.get(todo.projectId)?.name || '') : '';
              return (
                <li
                  key={todo._id}
                  className={`flex flex-col gap-2 rounded-xl border px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between ${
                    done ? 'border-emerald-200 bg-emerald-50/60' : 'border-slate-200 bg-slate-50/40'
                  }`}
                >
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    <button
                      type="button"
                      disabled={saving}
                      aria-label={done ? `Reopen ${todo.title}` : `Complete ${todo.title}`}
                      onClick={() => onToggleDone(todo)}
                      className={`mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border transition ${
                        done ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-slate-300 bg-white text-transparent hover:border-slate-400'
                      }`}
                    >
                      <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                      </svg>
                    </button>
                    <div className="min-w-0 flex-1">
                      <p className={`break-words text-sm font-medium ${done ? 'line-through text-slate-400' : 'text-slate-900'}`}>
                        {todo.title}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                        <span className={`rounded-full px-2 py-0.5 font-semibold ${
                          link.motivation === 'must' ? 'bg-amber-100 text-amber-800' : 'bg-sky-100 text-sky-800'
                        }`}>
                          {link.motivation === 'must' ? 'Must' : 'Want'}
                        </span>
                        {done && link.kaizenLane ? (
                          <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-slate-600">{link.kaizenLane}</span>
                        ) : null}
                        {projectName ? (
                          <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-slate-700">{projectName}</span>
                        ) : null}
                        {todo.dueDate ? <span>Due {todo.dueDate}</span> : null}
                        <TaskReminderBadge todo={todo} compact />
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 pl-8 sm:pl-0">
                    {!done ? (
                      <select
                        aria-label={`Move ${todo.title} to another lane`}
                        disabled={saving}
                        value={link.kaizenLane || defaultLane}
                        onChange={(event) => onUpdateLink(todo._id, { kaizenLane: event.target.value })}
                        className="min-h-[36px] max-w-[140px] rounded-lg border border-slate-200 bg-white px-2 text-[11px] text-slate-700"
                      >
                        {!kaizenLanes.some((lane) => lane.toLowerCase() === String(link.kaizenLane || '').toLowerCase()) && link.kaizenLane ? (
                          <option value={link.kaizenLane}>{link.kaizenLane}</option>
                        ) : null}
                        {kaizenLanes.map((lane) => (
                          <option key={lane} value={lane}>{lane}</option>
                        ))}
                      </select>
                    ) : null}
                    <select
                      aria-label={`Move ${todo.title} to another pillar`}
                      disabled={saving}
                      value={link.pillarId}
                      onChange={(event) => onUpdateLink(todo._id, { pillarId: event.target.value })}
                      className="min-h-[36px] max-w-[140px] rounded-lg border border-slate-200 bg-white px-2 text-[11px] text-slate-700"
                    >
                      {allPillars.map((entry) => (
                        <option key={entry.id} value={entry.id}>{entry.name}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => onUnlinkTask(todo._id)}
                      className="min-h-[36px] rounded-lg px-2 text-[11px] font-medium text-slate-500 hover:bg-rose-50 hover:text-rose-700"
                    >
                      Remove
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}

function FlowLaneTaskRow({
  entry,
  lanes,
  laneIndex,
  projectsById,
  saving,
  onToggleDone,
  onUpdateLink,
  onUnlinkTask,
}) {
  const { link, todo, pillar } = entry;
  const done = todo.status === 'Done';
  const projectName = todo.projectId ? (projectsById.get(todo.projectId)?.name || '') : '';
  const hasNextLane = !done && laneIndex >= 0 && laneIndex < lanes.length - 1;
  const nextLane = hasNextLane ? lanes[laneIndex + 1] : '';

  return (
    <li
      className={`flex flex-col gap-2 rounded-xl border px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between ${
        done ? 'border-emerald-200 bg-emerald-50/60' : 'border-slate-200 bg-slate-50/50'
      }`}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <button
          type="button"
          disabled={saving}
          aria-label={done ? `Reopen ${todo.title}` : `Complete ${todo.title}`}
          onClick={() => onToggleDone(todo)}
          className={`mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border transition ${
            done ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-slate-300 bg-white text-transparent hover:border-slate-400'
          }`}
        >
          <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3">
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
          </svg>
        </button>
        <div className="min-w-0 flex-1">
          <p className={`break-words text-sm font-medium ${done ? 'line-through text-slate-400' : 'text-slate-900'}`}>
            {todo.title}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
            <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2 py-0.5 font-medium text-slate-700">
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: pillar.color }} aria-hidden="true" />
              <span>{pillar.name}</span>
            </span>
            <span className={`rounded-full px-2 py-0.5 font-semibold ${
              link.motivation === 'must' ? 'bg-amber-100 text-amber-800' : 'bg-sky-100 text-sky-800'
            }`}>
              {link.motivation === 'must' ? 'Must' : 'Want'}
            </span>
            {projectName ? (
              <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-slate-700">{projectName}</span>
            ) : null}
            {todo.dueDate ? <span>Due {todo.dueDate}</span> : null}
            <TaskReminderBadge todo={todo} compact />
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 pl-8 sm:pl-0">
        {!done ? (
          <select
            aria-label={`Move ${todo.title} to another lane`}
            disabled={saving}
            value={link.kaizenLane || lanes[0]}
            onChange={(event) => onUpdateLink(todo._id, { kaizenLane: event.target.value })}
            className="min-h-[36px] max-w-[150px] rounded-lg border border-slate-200 bg-white px-2 text-[11px] text-slate-700"
          >
            {!lanes.some((lane) => lane.toLowerCase() === String(link.kaizenLane || '').toLowerCase()) && link.kaizenLane ? (
              <option value={link.kaizenLane}>{link.kaizenLane}</option>
            ) : null}
            {lanes.map((lane) => (
              <option key={lane} value={lane}>{lane}</option>
            ))}
          </select>
        ) : null}
        {hasNextLane ? (
          <button
            type="button"
            disabled={saving}
            aria-label={`Advance ${todo.title} to ${nextLane}`}
            onClick={() => onUpdateLink(todo._id, { kaizenLane: nextLane })}
            className="min-h-[36px] rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 text-[11px] font-semibold text-indigo-800 hover:bg-indigo-100 disabled:opacity-50"
          >
            Next →
          </button>
        ) : null}
        <button
          type="button"
          disabled={saving}
          onClick={() => onUnlinkTask(todo._id)}
          className="min-h-[36px] rounded-lg px-2 text-[11px] font-medium text-slate-500 hover:bg-rose-50 hover:text-rose-700"
        >
          Remove
        </button>
      </div>
    </li>
  );
}

export default function LifeMonthlyPlanView({
  year,
  month,
  coverage,
  goals,
  projects,
  projectsById,
  todos,
  linkedTodoIds,
  shoppingProjectIds,
  kaizenLanes = DEFAULT_KAIZEN_LANES,
  previousMonthYear,
  previousMonth,
  previousMonthLabel = '',
  previousMonthUnfinished = [],
  currentMonthUnfinished = [],
  focusedPillarId,
  saving,
  onChangeMonth,
  onSelectTodayMonth,
  onFocusPillar,
  onSaveKaizenLanes,
  onRolloverTasks,
  onCreateTask,
  onLinkTask,
  onUpdateLink,
  onUnlinkTask,
  onToggleDone,
  onGoStrategy,
}) {
  const [viewMode, setViewMode] = useState('pillar');
  const [lanesEditorOpen, setLanesEditorOpen] = useState(false);
  const [rolloverState, setRolloverState] = useState(null);

  const safeLanes = kaizenLanes && kaizenLanes.length > 0 ? kaizenLanes : DEFAULT_KAIZEN_LANES;
  const linkableTodos = useMemo(
    () => filterLinkableTodos({ todos, linkedTodoIds, shoppingProjectIds }),
    [linkedTodoIds, shoppingProjectIds, todos],
  );

  const todayYm = getCurrentYearMonth();
  const isCurrentMonth = todayYm.year === year && todayYm.month === month;

  const visiblePillars = focusedPillarId
    ? coverage.activePillars.filter((pillar) => pillar.id === focusedPillarId)
    : coverage.activePillars;

  const filteredCoverage = useMemo(
    () => ({ ...coverage, activePillars: visiblePillars }),
    [coverage, visiblePillars],
  );

  const laneBoard = useMemo(
    () => groupMonthlyItemsByLane({ coverage: filteredCoverage, lanes: safeLanes }),
    [filteredCoverage, safeLanes],
  );

  const openRolloverFromPrevious = () => {
    const prev = previousMonthYear && previousMonth
      ? { year: previousMonthYear, month: previousMonth }
      : shiftYearMonth(year, month, -1);
    setRolloverState({
      sourceYear: prev.year,
      sourceMonth: prev.month,
      targetYear: year,
      targetMonth: month,
      items: previousMonthUnfinished,
    });
  };

  const openRolloverToNext = () => {
    const next = shiftYearMonth(year, month, 1);
    setRolloverState({
      sourceYear: year,
      sourceMonth: month,
      targetYear: next.year,
      targetMonth: next.month,
      items: currentMonthUnfinished,
    });
  };

  if (coverage.activePillars.length === 0) {
    return (
      <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-6 text-center shadow-sm">
        <h3 className="text-base font-bold text-slate-950">No life pillars yet</h3>
        <p className="mt-1 text-sm text-slate-500">Add or load starter pillars on the Strategy Board first.</p>
        <button
          type="button"
          onClick={onGoStrategy}
          className="pm-toolbar-primary mt-4 min-h-[44px] rounded-xl px-4 text-sm font-semibold text-white"
        >
          Go to Strategy Board
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-label="Previous month"
              onClick={() => onChangeMonth(-1)}
              className="pm-subtle-button inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-base font-bold"
            >
              ‹
            </button>
            <h2 className="min-w-[140px] text-center text-base font-bold text-slate-950 sm:text-lg">
              {formatPlanMonthLabel(year, month)}
            </h2>
            <button
              type="button"
              aria-label="Next month"
              onClick={() => onChangeMonth(1)}
              className="pm-subtle-button inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-base font-bold"
            >
              ›
            </button>
            {!isCurrentMonth ? (
              <button
                type="button"
                onClick={onSelectTodayMonth}
                className="pm-subtle-button min-h-[44px] rounded-xl px-3 text-xs font-semibold"
              >
                This month
              </button>
            ) : null}
          </div>

          <div className="text-xs text-slate-600">
            <strong>{coverage.coveredMonthlyPillars.length}/{coverage.monthlyTargetPillars.length}</strong> monthly pillars covered
            {' · '}
            <strong>{coverage.totalDoneTasks}/{coverage.totalPlannedTasks}</strong> tasks done
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1" role="group" aria-label="Monthly plan grouping">
            {[
              { id: 'pillar', label: 'By Pillar' },
              { id: 'lane', label: 'By Flow Lane' },
            ].map((mode) => {
              const active = viewMode === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setViewMode(mode.id)}
                  className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold transition ${
                    active ? 'bg-white text-slate-950 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {mode.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap gap-2">
            {onSaveKaizenLanes ? (
              <button
                type="button"
                onClick={() => setLanesEditorOpen(true)}
                className="pm-subtle-button min-h-[38px] rounded-xl px-3 text-xs font-semibold"
              >
                Edit lanes
              </button>
            ) : null}
            {onRolloverTasks && currentMonthUnfinished.length > 0 ? (
              <button
                type="button"
                onClick={openRolloverToNext}
                className="pm-subtle-button min-h-[38px] rounded-xl px-3 text-xs font-semibold"
              >
                Roll over open ({currentMonthUnfinished.length})
              </button>
            ) : null}
          </div>
        </div>

        <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Filter by life pillar">
          <button
            type="button"
            aria-pressed={!focusedPillarId}
            onClick={() => onFocusPillar('')}
            className={`min-h-[36px] rounded-full border px-3 text-xs font-semibold transition ${
              !focusedPillarId ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
            }`}
          >
            All pillars
          </button>
          {coverage.activePillars.map((pillar) => {
            const count = (coverage.itemsByPillarId.get(pillar.id) || []).length;
            const selected = focusedPillarId === pillar.id;
            const uncovered = count === 0 && (pillar.cadence || 'monthly') === 'monthly';
            return (
              <button
                key={pillar.id}
                type="button"
                aria-pressed={selected}
                onClick={() => onFocusPillar(selected ? '' : pillar.id)}
                className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition ${
                  selected
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : uncovered
                      ? 'border-amber-300 bg-amber-50 text-amber-900'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: pillar.color }} aria-hidden="true" />
                <span>{pillar.name}</span>
                <span className={selected ? 'text-slate-300' : 'text-slate-400'}>{count}</span>
              </button>
            );
          })}
        </div>
      </section>

      {onRolloverTasks && previousMonthUnfinished.length > 0 ? (
        <div
          role="region"
          aria-label="Unfinished tasks from previous month"
          className="flex flex-col gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950 sm:flex-row sm:items-center sm:justify-between"
        >
          <p>
            <strong>{previousMonthUnfinished.length}</strong> unfinished task{previousMonthUnfinished.length === 1 ? '' : 's'} from <strong>{previousMonthLabel}</strong>.
          </p>
          <button
            type="button"
            onClick={openRolloverFromPrevious}
            className="min-h-[38px] shrink-0 rounded-xl bg-amber-700 px-3.5 text-xs font-semibold text-white hover:bg-amber-800"
          >
            Review rollover
          </button>
        </div>
      ) : null}

      {viewMode === 'pillar' ? (
        <div className="space-y-4">
          {visiblePillars.map((pillar) => (
            <MonthlyPillarBlock
              key={`${pillar.id}:${year}-${month}`}
              pillar={pillar}
              items={coverage.itemsByPillarId.get(pillar.id) || []}
              year={year}
              month={month}
              goals={goals}
              allPillars={coverage.activePillars}
              kaizenLanes={safeLanes}
              projects={projects}
              projectsById={projectsById}
              linkableTodos={linkableTodos}
              saving={saving}
              onCreateTask={onCreateTask}
              onLinkTask={onLinkTask}
              onUpdateLink={onUpdateLink}
              onUnlinkTask={onUnlinkTask}
              onToggleDone={onToggleDone}
            />
          ))}
        </div>
      ) : (
        <div className="space-y-4">
          {laneBoard.laneGroups.map(({ lane, items }, laneIndex) => (
            <section key={lane} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between gap-2 pb-3">
                <h3 className="break-words text-base font-bold text-slate-950">{lane}</h3>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                  {items.length} open
                </span>
              </div>
              {items.length === 0 ? (
                <p className="border-t border-slate-100 pt-3 text-xs text-slate-400">No open tasks in {lane}.</p>
              ) : (
                <ul className="space-y-2 border-t border-slate-100 pt-3">
                  {items.map((entry) => (
                    <FlowLaneTaskRow
                      key={entry.todo._id}
                      entry={entry}
                      lanes={safeLanes}
                      laneIndex={laneIndex}
                      projectsById={projectsById}
                      saving={saving}
                      onToggleDone={onToggleDone}
                      onUpdateLink={onUpdateLink}
                      onUnlinkTask={onUnlinkTask}
                    />
                  ))}
                </ul>
              )}
            </section>
          ))}

          {laneBoard.overflowItems.length > 0 ? (
            <section className="rounded-2xl border border-amber-200 bg-amber-50/50 p-4 shadow-sm">
              <div className="flex items-center justify-between gap-2 pb-3">
                <h3 className="text-base font-bold text-amber-950">Other lane</h3>
                <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900">
                  {laneBoard.overflowItems.length} open
                </span>
              </div>
              <ul className="space-y-2 border-t border-amber-200/70 pt-3">
                {laneBoard.overflowItems.map((entry) => (
                  <FlowLaneTaskRow
                    key={entry.todo._id}
                    entry={entry}
                    lanes={safeLanes}
                    laneIndex={-1}
                    projectsById={projectsById}
                    saving={saving}
                    onToggleDone={onToggleDone}
                    onUpdateLink={onUpdateLink}
                    onUnlinkTask={onUnlinkTask}
                  />
                ))}
              </ul>
            </section>
          ) : null}

          {laneBoard.doneItems.length > 0 ? (
            <details className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <summary className="cursor-pointer min-h-[32px] text-xs font-bold text-slate-700">
                Completed in {formatPlanMonthLabel(year, month)} ({laneBoard.doneItems.length})
              </summary>
              <ul className="mt-3 space-y-2">
                {laneBoard.doneItems.map((entry) => (
                  <FlowLaneTaskRow
                    key={entry.todo._id}
                    entry={entry}
                    lanes={safeLanes}
                    laneIndex={-1}
                    projectsById={projectsById}
                    saving={saving}
                    onToggleDone={onToggleDone}
                    onUpdateLink={onUpdateLink}
                    onUnlinkTask={onUnlinkTask}
                  />
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      )}

      <LifeLanesEditorModal
        isOpen={lanesEditorOpen}
        lanes={safeLanes}
        saving={saving}
        onClose={() => setLanesEditorOpen(false)}
        onSave={onSaveKaizenLanes}
      />

      <LifeMonthRolloverModal
        isOpen={Boolean(rolloverState)}
        sourceYear={rolloverState?.sourceYear || year}
        sourceMonth={rolloverState?.sourceMonth || month}
        targetYear={rolloverState?.targetYear || year}
        targetMonth={rolloverState?.targetMonth || month}
        items={rolloverState?.items || []}
        firstLane={safeLanes[0] || DEFAULT_KAIZEN_LANES[0]}
        saving={saving}
        onClose={() => setRolloverState(null)}
        onApply={onRolloverTasks}
      />
    </div>
  );
}
