import { useMemo } from 'react';
import { formatCurrency, formatMonthLabel } from '../../utils/financePlanner';
import {
  buildFinancePlanSections,
  getFinanceExpenseGroup,
  getFinanceExpenseGroupId,
} from '../../utils/financePlanRows';
import { amountForItem, Section, SectionHeader } from './financeUi';

const PlanRow = ({ item, label, months, valueForMonth, tone = 'text-slate-800', strong = false, showZero = false, currencyCode, onEdit }) => (
  <tr className="border-t border-slate-100">
    <th scope="row" className={`sticky left-0 z-10 min-w-[205px] border-r border-slate-200 bg-white px-3 py-1 text-left text-xs ${strong ? 'font-black text-slate-950' : 'font-semibold text-slate-600'}`}>
      {item && onEdit ? (
        <button type="button" onClick={() => onEdit(item)} className="min-h-9 w-full rounded-lg px-1 text-left hover:bg-slate-50 hover:text-[var(--pm-accent)]" aria-label={`Edit ${label}`}>{label}</button>
      ) : <span className="block py-2">{label}</span>}
    </th>
    {months.map((month) => {
      const value = valueForMonth(month);
      const resolvedTone = typeof tone === 'function' ? tone(value) : tone;
      return <td key={month.monthKey} className={`min-w-[104px] px-3 py-2 text-right text-xs tabular-nums ${strong ? 'font-black' : 'font-semibold'} ${resolvedTone}`}>{value === null || value === undefined || (!showZero && value === 0) ? '' : formatCurrency(value, currencyCode)}</td>;
    })}
  </tr>
);

const PlanGroup = ({ label, months }) => (
  <tr>
    <th scope="rowgroup" className="sticky left-0 z-20 border-r border-slate-200 bg-slate-100 px-3 py-2 text-left text-[10px] font-black uppercase tracking-[0.14em] text-slate-500">{label}</th>
    {months.map((month) => <td key={month.monthKey} className="bg-slate-100" />)}
  </tr>
);

const SECTION_TONES = {
  income: { row: 'bg-emerald-50', text: 'text-emerald-900', amount: 'text-emerald-800' },
  expense: { row: 'bg-slate-100', text: 'text-slate-800', amount: 'text-slate-950' },
  extra: { row: 'bg-amber-50', text: 'text-amber-900', amount: 'text-amber-800' },
  transfer: { row: 'bg-sky-50', text: 'text-sky-900', amount: 'text-sky-800' },
};

const PlanSectionRow = ({ section, months, profile, currencyCode, expanded, onToggle }) => {
  const tone = SECTION_TONES[section.tone] || SECTION_TONES.expense;
  return (
    <tr>
      <th scope="rowgroup" className={`sticky left-0 z-20 min-w-[205px] border-r border-slate-200 px-1.5 py-1 ${tone.row}`}>
        <button type="button" aria-expanded={expanded} onClick={() => onToggle(section.id)} className={`flex min-h-[44px] w-full items-center gap-2 rounded-lg px-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pm-accent)]/35 ${tone.text}`}>
          <span aria-hidden="true" className={`shrink-0 text-[11px] transition-transform ${expanded ? 'rotate-90' : ''}`}>›</span>
          <span className="min-w-0 flex-1 truncate text-[11px] font-black uppercase tracking-[0.1em]">{section.label}</span>
          <span className="shrink-0 text-[10px] font-bold opacity-60">{section.items.length}</span>
        </button>
      </th>
      {months.map((month) => {
        const total = section.items.reduce((sum, item) => sum + amountForItem(item, month.monthKey, profile), 0);
        return <td key={month.monthKey} className={`min-w-[104px] px-3 py-2 text-right text-xs font-black tabular-nums ${tone.row} ${tone.amount}`}>{formatCurrency(total, currencyCode)}</td>;
      })}
    </tr>
  );
};

