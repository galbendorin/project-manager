import { useState } from 'react';
import {
  formatCurrency,
  formatMonthLabel,
  getCurrentMonthKey,
  parseCurrencyToPence,
} from '../../utils/financePlanner';
import { isHistoricalFinanceItem } from '../../utils/financePlanRows';
import {
  fieldClass,
  penceToInput,
  secondaryButton,
  Section,
  SectionHeader,
  settingsLabelClass,
  settingsSummaryClass,
} from './financeUi';

export const PlanSettings = ({ profile, saving, onSave, onReset }) => {
  const [openingCash, setOpeningCash] = useState(penceToInput(profile.openingCashPence));
  const [startMonth, setStartMonth] = useState(profile.forecastStartMonth);
  const [message, setMessage] = useState('');
  const submit = async (event) => {
    event.preventDefault();
    const openingCashPence = parseCurrencyToPence(openingCash);
    if (openingCashPence === null) { setMessage('Enter a valid opening savings balance.'); return; }
    try { await onSave({ openingCashPence, forecastStartMonth: startMonth }); setMessage('Plan settings saved.'); } catch (error) { setMessage(error?.message || 'Unable to save plan settings.'); }
  };
  return (
    <details className="rounded-2xl border border-slate-200 bg-white">
      <summary className={settingsSummaryClass}><span>Plan settings</span><span aria-hidden="true">⌄</span></summary>
      <form onSubmit={submit} className="grid gap-3 border-t border-slate-100 px-4 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
        <label className={settingsLabelClass}>Opening savings<input value={openingCash} onChange={(event) => setOpeningCash(event.target.value)} inputMode="decimal" className={`${fieldClass} mt-1`} /></label>
        <label className={settingsLabelClass}>Plan starts<input type="month" value={startMonth} onChange={(event) => setStartMonth(event.target.value)} className={`${fieldClass} mt-1`} /></label>
        <button type="submit" disabled={saving} className={secondaryButton}>Save settings</button>
        {message ? <p className="text-sm font-semibold text-slate-500 sm:col-span-3">{message}</p> : null}
        <div className="border-t border-slate-100 pt-3 sm:col-span-3"><button type="button" onClick={() => { if (window.confirm('Remove all Financial Planner data? This cannot be undone.')) void onReset(); }} className="min-h-11 text-[12px] font-semibold text-rose-600">Reset all Finance data</button></div>
      </form>
    </details>
  );
};

export const RecordBalanceForm = ({ profile, saving, onSave }) => {
  const [month, setMonth] = useState(getCurrentMonthKey());
  const [cash, setCash] = useState('');
  const [message, setMessage] = useState('');
  const submit = async (event) => {
    event.preventDefault();
    const cashBalancePence = parseCurrencyToPence(cash);
    if (cashBalancePence === null) { setMessage('Enter the actual savings balance.'); return; }
    try { await onSave({ asOfMonth: month || profile.forecastStartMonth, cashBalancePence, note: 'Actual household savings' }); setCash(''); setMessage('Recorded savings saved.'); } catch (error) { setMessage(error?.message || 'Unable to save the balance.'); }
  };
  return (
    <details className="rounded-2xl border border-slate-200 bg-white">
      <summary className={settingsSummaryClass}><span>Record actual savings</span><span aria-hidden="true">⌄</span></summary>
      <form onSubmit={submit} className="grid gap-3 border-t border-slate-100 px-4 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
        <label className={settingsLabelClass}>Month<input type="month" value={month} onChange={(event) => setMonth(event.target.value)} className={`${fieldClass} mt-1`} /></label>
        <label className={settingsLabelClass}>Actual savings<input value={cash} onChange={(event) => setCash(event.target.value)} inputMode="decimal" placeholder="0" className={`${fieldClass} mt-1`} /></label>
        <button type="submit" disabled={saving} className={secondaryButton}>Save balance</button>
        <p className="text-[12px] leading-5 text-slate-500 sm:col-span-3">This records what you actually had. It does not rewrite the forecast.</p>
        {message ? <p className="text-sm font-semibold text-slate-500 sm:col-span-3">{message}</p> : null}
      </form>
    </details>
  );
};

const historyScheduleLabel = (item) => {
  if (item.frequency === 'one_off') return formatMonthLabel(item.startMonth);
  if (item.endMonth) return `${formatMonthLabel(item.startMonth)} – ${formatMonthLabel(item.endMonth)}`;
  if (item.frequency === 'annual') return `Every ${formatMonthLabel(item.startMonth, { year: undefined })}`;
  return `From ${formatMonthLabel(item.startMonth)}`;
};

