import {
  useEffect,
  useMemo,
  useState,
} from 'react';
import { usePlan } from '../contexts/PlanContext';
import { useFinanceData } from '../hooks/useFinanceData';
import { useFinanceReconciliation } from '../hooks/useFinanceReconciliation';
import { supabase } from '../lib/supabase';
import FinanceHouseholdShareModal from './FinanceHouseholdShareModal';
import MonthReconciliation from './finance/MonthReconciliation';
import FinancePeriodPlan, { FinancePlanViewSwitch } from './finance/FinancePeriodPlan';
import { ExpenseEntryPanel } from './finance/FinanceExpenseEntryPanel';
import { FinanceExportDialog, PlanItemEditor } from './finance/FinanceModals';
import {
  MonthlyKpis,
  MonthNavigator,
  PlannerNavigation,
} from './finance/FinanceMonthlyOverview';
import {
  DesktopPlanTable,
  MobileMonthPlan,
  UpcomingExpenses,
} from './finance/FinancePlanTables';
import {
  HistoryView,
  PlanSettings,
  RecordBalanceForm,
} from './finance/FinanceSettingsAndHistory';
import {
  primaryButton,
  secondaryButton,
  Section,
  SectionHeader,
  subtleButton,
} from './finance/financeUi';
import {
  addMonths,
  buildFinanceForecast,
  formatMonthLabel,
  getCurrentMonthKey,
} from '../utils/financePlanner';
import {
  FINANCE_EXPENSE_GROUPS,
  findFinanceGroupCategoryId,
  getFinanceExpenseGroup,
  getFinanceExpenseGroupId,
  isHistoricalFinanceItem,
} from '../utils/financePlanRows';
import {
  buildFinalizedClosingCashByMonth,
  buildFinanceMonthReconciliation,
  getFinanceReconciliationKind,
} from '../utils/financeReconciliation';

export { FinanceExportDialog };

const monthsBetween = (startMonth, endMonth) => {
  const [startYear, start] = String(startMonth).split('-').map(Number);
  const [endYear, end] = String(endMonth).split('-').map(Number);
  return ((endYear - startYear) * 12) + end - start;
};

