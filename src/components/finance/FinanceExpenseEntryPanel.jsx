import { useEffect, useRef, useState } from 'react';
import {
  formatMonthLabel,
  getCurrentMonthKey,
  parseCurrencyToPence,
} from '../../utils/financePlanner';
import {
  FINANCE_EXPENSE_GROUPS,
  getFinanceExpenseGroup,
  getFinanceExpenseGroupId,
} from '../../utils/financePlanRows';
import {
  fieldClass,
  primaryButton,
  secondaryButton,
  Section,
  SectionHeader,
  useDialogFocus,
} from './financeUi';

const createExpenseDraft = (defaultMonth, key = 'draft') => ({
  key,
  name: '',
  groupId: '',
  amount: '',
  month: defaultMonth,
  frequency: 'one_off',
  error: '',
});

const ExpenseDraftFields = ({ draft, onChange, idPrefix, showLabels = false, compactLayout = false, nameRef }) => (
  <>
    <label className={compactLayout ? 'min-w-0 min-[480px]:col-span-2' : ''}>
      <span className={showLabels ? 'mb-1 block text-[12px] font-semibold text-slate-500' : 'sr-only'}>Description</span>
      <input ref={nameRef} value={draft.name} onChange={(event) => onChange({ name: event.target.value })} placeholder="e.g. MOT or gym" className={fieldClass} aria-invalid={Boolean(draft.error)} aria-describedby={draft.error ? `${idPrefix}-error` : undefined} />
    </label>
    <label className={compactLayout ? 'min-w-0' : ''}>
      <span className={showLabels ? 'mb-1 block text-[12px] font-semibold text-slate-500' : 'sr-only'}>Group</span>
      <select value={draft.groupId} onChange={(event) => onChange({ groupId: event.target.value })} className={fieldClass}>
        <option value="">Auto group</option>
        {FINANCE_EXPENSE_GROUPS.map((group) => <option key={group.id} value={group.id}>{group.label}</option>)}
      </select>
    </label>
    <label className={compactLayout ? 'min-w-0' : ''}>
      <span className={showLabels ? 'mb-1 block text-[12px] font-semibold text-slate-500' : 'sr-only'}>Amount</span>
      <input value={draft.amount} onChange={(event) => onChange({ amount: event.target.value })} inputMode="decimal" placeholder="0" className={fieldClass} aria-invalid={Boolean(draft.error)} />
    </label>
    <label className={compactLayout ? 'min-w-0' : ''}>
      <span className={showLabels ? 'mb-1 block text-[12px] font-semibold text-slate-500' : 'sr-only'}>{draft.frequency === 'one_off' ? 'Due month' : 'Starts'}</span>
      <input type="month" value={draft.month} min={getCurrentMonthKey()} onChange={(event) => onChange({ month: event.target.value })} className={fieldClass} />
    </label>
    <label className={compactLayout ? 'min-w-0' : ''}>
      <span className={showLabels ? 'mb-1 block text-[12px] font-semibold text-slate-500' : 'sr-only'}>Repeats</span>
      <select value={draft.frequency} onChange={(event) => onChange({ frequency: event.target.value })} className={fieldClass}>
        <option value="one_off">Once</option>
        <option value="monthly">Monthly</option>
        <option value="annual">Yearly</option>
      </select>
    </label>
  </>
);

