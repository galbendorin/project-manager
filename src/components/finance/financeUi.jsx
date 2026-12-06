import { useEffect, useRef } from 'react';
import { getItemAmountForMonth } from '../../utils/financePlanner';

export const fieldClass = 'pm-input pm-finance-field block min-h-[44px] min-w-0 max-w-full w-full rounded-xl px-3 py-2 text-[16px] leading-6 font-normal text-slate-950 placeholder:text-slate-400 lg:min-h-[40px] lg:text-[13px]';
export const primaryButton = 'pm-toolbar-primary min-h-[44px] rounded-xl px-4 py-2 text-[14px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50';
export const secondaryButton = 'min-h-[44px] rounded-xl border border-slate-200 bg-white px-4 py-2 text-[14px] font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50';
export const settingsLabelClass = 'block min-w-0 text-[12px] font-semibold leading-5 text-slate-500';
export const settingsSummaryClass = 'flex min-h-12 cursor-pointer list-none items-center justify-between px-4 py-3 text-[15px] font-semibold leading-6 text-slate-800';
export const subtleButton = 'min-h-[44px] min-w-[44px] rounded-xl px-3 py-2 text-[14px] font-bold text-slate-600 transition hover:bg-slate-100 hover:text-slate-950 disabled:opacity-40';

export const useDialogFocus = ({ open, onClose, dialogRef, initialFocusRef }) => {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return undefined;
    const previouslyFocused = document.activeElement;
    const focusableSelector = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';
    const focusInitialControl = () => (initialFocusRef.current || dialogRef.current)?.focus();
    const frame = requestAnimationFrame(focusInitialControl);
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const controls = [...dialogRef.current.querySelectorAll(focusableSelector)]
        .filter((control) => !control.hidden && control.getClientRects().length > 0);
      if (!controls.length) {
        event.preventDefault();
        dialogRef.current.focus();
        return;
      }
      const first = controls[0];
      const last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', handleKeyDown);
      if (previouslyFocused instanceof HTMLElement && previouslyFocused.isConnected) previouslyFocused.focus();
    };
  }, [dialogRef, initialFocusRef, open]);
};

export const penceToInput = (value) => {
  const amount = (Number(value) || 0) / 100;
  return Number.isInteger(amount) ? String(amount) : amount.toFixed(2).replace(/0$/, '');
};

export const amountForItem = (item, monthKey, profile) => getItemAmountForMonth({
  item,
  monthKey,
  forecastStartMonth: profile.forecastStartMonth,
  annualExpenseInflationBps: profile.annualExpenseInflationBps,
  annualIncomeGrowthBps: profile.annualIncomeGrowthBps,
});

export const Section = ({ children, className = '', id }) => (
  <section id={id} className={`overflow-hidden rounded-2xl border border-slate-200 bg-white ${className}`}>{children}</section>
);

export const SectionHeader = ({ title, detail, action }) => (
  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-4 py-4 sm:px-5">
    <div className="min-w-0">
      <h2 className="text-[16px] font-semibold tracking-[-0.015em] text-slate-950 lg:text-[18px]">{title}</h2>
      {detail ? <p className="mt-1 text-[13px] leading-5 text-slate-500 lg:text-sm">{detail}</p> : null}
    </div>
    {action}
  </div>
);
