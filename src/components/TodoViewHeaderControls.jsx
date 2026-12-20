import React, { useEffect, useId, useState } from 'react';
import TodoMultiSelectFilter from './TodoMultiSelectFilter';
import { TODO_FOCUS_VIEWS } from '../utils/todoCommandCentre';

const FOCUS_OPTIONS = [
  { value: TODO_FOCUS_VIEWS.today, label: 'Today' },
  { value: TODO_FOCUS_VIEWS.tomorrow, label: 'Tomorrow' },
  { value: TODO_FOCUS_VIEWS.mine, label: 'My Work' },
  { value: TODO_FOCUS_VIEWS.nextSevenDays, label: 'Next 7' },
  { value: TODO_FOCUS_VIEWS.reminders, label: 'Reminders' },
  { value: TODO_FOCUS_VIEWS.all, label: 'All Work' },
];

const MobileField = ({ label, children, as: Tag = 'label' }) => (
  <Tag className="block space-y-1.5">
    <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</span>
    {children}
  </Tag>
);

export default function TodoViewHeaderControls({
  activeFilterCount,
  bucketFilter,
  bucketOptions,
  clearAllFilters,
  focusCounts,
  focusView,
  futureItemCount,
  futureMonthCount,
  isMobile,
  loadingAllProjects,
  ownerFilter,
  ownerOptions,
  onFocusViewChange,
  onQuickCapture,
  onAddMatrixTask,
  onScopeChange,
  onRefreshTasks,
  projectFilter,
  projectSelectOptions,
  quickCaptureStatus,
  recurrenceFilter,
  recurrenceOptions,
  scope,
  searchQuery,
  setBucketFilter,
  setOwnerFilter,
  setProjectFilter,
  setRecurrenceFilter,
  setSearchQuery,
  setShowFutureMonths,
  setShowMobileFilters,
  setSourceFilter,
  setViewMode,
  showFutureMonths,
  showMobileFilters,
  sourceFilter,
  sourceOptions,
  viewMode,
  visibleOpenTodos,
  calendarAvailable = true,
  reminderAlerts = null,
}) {
  const secondaryFilterCount = [sourceFilter, ownerFilter, recurrenceFilter, bucketFilter].filter(values => values.length > 0).length;
  const [filtersOpen, setFiltersOpen] = useState(secondaryFilterCount > 0);
  const filtersId = useId();
  useEffect(() => { if (secondaryFilterCount > 0) setFiltersOpen(true); }, [secondaryFilterCount]);
  const refreshControl = onRefreshTasks ? <button type="button" className="task-toolbar-refresh" aria-label="Refresh tasks" title="Refresh tasks" disabled={loadingAllProjects} onClick={onRefreshTasks}>
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path strokeLinecap="round" strokeLinejoin="round" d="M20 7v5h-5M4 17v-5h5M6.5 7a7 7 0 0 1 11.7-1L20 8M4 16l1.8 2A7 7 0 0 0 17.5 17" /></svg>
  </button> : null;
  const futureToggleLabel = showFutureMonths
    ? 'Hide next 12 months'
    : futureMonthCount > 0
      ? `Show next 12 months (${futureMonthCount})`
      : 'Show next 12 months';

  return (
    <div className="task-header-controls px-4 sm:px-6 py-4 border-b border-slate-200 rounded-t-xl space-y-2 sm:space-y-3">
      <div className="task-header-top">
        <div className="task-header-heading">
          <div className="task-header-title-row">
          <h2 className="text-base font-bold text-slate-800 tracking-tight">Tasks</h2>
          {!isMobile ? <span className="task-result-count">{visibleOpenTodos.length} task{visibleOpenTodos.length !== 1 ? 's' : ''}</span> : null}
          {onAddMatrixTask ? <button type="button" onClick={onAddMatrixTask} className="task-inline-capture"><span aria-hidden="true">+</span> Add task</button> : isMobile && onQuickCapture ? <button type="button" onClick={onQuickCapture} className="task-inline-capture md:hidden"><span aria-hidden="true">+</span> Capture</button> : null}
          </div>
          {isMobile && quickCaptureStatus ? <p role="status" className="task-inline-capture-status md:hidden">{quickCaptureStatus}</p> : null}
        </div>
        <div className="task-header-view-search">
          <div aria-label="Task view" className="task-view-options grid grid-cols-5 items-center rounded-xl border border-slate-200 bg-slate-50 p-1">
            <button
              type="button"
              aria-pressed={viewMode === 'list'}
              onClick={() => setViewMode('list')}
              className={`min-h-11 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                viewMode === 'list'
                  ? 'task-active-view bg-[var(--pm-accent)] text-white shadow-sm'
                  : 'text-slate-500'
              }`}
            >
              List
            </button>
            <button
              type="button"
              aria-pressed={viewMode === 'timeline'}
              onClick={() => setViewMode('timeline')}
              className={`min-h-11 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                viewMode === 'timeline'
                  ? 'task-active-view bg-[var(--pm-accent)] text-white shadow-sm'
                  : 'text-slate-500'
              }`}
            >
              Timeline
            </button>
            <button
              type="button"
              aria-pressed={viewMode === 'kanban'}
              onClick={() => setViewMode('kanban')}
              className={`min-h-11 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                viewMode === 'kanban'
                  ? 'task-active-view bg-[var(--pm-accent)] text-white shadow-sm'
                  : 'text-slate-500'
              }`}
            >
              Kanban
            </button>
            <button type="button" aria-label="Eisenhower matrix" aria-pressed={viewMode==='matrix'} onClick={()=>setViewMode('matrix')} className={`min-h-11 rounded-lg px-3 py-1.5 text-xs font-semibold ${viewMode==='matrix'?'task-active-view bg-[var(--pm-accent)] text-white shadow-sm':'text-slate-500'}`}>Matrix</button>
            {calendarAvailable ? <button type="button" aria-pressed={viewMode === 'calendar'} onClick={() => setViewMode('calendar')} className={`min-h-11 rounded-lg px-3 py-1.5 text-xs font-semibold ${viewMode === 'calendar' ? 'task-active-view' : 'text-slate-500'}`}>Calendar</button> : null}
          </div>
          <div className="task-header-search"><svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="10.5" cy="10.5" r="6.5" /><path strokeLinecap="round" d="m16 16 4 4" /></svg><input
            type="text"
            aria-label="Search tasks"
            placeholder="Search tasks..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="px-3 py-1.5 text-base sm:text-[12px] border border-slate-200 rounded-lg w-full sm:w-64 outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-400 transition-all"
          /></div>
          {!isMobile && !['matrix', 'calendar'].includes(viewMode) && futureMonthCount > 0 ? (
            <button
              type="button"
              onClick={() => setShowFutureMonths((value) => !value)}
              className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors ${
                showFutureMonths
                  ? 'border-[var(--pm-accent)] bg-[var(--pm-accent-soft)] text-[var(--pm-accent-strong)]'
                  : 'border-slate-200 bg-white text-slate-600'
              }`}
            >
              {futureToggleLabel}
            </button>
          ) : null}
        </div>
      </div>

      <div className="task-command-row">{viewMode !== 'calendar' ? <div className="task-focus-options grid grid-cols-6 gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1" aria-label="Task focus">
        {FOCUS_OPTIONS.map((option) => {
          const isActive = focusView === option.value;
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={isActive}
              onClick={() => onFocusViewChange(option.value)}
              className={`flex min-h-11 min-w-0 flex-col items-center justify-center rounded-lg px-1.5 py-1.5 text-center transition-colors ${
                isActive
                  ? 'bg-white text-[var(--pm-accent-strong)] shadow-sm ring-1 ring-slate-200'
                  : 'text-slate-500 hover:bg-white/70 hover:text-slate-700'
              }`}
            >
              <span className="task-focus-label w-full text-[11px] font-semibold sm:text-xs">{option.label}</span>
              <span className={`task-focus-count mt-0.5 text-[10px] font-medium ${isActive ? 'text-[var(--pm-accent)]' : 'text-slate-400'}`}>
                {focusCounts?.[option.value] || 0}
              </span>
            </button>
          );
        })}
      </div> : null}
      {!isMobile ? <div className="task-primary-filters">
        <label className="task-filter-field task-inline-filter"><span>Scope</span><select aria-label="Task scope" value={scope} onChange={e => onScopeChange(e.target.value)}><option value="project">This Project + Other</option><option value="all">All Projects + Other</option></select></label>
        <div className="task-filter-field task-inline-filter"><span>Projects</span><TodoMultiSelectFilter ariaLabel="Projects" allLabel={scope === 'project' ? 'In Scope (This Project + Other)' : 'All Projects + Other'} options={projectSelectOptions} selectedValues={projectFilter} onChange={setProjectFilter} /></div>
        <button type="button" className="task-more-filters" aria-expanded={filtersOpen} aria-controls={filtersId} onClick={() => setFiltersOpen(value => !value)}>More filters{secondaryFilterCount > 0 ? <span className="task-filter-count">{secondaryFilterCount}</span> : null}<span aria-hidden="true">{filtersOpen ? '⌃' : '⌄'}</span></button>
        {activeFilterCount > 0 ? <button type="button" className="task-clear-filters" onClick={clearAllFilters}>Clear filters</button> : null}
        {refreshControl}
      </div> : null}</div>

      {viewMode !== 'calendar' && focusView === TODO_FOCUS_VIEWS.tomorrow ? <p className="text-xs text-slate-500">Tasks due tomorrow or personally planned for tomorrow.</p> : null}
      {viewMode !== 'calendar' && focusView === TODO_FOCUS_VIEWS.reminders && reminderAlerts ? (
        <div className="task-reminder-bar" role="region" aria-label="Phone reminder alerts">
          <div className="task-reminder-bar-copy">
            <span className="task-reminder-bar-status">
              {!reminderAlerts.supported
                ? 'Add to iPhone Home Screen for alerts'
                : reminderAlerts.enabled
                  ? 'Phone alerts are on for this device'
                  : 'Phone alerts are off on this device'}
            </span>
            <span className="task-reminder-bar-note">
              {reminderAlerts.message || (
                !reminderAlerts.supported
                  ? 'Open pmworkspace.com in Safari, tap Share, then Add to Home Screen.'
                  : 'Reminders are checked every 15 minutes and sent as push alerts.'
              )}
            </span>
          </div>
          {reminderAlerts.supported ? (
            <button
              type="button"
              className="task-reminder-bar-action"
              disabled={reminderAlerts.busy}
              onClick={() => {
                if (reminderAlerts.enabled) {
                  void reminderAlerts.sendTestAlert?.();
                } else {
                  void reminderAlerts.enableAlerts?.();
                }
              }}
            >
              {reminderAlerts.busy
                ? 'Working…'
                : reminderAlerts.enabled
                  ? 'Send test reminder'
                  : 'Enable phone alerts'}
            </button>
          ) : null}
        </div>
      ) : null}

      {isMobile ? (
        <div className="space-y-3">
          <div className="task-mobile-summary flex items-center justify-between gap-3">
            <div>
              <div className="text-[11px] font-semibold text-slate-500">
                {visibleOpenTodos.length} active item{visibleOpenTodos.length !== 1 ? 's' : ''}
              </div>
              <div className="task-scope-summary">{scope === 'project' ? 'This project + Other' : 'All projects + Other'}</div>
            </div>
            <div className="task-mobile-filter-actions"><button
              type="button"
              onClick={() => setShowMobileFilters(true)}
              className={`rounded-xl border px-3 py-2 text-sm font-semibold transition-colors ${
                showMobileFilters || activeFilterCount > 0
                  ? 'border-indigo-200 bg-indigo-50 text-indigo-700'
                  : 'border-slate-200 bg-white text-slate-600'
              }`}
            >
              Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
            </button>
            {refreshControl}</div>
          </div>

          {activeFilterCount > 0 || (!['matrix', 'calendar'].includes(viewMode) && futureMonthCount > 0) ? <div className="flex flex-wrap items-center gap-2">
            {activeFilterCount > 0 ? (
              <span className="inline-flex items-center rounded-full border border-indigo-100 bg-indigo-50 px-2.5 py-1 text-[11px] font-medium text-indigo-700">
                {activeFilterCount} active filter{activeFilterCount !== 1 ? 's' : ''}
              </span>
            ) : null}
            {activeFilterCount > 0 ? (
              <button
                type="button"
                onClick={clearAllFilters}
                className="inline-flex items-center rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600"
              >
                Clear
              </button>
            ) : null}
            {!['matrix', 'calendar'].includes(viewMode) && futureMonthCount > 0 ? (
              <button
                type="button"
                onClick={() => setShowFutureMonths((value) => !value)}
                className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  showFutureMonths
                    ? 'border-[var(--pm-accent)] bg-[var(--pm-accent-soft)] text-[var(--pm-accent-strong)]'
                    : 'border-slate-200 bg-white text-slate-600'
                }`}
              >
                {showFutureMonths ? 'Hide next 12 months' : `Show next 12 months (${futureMonthCount})`}
              </button>
            ) : null}
          </div> : null}

          {!['matrix', 'calendar'].includes(viewMode) && !showFutureMonths && futureItemCount > 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-[11px] text-slate-500">
              {futureItemCount} task{futureItemCount !== 1 ? 's' : ''} scheduled across the next {futureMonthCount} month{futureMonthCount !== 1 ? 's' : ''} are hidden.
            </div>
          ) : null}

          {showMobileFilters ? (
            <div className="fixed inset-0 z-[70] flex flex-col">
              <button
                type="button"
                className="absolute inset-0 bg-slate-950/45"
                onClick={() => setShowMobileFilters(false)}
                aria-label="Close filters"
              />
              <div className="relative mt-16 flex-1 overflow-hidden rounded-t-[28px] bg-white shadow-2xl">
                <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
                  <div>
                    <div className="text-sm font-semibold text-slate-900">Task filters</div>
                    <div className="mt-0.5 text-[11px] text-slate-400">
                      Keep the list clear until you need to refine it.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowMobileFilters(false)}
                    className="text-sm font-semibold text-indigo-600"
                  >
                    Done
                  </button>
                </div>

                <div className="h-full overflow-y-auto px-4 py-4 pb-16 space-y-3">
                  <MobileField label="Scope">
                    <select
                      aria-label="Task scope"
                      value={scope}
                      onChange={(e) => onScopeChange(e.target.value)}
                      className="px-3 py-2.5 text-sm border border-slate-200 rounded-xl bg-white w-full"
                    >
                      <option value="project">This Project + Other</option>
                      <option value="all">All Projects + Other</option>
                    </select>
                  </MobileField>

                  <MobileField label="Projects" as="div"><TodoMultiSelectFilter
                    ariaLabel="Projects"
                    allLabel={scope === 'project' ? 'In Scope (This Project + Other)' : 'All Projects + Other'}
                    options={projectSelectOptions}
                    selectedValues={projectFilter}
                    onChange={setProjectFilter}
                  /></MobileField>

                  <TodoMultiSelectFilter
                    allLabel="All Sources"
                    options={sourceOptions}
                    selectedValues={sourceFilter}
                    onChange={setSourceFilter}
                  />

                  <TodoMultiSelectFilter
                    allLabel="All Owners"
                    options={ownerOptions}
                    selectedValues={ownerFilter}
                    onChange={setOwnerFilter}
                  />

                  <TodoMultiSelectFilter
                    allLabel="All Recurrence"
                    options={recurrenceOptions}
                    selectedValues={recurrenceFilter}
                    onChange={setRecurrenceFilter}
                  />

                  {viewMode !== 'calendar' ? <TodoMultiSelectFilter
                    allLabel="All Buckets"
                    options={bucketOptions}
                    selectedValues={bucketFilter}
                    onChange={setBucketFilter}
                  /> : null}

                  {activeFilterCount > 0 ? (
                    <button
                      type="button"
                      onClick={clearAllFilters}
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm font-semibold text-slate-600"
                    >
                      Clear all filters
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="space-y-2.5">
          {!['matrix', 'calendar'].includes(viewMode) && !showFutureMonths && futureItemCount > 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-[11px] text-slate-500">
              {futureItemCount} task{futureItemCount !== 1 ? 's' : ''} scheduled across the next {futureMonthCount} month{futureMonthCount !== 1 ? 's' : ''} are hidden.
            </div>
          ) : null}

          {filtersOpen ? <div id={filtersId} className="task-extra-filters" role="region" aria-label="More task filters">
          <div className="task-filter-field"><span>Sources</span><TodoMultiSelectFilter
            ariaLabel="Sources"
            allLabel="All Sources"
            options={sourceOptions}
            selectedValues={sourceFilter}
            onChange={setSourceFilter}
          /></div>

          <div className="task-filter-field"><span>Owners</span><TodoMultiSelectFilter
            ariaLabel="Owners"
            allLabel="All Owners"
            options={ownerOptions}
            selectedValues={ownerFilter}
            onChange={setOwnerFilter}
          /></div>

          <div className="task-filter-field"><span>Repeat</span><TodoMultiSelectFilter
            ariaLabel="Repeat"
            allLabel="All Recurrence"
            options={recurrenceOptions}
            selectedValues={recurrenceFilter}
            onChange={setRecurrenceFilter}
          /></div>

          {viewMode !== 'calendar' ? <div className="task-filter-field"><span>Buckets</span><TodoMultiSelectFilter
            ariaLabel="Buckets"
            allLabel="All Buckets"
            options={bucketOptions}
            selectedValues={bucketFilter}
            onChange={setBucketFilter}
          /></div> : null}
          </div> : null}
        </div>
      )}

      {scope === 'all' && loadingAllProjects && (
        <div className="text-[11px] text-slate-400">Loading tasks from all projects...</div>
      )}
    </div>
  );
}