export const DesktopPlanTable = ({ months, budgetItems, categories, snapshots, profile, currencyCode, expandedSections, onToggleSection, onExpandAll, onCollapseAll, onEdit }) => {
  const snapshotByMonth = useMemo(() => new Map(snapshots.map((snapshot) => [snapshot.asOfMonth, snapshot])), [snapshots]);
  const appearsInWindow = (item) => months.some((month) => amountForItem(item, month.monthKey, profile) > 0);
  const sections = buildFinancePlanSections(budgetItems, categories)
    .map((section) => ({ ...section, items: section.items.filter(appearsInWindow) }))
    .filter((section) => section.items.length);
  const rowProps = { months, currencyCode };
  const nameCounts = sections.flatMap((section) => section.items).reduce((counts, item) => {
    const key = String(item.name || '').trim().toLowerCase();
    counts.set(key, (counts.get(key) || 0) + 1);
    return counts;
  }, new Map());
  const rowLabel = (item) => {
    const key = String(item.name || '').trim().toLowerCase();
    if ((nameCounts.get(key) || 0) < 2) return item.name;
    if (item.frequency === 'one_off') return `${item.name} · ${formatMonthLabel(item.startMonth)}`;
    return `${item.name} · ${item.endMonth ? `until ${formatMonthLabel(item.endMonth)}` : `from ${formatMonthLabel(item.startMonth)}`}`;
  };

  return (
    <div>
      <div className="mb-2 flex justify-end gap-2">
        <button type="button" onClick={() => onExpandAll(sections.map((section) => section.id))} className="min-h-[44px] rounded-xl px-3 text-[12px] font-black text-[var(--pm-accent)] hover:bg-[var(--pm-accent-tint)]">Expand all</button>
        <button type="button" onClick={onCollapseAll} className="min-h-[44px] rounded-xl px-3 text-[12px] font-black text-slate-500 hover:bg-slate-100">Collapse all</button>
      </div>
      <div tabIndex="0" role="region" aria-label="Twelve month household plan. Scroll horizontally for later months." className="overflow-x-auto rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-[var(--pm-accent)]/30">
        <table className="w-max min-w-full border-separate border-spacing-0">
          <caption className="sr-only">Household income, grouped expenses, and savings for twelve months.</caption>
          <thead>
            <tr>
              <th scope="col" className="sticky left-0 top-0 z-30 min-w-[205px] border-b border-r border-slate-200 bg-slate-50 px-3 py-3 text-left text-xs font-black text-slate-700">Household plan</th>
              {months.map((month) => <th scope="col" key={month.monthKey} className="sticky top-0 z-20 min-w-[104px] border-b border-slate-200 bg-slate-50 px-3 py-3 text-right text-xs font-black text-slate-700">{formatMonthLabel(month.monthKey)}</th>)}
            </tr>
          </thead>
          {sections.map((section) => (
            <tbody key={section.id}>
              <PlanSectionRow section={section} months={months} profile={profile} currencyCode={currencyCode} expanded={expandedSections.has(section.id)} onToggle={onToggleSection} />
              {expandedSections.has(section.id) ? section.items.map((item) => <PlanRow key={item.id} {...rowProps} item={item} label={rowLabel(item)} valueForMonth={(month) => amountForItem(item, month.monthKey, profile)} tone={section.tone === 'income' ? 'text-emerald-700' : section.tone === 'extra' ? 'text-amber-700' : section.tone === 'transfer' ? 'text-sky-700' : 'text-slate-800'} onEdit={onEdit} />) : null}
            </tbody>
          ))}
          <tbody>
            <PlanGroup label="Monthly result" months={months} />
            <PlanRow {...rowProps} label="Expenses total" valueForMonth={(month) => month.expensePence} strong showZero />
            <PlanRow {...rowProps} label="Left this month" valueForMonth={(month) => month.surplusPence} tone={(value) => value >= 0 ? 'text-emerald-700' : 'text-rose-700'} strong showZero />
            <PlanRow {...rowProps} label="Planned savings" valueForMonth={(month) => month.closingCashPence} tone={(value) => value >= 0 ? 'text-violet-700' : 'text-rose-700'} strong showZero />
            <PlanRow {...rowProps} label="Recorded savings" valueForMonth={(month) => snapshotByMonth.get(month.monthKey)?.cashBalancePence ?? null} tone="text-sky-700" strong showZero />
          </tbody>
        </table>
      </div>
    </div>
  );
};

const MobilePlanSection = ({ section, monthKey, profile, currencyCode, expanded, onToggle, onEdit }) => {
  const total = section.items.reduce((sum, item) => sum + amountForItem(item, monthKey, profile), 0);
  const tone = SECTION_TONES[section.tone] || SECTION_TONES.expense;
  return (
    <div className="border-b border-slate-100 last:border-b-0">
      <button type="button" aria-expanded={expanded} onClick={() => onToggle(section.id)} className={`grid min-h-[44px] w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-3 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--pm-accent)]/35 ${tone.row}`}>
        <span className="flex min-w-0 items-center gap-2">
          <span aria-hidden="true" className={`shrink-0 text-[13px] transition-transform ${expanded ? 'rotate-90' : ''}`}>›</span>
          <span className={`min-w-0 truncate text-[13px] font-black ${tone.text}`}>{section.label}</span>
          <span className="shrink-0 text-[10px] font-bold text-slate-400">{section.items.length}</span>
        </span>
        <span className={`shrink-0 whitespace-nowrap text-[14px] font-black tabular-nums ${tone.amount}`}>{formatCurrency(total, currencyCode)}</span>
      </button>
      {expanded ? <div className="border-t border-slate-100 bg-slate-50/60 px-2 py-1">
        {section.items.map((item) => (
          <button key={item.id} type="button" onClick={() => onEdit(item)} className="flex min-h-[44px] w-full items-center justify-between gap-3 rounded-xl px-3 text-left hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pm-accent)]/35">
            <span className="min-w-0 truncate text-[13px] font-medium text-slate-600">{item.name}</span>
            <span className={`shrink-0 whitespace-nowrap text-[13px] font-black tabular-nums ${tone.amount}`}>{formatCurrency(amountForItem(item, monthKey, profile), currencyCode)}</span>
          </button>
        ))}
      </div> : null}
    </div>
  );
};

