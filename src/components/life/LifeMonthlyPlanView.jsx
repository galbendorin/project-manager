import React, { useMemo, useState } from 'react';
import TaskReminderBadge from '../TaskReminderBadge';
import { buildReminderIsoFromLocalInputs, getBrowserTimeZone } from '../../utils/taskReminders';
import {
  filterLinkableTodos,
  formatPlanMonthLabel,
  getCurrentYearMonth,
} from '../../utils/lifePlan';

function MonthlyPillarBlock({
  pillar,
  items,
  year,
  month,
  goals,
  allPillars,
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
  const [showAdd, setShowAdd] = useState(false);
  const [showLink, setShowLink] = useState(false);
  const [title, setTitle] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [reminderDate, setReminderDate] = useState('');
  const [reminderTime, setReminderTime] = useState('');
  const [motivation, setMotivation] = useState('want');
  const [goalId, setGoalId] = useState('');
  const [projectId, setProjectId] = useState(pillar.linkedProjectId || '');
  const [selectedExistingId, setSelectedExistingId] = useState('');
  const [localError, setLocalError] = useState('');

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
      projectId: projectId || null,
    });
    if (created) {
      setTitle('');
      setDueDate('');
      setReminderDate('');
      setReminderTime('');
      setGoalId('');
      setMotivation('want');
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
              <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 border border-amber-200">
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
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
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
                        {projectName ? (
                          <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-slate-700">{projectName}</span>
                        ) : null}
                        {todo.dueDate ? <span>Due {todo.dueDate}</span> : null}
                        <TaskReminderBadge todo={todo} compact />
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 pl-8 sm:pl-0">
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
  focusedPillarId,
  saving,
  onChangeMonth,
  onSelectTodayMonth,
  onFocusPillar,
  onCreateTask,
  onLinkTask,
  onUpdateLink,
  onUnlinkTask,
  onToggleDone,
  onGoStrategy,
}) {
  const linkableTodos = useMemo(
    () => filterLinkableTodos({ todos, linkedTodoIds, shoppingProjectIds }),
    [linkedTodoIds, shoppingProjectIds, todos],
  );

  const todayYm = getCurrentYearMonth();
  const isCurrentMonth = todayYm.year === year && todayYm.month === month;

  const visiblePillars = focusedPillarId
    ? coverage.activePillars.filter((pillar) => pillar.id === focusedPillarId)
    : coverage.activePillars;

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
          <div className="flex items-center gap-2">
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
    </div>
  );
}
