import React from 'react';

export function TodoStatusBanners({
  activeSession,
  isExternalView,
  loadingAllProjects,
  onRetryAllProjects,
  personalPlan,
  planNotice,
  recurringRecoveries,
  retryRecurringRecovery,
  scope,
  sessionAlert,
  sourceCurrent,
  sourceLoadState,
}) {
  return (
    <>
      {scope === 'all' && (loadingAllProjects || sourceLoadState.error || !sourceCurrent) ? (
        <div role={sourceLoadState.error ? 'alert' : 'status'} className="m-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm">
          {sourceCurrent && sourceLoadState.error ? sourceLoadState.error : 'Checking tasks across all projects…'}
          <button type="button" disabled={loadingAllProjects} onClick={onRetryAllProjects} className="ml-2 min-h-11 px-3 font-semibold underline">Retry loading</button>
        </div>
      ) : null}
      {sourceCurrent && planNotice ? <p role="status" className="m-3 rounded-xl border bg-indigo-50 p-3 text-sm">{planNotice}</p> : null}
      {sessionAlert ? (
        <div role="alert" className="task-session-alert-banner m-3 flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm">
          <span>{sessionAlert}</span>
          <button type="button" onClick={() => activeSession.clearAlert()} className="min-h-11 shrink-0 px-3 font-semibold underline">Dismiss</button>
        </div>
      ) : null}
      {recurringRecoveries.map((record) => (
        <div key={record.id} role="alert" className="task-session-alert-banner m-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm">
          <span>{record.error}</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={record.retrying}
              onClick={() => { void (record.retry ? record.retry() : retryRecurringRecovery(record, activeSession.getScope())); }}
              className="min-h-11 rounded-lg border border-amber-300 bg-white px-3 font-semibold"
            >
              {record.retrying ? 'Retrying…' : 'Retry next occurrence'}
            </button>
            <button
              type="button"
              disabled={record.retrying}
              onClick={() => activeSession.clearRecurringRecovery(record.id)}
              className="min-h-11 px-3 font-semibold underline"
            >
              Dismiss
            </button>
          </div>
        </div>
      ))}
      {!isExternalView && (!personalPlan.ready || Boolean(personalPlan.error)) ? (
        <div role={personalPlan.error ? 'alert' : 'status'} className="m-3 rounded-xl border bg-slate-50 p-3 text-sm">
          {personalPlan.error || 'Checking your personal plan…'}
          <button type="button" disabled={personalPlan.loading || personalPlan.syncing || personalPlan.offline || Object.keys(personalPlan.pending).length > 0} onClick={personalPlan.reload} className="ml-2 min-h-11 px-3 font-semibold underline">Retry personal plan</button>
        </div>
      ) : null}
    </>
  );
}
