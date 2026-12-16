import React from 'react';
import { formatShoppingUndoSummary } from '../utils/shoppingListViewState';

const DismissIcon = ({ className = '' }) => (
  <svg
    className={className}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M18 6 6 18" />
    <path d="m6 6 12 12" />
  </svg>
);

export default function ShoppingListUndoBar({
  items = [],
  offsetForSyncButton = false,
  busy = false,
  onUndo,
  onDismiss,
}) {
  const summary = formatShoppingUndoSummary(items);
  if (!summary) return null;

  const positionClass = offsetForSyncButton
    ? 'bottom-36 md:bottom-6'
    : 'bottom-[calc(env(safe-area-inset-bottom,0px)+16px)] sm:bottom-6';

  return (
    <div
      className={`pointer-events-none fixed inset-x-0 z-[75] flex justify-center px-3 sm:px-4 ${positionClass}`}
    >
      <div
        data-shopping-undo-bar="true"
        role="status"
        aria-live="polite"
        className="pointer-events-auto flex w-full max-w-md items-center justify-between gap-2.5 rounded-2xl border border-slate-700/80 bg-slate-900/95 px-3.5 py-2.5 text-white shadow-[0_24px_48px_-24px_rgba(15,23,42,0.55)] backdrop-blur"
      >
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-white">
            {summary.headline}
          </p>
          {summary.detail ? (
            <p className="truncate text-xs text-slate-300">
              {summary.detail}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onUndo}
            disabled={busy}
            aria-label={`Undo marking ${summary.latest.title} as bought`}
            className="inline-flex min-h-[44px] items-center justify-center rounded-full bg-white px-4 text-sm font-semibold text-slate-950 transition hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900 disabled:cursor-not-allowed disabled:opacity-60"
          >
            Undo
          </button>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss"
            className="inline-flex h-[44px] w-[44px] items-center justify-center rounded-full text-slate-300 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
          >
            <DismissIcon className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