export const MobileMonthPlan = ({ month, budgetItems, categories, profile, currencyCode, expandedSections, onToggleSection, onCollapseAll, onEdit }) => {
  const sections = buildFinancePlanSections(budgetItems, categories)
    .map((section) => ({
      ...section,
      items: section.items.filter((item) => amountForItem(item, month.monthKey, profile) > 0),
    }))
    .filter((section) => section.items.length);

  return (
    <Section className="lg:hidden">
      <div className="flex min-h-[48px] items-center justify-between gap-3 border-b border-slate-100 px-3 py-2.5">
        <div className="min-w-0"><h2 className="truncate text-[15px] font-black text-slate-950">Plan for {formatMonthLabel(month.monthKey)}</h2><p className="text-[11px] font-medium text-slate-400">Tap a total to see the individual rows.</p></div>
        {expandedSections.size ? <button type="button" onClick={onCollapseAll} className="min-h-[44px] shrink-0 rounded-xl px-2 text-[11px] font-black text-[var(--pm-accent)]">Collapse</button> : null}
      </div>
      {sections.length ? sections.map((section) => <MobilePlanSection key={section.id} section={section} monthKey={month.monthKey} profile={profile} currencyCode={currencyCode} expanded={expandedSections.has(section.id)} onToggle={onToggleSection} onEdit={onEdit} />) : <p className="px-4 py-8 text-center text-[13px] text-slate-500">No planned income or expenses in this month.</p>}
      <div className="border-t border-slate-200 bg-white px-3 py-2">
        <div className="flex min-h-[36px] items-center justify-between gap-3 text-[12px] font-bold text-slate-500"><span>Expenses total</span><span className="whitespace-nowrap font-black tabular-nums text-slate-900">{formatCurrency(month.expensePence, currencyCode)}</span></div>
        <div className="flex min-h-[36px] items-center justify-between gap-3 text-[12px] font-bold text-slate-500"><span>Left this month</span><span className={`whitespace-nowrap font-black tabular-nums ${month.surplusPence >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>{formatCurrency(month.surplusPence, currencyCode)}</span></div>
        <div className="flex min-h-[36px] items-center justify-between gap-3 text-[12px] font-bold text-slate-500"><span>Planned savings</span><span className={`whitespace-nowrap font-black tabular-nums ${month.closingCashPence >= 0 ? 'text-violet-700' : 'text-rose-700'}`}>{formatCurrency(month.closingCashPence, currencyCode)}</span></div>
      </div>
    </Section>
  );
};

export const UpcomingExpenses = ({ forecast, selectedIndex, budgetItems, categories, profile, currencyCode, onEdit }) => {
  const upcoming = [];
  const seen = new Set();
  forecast.slice(selectedIndex).forEach((month) => {
    budgetItems.filter((item) => item.flowType === 'expense' && item.frequency !== 'monthly').forEach((item) => {
      if (seen.has(item.id)) return;
      const amountPence = amountForItem(item, month.monthKey, profile);
      if (amountPence <= 0) return;
      seen.add(item.id);
      upcoming.push({ item, monthKey: month.monthKey, amountPence });
    });
  });
  const visible = upcoming.slice(0, 6);
  return (
    <Section>
      <SectionHeader title="Coming up" detail="The next one-off and yearly costs already included in your plan." />
      {visible.length ? <div className="grid gap-2 p-3 sm:grid-cols-2 lg:grid-cols-3">{visible.map(({ item, monthKey, amountPence }) => {
        const group = getFinanceExpenseGroup(getFinanceExpenseGroupId(item, categories));
        return <button key={`${item.id}-${monthKey}`} type="button" onClick={() => onEdit(item)} className="flex min-h-16 items-center justify-between gap-3 rounded-xl border border-slate-200 px-3 py-2 text-left transition hover:border-[var(--pm-accent)]/30 hover:bg-[var(--pm-accent-tint)]"><span className="min-w-0"><span className="block truncate text-sm font-black text-slate-900">{item.name}</span><span className="mt-0.5 block text-xs font-semibold text-slate-400">{formatMonthLabel(monthKey)} · {group.label} · {item.frequency === 'annual' ? 'Yearly' : 'Once'}</span></span><span className="shrink-0 text-sm font-black text-amber-800">{formatCurrency(amountPence, currencyCode)}</span></button>;
      })}</div> : <p className="px-4 py-7 text-center text-sm text-slate-500">No occasional costs are scheduled yet.</p>}
    </Section>
  );
};