export const HistoryView = ({ finance, reconciliationHistory = [], currencyCode, onRepeat }) => {
  const currentMonth = getCurrentMonthKey();
  const historicalItems = finance.budgetItems
    .filter((item) => isHistoricalFinanceItem(item, currentMonth))
    .sort((left, right) => String(right.endMonth || right.startMonth).localeCompare(String(left.endMonth || left.startMonth)));
  return (
    <div id="finance-panel-history" role="tabpanel" aria-labelledby="finance-tab-history" className="space-y-4">
      <Section>
        <SectionHeader title="Plan history" detail="Past one-offs and replaced recurring amounts stay here instead of being deleted." />
        {historicalItems.length ? <div className="divide-y divide-slate-100">{historicalItems.map((item) => (
          <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
            <div className="min-w-0"><div className="truncate text-sm font-black text-slate-900">{item.name}</div><div className="mt-0.5 text-xs font-semibold text-slate-400">{historyScheduleLabel(item)}</div></div>
            <div className="flex items-center gap-2"><span className={`font-black ${item.flowType === 'income' ? 'text-emerald-700' : 'text-slate-900'}`}>{item.flowType === 'income' ? '+' : '-'}{formatCurrency(item.amountPence, currencyCode)}</span>{item.flowType === 'expense' ? <button type="button" onClick={() => onRepeat(item)} className="min-h-11 rounded-xl px-3 text-xs font-black text-[var(--pm-accent)] hover:bg-[var(--pm-accent-tint)]">Plan again</button> : null}</div>
          </div>
        ))}</div> : <p className="px-4 py-10 text-center text-sm text-slate-500">Past plan rows will appear here automatically.</p>}
      </Section>
      <Section>
        <SectionHeader title="Monthly reviews" detail="Finalized months keep the plan and actual savings comparison used at the time." />
        {reconciliationHistory.length ? <div className="divide-y divide-slate-100">{reconciliationHistory.map((item) => {
          const hasComparison = item.actualClosingCashPence !== null && item.plannedClosingCashPence !== null;
          const variance = hasComparison ? item.actualClosingCashPence - item.plannedClosingCashPence : null;
          return <div key={item.id} className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5"><div><div className="text-sm font-black text-slate-900">{formatMonthLabel(item.monthKey)}</div><div className="mt-0.5 text-xs font-semibold text-slate-400">{item.status === 'finalized' ? `Finalized${item.finalizedAt ? ` · ${new Date(item.finalizedAt).toLocaleDateString('en-GB')}` : ''}` : 'Review in progress'}</div></div><div className="text-right"><div className={`text-sm font-black tabular-nums ${variance === null ? 'text-slate-500' : variance >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>{variance === null ? '—' : `${variance > 0 ? '+' : ''}${formatCurrency(variance, currencyCode)}`}</div><div className="mt-0.5 text-[10px] font-black uppercase tracking-[0.1em] text-slate-400">vs plan</div></div></div>;
        })}</div> : <p className="px-4 py-8 text-center text-sm text-slate-500">No monthly reviews yet.</p>}
      </Section>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section><SectionHeader title="Recorded savings" detail="Balances you entered for previous months." /><div className="divide-y divide-slate-100 px-4">{finance.balanceSnapshots.length ? finance.balanceSnapshots.map((snapshot) => <div key={snapshot.id} className="flex justify-between gap-3 py-3 text-sm"><span className="font-semibold text-slate-500">{formatMonthLabel(snapshot.asOfMonth)}</span><span className="font-black text-slate-900">{formatCurrency(snapshot.cashBalancePence, currencyCode)}</span></div>) : <p className="py-8 text-center text-sm text-slate-500">No balances recorded.</p>}</div></Section>
        <Section><SectionHeader title="Actual entries" detail="Older income and expense entries." /><div className="divide-y divide-slate-100 px-4">{finance.actualEntries.length ? finance.actualEntries.slice(0, 24).map((entry) => <div key={entry.id} className="flex justify-between gap-3 py-3 text-sm"><span className="min-w-0 truncate font-semibold text-slate-500">{entry.note || entry.occurredOn}</span><span className="font-black text-slate-900">{entry.flowType === 'income' ? '+' : '-'}{formatCurrency(entry.amountPence, currencyCode)}</span></div>) : <p className="py-8 text-center text-sm text-slate-500">No actual entries recorded.</p>}</div></Section>
      </div>
    </div>
  );
};
