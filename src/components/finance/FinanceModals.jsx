import { useRef, useState } from 'react';
import { formatMonthLabel, parseCurrencyToPence } from '../../utils/financePlanner';
import { FINANCE_EXPENSE_GROUPS, getFinanceExpenseGroupId } from '../../utils/financePlanRows';
import {
  downloadFinanceAnalysisWorkbook,
  FINANCE_EXPORT_RANGE_OPTIONS,
} from '../../utils/financeAnalysisExport';
import {
  fieldClass,
  penceToInput,
  primaryButton,
  secondaryButton,
  useDialogFocus,
} from './financeUi';

export const FinanceExportDialog = ({ finance, forecast, loadReconciliations, onClose, onDownloaded }) => {
  const [range, setRange] = useState('overview');
  const [includeNotes, setIncludeNotes] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const dialogRef = useRef(null);
  const firstRangeRef = useRef(null);

  const close = () => {
    if (!exporting) onClose();
  };

  useDialogFocus({
    open: true,
    onClose: close,
    dialogRef,
    initialFocusRef: firstRangeRef,
  });

  const submit = async (event) => {
    event.preventDefault();
    if (exporting) return;
    setExporting(true);
    setError('');
    try {
      const reconciliationExport = loadReconciliations
        ? await loadReconciliations()
        : { reconciliations: [], reconciliationLines: [] };
      const result = await downloadFinanceAnalysisWorkbook({
        profile: finance.profile,
        categories: finance.categories,
        budgetItems: finance.budgetItems,
        actualEntries: finance.actualEntries,
        balanceSnapshots: finance.balanceSnapshots,
        goals: finance.goals,
        mortgages: finance.mortgages,
        scenarios: finance.scenarios,
        scenarioChanges: finance.scenarioChanges,
        reconciliations: reconciliationExport.reconciliations,
        reconciliationLines: reconciliationExport.reconciliationLines,
        forecast,
        range,
        includeNotes,
      });
      setExporting(false);
      onDownloaded(result.fileName);
      onClose();
    } catch {
      setError('We could not create the export. Your data has not been shared. Try again.');
      setExporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-end bg-slate-950/45 p-0 sm:items-center sm:justify-center sm:p-4" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <form ref={dialogRef} tabIndex={-1} onSubmit={submit} role="dialog" aria-modal="true" aria-labelledby="finance-export-title" aria-describedby="finance-export-description" className="max-h-[92vh] w-full overflow-y-auto rounded-t-3xl bg-white shadow-2xl sm:max-w-xl sm:rounded-3xl">
        <div className="flex items-start justify-between gap-3 px-4 pb-3 pt-4 sm:px-5 sm:pt-5">
          <div>
            <h2 id="finance-export-title" className="text-xl font-black text-slate-950">Export your finance data</h2>
            <p id="finance-export-description" className="mt-1 text-sm leading-6 text-slate-500">Download a structured Excel workbook you can attach to ChatGPT for analysis.</p>
          </div>
          <button type="button" onClick={close} disabled={exporting} className="min-h-[44px] min-w-[44px] rounded-xl text-xl font-bold text-slate-500 hover:bg-slate-100 disabled:opacity-40" aria-label="Close finance export">×</button>
        </div>

        <div className="space-y-4 px-4 pb-4 sm:px-5">
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3">
            <p className="text-sm font-black text-emerald-900">Created privately on this device</p>
            <p className="mt-1 text-xs leading-5 text-emerald-800">PMWorkspace does not send this workbook to ChatGPT or anyone else. Account IDs, your account email and internal timestamps are not added.</p>
          </div>

          <fieldset>
            <legend className="text-sm font-black text-slate-900">Choose the period</legend>
            <p className="mt-1 text-xs leading-5 text-slate-500">The export includes entries and saved schedule versions that overlap this period.</p>
            <div className="mt-2 grid gap-2">
              {FINANCE_EXPORT_RANGE_OPTIONS.map((option, index) => (
                <label key={option.value} className={`flex min-h-14 cursor-pointer items-start gap-3 rounded-2xl border px-3 py-3 transition ${range === option.value ? 'border-[var(--pm-accent)] bg-[var(--pm-accent-tint)]' : 'border-slate-200 hover:bg-slate-50'}`}>
                  <input ref={index === 0 ? firstRangeRef : undefined} type="radio" name="finance-export-range" value={option.value} checked={range === option.value} onChange={(event) => setRange(event.target.value)} className="mt-1" />
                  <span><span className="block text-sm font-black text-slate-900">{option.label}</span><span className="mt-0.5 block text-xs leading-5 text-slate-500">{option.description}</span></span>
                </label>
              ))}
            </div>
          </fieldset>

          <label className="flex min-h-14 cursor-pointer items-start gap-3 rounded-2xl border border-slate-200 px-3 py-3 hover:bg-slate-50">
            <input type="checkbox" checked={includeNotes} onChange={(event) => setIncludeNotes(event.target.checked)} className="mt-1" />
            <span><span className="block text-sm font-black text-slate-900">Include notes and owner labels</span><span className="mt-0.5 block text-xs leading-5 text-slate-500">Off by default because free-text fields may contain private details.</span></span>
          </label>

          <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-900">
            Item and category names are included so the analysis is useful. The workbook contains sensitive financial information, so store and share it carefully. A ready-to-use analysis prompt is included on the first sheet.
          </div>
          {error ? <p role="alert" className="text-sm font-semibold text-rose-700">{error}</p> : null}
        </div>

        <div className="sticky bottom-0 border-t border-slate-100 bg-white px-4 py-4 sm:flex sm:items-center sm:justify-between sm:gap-4 sm:px-5">
          <p className="mb-3 text-xs leading-5 text-slate-400 sm:mb-0">Excel workbook (.xlsx)</p>
          <button type="submit" disabled={exporting} className={`${primaryButton} min-h-[44px] w-full sm:w-auto`}>{exporting ? 'Preparing workbook...' : 'Download workbook'}</button>
        </div>
      </form>
    </div>
  );
};

export const PlanItemEditor = ({ item, categories, destructiveDeleteAllowed = true, effectiveMonth, saving, onSave, onRemove, onClose }) => {
  const isNew = !item.id;
  const initialGroupId = item.flowType === 'expense' ? getFinanceExpenseGroupId(item, categories) : '';
  const canVersion = !isNew && item.frequency !== 'one_off' && effectiveMonth > item.startMonth;
  const [name, setName] = useState(item.name);
  const [amount, setAmount] = useState(penceToInput(item.amountPence));
  const [groupId, setGroupId] = useState(initialGroupId);
  const [frequency, setFrequency] = useState(item.frequency);
  const [startMonth, setStartMonth] = useState(item.startMonth);
  const [endMonth, setEndMonth] = useState(item.endMonth || '');
  const [applyMode, setApplyMode] = useState(canVersion ? 'from_month' : 'entire');
  const [changeMonth, setChangeMonth] = useState(canVersion ? effectiveMonth : item.startMonth);
  const [error, setError] = useState('');
  const dialogRef = useRef(null);
  const nameInputRef = useRef(null);

  useDialogFocus({
    open: true,
    onClose,
    dialogRef,
    initialFocusRef: nameInputRef,
  });

  const submit = async (event) => {
    event.preventDefault();
    const amountPence = parseCurrencyToPence(amount);
    if (!name.trim() || amountPence === null || amountPence <= 0) { setError('Add a description and an amount greater than zero.'); return; }
    if (item.flowType === 'expense' && !groupId) { setError('Choose an expense group.'); return; }
    const effectiveStartMonth = applyMode === 'from_month' ? changeMonth : startMonth;
    if (endMonth && endMonth < effectiveStartMonth) { setError('The end month must be after the start month.'); return; }
    const annualMonth = frequency === 'annual'
      ? (applyMode === 'from_month' && item.frequency === 'annual'
        ? Number(item.annualMonth) || Number(item.startMonth.slice(5, 7))
        : Number(effectiveStartMonth.slice(5, 7)))
      : null;
    try {
      await onSave(item, applyMode === 'from_month' ? changeMonth : item.startMonth, {
        name: name.trim(),
        amountPence,
        frequency,
        startMonth: applyMode === 'entire' ? startMonth : item.startMonth,
        endMonth: frequency === 'one_off' ? '' : endMonth,
        annualMonth,
      }, groupId);
      onClose();
    } catch (nextError) {
      setError(nextError?.message || 'Unable to save this change.');
    }
  };

  const remove = async () => {
    const preservesHistory = item.frequency !== 'one_off' && effectiveMonth > item.startMonth;
    const prompt = preservesHistory
      ? `Stop ${item.name} from ${formatMonthLabel(effectiveMonth)}? Earlier months will stay in History.`
      : destructiveDeleteAllowed
        ? `Delete ${item.name}? This removes the saved row.`
        : `Archive ${item.name}? It will leave the active plan and remain in History.`;
    if (!window.confirm(prompt)) return;
    setError('');
    try {
      await onRemove(item, effectiveMonth);
      onClose();
    } catch (nextError) {
      setError(nextError?.message || 'Unable to remove this row.');
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-end bg-slate-950/45 p-0 sm:items-center sm:justify-center sm:p-4" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <form ref={dialogRef} tabIndex={-1} onSubmit={submit} role="dialog" aria-modal="true" aria-labelledby="plan-item-editor-title" className="max-h-[92vh] w-full overflow-y-auto rounded-t-3xl bg-white p-4 shadow-2xl sm:max-w-2xl sm:rounded-3xl sm:p-5">
        <div className="flex items-start justify-between gap-3"><div><h2 id="plan-item-editor-title" className="text-xl font-black text-slate-950">{isNew ? `Add ${item.flowType}` : `Change ${item.name}`}</h2><p className="mt-1 text-sm text-slate-500">{isNew ? 'Add it once or make it repeat automatically.' : 'Future changes keep the earlier amount in History.'}</p></div><button type="button" onClick={onClose} className="min-h-11 min-w-11 rounded-xl text-xl font-bold text-slate-500 hover:bg-slate-100" aria-label="Close editor">×</button></div>
        {canVersion ? (
          <fieldset className="mt-4 rounded-2xl border border-[var(--pm-accent)]/20 bg-[var(--pm-accent-tint)] p-3">
            <legend className="px-1 text-xs font-black uppercase tracking-[0.12em] text-[var(--pm-accent-strong)]">Apply this change</legend>
            <label className="mt-2 flex min-h-11 items-center gap-2 text-sm font-bold text-slate-700"><input type="radio" name="apply-mode" value="from_month" checked={applyMode === 'from_month'} onChange={() => setApplyMode('from_month')} /> From <input type="month" value={changeMonth} min={item.startMonth} onChange={(event) => setChangeMonth(event.target.value)} className={`${fieldClass} ml-auto max-w-[180px]`} /></label>
            <label className="flex min-h-11 items-center gap-2 text-sm font-bold text-slate-700"><input type="radio" name="apply-mode" value="entire" checked={applyMode === 'entire'} onChange={() => setApplyMode('entire')} /> Entire schedule</label>
          </fieldset>
        ) : null}
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-bold text-slate-500">Description<input ref={nameInputRef} value={name} onChange={(event) => setName(event.target.value)} className={`${fieldClass} mt-1`} /></label>
          <label className="text-xs font-bold text-slate-500">Amount<input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" className={`${fieldClass} mt-1`} /></label>
          {item.flowType === 'expense' ? <label className="text-xs font-bold text-slate-500">Group<select value={groupId} onChange={(event) => setGroupId(event.target.value)} className={`${fieldClass} mt-1`}>{FINANCE_EXPENSE_GROUPS.map((group) => <option key={group.id} value={group.id}>{group.label}</option>)}</select></label> : null}
          <label className="text-xs font-bold text-slate-500">Repeats<select value={frequency} onChange={(event) => setFrequency(event.target.value)} className={`${fieldClass} mt-1`}><option value="one_off">Once</option><option value="monthly">Monthly</option><option value="annual">Yearly</option></select></label>
          {applyMode === 'entire' ? <label className="text-xs font-bold text-slate-500">{frequency === 'one_off' ? 'Due month' : 'Starts'}<input type="month" value={startMonth} onChange={(event) => setStartMonth(event.target.value)} className={`${fieldClass} mt-1`} /></label> : null}
          {frequency !== 'one_off' ? <label className="text-xs font-bold text-slate-500">Ends (optional)<input type="month" value={endMonth} onChange={(event) => setEndMonth(event.target.value)} className={`${fieldClass} mt-1`} /></label> : null}
        </div>
        {error ? <p role="alert" className="mt-3 text-sm font-semibold text-rose-700">{error}</p> : null}
        <div className="mt-5 flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
          {!isNew ? <button type="button" onClick={() => void remove()} disabled={saving} className="min-h-11 rounded-xl px-3 text-sm font-bold text-rose-600 hover:bg-rose-50">{item.frequency !== 'one_off' && effectiveMonth > item.startMonth ? `Stop from ${formatMonthLabel(effectiveMonth)}` : destructiveDeleteAllowed ? 'Delete row' : 'Archive row'}</button> : <span />}
          <div className="flex flex-col-reverse gap-2 sm:flex-row"><button type="button" onClick={onClose} className={secondaryButton}>Cancel</button><button type="submit" disabled={saving} className={primaryButton}>{saving ? 'Saving...' : isNew ? `Add ${item.flowType}` : applyMode === 'from_month' ? 'Save new version' : 'Save changes'}</button></div>
        </div>
      </form>
    </div>
  );
};
