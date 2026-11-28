import {
  buildFinanceMonthKpis,
  formatCurrency,
  formatMonthLabel,
  formatPercent,
  getCurrentMonthKey,
} from '../../utils/financePlanner';
import { subtleButton } from './financeUi';

const VIEWS = [
  { id: 'plan', label: 'Plan' },
  { id: 'history', label: 'History' },
];

export const PlannerNavigation = ({ activeView, onChange }) => {
  const moveFocus = (event, index) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const direction = event.key === 'ArrowRight' ? 1 : -1;
    const nextIndex = (index + direction + VIEWS.length) % VIEWS.length;
    onChange(VIEWS[nextIndex].id);
    document.getElementById(`finance-tab-${VIEWS[nextIndex].id}`)?.focus();
  };

  return (
    <div role="tablist" aria-label="Financial Planner views" className="grid grid-cols-2 rounded-xl border border-slate-200 bg-white p-1 shadow-sm sm:w-[260px]">
      {VIEWS.map((view, index) => (
        <button
          key={view.id}
          id={`finance-tab-${view.id}`}
          type="button"
          role="tab"
          aria-selected={activeView === view.id}
          aria-controls={`finance-panel-${view.id}`}
          tabIndex={activeView === view.id ? 0 : -1}
          onKeyDown={(event) => moveFocus(event, index)}
          onClick={() => onChange(view.id)}
          className={`rounded-lg px-3 py-2.5 text-sm font-black transition ${activeView === view.id ? 'bg-[var(--pm-accent)] text-white shadow-sm' : 'text-slate-500 hover:bg-slate-50 hover:text-slate-900'}`}
        >
          {view.label}
        </button>
      ))}
    </div>
  );
};

const KPI_TONES = {
  good: 'text-emerald-700',
  watch: 'text-amber-700',
  danger: 'text-rose-700',
  neutral: 'text-slate-700',
};

