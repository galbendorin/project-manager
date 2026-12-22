import React, { useMemo, useState } from 'react';
import { buildReminderIsoFromLocalInputs, getBrowserTimeZone } from '../../utils/taskReminders';
import {
  DEFAULT_KAIZEN_LANES,
  LIFE_INBOX_MISSION_FITS,
  LIFE_INBOX_MOTIVATIONS,
  formatPlanMonthLabel,
  shiftYearMonth,
} from '../../utils/lifePlan';

function InboxItemCard({
  item,
  pillars,
  pillarsById,
  goals,
  projects,
  kaizenLanes,
  defaultYear,
  defaultMonth,
  saving,
  onUpdate,
  onDrop,
  onDelete,
  onPromote,
}) {
  const [showPromote, setShowPromote] = useState(false);
  const [showDrop, setShowDrop] = useState(false);
  const [dropReason, setDropReason] = useState(item.dropReason || '');

  const [pillarId, setPillarId] = useState(item.pillarId || pillars[0]?.id || '');
  const [planYear, setPlanYear] = useState(defaultYear);
  const [planMonth, setPlanMonth] = useState(defaultMonth);
  const [goalId, setGoalId] = useState('');
  const [kaizenLane, setKaizenLane] = useState(kaizenLanes[0] || DEFAULT_KAIZEN_LANES[0]);
  const [motivation, setMotivation] = useState(item.motivation === 'must' ? 'must' : 'want');
  const [projectId, setProjectId] = useState(() => {
    const pre = item.pillarId ? pillarsById.get(item.pillarId) : pillars[0];
    return pre?.linkedProjectId || '';
  });
  const [dueDate, setDueDate] = useState('');
  const [reminderDate, setReminderDate] = useState('');
  const [reminderTime, setReminderTime] = useState('');
  const [localError, setLocalError] = useState('');

  const taggedPillar = item.pillarId ? pillarsById.get(item.pillarId) : null;
  const availableGoals = useMemo(
    () => goals.filter((goal) => goal.pillarId === pillarId && goal.year === planYear && goal.status !== 'dropped'),
    [goals, pillarId, planYear],
  );

  const handlePillarChange = (nextId) => {
    setPillarId(nextId);
    setGoalId('');
    const nextPillar = pillarsById.get(nextId);
    if (nextPillar?.linkedProjectId) {
      setProjectId(nextPillar.linkedProjectId);
    }
  };

  const handleShiftTargetMonth = (delta) => {
    const next = shiftYearMonth(planYear, planMonth, delta);
    setPlanYear(next.year);
    setPlanMonth(next.month);
  };

  const handlePromoteSubmit = async (event) => {
    event.preventDefault();
    if (!pillarId) {
      setLocalError('Choose a life pillar first.');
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
    const ok = await onPromote({
      itemId: item.id,
      pillarId,
      goalId: goalId || null,
      year: planYear,
      month: planMonth,
      motivation,
      kaizenLane,
      projectId: projectId || null,
      dueDate,
      remindAt,
      reminderTimezone,
    });
    if (ok) {
      setShowPromote(false);
    }
  };

  const handleDropSubmit = async (event) => {
    event.preventDefault();
    const ok = await onDrop(item.id, { dropReason: dropReason.trim() });
    if (ok) {
      setShowDrop(false);
    }
  };

  return (
    <article className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-col gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="break-words text-sm font-bold text-slate-950 sm:text-base">{item.title}</h3>
            {taggedPillar ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: taggedPillar.color }} aria-hidden="true" />
                <span>{taggedPillar.name}</span>
              </span>
            ) : null}
          </div>
          {item.notes ? (
            <p className="mt-1 break-words text-xs leading-5 text-slate-600">{item.notes}</p>
          ) : null}
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-4">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={`Motivation for ${item.title}`}>
            <span className="mr-1 text-[11px] font-semibold text-slate-500">Motivation:</span>
            {LIFE_INBOX_MOTIVATIONS.map((opt) => {
              const active = item.motivation === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={saving}
                  aria-pressed={active}
                  onClick={() => onUpdate(item.id, { motivation: active ? null : opt.id })}
                  className={`min-h-[34px] rounded-full border px-2.5 text-[11px] font-semibold transition ${
                    active
                      ? 'border-indigo-700 bg-indigo-700 text-white'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={`Mission fit for ${item.title}`}>
            <span className="mr-1 text-[11px] font-semibold text-slate-500">Mission fit:</span>
            {LIFE_INBOX_MISSION_FITS.map((opt) => {
              const active = item.missionFit === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={saving}
                  aria-pressed={active}
                  onClick={() => onUpdate(item.id, { missionFit: active ? null : opt.id })}
                  className={`min-h-[34px] rounded-full border px-2.5 text-[11px] font-semibold transition ${
                    active
                      ? opt.id === 'aligned'
                        ? 'border-emerald-700 bg-emerald-700 text-white'
                        : 'border-amber-600 bg-amber-600 text-white'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-3">
          <button
            type="button"
            disabled={saving || pillars.length === 0}
            onClick={() => {
              if (!showPromote) {
                setMotivation(item.motivation === 'must' ? 'must' : 'want');
                const nextPillarId = item.pillarId || pillarId || pillars[0]?.id || '';
                if (nextPillarId) {
                  setPillarId(nextPillarId);
                  if (!projectId) {
                    setProjectId(pillarsById.get(nextPillarId)?.linkedProjectId || '');
                  }
                }
                if (!kaizenLanes.some((lane) => lane.toLowerCase() === String(kaizenLane || '').trim().toLowerCase())) {
                  setKaizenLane(kaizenLanes[0] || DEFAULT_KAIZEN_LANES[0]);
                }
              }
              setShowPromote((open) => !open);
              setShowDrop(false);
            }}
            className="min-h-[40px] rounded-xl bg-indigo-700 px-3 text-xs font-semibold text-white hover:bg-indigo-800 disabled:opacity-50"
          >
            {showPromote ? 'Close promote' : 'Promote to Monthly Plan'}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => { setShowDrop((open) => !open); setShowPromote(false); }}
            className="pm-subtle-button min-h-[40px] rounded-xl px-3 text-xs font-semibold"
          >
            {showDrop ? 'Cancel' : 'Not doing'}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => onDelete(item.id)}
            className="min-h-[40px] rounded-xl px-3 text-xs font-semibold text-slate-500 hover:bg-rose-50 hover:text-rose-700"
          >
            Delete
          </button>
        </div>

        {showPromote ? (
          <form onSubmit={handlePromoteSubmit} className="space-y-3 rounded-2xl border border-indigo-100 bg-indigo-50/40 p-3.5">
            {localError ? (
              <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                {localError}
              </p>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <label className="block space-y-1">
                <span className="text-[11px] font-semibold text-slate-600">Life pillar</span>
                <select
                  aria-label="Promote pillar"
                  value={pillarId}
                  onChange={(event) => handlePillarChange(event.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
                >
                  {pillars.map((pillar) => (
                    <option key={pillar.id} value={pillar.id}>{pillar.name}</option>
                  ))}
                </select>
              </label>

              <div className="space-y-1">
                <span className="text-[11px] font-semibold text-slate-600">Target month</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label="Previous target month"
                    onClick={() => handleShiftTargetMonth(-1)}
                    className="pm-subtle-button inline-flex min-h-[44px] min-w-[40px] items-center justify-center rounded-xl text-sm font-bold"
                  >
                    ‹
                  </button>
                  <span className="min-w-0 flex-1 text-center text-xs font-semibold text-slate-900">
                    {formatPlanMonthLabel(planYear, planMonth, { short: true })}
                  </span>
                  <button
                    type="button"
                    aria-label="Next target month"
                    onClick={() => handleShiftTargetMonth(1)}
                    className="pm-subtle-button inline-flex min-h-[44px] min-w-[40px] items-center justify-center rounded-xl text-sm font-bold"
                  >
                    ›
                  </button>
                </div>
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] font-semibold text-slate-600">Flow lane</span>
                <select
                  aria-label="Promote flow lane"
                  value={kaizenLane}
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
                  aria-label="Promote motivation"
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
                  aria-label="Promote project"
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

              {availableGoals.length > 0 ? (
                <label className="block space-y-1">
                  <span className="text-[11px] font-semibold text-slate-600">Goal link</span>
                  <select
                    aria-label="Promote goal"
                    value={goalId}
                    onChange={(event) => setGoalId(event.target.value)}
                    className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
                  >
                    <option value="">No specific goal</option>
                    {availableGoals.map((goal) => (
                      <option key={goal.id} value={goal.id}>{goal.title}</option>
                    ))}
                  </select>
                </label>
              ) : null}

              <label className="block space-y-1">
                <span className="text-[11px] font-semibold text-slate-600">Due date (optional)</span>
                <input
                  type="date"
                  value={dueDate}
                  onChange={(event) => setDueDate(event.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] font-semibold text-slate-600">iPhone reminder date</span>
                <input
                  type="date"
                  value={reminderDate}
                  onChange={(event) => setReminderDate(event.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] font-semibold text-slate-600">iPhone reminder time</span>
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
                disabled={saving}
                className="pm-toolbar-primary min-h-[44px] rounded-xl px-4 text-sm font-semibold text-white disabled:opacity-55"
              >
                {saving ? 'Creating…' : 'Create task'}
              </button>
              <button
                type="button"
                onClick={() => setShowPromote(false)}
                className="pm-subtle-button min-h-[44px] rounded-xl px-4 text-sm font-semibold"
              >
                Cancel
              </button>
            </div>
          </form>
        ) : null}

        {showDrop ? (
          <form onSubmit={handleDropSubmit} className="space-y-2.5 rounded-2xl border border-amber-200 bg-amber-50/70 p-3.5">
            <label className="block space-y-1">
              <span className="text-[11px] font-semibold text-amber-900">Why are you choosing not to do this? (optional)</span>
              <input
                type="text"
                aria-label="Reason for dropping"
                value={dropReason}
                maxLength={500}
                onChange={(event) => setDropReason(event.target.value)}
                placeholder="e.g. Low impact, not my responsibility, revisit next year…"
                className="min-h-[44px] w-full rounded-xl border border-amber-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                disabled={saving}
                className="min-h-[44px] rounded-xl bg-amber-700 px-4 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-55"
              >
                Drop item
              </button>
              <button
                type="button"
                onClick={() => setShowDrop(false)}
                className="pm-subtle-button min-h-[44px] rounded-xl px-4 text-xs font-semibold"
              >
                Cancel
              </button>
            </div>
          </form>
        ) : null}
      </div>
    </article>
  );
}

export default function LifeKaizenInboxView({
  profile,
  pillars,
  pillarsById,
  goals,
  projects,
  openInboxItems,
  droppedInboxItems,
  promotedInboxItems,
  defaultYear,
  defaultMonth,
  saving,
  onCreateItem,
  onUpdateItem,
  onDropItem,
  onRestoreItem,
  onDeleteItem,
  onPromoteItem,
}) {
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [pillarId, setPillarId] = useState('');
  const [localError, setLocalError] = useState('');

  const kaizenLanes = profile?.kaizenLanes?.length > 0 ? profile.kaizenLanes : DEFAULT_KAIZEN_LANES;

  const handleCaptureSubmit = async (event) => {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) {
      setLocalError('Write down an idea or obligation first.');
      return;
    }
    setLocalError('');
    const created = await onCreateItem({
      title: trimmed,
      notes: notes.trim(),
      pillarId: pillarId || null,
    });
    if (created) {
      setTitle('');
      setNotes('');
      setPillarId('');
    }
  };

  return (
    <div className="space-y-4">
      {(profile?.mission || profile?.vision) ? (
        <section className="rounded-2xl border border-indigo-100 bg-indigo-50/50 px-4 py-3 text-xs text-indigo-950">
          <div className="grid gap-2 sm:grid-cols-2">
            {profile.mission ? (
              <p className="break-words"><strong className="uppercase tracking-wide text-[10px] text-indigo-700">Mission:</strong> {profile.mission}</p>
            ) : null}
            {profile.vision ? (
              <p className="break-words"><strong className="uppercase tracking-wide text-[10px] text-indigo-700">Vision:</strong> {profile.vision}</p>
            ) : null}
          </div>
        </section>
      ) : null}

      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <h2 className="text-base font-bold text-slate-950">Kaizen Brain Dump</h2>
        <p className="mt-1 text-xs text-slate-500">
          Capture thoughts and requests first, then filter by Want / Must / Delegate and Mission fit before committing them to a month.
        </p>

        <form onSubmit={handleCaptureSubmit} className="mt-3 space-y-3">
          {localError ? (
            <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {localError}
            </p>
          ) : null}
          <input
            type="text"
            aria-label="Brain dump title"
            value={title}
            maxLength={280}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Dump an idea, task, or obligation…"
            className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
          />
          <textarea
            aria-label="Brain dump notes"
            value={notes}
            maxLength={2000}
            rows={2}
            onChange={(event) => setNotes(event.target.value)}
            placeholder="Optional context or notes…"
            className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
          />
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <select
              aria-label="Optional life pillar tag"
              value={pillarId}
              onChange={(event) => setPillarId(event.target.value)}
              className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:max-w-[240px] sm:text-sm"
            >
              <option value="">No pillar yet</option>
              {pillars.map((pillar) => (
                <option key={pillar.id} value={pillar.id}>{pillar.name}</option>
              ))}
            </select>
            <button
              type="submit"
              disabled={saving || !title.trim()}
              className="pm-toolbar-primary min-h-[44px] rounded-xl px-4 text-sm font-semibold text-white disabled:opacity-55"
            >
              {saving ? 'Adding…' : 'Add to Inbox'}
            </button>
          </div>
        </form>
      </section>

      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900">
            Inbox ({openInboxItems.length})
          </h3>
        </div>

        {openInboxItems.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center text-xs text-slate-500">
            Your Kaizen Inbox is clear. Capture ideas above or via Siri / MCP.
          </div>
        ) : (
          <div className="space-y-3">
            {openInboxItems.map((item) => (
              <InboxItemCard
                key={item.id}
                item={item}
                pillars={pillars}
                pillarsById={pillarsById}
                goals={goals}
                projects={projects}
                kaizenLanes={kaizenLanes}
                defaultYear={defaultYear}
                defaultMonth={defaultMonth}
                saving={saving}
                onUpdate={onUpdateItem}
                onDrop={onDropItem}
                onDelete={onDeleteItem}
                onPromote={onPromoteItem}
              />
            ))}
          </div>
        )}
      </section>

      {droppedInboxItems.length > 0 ? (
        <details className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <summary className="cursor-pointer min-h-[32px] text-xs font-bold text-slate-700">
            Dropped consciously ({droppedInboxItems.length})
          </summary>
          <ul className="mt-3 space-y-2">
            {droppedInboxItems.map((item) => (
              <li key={item.id} className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium text-slate-700">{item.title}</p>
                  {item.dropReason ? (
                    <p className="mt-0.5 break-words text-xs text-slate-500">Reason: {item.dropReason}</p>
                  ) : null}
                </div>
                <div className="flex shrink-0 gap-2">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => onRestoreItem(item.id)}
                    className="pm-subtle-button min-h-[38px] rounded-lg px-3 text-xs font-semibold"
                  >
                    Restore
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => onDeleteItem(item.id)}
                    className="min-h-[38px] rounded-lg px-2.5 text-xs font-semibold text-slate-500 hover:bg-rose-50 hover:text-rose-700"
                  >
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {promotedInboxItems.length > 0 ? (
        <details className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <summary className="cursor-pointer min-h-[32px] text-xs font-bold text-slate-700">
            Promoted to tasks ({promotedInboxItems.length})
          </summary>
          <ul className="mt-3 space-y-2">
            {promotedInboxItems.map((item) => {
              const pillar = item.pillarId ? pillarsById.get(item.pillarId) : null;
              return (
                <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/60 px-3 py-2 text-xs">
                  <span className="break-words font-medium text-slate-900">{item.title}</span>
                  {pillar ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 font-medium text-slate-700 border border-slate-200">
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: pillar.color }} aria-hidden="true" />
                      <span>{pillar.name}</span>
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
