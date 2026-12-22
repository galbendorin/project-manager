import React, { useState } from 'react';
import { IconArrowDown, IconArrowUp } from '../Icons';

const CADENCE_LABELS = {
  monthly: 'Monthly',
  quarterly: 'Quarterly',
  ongoing: 'Ongoing',
};

function PillarCard({
  pillar,
  index,
  total,
  year,
  goals,
  monthOpenCount,
  monthDoneCount,
  linkedProjectName,
  saving,
  onEdit,
  onReorder,
  onArchive,
  onPlanMonth,
  onAddGoal,
  onToggleGoal,
  onDeleteGoal,
}) {
  const [addingGoal, setAddingGoal] = useState(false);
  const [goalTitle, setGoalTitle] = useState('');

  const handleGoalSubmit = async (event) => {
    event.preventDefault();
    const trimmed = goalTitle.trim();
    if (!trimmed) return;
    const created = await onAddGoal({ pillarId: pillar.id, year, title: trimmed });
    if (created) {
      setGoalTitle('');
      setAddingGoal(false);
    }
  };

  return (
    <article
      className="flex min-w-0 flex-col rounded-2xl border border-slate-200 bg-white shadow-sm"
      style={{ borderTopWidth: '4px', borderTopColor: pillar.color }}
    >
      <div className="flex items-start justify-between gap-2 p-4 pb-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: pillar.color }}
              aria-hidden="true"
            />
            <h3 className="break-words text-base font-bold text-slate-950">{pillar.name}</h3>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
              {CADENCE_LABELS[pillar.cadence] || 'Monthly'}
            </span>
          </div>
          {pillar.whyStatement ? (
            <p className="mt-1.5 break-words text-xs leading-5 text-slate-600">{pillar.whyStatement}</p>
          ) : null}
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
            <span>{monthOpenCount} open · {monthDoneCount} done this month</span>
            {linkedProjectName ? (
              <span className="rounded-md bg-indigo-50 px-1.5 py-0.5 font-medium text-indigo-700">
                {linkedProjectName}
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={saving || index === 0}
            aria-label={`Move ${pillar.name} up`}
            onClick={() => onReorder(pillar.id, -1)}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
          >
            <IconArrowUp className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={saving || index === total - 1}
            aria-label={`Move ${pillar.name} down`}
            onClick={() => onReorder(pillar.id, 1)}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
          >
            <IconArrowDown className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="flex-1 space-y-2 border-t border-slate-100 px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            {year} Goals ({goals.length})
          </span>
          <button
            type="button"
            onClick={() => setAddingGoal((open) => !open)}
            className="min-h-[32px] rounded-lg px-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-50"
          >
            {addingGoal ? 'Cancel' : '+ Add goal'}
          </button>
        </div>

        {addingGoal ? (
          <form onSubmit={handleGoalSubmit} className="flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              aria-label={`New goal for ${pillar.name}`}
              value={goalTitle}
              maxLength={200}
              onChange={(event) => setGoalTitle(event.target.value)}
              placeholder={`Add a ${year} goal…`}
              className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
            />
            <button
              type="submit"
              disabled={saving || !goalTitle.trim()}
              className="min-h-[44px] shrink-0 rounded-xl bg-indigo-700 px-3 text-xs font-semibold text-white disabled:opacity-55"
            >
              Add
            </button>
          </form>
        ) : null}

        {goals.length === 0 && !addingGoal ? (
          <p className="text-xs text-slate-400">No {year} goals yet.</p>
        ) : (
          <ul className="space-y-1.5">
            {goals.map((goal) => {
              const achieved = goal.status === 'achieved';
              return (
                <li key={goal.id} className="flex items-start gap-2 rounded-xl bg-slate-50 px-2.5 py-2">
                  <button
                    type="button"
                    aria-label={achieved ? `Reopen goal ${goal.title}` : `Mark goal ${goal.title} achieved`}
                    disabled={saving}
                    onClick={() => onToggleGoal(goal.id, { status: achieved ? 'active' : 'achieved' })}
                    className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition ${
                      achieved ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-slate-300 bg-white text-transparent'
                    }`}
                  >
                    <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                    </svg>
                  </button>
                  <span className={`min-w-0 flex-1 break-words text-xs leading-5 ${achieved ? 'line-through text-slate-400' : 'text-slate-800'}`}>
                    {goal.title}
                  </span>
                  <button
                    type="button"
                    aria-label={`Delete goal ${goal.title}`}
                    disabled={saving}
                    onClick={() => onDeleteGoal(goal.id)}
                    className="shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-slate-400 hover:bg-rose-50 hover:text-rose-700"
                  >
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-4 py-3">
        <button
          type="button"
          onClick={() => onPlanMonth(pillar.id)}
          className="pm-subtle-button min-h-[40px] rounded-xl px-3 text-xs font-semibold text-indigo-700"
        >
          Plan month
        </button>
        <button
          type="button"
          onClick={() => onEdit(pillar)}
          className="pm-subtle-button min-h-[40px] rounded-xl px-3 text-xs font-semibold"
        >
          Edit
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={() => onArchive(pillar.id)}
          className="ml-auto min-h-[40px] rounded-xl px-2.5 text-xs font-medium text-slate-500 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
        >
          Archive
        </button>
      </div>
    </article>
  );
}

export default function LifeStrategyBoard({
  profile,
  pillars,
  goals,
  year,
  monthCoverage,
  projectsById,
  saving,
  onSaveProfile,
  onSeedStarters,
  onNewPillar,
  onEditPillar,
  onReorderPillar,
  onArchivePillar,
  onPlanMonth,
  onAddGoal,
  onToggleGoal,
  onDeleteGoal,
}) {
  const [editingMission, setEditingMission] = useState(false);
  const [missionDraft, setMissionDraft] = useState(profile.mission || '');
  const [visionDraft, setVisionDraft] = useState(profile.vision || '');

  const startEditMission = () => {
    setMissionDraft(profile.mission || '');
    setVisionDraft(profile.vision || '');
    setEditingMission(true);
  };

  const handleSaveMission = async (event) => {
    event.preventDefault();
    const ok = await onSaveProfile({ mission: missionDraft, vision: visionDraft });
    if (ok) setEditingMission(false);
  };

  return (
    <div className="space-y-5">
      <section className="rounded-3xl border border-indigo-200/80 bg-gradient-to-br from-indigo-50/80 via-white to-slate-50 p-4 shadow-sm sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <p className="pm-kicker text-indigo-700">Mission / Deviza</p>
            {editingMission ? (
              <form onSubmit={handleSaveMission} className="mt-3 space-y-3">
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-slate-700">Why I live &amp; what matters most</span>
                  <textarea
                    aria-label="Mission statement"
                    rows={2}
                    maxLength={1000}
                    value={missionDraft}
                    onChange={(event) => setMissionDraft(event.target.value)}
                    placeholder="Write your core motto or mission filter…"
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-slate-700">{year} focus / vision (optional)</span>
                  <textarea
                    aria-label="Annual vision"
                    rows={2}
                    maxLength={1000}
                    value={visionDraft}
                    onChange={(event) => setVisionDraft(event.target.value)}
                    placeholder="What does a happy, balanced year look like?"
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
                  />
                </label>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="submit"
                    disabled={saving}
                    className="pm-toolbar-primary min-h-[44px] rounded-xl px-4 text-sm font-semibold text-white disabled:opacity-60"
                  >
                    {saving ? 'Saving…' : 'Save mission'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingMission(false)}
                    className="pm-subtle-button min-h-[44px] rounded-xl px-4 text-sm font-semibold"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            ) : (
              <>
                <h2 className="mt-1.5 break-words text-lg font-bold leading-snug text-slate-950 sm:text-xl">
                  {profile.mission || 'Set your Mission / Deviza to filter goals and monthly tasks.'}
                </h2>
                {profile.vision ? (
                  <p className="mt-2 break-words text-sm leading-6 text-slate-600">{profile.vision}</p>
                ) : null}
              </>
            )}
          </div>
          {!editingMission ? (
            <button
              type="button"
              onClick={startEditMission}
              className="pm-subtle-button min-h-[44px] shrink-0 rounded-xl px-3.5 text-sm font-semibold"
            >
              {profile.mission ? 'Edit mission' : 'Set mission'}
            </button>
          ) : null}
        </div>
      </section>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-950">Life pillars ({pillars.length})</h2>
          <p className="text-xs text-slate-500">
            Organise your life like a strategy board. Edit, recolour, reorder, or archive anytime.
          </p>
        </div>
        <button
          type="button"
          onClick={onNewPillar}
          className="pm-toolbar-primary min-h-[44px] rounded-xl px-4 text-sm font-semibold text-white"
        >
          + Add pillar
        </button>
      </div>

      {pillars.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-6 text-center shadow-sm sm:p-8">
          <h3 className="text-lg font-bold text-slate-950">Start your Life Plan board</h3>
          <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-slate-500">
            Create your first pillar manually, or load a clean editable starter set covering Health, Family, Business, Career, Finance, Personal Growth, Social, Hobby, Me Time, Spirituality, and Society.
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            <button
              type="button"
              disabled={saving}
              onClick={onSeedStarters}
              className="pm-toolbar-primary min-h-[44px] rounded-xl px-5 text-sm font-semibold text-white disabled:opacity-60"
            >
              {saving ? 'Loading…' : 'Load starter life pillars'}
            </button>
            <button
              type="button"
              onClick={onNewPillar}
              className="pm-subtle-button min-h-[44px] rounded-xl px-5 text-sm font-semibold"
            >
              Create first pillar
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {pillars.map((pillar, index) => {
            const pillarItems = monthCoverage.itemsByPillarId.get(pillar.id) || [];
            const monthDoneCount = pillarItems.filter((entry) => entry.todo.status === 'Done').length;
            const monthOpenCount = pillarItems.length - monthDoneCount;
            const pillarGoals = goals.filter((goal) => goal.pillarId === pillar.id && goal.year === year);
            const linkedProjectName = pillar.linkedProjectId ? (projectsById.get(pillar.linkedProjectId)?.name || '') : '';
            return (
              <PillarCard
                key={pillar.id}
                pillar={pillar}
                index={index}
                total={pillars.length}
                year={year}
                goals={pillarGoals}
                monthOpenCount={monthOpenCount}
                monthDoneCount={monthDoneCount}
                linkedProjectName={linkedProjectName}
                saving={saving}
                onEdit={onEditPillar}
                onReorder={onReorderPillar}
                onArchive={onArchivePillar}
                onPlanMonth={onPlanMonth}
                onAddGoal={onAddGoal}
                onToggleGoal={onToggleGoal}
                onDeleteGoal={onDeleteGoal}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