export const MonthlyKpis = ({ month, snapshot, actualEntries, profile, currencyCode, currentMonthKey, reconciliationSummary }) => {
  const kpis = buildFinanceMonthKpis({
    month,
    snapshot,
    actualEntries,
    emergencyTargetMonths: profile.emergencyTargetMonths,
    currentMonthKey,
  });
  const rate = kpis.savingsRate;
  const rateTone = rate === null ? 'neutral' : rate < 0 ? 'danger' : rate < 0.1 ? 'watch' : 'good';
  const rateStatus = rate === null ? 'No income' : rate < 0 ? 'Overspending' : rate >= 0.2 ? 'Strong' : rate >= 0.1 ? 'Building' : 'Low margin';
  const isCurrentMonth = month.monthKey === currentMonthKey;
  const reconciledClosing = reconciliationSummary?.actualClosingCashPence;
  const hasReconciledClosing = reconciledClosing !== null && reconciledClosing !== undefined;
  const currentBalance = hasReconciledClosing
    ? reconciledClosing
    : kpis.hasSnapshot ? snapshot.cashBalancePence : null;
  const targetRemaining = currentBalance === null ? null : month.closingCashPence - currentBalance;
  const variance = reconciliationSummary?.closingVariancePence ?? kpis.savingsVariancePence;
  const savingsStatus = isCurrentMonth
    ? targetRemaining === null
      ? 'Record current position'
      : targetRemaining > 0 ? 'To month-end target' : targetRemaining < 0 ? 'Above month-end target' : 'At month-end target'
    : variance === null
      ? 'Not recorded'
      : variance >= 0 ? 'On track' : 'Behind plan';
  const emergency = kpis.emergencyCoverageMonths;
  const emergencyOnTarget = emergency !== null && emergency >= kpis.emergencyTargetMonths;
  const actualDetail = !kpis.hasActualExpenses
    ? 'No actual entries recorded'
    : 'Entries recorded · may be incomplete';
  const actualBaselineDetail = month.actualBaselineMonth
    ? `From ${formatMonthLabel(month.actualBaselineMonth)} actual`
    : '';
  const savingsDetail = actualBaselineDetail
    ? `${savingsStatus} · ${actualBaselineDetail}`
    : savingsStatus;
  const cards = [
    {
      label: 'Left this month',
      value: formatCurrency(kpis.leftPence, currencyCode),
      detail: kpis.leftPence >= 0 ? 'Positive cash flow' : 'Monthly shortfall',
      tone: kpis.leftPence >= 0 ? 'good' : 'danger',
      mobileSpan: 'col-span-3',
    },
    {
      label: 'Cash savings rate',
      value: rate === null ? '—' : formatPercent(rate),
      detail: rateStatus,
      tone: rateTone,
      mobileSpan: 'col-span-3',
    },
    {
      label: 'Savings plan',
      value: isCurrentMonth
        ? targetRemaining === null ? '—' : formatCurrency(Math.abs(targetRemaining), currencyCode)
        : variance === null ? '—' : formatCurrency(variance, currencyCode),
      detail: savingsDetail,
      tone: isCurrentMonth
        ? targetRemaining !== null && targetRemaining < 0 ? 'good' : 'neutral'
        : variance === null ? 'neutral' : variance >= 0 ? 'good' : 'danger',
      mobileSpan: 'col-span-2',
    },
    {
      label: 'Runway',
      value: emergency === null ? '—' : `${emergency.toFixed(1)} mo`,
      detail: emergency === null ? 'No essential spend' : `${kpis.emergencyUsesSnapshot ? 'Recorded' : 'Projected'} · ${kpis.emergencyTargetMonths} mo target`,
      tone: emergency === null ? 'neutral' : emergencyOnTarget ? 'good' : 'watch',
      mobileSpan: 'col-span-2',
    },
    {
      label: 'Recorded actuals',
      value: kpis.hasActualExpenses ? formatCurrency(kpis.actualExpensePence, currencyCode) : '—',
      detail: actualDetail,
      tone: 'neutral',
      mobileSpan: 'col-span-2',
    },
  ];

  return (
    <section aria-label={`Monthly health for ${formatMonthLabel(month.monthKey)}`} className="grid grid-cols-6 gap-px overflow-hidden rounded-2xl border border-slate-200 bg-slate-100 sm:grid-cols-5">
      {cards.map((card) => (
        <div key={card.label} className={`bg-white px-2.5 py-2 sm:col-span-1 sm:px-4 sm:py-3 ${card.mobileSpan}`}>
          <div className="text-[10px] font-black uppercase tracking-[0.12em] text-slate-400">{card.label}</div>
          <div className={`mt-0.5 text-[16px] font-black tabular-nums tracking-[-0.025em] sm:mt-1 sm:text-[18px] ${KPI_TONES[card.tone]}`}>{card.value}</div>
          <div className={`mt-0.5 text-[10px] font-bold leading-3.5 sm:text-[11px] sm:leading-4 ${KPI_TONES[card.tone]}`}>{card.detail}</div>
        </div>
      ))}
    </section>
  );
};

export const MonthNavigator = ({ forecast, selectedIndex, onChange }) => {
  const currentMonth = getCurrentMonthKey();
  const todayIndex = forecast.findIndex((month) => month.monthKey === currentMonth);
  return (
    <div className="grid grid-cols-[44px_minmax(0,1fr)_44px] items-center gap-1 rounded-2xl border border-slate-200 bg-white px-2 py-2 sm:px-3">
      <button type="button" disabled={selectedIndex <= 0} onClick={() => onChange(selectedIndex - 1)} className={subtleButton} aria-label="Previous month">←</button>
      {todayIndex >= 0 && todayIndex !== selectedIndex ? <button type="button" onClick={() => onChange(todayIndex)} className="min-h-[44px] min-w-0 rounded-xl px-2 text-center hover:bg-[var(--pm-accent-tint)]">
        <div className="text-[10px] font-black uppercase tracking-[0.14em] text-slate-400">Planning month</div>
        <div className="text-base font-black text-slate-950">{formatMonthLabel(forecast[selectedIndex]?.monthKey)}</div>
        <div className="text-[10px] font-black text-[var(--pm-accent)]">Tap for today</div>
      </button> : <div className="min-w-0 text-center"><div className="text-[10px] font-black uppercase tracking-[0.14em] text-slate-400">Planning month</div><div className="text-base font-black text-slate-950">{formatMonthLabel(forecast[selectedIndex]?.monthKey)}</div></div>}
      <button type="button" disabled={selectedIndex >= forecast.length - 1} onClick={() => onChange(selectedIndex + 1)} className={subtleButton} aria-label="Next month">→</button>
    </div>
  );
};