export const ExpenseEntryPanel = ({ defaultMonth, currencyCode, saving, requestId, onSave }) => {
  const [rows, setRows] = useState(() => Array.from({ length: 10 }, (_, index) => createExpenseDraft(defaultMonth, `desktop-${index}`)));
  const [visibleRows, setVisibleRows] = useState(3);
  const [pendingKey, setPendingKey] = useState('');
  const [message, setMessage] = useState('');
  const [mobileOpen, setMobileOpen] = useState(false);
  const [mobileDraft, setMobileDraft] = useState(() => createExpenseDraft(defaultMonth, 'mobile'));
  const firstDesktopInputRef = useRef(null);
  const mobileDialogRef = useRef(null);
  const mobileNameRef = useRef(null);

  useDialogFocus({
    open: mobileOpen,
    onClose: () => setMobileOpen(false),
    dialogRef: mobileDialogRef,
    initialFocusRef: mobileNameRef,
  });

  useEffect(() => {
    const useSelectedMonthWhenBlank = (draft) => (
      !draft.name.trim() && !draft.amount.trim()
        ? { ...draft, month: defaultMonth, error: '' }
        : draft
    );
    setRows((previous) => previous.map(useSelectedMonthWhenBlank));
    setMobileDraft(useSelectedMonthWhenBlank);
  }, [defaultMonth]);

  useEffect(() => {
    if (!requestId) return;
    if (window.matchMedia('(max-width: 1023px)').matches) setMobileOpen(true);
    else firstDesktopInputRef.current?.focus();
  }, [requestId]);

  const prepareDraft = (draft) => {
    const amountPence = parseCurrencyToPence(draft.amount);
    const errors = [];
    if (!draft.name.trim()) errors.push('Add a description.');
    if (amountPence === null || amountPence <= 0) errors.push('Add an amount greater than zero.');
    if (!draft.month) errors.push('Choose a month.');
    if (errors.length) throw new Error(errors.join(' '));
    const inferredGroupId = getFinanceExpenseGroupId({ name: draft.name }, []);
    const group = getFinanceExpenseGroup(draft.groupId || inferredGroupId);
    return {
      name: draft.name.trim(),
      groupId: group.id,
      amountPence,
      flowType: 'expense',
      classification: group.classification,
      cashTreatment: 'cash_outflow',
      frequency: draft.frequency,
      startMonth: draft.month,
      endMonth: '',
      annualMonth: draft.frequency === 'annual' ? Number(draft.month.slice(5, 7)) : null,
      isActive: true,
    };
  };

  const saveDesktopRow = async (index) => {
    const draft = rows[index];
    setPendingKey(draft.key);
    setMessage('');
    try {
      const prepared = prepareDraft(draft);
      await onSave(prepared);
      setRows((previous) => previous.map((row, rowIndex) => rowIndex === index ? createExpenseDraft(defaultMonth, row.key) : row));
      setMessage(`${prepared.name} was added to ${formatMonthLabel(prepared.startMonth)}.`);
      requestAnimationFrame(() => {
        const nextInput = document.querySelector(`[data-finance-entry-row="${Math.min(index + 1, visibleRows - 1)}"] input`);
        nextInput?.focus();
      });
    } catch (error) {
      setRows((previous) => previous.map((row, rowIndex) => rowIndex === index ? { ...row, error: error?.message || 'Unable to add this expense.' } : row));
    } finally {
      setPendingKey('');
    }
  };

  const saveMobile = async (addAnother) => {
    setPendingKey(mobileDraft.key);
    try {
      const prepared = prepareDraft(mobileDraft);
      await onSave(prepared);
      setMessage(`${prepared.name} was added to ${formatMonthLabel(prepared.startMonth)}.`);
      if (addAnother) {
        setMobileDraft({ ...createExpenseDraft(prepared.startMonth, 'mobile'), groupId: prepared.groupId, frequency: prepared.frequency });
      } else {
        setMobileOpen(false);
        setMobileDraft(createExpenseDraft(defaultMonth, 'mobile'));
      }
    } catch (error) {
      setMobileDraft((previous) => ({ ...previous, error: error?.message || 'Unable to add this expense.' }));
    } finally {
      setPendingKey('');
    }
  };

  return (
    <Section id="add-expense">
      <SectionHeader title="Add planned expenses" detail="Add what you expect to spend. Use the month check-in above for money already spent." action={<button type="button" onClick={() => setMobileOpen(true)} className={`${primaryButton} lg:hidden`}>+ Planned expense</button>} />

      <div className="hidden lg:block">
        <div className="grid grid-cols-[minmax(190px,1fr)_180px_120px_150px_120px_76px] gap-2 border-b border-slate-100 bg-slate-50 px-4 py-2 text-[10px] font-black uppercase tracking-[0.12em] text-slate-400">
          <span>Description</span><span>Group</span><span>Amount ({currencyCode})</span><span>Due / starts</span><span>Repeats</span><span />
        </div>
        <div className="divide-y divide-slate-100">
          {rows.slice(0, visibleRows).map((draft, index) => (
            <fieldset key={draft.key} data-finance-entry-row={index} className="grid grid-cols-[minmax(190px,1fr)_180px_120px_150px_120px_76px] items-start gap-2 px-4 py-2">
              <legend className="sr-only">New expense row {index + 1}</legend>
              <ExpenseDraftFields draft={draft} idPrefix={draft.key} nameRef={index === 0 ? firstDesktopInputRef : undefined} onChange={(patch) => { setRows((previous) => previous.map((row, rowIndex) => rowIndex === index ? { ...row, error: '', ...patch } : row)); setMessage(''); }} />
              <button type="button" onClick={() => void saveDesktopRow(index)} disabled={saving || pendingKey === draft.key || !draft.name.trim() || !draft.amount.trim()} className={`${primaryButton} min-h-[40px] px-3 py-2`}>Add</button>
              {draft.error ? <p id={`${draft.key}-error`} role="alert" className="col-span-6 text-xs font-semibold text-rose-700">{draft.error}</p> : null}
            </fieldset>
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50 px-4 py-3">
          <button type="button" onClick={() => setVisibleRows((count) => count === 10 ? 3 : 10)} className="text-xs font-black text-[var(--pm-accent)]">{visibleRows === 10 ? 'Show fewer rows' : 'Show all 10 rows'}</button>
          {message ? <p role="status" className="text-xs font-black text-emerald-700">{message}</p> : <p className="text-xs font-semibold text-slate-400">Press Add, then keep typing on the next line.</p>}
        </div>
      </div>

      <div className="px-3 py-3 lg:hidden">
        <p className="text-[13px] leading-5 text-slate-500">Use the short form, then choose “Save & add another” for several expenses.</p>
        {message ? <p role="status" className="mt-2 text-[13px] font-black text-emerald-700">{message}</p> : null}
      </div>

      {mobileOpen ? (
        <div className="fixed inset-0 z-[100] flex items-end bg-slate-950/45 p-0 sm:items-center sm:justify-center sm:p-4" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setMobileOpen(false); }}>
          <div ref={mobileDialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="mobile-expense-title" className="max-h-[calc(100dvh-8px)] w-full overflow-y-auto rounded-t-3xl bg-white px-3 pb-0 pt-3 shadow-2xl min-[480px]:max-w-lg min-[480px]:rounded-3xl min-[480px]:p-4">
            <div className="flex items-start justify-between gap-3 px-1">
              <div><h2 id="mobile-expense-title" className="text-[18px] font-black text-slate-950">Add planned expense</h2><p className="mt-0.5 text-[13px] leading-5 text-slate-500">Add it once or make it repeat automatically.</p></div>
              <button type="button" onClick={() => setMobileOpen(false)} className="min-h-[44px] min-w-[44px] rounded-xl text-[20px] font-bold text-slate-500 hover:bg-slate-100" aria-label="Close add expense">×</button>
            </div>
            <fieldset className="mt-3 grid grid-cols-1 gap-2.5 px-1 min-[480px]:grid-cols-2">
              <legend className="sr-only">Expense details</legend>
              <ExpenseDraftFields draft={mobileDraft} idPrefix="mobile-expense" showLabels compactLayout nameRef={mobileNameRef} onChange={(patch) => setMobileDraft((previous) => ({ ...previous, error: '', ...patch }))} />
              {mobileDraft.error ? <p id="mobile-expense-error" role="alert" className="text-[13px] font-semibold text-rose-700 min-[480px]:col-span-2">{mobileDraft.error}</p> : null}
            </fieldset>
            <div className="sticky bottom-0 mt-4 grid gap-2 border-t border-slate-100 bg-white px-1 pb-[max(12px,env(safe-area-inset-bottom))] pt-3 min-[480px]:grid-cols-2">
              <button type="button" onClick={() => void saveMobile(false)} disabled={saving || pendingKey === mobileDraft.key} className={primaryButton}>Save planned expense</button>
              <button type="button" onClick={() => void saveMobile(true)} disabled={saving || pendingKey === mobileDraft.key} className={secondaryButton}>Save & add another</button>
            </div>
          </div>
        </div>
      ) : null}
    </Section>
  );
};
