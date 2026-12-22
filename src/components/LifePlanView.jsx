import React, { useMemo, useState } from 'react';
import { useLifePlanData } from '../hooks/useLifePlanData';
import {
  buildYearlyDoneSummary,
  computeMonthlyCoverage,
  formatPlanMonthLabel,
  getCurrentYearMonth,
  getUnfinishedLinksForMonth,
  shiftYearMonth,
} from '../utils/lifePlan';
import LifeStrategyBoard from './life/LifeStrategyBoard';
import LifeKaizenInboxView from './life/LifeKaizenInboxView';
import LifeMonthlyPlanView from './life/LifeMonthlyPlanView';
import LifeYearlyDoneWall from './life/LifeYearlyDoneWall';
import LifePillarEditorModal from './life/LifePillarEditorModal';

const TABS = [
  { id: 'strategy', label: 'Strategy Board' },
  { id: 'inbox', label: 'Kaizen Inbox' },
  { id: 'monthly', label: 'Monthly Plan' },
  { id: 'done', label: 'Yearly Done Wall' },
];

export default function LifePlanView({ currentUserId, onGoToProjects }) {
  const initialYm = useMemo(() => getCurrentYearMonth(), []);
  const [activeTab, setActiveTab] = useState('strategy');
  const [selectedYear, setSelectedYear] = useState(initialYm.year);
  const [selectedMonth, setSelectedMonth] = useState(initialYm.month);
  const [focusedPillarId, setFocusedPillarId] = useState('');
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingPillar, setEditingPillar] = useState(null);

  const life = useLifePlanData({ currentUserId });

  const prevYm = useMemo(
    () => shiftYearMonth(selectedYear, selectedMonth, -1),
    [selectedMonth, selectedYear],
  );

  const monthCoverage = useMemo(
    () => computeMonthlyCoverage({
      pillars: life.pillars,
      links: life.taskLinks,
      todosById: life.todosById,
      year: selectedYear,
      month: selectedMonth,
    }),
    [life.pillars, life.taskLinks, life.todosById, selectedMonth, selectedYear],
  );

  const previousMonthUnfinished = useMemo(
    () => getUnfinishedLinksForMonth({
      pillars: life.pillars,
      links: life.taskLinks,
      todosById: life.todosById,
      year: prevYm.year,
      month: prevYm.month,
    }),
    [life.pillars, life.taskLinks, life.todosById, prevYm.month, prevYm.year],
  );

  const currentMonthUnfinished = useMemo(
    () => getUnfinishedLinksForMonth({
      pillars: life.pillars,
      links: life.taskLinks,
      todosById: life.todosById,
      year: selectedYear,
      month: selectedMonth,
    }),
    [life.pillars, life.taskLinks, life.todosById, selectedMonth, selectedYear],
  );

  const yearlyDoneSummary = useMemo(
    () => buildYearlyDoneSummary({
      pillars: life.pillars,
      links: life.taskLinks,
      todosById: life.todosById,
      year: selectedYear,
    }),
    [life.pillars, life.taskLinks, life.todosById, selectedYear],
  );

  const handleChangeMonth = (delta) => {
    const next = shiftYearMonth(selectedYear, selectedMonth, delta);
    setSelectedYear(next.year);
    setSelectedMonth(next.month);
  };

  const handleSelectTodayMonth = () => {
    const today = getCurrentYearMonth();
    setSelectedYear(today.year);
    setSelectedMonth(today.month);
  };

  const openNewPillar = () => {
    setEditingPillar(null);
    setEditorOpen(true);
  };

  const openEditPillar = (pillar) => {
    setEditingPillar(pillar);
    setEditorOpen(true);
  };

  const handleSavePillar = async (values) => {
    if (editingPillar) {
      return life.updatePillar(editingPillar.id, values);
    }
    const created = await life.createPillar(values);
    return Boolean(created);
  };

  const handlePlanMonthForPillar = (pillarId) => {
    setFocusedPillarId(pillarId);
    setActiveTab('monthly');
  };

  if (life.loading) {
    return (
      <div className="mx-auto max-w-6xl px-4 py-10 text-center text-sm text-slate-500">
        Loading your Life Plan…
      </div>
    );
  }

  if (life.schemaMissing) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-10">
        <div className="rounded-3xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-950 shadow-sm">
          <h2 className="text-base font-bold">Life Plan database setup required</h2>
          <p className="mt-2 leading-6">
            Apply <code className="rounded bg-white px-1.5 py-0.5 text-xs">supabase/migrations/20261222000000_add_life_plan.sql</code> in Supabase SQL Editor, then reload this page.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-7xl space-y-5 px-4 py-5 sm:px-6">
      <div className="flex flex-col gap-3 rounded-3xl border border-slate-200 bg-white/95 p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Life Plan views">
          {TABS.map((tab) => {
            const active = activeTab === tab.id;
            const showInboxCount = tab.id === 'inbox' && life.openInboxItems.length > 0;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold transition sm:text-sm ${
                  active
                    ? 'bg-indigo-700 text-white shadow-sm'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                <span>{tab.label}</span>
                {showInboxCount ? (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[11px] font-bold leading-none ${
                      active ? 'bg-white/20 text-white' : 'bg-indigo-100 text-indigo-800'
                    }`}
                  >
                    {life.openInboxItems.length}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onGoToProjects ? (
            <button
              type="button"
              onClick={onGoToProjects}
              className="pm-subtle-button min-h-[44px] rounded-xl px-3.5 text-xs font-semibold sm:text-sm"
            >
              Open Tasks &amp; Matrix
            </button>
          ) : null}
        </div>
      </div>

      {life.error ? (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          <span>{life.error}</span>
          <button type="button" onClick={life.clearFeedback} className="shrink-0 text-xs font-semibold underline">
            Dismiss
          </button>
        </div>
      ) : null}

      {life.notice ? (
        <div role="status" className="flex items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          <span>{life.notice}</span>
          <button type="button" onClick={life.clearFeedback} className="shrink-0 text-xs font-semibold underline">
            Dismiss
          </button>
        </div>
      ) : null}

      {activeTab === 'strategy' ? (
        <LifeStrategyBoard
          profile={life.profile}
          pillars={life.activePillars}
          goals={life.goals}
          year={selectedYear}
          monthCoverage={monthCoverage}
          projectsById={life.projectsById}
          saving={life.saving}
          onSaveProfile={life.saveProfile}
          onSeedStarters={life.seedStarterPillars}
          onNewPillar={openNewPillar}
          onEditPillar={openEditPillar}
          onReorderPillar={life.reorderPillar}
          onArchivePillar={life.archivePillar}
          onPlanMonth={handlePlanMonthForPillar}
          onAddGoal={life.createGoal}
          onToggleGoal={life.updateGoal}
          onDeleteGoal={life.deleteGoal}
        />
      ) : null}

      {activeTab === 'inbox' ? (
        <LifeKaizenInboxView
          profile={life.profile}
          pillars={life.activePillars}
          pillarsById={life.pillarsById}
          goals={life.goals}
          projects={life.projects}
          openInboxItems={life.openInboxItems}
          droppedInboxItems={life.droppedInboxItems}
          promotedInboxItems={life.promotedInboxItems}
          defaultYear={selectedYear}
          defaultMonth={selectedMonth}
          saving={life.saving}
          onCreateItem={life.createInboxItem}
          onUpdateItem={life.updateInboxItem}
          onDropItem={life.dropInboxItem}
          onRestoreItem={life.restoreInboxItem}
          onDeleteItem={life.deleteInboxItem}
          onPromoteItem={life.promoteInboxItem}
        />
      ) : null}

      {activeTab === 'monthly' ? (
        <LifeMonthlyPlanView
          year={selectedYear}
          month={selectedMonth}
          coverage={monthCoverage}
          goals={life.goals}
          projects={life.projects}
          projectsById={life.projectsById}
          todos={life.todos}
          linkedTodoIds={life.linkedTodoIds}
          shoppingProjectIds={life.shoppingProjectIds}
          kaizenLanes={life.profile.kaizenLanes}
          previousMonthYear={prevYm.year}
          previousMonth={prevYm.month}
          previousMonthLabel={formatPlanMonthLabel(prevYm.year, prevYm.month)}
          previousMonthUnfinished={previousMonthUnfinished}
          currentMonthUnfinished={currentMonthUnfinished}
          focusedPillarId={focusedPillarId}
          saving={life.saving}
          onChangeMonth={handleChangeMonth}
          onSelectTodayMonth={handleSelectTodayMonth}
          onFocusPillar={setFocusedPillarId}
          onSaveKaizenLanes={life.saveKaizenLanes}
          onRolloverTasks={life.rolloverMonthTasks}
          onCreateTask={life.createLifeTask}
          onLinkTask={life.linkExistingTask}
          onUpdateLink={life.updateLifeTaskLink}
          onUnlinkTask={life.unlinkLifeTask}
          onToggleDone={life.toggleLifeTaskDone}
          onGoStrategy={() => setActiveTab('strategy')}
        />
      ) : null}

      {activeTab === 'done' ? (
        <LifeYearlyDoneWall
          year={selectedYear}
          summary={yearlyDoneSummary}
          onChangeYear={(delta) => setSelectedYear((prev) => prev + delta)}
        />
      ) : null}

      <LifePillarEditorModal
        isOpen={editorOpen}
        pillar={editingPillar}
        projects={life.projects}
        saving={life.saving}
        onClose={() => setEditorOpen(false)}
        onSave={handleSavePillar}
      />
    </div>
  );
}