export default function FinancePlannerView({ onGoToProjects }) {
  const {
    financeHouseholdAccess: householdAccess,
    refreshFinanceAccess,
  } = usePlan();
  const finance = useFinanceData({ currentUserId: householdAccess.ownerUserId });
  const [activeView, setActiveView] = useState('plan');
  const [planView, setPlanView] = useState('monthly');
  const [selectedMonthKey, setSelectedMonthKey] = useState('');
  const reconciliation = useFinanceReconciliation({ currentUserId: householdAccess.ownerUserId, monthKey: selectedMonthKey });
  const [editingItem, setEditingItem] = useState(null);
  const [promotingLineId, setPromotingLineId] = useState('');
  const [addRequest, setAddRequest] = useState(0);
  const [exportOpen, setExportOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [exportMessage, setExportMessage] = useState('');
  const [plannerMessage, setPlannerMessage] = useState('');
  const [accessActionPending, setAccessActionPending] = useState(false);
  const [expandedSections, setExpandedSections] = useState(() => new Set());

  const currentMonthKey = getCurrentMonthKey();
  const monthsFromAnchor = Math.max(0, monthsBetween(finance.profile.forecastStartMonth, currentMonthKey));
  const horizon = Math.min(120, Math.max(60, monthsFromAnchor + 60));
  const finalizedActualCashByMonth = useMemo(
    () => buildFinalizedClosingCashByMonth(reconciliation.history),
    [reconciliation.history],
  );
  const forecast = useMemo(() => buildFinanceForecast({
    ...finance.profile,
    startMonth: finance.profile.forecastStartMonth,
    budgetItems: finance.budgetItems,
    actualClosingCashByMonth: finalizedActualCashByMonth,
    months: horizon,
  }), [finalizedActualCashByMonth, finance.budgetItems, finance.profile, horizon]);

  useEffect(() => {
    if (!forecast.length) return;
    if (selectedMonthKey && forecast.some((month) => month.monthKey === selectedMonthKey)) return;
    const preferredMonth = forecast.find((month) => month.monthKey === currentMonthKey)?.monthKey || forecast[0].monthKey;
    setSelectedMonthKey(preferredMonth);
  }, [currentMonthKey, forecast, selectedMonthKey]);

  const selectedIndex = Math.max(0, forecast.findIndex((month) => month.monthKey === selectedMonthKey));
  const selectedMonth = forecast[selectedIndex] || forecast[0];
  const windowStartIndex = selectedIndex;
  const visibleMonths = forecast.slice(windowStartIndex, windowStartIndex + 12);
  const planBudgetItems = finance.budgetItems.filter((item) => (
    !isHistoricalFinanceItem(item, selectedMonth?.monthKey || currentMonthKey)
  ));
  const selectedSnapshot = finance.balanceSnapshots.find((snapshot) => snapshot.asOfMonth === selectedMonth?.monthKey);
  const currencyCode = finance.profile.currencyCode || 'GBP';
  const selectedReconciliationSummary = selectedMonth ? buildFinanceMonthReconciliation({
    month: selectedMonth,
    reconciliation: reconciliation.reconciliation,
    lines: reconciliation.lines,
    currentMonthKey,
  }) : null;

  const toggleSection = (sectionId) => {
    setExpandedSections((current) => {
      const next = new Set(current);
      if (next.has(sectionId)) next.delete(sectionId);
      else next.add(sectionId);
      return next;
    });
  };

  const ensureGroupCategory = async (groupId) => {
    const group = getFinanceExpenseGroup(groupId);
    const existingId = findFinanceGroupCategoryId(finance.categories, group.id);
    if (existingId) return existingId;
    const category = await finance.saveCategory({
      name: group.categoryName,
      flowType: 'expense',
      classification: group.classification,
      sortOrder: FINANCE_EXPENSE_GROUPS.findIndex((candidate) => candidate.id === group.id) + 1,
    });
    return category?.id || '';
  };

  const saveExpense = async (draft) => {
    const group = getFinanceExpenseGroup(draft.groupId);
    const categoryId = await ensureGroupCategory(group.id);
    return finance.saveBudgetItem({ ...draft, categoryId, classification: group.classification });
  };

  const saveEditedItem = async (item, effectiveMonth, patch, groupId) => {
    const categoryId = item.flowType === 'expense' ? await ensureGroupCategory(groupId) : item.categoryId;
    const group = item.flowType === 'expense' ? getFinanceExpenseGroup(groupId) : null;
    const originalGroupId = item.flowType === 'expense'
      ? getFinanceExpenseGroupId(item, finance.categories)
      : '';
    const result = await finance.saveBudgetItemChange(item, effectiveMonth, {
      ...patch,
      categoryId,
      classification: group && originalGroupId !== groupId
        ? group.classification
        : item.classification,
    });
    const savedItem = result?.successor || result;
    if (promotingLineId && savedItem?.id) {
      const sourceLine = reconciliation.lines.find((line) => line.id === promotingLineId);
      try {
        if (sourceLine) await reconciliation.saveLine({ ...sourceLine, promotedBudgetItemId: savedItem.id });
      } catch {
        setPlannerMessage('The planned expense was saved, but it could not be linked back to the month check-in. The plan itself is safe.');
      }
      setPromotingLineId('');
    }
    return result;
  };

  const saveReconciliationLine = async (line) => {
    let categoryId = line.categoryId || '';
    if (!categoryId && getFinanceReconciliationKind(line.kind).flowType === 'expense') {
      categoryId = await ensureGroupCategory(line.groupId || 'other');
    }
    return reconciliation.saveLine({ ...line, categoryId });
  };

  const planReconciliationLine = (line) => {
    const startMonth = addMonths(selectedMonth.monthKey, 1);
    const groupId = getFinanceExpenseGroupId({
      name: line.description,
      categoryId: line.categoryId,
    }, finance.categories);
    setPromotingLineId(line.id);
    setEditingItem({
      name: line.description,
      amountPence: Math.abs(line.variancePence),
      flowType: 'expense',
      classification: line.classificationSnapshot || getFinanceExpenseGroup(groupId).classification,
      cashTreatment: 'cash_outflow',
      frequency: 'monthly',
      startMonth,
      endMonth: '',
      annualMonth: null,
      annualGrowthBps: null,
      categoryId: line.categoryId || '',
      isActive: true,
    });
  };

  const removeEditedItem = async (item, effectiveMonth) => {
    const shouldPreserveHistory = item.frequency !== 'one_off'
      && effectiveMonth > item.startMonth;
    if (shouldPreserveHistory) {
      return finance.saveBudgetItem({
        ...item,
        endMonth: addMonths(effectiveMonth, -1),
      });
    }
    if (!householdAccess.isOwner) return finance.archiveBudgetItem(item.id);
    return finance.deleteBudgetItem(item.id);
  };

  const requestAddExpense = () => {
    setActiveView('plan');
    setPlanView('monthly');
    setAddRequest((value) => value + 1);
    requestAnimationFrame(() => document.getElementById('add-expense')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  };

  const requestAddIncome = () => {
    setActiveView('plan');
    setPlanView('monthly');
    setEditingItem({
      name: '',
      amountPence: 0,
      flowType: 'income',
      classification: 'essential',
      cashTreatment: 'cash_outflow',
      frequency: 'monthly',
      startMonth: selectedMonth.monthKey,
      endMonth: '',
      annualMonth: null,
      annualGrowthBps: null,
      isActive: true,
    });
  };

  const leaveHousehold = async () => {
    if (householdAccess.isOwner || accessActionPending) return;
    if (!window.confirm('Leave this shared household plan? You will lose access immediately, but the owner’s data will not be changed.')) return;

    setAccessActionPending(true);
    setPlannerMessage('');
    try {
      const { data } = await supabase.auth.getSession();
      const token = data?.session?.access_token || '';
      if (!token) throw new Error('Your session has expired. Please sign in again.');
      const response = await fetch('/api/finance-access', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ operation: 'leave-household' }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result?.error || 'Unable to leave this household plan right now.');
      await refreshFinanceAccess();
      onGoToProjects?.();
    } catch (nextError) {
      setPlannerMessage(nextError?.message || 'Unable to leave this household plan right now.');
    } finally {
      setAccessActionPending(false);
    }
  };

  if (!householdAccess.hasAccess || !householdAccess.ownerUserId) return <div className="mx-auto max-w-xl px-4 py-10"><Section className="p-5"><h1 className="text-xl font-black text-slate-950">Household plan access is not ready</h1><p className="mt-2 text-sm leading-6 text-slate-500">We could not verify which household plan belongs to this account. Retry the connection or ask the plan owner to check access.</p><button type="button" onClick={() => void refreshFinanceAccess()} className={`${secondaryButton} mt-4`}>Retry access</button></Section></div>;
  if (finance.loading) return <div className="mx-auto flex min-h-[360px] max-w-6xl items-center justify-center px-4 text-sm font-semibold text-slate-500">Loading Financial Planner...</div>;
  if (finance.needsMigration) return <div className="mx-auto max-w-xl px-4 py-10"><Section className="p-5"><h1 className="text-xl font-black text-slate-950">Finance setup is not connected</h1><p className="mt-2 text-sm leading-6 text-slate-500">The Finance tables could not be reached. Retry after checking the Supabase migration.</p><button type="button" onClick={() => void finance.loadAll()} className={`${secondaryButton} mt-4`}>Retry connection</button></Section></div>;
  if (!finance.summary.hasData && !householdAccess.isOwner) return <div className="mx-auto max-w-xl px-4 py-10"><Section className="p-5"><h1 className="text-xl font-black text-slate-950">The household plan is not set up yet</h1><p className="mt-2 text-sm leading-6 text-slate-500">You have editor access. Once the owner starts the plan, you will be able to add and update its figures here.</p><button type="button" onClick={() => void finance.loadAll()} className={`${secondaryButton} mt-4`}>Check again</button></Section></div>;
  if (!finance.summary.hasData) return <div className="mx-auto max-w-xl px-4 py-10"><Section className="p-5"><h1 className="text-xl font-black text-slate-950">Start your household plan</h1><p className="mt-2 text-sm leading-6 text-slate-500">Load the figures from your existing spreadsheet, then adjust any row that has changed.</p><div className="mt-5 flex flex-wrap gap-2"><button type="button" disabled={finance.saving} onClick={() => void finance.loadSampleHouseholdBudget()} className={primaryButton}>{finance.saving ? 'Loading...' : 'Load current figures'}</button><button type="button" disabled={finance.saving} onClick={() => void finance.saveProfile(finance.profile)} className={secondaryButton}>Start empty</button></div>{finance.error ? <p className="mt-3 text-sm font-semibold text-rose-700">{finance.error}</p> : null}</Section></div>;
  if (!selectedMonth) return null;

  return (
    <div className="mx-auto w-full max-w-[1500px] px-3 py-4 sm:px-5 sm:py-6">
      <header className="mb-3 sm:mb-4">
        <div className="flex items-center justify-between gap-2 sm:hidden">
          <div className="min-w-0"><div className="text-[9px] font-black uppercase tracking-[0.14em] text-[var(--pm-accent)]">Household finance{householdAccess.isOwner ? '' : ' · Shared'}</div><h1 className="truncate text-[18px] font-black tracking-[-0.03em] text-slate-950">Household plan</h1></div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button type="button" onClick={requestAddExpense} className={`${primaryButton} px-3`}>+ Planned</button>
            <details className="relative">
              <summary className="flex min-h-[44px] min-w-[44px] cursor-pointer list-none items-center justify-center rounded-xl border border-slate-200 bg-white text-[18px] font-black tracking-[0.12em] text-slate-600 marker:hidden" aria-label="More finance actions">•••</summary>
              <div className="absolute right-0 z-40 mt-2 grid w-[210px] gap-1 rounded-2xl border border-slate-200 bg-white p-2 shadow-xl">
                <button type="button" onClick={(event) => { event.currentTarget.closest('details').open = false; requestAddIncome(); }} className="min-h-[44px] rounded-xl px-3 text-left text-[13px] font-bold text-slate-700 hover:bg-slate-50">+ Add income</button>
                <button type="button" onClick={(event) => { event.currentTarget.closest('details').open = false; setExportMessage(''); setExportOpen(true); }} className="min-h-[44px] rounded-xl px-3 text-left text-[13px] font-bold text-slate-700 hover:bg-slate-50">↓ Export for ChatGPT</button>
                {householdAccess.isOwner ? <button type="button" onClick={(event) => { event.currentTarget.closest('details').open = false; setShareOpen(true); }} className="min-h-[44px] rounded-xl px-3 text-left text-[13px] font-bold text-slate-700 hover:bg-slate-50">Manage family access</button> : null}
                {!householdAccess.isOwner ? <button type="button" disabled={accessActionPending} onClick={(event) => { event.currentTarget.closest('details').open = false; void leaveHousehold(); }} className="min-h-[44px] rounded-xl px-3 text-left text-[13px] font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-50">Leave shared plan</button> : null}
              </div>
            </details>
          </div>
        </div>
        <div className="hidden flex-wrap items-end justify-between gap-3 sm:flex">
          <div><div className="text-[10px] font-black uppercase tracking-[0.16em] text-[var(--pm-accent)]">Household finance{householdAccess.isOwner ? '' : ' · Shared editor'}</div><h1 className="mt-1 text-3xl font-black tracking-[-0.04em] text-slate-950">Household plan</h1><p className="mt-1 text-[14px] text-slate-500">Review a month, quarter, half-year or year, and plan what is coming next.</p></div>
          <div className="flex flex-wrap justify-end gap-2">{householdAccess.isOwner ? <button type="button" onClick={() => setShareOpen(true)} className={secondaryButton}>Family access</button> : <button type="button" disabled={accessActionPending} onClick={() => void leaveHousehold()} className="min-h-[44px] rounded-xl border border-rose-200 bg-white px-4 py-2 text-[14px] font-bold text-rose-700 disabled:opacity-50">Leave shared plan</button>}<button type="button" onClick={() => { setExportMessage(''); setExportOpen(true); }} className={secondaryButton}>↓ Export for ChatGPT</button><button type="button" onClick={requestAddIncome} className={secondaryButton}>+ Add income</button><button type="button" onClick={requestAddExpense} className={primaryButton}>+ Planned expense</button></div>
        </div>
      </header>
      <div className="mb-4"><PlannerNavigation activeView={activeView} onChange={setActiveView} /></div>
      {exportMessage ? <div role="status" className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold leading-6 text-emerald-800">{exportMessage}</div> : null}
      {plannerMessage ? <div role="status" className="mb-4 flex items-start justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold leading-6 text-amber-900"><span>{plannerMessage}</span><button type="button" onClick={() => setPlannerMessage('')} className="min-h-11 min-w-11 rounded-xl text-lg text-amber-700" aria-label="Dismiss finance message">×</button></div> : null}
      {finance.error ? <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700">{finance.error}</div> : null}

      {activeView === 'plan' ? (
        <main id="finance-panel-plan" role="tabpanel" aria-labelledby="finance-tab-plan" className="space-y-4">
          <FinancePlanViewSwitch value={planView} onChange={setPlanView} />
          {planView !== 'monthly' ? <FinancePeriodPlan key={householdAccess.ownerUserId} view={planView}
            referenceMonth={selectedMonth.monthKey} currentMonthKey={currentMonthKey} forecast={forecast} budgetItems={finance.budgetItems}
            categories={finance.categories} snapshots={finance.balanceSnapshots} currencyCode={currencyCode}
            onChangeMonth={setSelectedMonthKey} onEdit={(item, monthKey) => { setSelectedMonthKey(monthKey); setEditingItem(item); }}
            onOpenMonth={monthKey => { setSelectedMonthKey(monthKey); setPlanView('monthly'); }} /> : null}
          <div hidden={planView !== 'monthly'} className="space-y-4">
            <MonthNavigator forecast={forecast} selectedIndex={selectedIndex} onChange={(index) => setSelectedMonthKey(forecast[index].monthKey)} />
            <MonthlyKpis month={selectedMonth} snapshot={selectedSnapshot} actualEntries={finance.actualEntries} profile={finance.profile} currencyCode={currencyCode} currentMonthKey={currentMonthKey} reconciliationSummary={selectedReconciliationSummary} />
            <MonthReconciliation
              month={selectedMonth}
              currentMonthKey={currentMonthKey}
              currencyCode={currencyCode}
              profile={finance.profile}
              reconciliation={reconciliation.reconciliation}
              lines={reconciliation.lines}
              history={reconciliation.history}
              snapshots={finance.balanceSnapshots}
              categories={finance.categories}
              localToday={reconciliation.localToday}
              loading={reconciliation.loading}
              saving={reconciliation.saving}
              available={reconciliation.available}
              error={reconciliation.error}
              onSaveDraft={reconciliation.saveDraft}
              onSaveLine={saveReconciliationLine}
              onDeleteLine={reconciliation.deleteLine}
              onFinalize={async () => { const result = await reconciliation.finalize(); await finance.loadAll(); return result; }}
              onReopen={reconciliation.reopen}
              onPlanLine={planReconciliationLine}
            />
            <Section className="hidden lg:block">
              <SectionHeader title={`${formatMonthLabel(visibleMonths[0]?.monthKey)} to ${formatMonthLabel(visibleMonths.at(-1)?.monthKey)}`} detail="A focused 12-month window. Click any row name to change it." action={<div className="flex gap-1"><button type="button" disabled={windowStartIndex <= 0} onClick={() => setSelectedMonthKey(forecast[Math.max(0, windowStartIndex - 12)].monthKey)} className={subtleButton} aria-label="Previous twelve months">← 12 months</button><button type="button" disabled={windowStartIndex + 12 >= forecast.length} onClick={() => setSelectedMonthKey(forecast[Math.min(forecast.length - 1, windowStartIndex + 12)].monthKey)} className={subtleButton} aria-label="Next twelve months">12 months →</button></div>} />
              <div className="p-3 sm:p-4"><DesktopPlanTable months={visibleMonths} budgetItems={planBudgetItems} categories={finance.categories} snapshots={finance.balanceSnapshots} profile={finance.profile} currencyCode={currencyCode} expandedSections={expandedSections} onToggleSection={toggleSection} onExpandAll={(ids) => setExpandedSections(new Set(ids))} onCollapseAll={() => setExpandedSections(new Set())} onEdit={setEditingItem} /></div>
            </Section>
            <MobileMonthPlan month={selectedMonth} budgetItems={planBudgetItems} categories={finance.categories} profile={finance.profile} currencyCode={currencyCode} expandedSections={expandedSections} onToggleSection={toggleSection} onCollapseAll={() => setExpandedSections(new Set())} onEdit={setEditingItem} />
            <UpcomingExpenses forecast={forecast} selectedIndex={selectedIndex} budgetItems={planBudgetItems} categories={finance.categories} profile={finance.profile} currencyCode={currencyCode} onEdit={setEditingItem} />
            <ExpenseEntryPanel defaultMonth={selectedMonth.monthKey} currencyCode={currencyCode} saving={finance.saving} requestId={addRequest} onSave={saveExpense} />
            <div className={`grid gap-4 ${householdAccess.isOwner ? 'lg:grid-cols-2' : ''}`}><RecordBalanceForm profile={finance.profile} saving={finance.saving} onSave={finance.saveBalanceSnapshot} />{householdAccess.isOwner ? <PlanSettings profile={finance.profile} saving={finance.saving} onSave={finance.saveProfile} onReset={finance.resetFinanceData} /> : null}</div>
          </div>
        </main>
      ) : <HistoryView finance={finance} reconciliationHistory={reconciliation.history} currencyCode={currencyCode} onRepeat={(item) => { setSelectedMonthKey(currentMonthKey); setActiveView('plan'); setPlanView('monthly'); setEditingItem({ ...item, id: undefined, startMonth: currentMonthKey, endMonth: '' }); }} />}

      {editingItem ? <PlanItemEditor key={`${editingItem.id || 'repeat'}-${editingItem.startMonth}`} item={editingItem} categories={finance.categories} destructiveDeleteAllowed={householdAccess.isOwner} effectiveMonth={selectedMonth.monthKey} saving={finance.saving} onSave={saveEditedItem} onRemove={removeEditedItem} onClose={() => { setEditingItem(null); setPromotingLineId(''); }} /> : null}
      {exportOpen ? <FinanceExportDialog finance={finance} forecast={forecast} loadReconciliations={reconciliation.loadAllForExport} onClose={() => setExportOpen(false)} onDownloaded={(fileName) => setExportMessage(`Finance workbook downloaded: ${fileName}. Attach it in ChatGPT and ask it to review your spending.`)} /> : null}
      {householdAccess.isOwner ? <FinanceHouseholdShareModal isOpen={shareOpen} onClose={() => setShareOpen(false)} /> : null}
    </div>
  );
}
