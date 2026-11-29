import React, { useEffect, useMemo, useRef, useState } from 'react';
import PhoneSleepPicker from './PhoneSleepPicker';
import SleepEntryList from './SleepEntryList';
import { buildSleepMinuteSet, sleepEntryIntervalForDay } from '../../utils/babySleepEntries';
import {
  formatBabyDisplayDate,
  getBabySleepGuidanceForDate,
  getSleepBlockTimeLabel,
  getSleepGuidanceBlockStatus,
  getSleepGuidanceStatusLabel,
  normalizeSleepBlocks,
  summarizeBabyDay,
} from '../../utils/babyTracker';
import {
  buildCareMarkersByBlock,
  CARE_MARKER_STYLES,
  formatDuration,
  getPointerSleepBlockIndex,
  groupByDate,
  PATTERN_RANGES,
} from './babyViewHelpers';

const SleepHistoryGrid = ({ days, selectedDate, editor = null, disabled = false }) => {
  const [selection, setSelection] = useState(null);
  const [windowRevision, setWindowRevision] = useState(0);
  const editPanel = useRef(null);
  const columns = useMemo(() => days.map(day => {
    const hourMinutes = Array(24).fill(0);
    for (const minute of buildSleepMinuteSet(day.sleepBlocks, day.sleepEntries, day.dateKey)) hourMinutes[Math.floor(minute / 60)] += 1;
    const intervals = (day.sleepEntries || []).flatMap(entry => {
      const interval = sleepEntryIntervalForDay(entry, day.dateKey);
      return interval ? [{ ...interval, id: entry.id }] : [];
    });
    return { ...day, intervals, hourMinutes, asleep: normalizeSleepBlocks(day.sleepBlocks), markers: buildCareMarkersByBlock(day) };
  }), [days]);
  const activeDay = columns.find(day => day.dateKey === selection?.dateKey) || columns.find(day => day.dateKey === selectedDate) || columns[0];
  const hourLabel = hour => String(hour).padStart(2, '0') + ':00';
  const selectCell = (dateKey, hour) => {
    setSelection({ dateKey, hour });
    setWindowRevision(value => value + 1);
    requestAnimationFrame(() => { editPanel.current?.focus?.({ preventScroll: true }); editPanel.current?.scrollIntoView?.({ block: 'nearest' }); });
  };
  return <div className="space-y-3">
    <p className="text-[13px] leading-5 text-slate-600">Times run down the left; days run across. Scroll sideways for more days.{editor ? ' Choose a day and hour to edit below.' : ''}</p>
    <div role="region" aria-label="Sleep history by time and day" tabIndex={0} className="max-h-[440px] overflow-auto overscroll-contain rounded-xl border border-slate-200">
      <table className="table-fixed border-separate border-spacing-0 text-left" style={{ width: 56 + days.length * 120, minWidth: '100%' }}>
        <caption className="sr-only">Sleep history. Each row is one hour; each day has four 15-minute marks per hour.</caption>
        <colgroup><col style={{ width: 56 }} />{columns.map(day => <col key={day.dateKey} />)}</colgroup>
        <thead className="sticky top-0 z-20"><tr>
          <th scope="col" className="sticky left-0 z-30 border-b border-r border-slate-200 bg-slate-100 px-2 py-3 text-[12px] font-semibold text-slate-600">Time</th>
          {columns.map(day => <th key={day.dateKey} scope="col" className={'border-b border-r border-slate-200 px-2 py-3 text-[13px] font-semibold text-slate-900 ' + (day.dateKey === selectedDate ? 'bg-sky-100' : 'bg-slate-50')}>
            {formatBabyDisplayDate(day.dateKey)}<span className="mt-1 block text-[12px] font-normal text-slate-600">{formatDuration(day.summary.sleep.totalMinutes)} sleep</span>
            <span className="mt-0.5 block text-[12px] font-normal text-rose-700">{day.summary.feedCount} {day.summary.feedCount === 1 ? 'feed' : 'feeds'}</span>
            {day.changed ? <span className="mt-1 block text-[12px] text-indigo-700">Edited</span> : null}
          </th>)}
        </tr></thead>
        <tbody>{Array.from({ length: 24 }, (_, hour) => <tr key={hour}>
          <th scope="row" className="sticky left-0 z-10 border-b border-r border-slate-200 bg-white px-2 align-top text-[12px] font-medium tabular-nums text-slate-600">{hourLabel(hour)}</th>
          {columns.map(day => {
            const Cell = editor ? 'button' : 'div';
            return <td key={day.dateKey} aria-label={formatBabyDisplayDate(day.dateKey) + ' ' + hourLabel(hour) + ': ' + day.hourMinutes[hour] + ' min recorded sleep'} className="border-b border-r border-slate-200 p-0">
              <Cell {...(editor ? { type: 'button', disabled, 'data-history-date': day.dateKey, 'data-history-hour': hour, 'aria-label': 'Edit ' + formatBabyDisplayDate(day.dateKey) + ' ' + hourLabel(hour), onClick: () => selectCell(day.dateKey, hour) } : {})}
                className={'relative grid h-[48px] w-full grid-rows-4 overflow-hidden focus-visible:z-10 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-700 ' + (editor ? 'cursor-pointer disabled:opacity-50' : '')}>
                {[0,1,2,3].map(quarter => {
                  const index = hour * 4 + quarter, asleep = day.asleep.has(index), guide = getSleepGuidanceBlockStatus(index, day.sleepGuidance);
                  const markers = day.markers.get(index) || [];
                  return <span key={quarter} title={formatBabyDisplayDate(day.dateKey) + ' ' + getSleepBlockTimeLabel(index) + ' · ' + (asleep ? 'Recorded asleep' : getSleepGuidanceStatusLabel(guide))}
                    className={'relative block border-b border-white/30 ' + (asleep ? guide === 'awake' ? 'bg-violet-500' : 'bg-sky-600' : guide === 'expected' ? 'bg-sky-100' : guide === 'flexible' ? 'bg-orange-100' : 'bg-white')}>
                    {day.intervals.map(interval => {
                      const start = Math.max(interval.start, index * 15), end = Math.min(interval.end, (index + 1) * 15);
                      return end > start ? <span key={interval.id} title="Exact sleep · times and notes below" className={'absolute inset-x-0 ' + (guide === 'awake' ? 'bg-violet-600' : 'bg-sky-700')} style={{ top: (start - index * 15) / 15 * 100 + '%', height: (end - start) / 15 * 100 + '%' }} /> : null;
                    })}
                    {markers.length ? <span className="absolute inset-y-0 left-1 bg-white px-1 text-[10px] font-bold leading-3 text-fuchsia-800">{markers.join(' · ')}</span> : null}
                  </span>;
                })}
                {day.hourMinutes[hour] ? <span className="pointer-events-none absolute bottom-1 right-1 rounded bg-white/95 px-1 text-[12px] font-semibold text-slate-800">{day.hourMinutes[hour]} min</span> : null}
              </Cell>
            </td>;
          })}
        </tr>)}</tbody>
      </table>
    </div>
    {editor && activeDay ? <div ref={editPanel} tabIndex={-1} data-history-editor-date={activeDay.dateKey} className="scroll-mt-24 rounded-xl border border-sky-200 bg-white p-3">
      <label className="flex flex-wrap items-center justify-between gap-2 text-[14px] font-semibold text-slate-800">Editing day<select aria-label="Sleep history day" disabled={disabled} value={activeDay.dateKey} onChange={event => setSelection({ dateKey: event.target.value, hour: selection?.hour ?? 8 })} className="pm-input min-h-[44px] min-w-0 rounded-xl px-2 text-[16px]">{columns.map(day => <option key={day.dateKey} value={day.dateKey}>{formatBabyDisplayDate(day.dateKey)}</option>)}</select></label>
      <PhoneSleepPicker key={activeDay.dateKey + ':' + windowRevision} initialHour={selection?.hour ?? 8} asleepSet={activeDay.asleep} sleepGuidance={activeDay.sleepGuidance} disabled={disabled} onToggle={index => editor.toggle(activeDay.dateKey, index)} />
    </div> : null}
  </div>;
};

export const PatternPanel = ({
  birthDate,
  dateKeys,
  feeds,
  nappies,
  patternRange,
  rangeLabel,
  rangeLoading,
  rangeError,
  onRetryRange,
  selectedDate,
  setPatternRange,
  sleepBlocks,
  onSaveHistory,
  saving,
  sleepEntries = [],
  onAddSleep,
  onEditSleep,
  exactDisabled = false,
}) => {
  const [editSession, setEditSession] = useState(null);
  const [savedMessage, setSavedMessage] = useState('');
  const [saveError, setSaveError] = useState('');
  const [savingDraft, setSavingDraft] = useState(false);
  const [attemptedCells, setAttemptedCells] = useState(new Set());
  const savePendingRef = useRef(false);
  const editButtonRef = useRef(null);
  const dragRef = useRef(null);
  const busy = saving || savingDraft;
  const closeEditor = (reload = false) => {
    dragRef.current = null;
    setEditSession(null);
    setAttemptedCells(new Set());
    setSaveError('');
    if (reload && attemptedCells.size) void onRetryRange?.();
    requestAnimationFrame(() => editButtonRef.current?.focus?.());
  };
  const startEditing = () => {
    setSavedMessage('');
    setSaveError('');
    setAttemptedCells(new Set());
    setEditSession({ rangeLabel, days: patternDays.map((day) => ({ ...day,
      original: normalizeSleepBlocks(day.sleepBlocks), draft: normalizeSleepBlocks(day.sleepBlocks) })) });
  };
  const feedsByDate = useMemo(() => groupByDate(feeds, 'localDate'), [feeds]);
  const nappiesByDate = useMemo(() => groupByDate(nappies, 'localDate'), [nappies]);
  const sleepByDate = useMemo(() => groupByDate(sleepBlocks, 'sleepDate'), [sleepBlocks]);

  const patternDays = useMemo(() => dateKeys.map((dateKey) => {
    const dayFeeds = feedsByDate[dateKey] || [];
    const dayNappies = nappiesByDate[dateKey] || [];
    const daySleep = sleepByDate[dateKey] || [];
    const sleepGuidance = getBabySleepGuidanceForDate({ birthDate, dateKey });
    return {
      dateKey,
      summary: summarizeBabyDay({ feeds: dayFeeds, nappies: dayNappies, sleepBlocks: daySleep, sleepEntries, dateKey }),
      feeds: dayFeeds,
      nappies: dayNappies,
      sleepBlocks: daySleep,
      sleepEntries,
      sleepGuidance,
    };
  }), [birthDate, dateKeys, feedsByDate, nappiesByDate, sleepByDate, sleepEntries]);

  const changes = useMemo(() => (editSession?.days || []).flatMap((day) => Array.from({ length: 96 }, (_, blockIndex) => (
    day.original.has(blockIndex) === day.draft.has(blockIndex) && !attemptedCells.has(`${day.dateKey}:${blockIndex}`) ? null
      : { dateKey: day.dateKey, blockIndex, status: day.draft.has(blockIndex) ? 'asleep' : 'awake' }
  )).filter(Boolean)), [attemptedCells, editSession]);
  const changedDates = useMemo(() => new Set(changes.map((change) => change.dateKey)), [changes]);
  const displayedDays = useMemo(() => editSession ? editSession.days.map((day) => {
    const blocks = [...day.draft].map((blockIndex) => ({ blockIndex, status: 'asleep' }));
    return { ...day, sleepBlocks: blocks, sleepEntries, changed: changedDates.has(day.dateKey),
      summary: summarizeBabyDay({ feeds: day.feeds, nappies: day.nappies, sleepBlocks: blocks, sleepEntries, dateKey: day.dateKey }) };
  }) : patternDays, [changedDates, editSession, patternDays, sleepEntries]);
  const paint = (dateKey, from, to, asleep) => {
    if (busy || savePendingRef.current) return;
    setEditSession((session) => session ? { ...session, days: session.days.map((day) => {
      if (day.dateKey !== dateKey) return day;
      const draft = new Set(day.draft);
      for (let index = Math.min(from, to); index <= Math.max(from, to); index += 1) {
        if (asleep) draft.add(index); else draft.delete(index);
      }
      return { ...day, draft };
    }) } : session);
  };
  const editor = editSession ? {
    paint,
    toggle: (dateKey, index) => paint(dateKey, index, index, !editSession.days.find((day) => day.dateKey === dateKey)?.draft.has(index)),
    start: (dateKey, index) => {
      if (busy || savePendingRef.current) return;
      const asleep = !editSession.days.find((day) => day.dateKey === dateKey)?.draft.has(index);
      dragRef.current = { dateKey, index, asleep };
      paint(dateKey, index, index, asleep);
    },
  } : null;
  const continueDrag = (event) => {
    const drag = dragRef.current;
    if (!drag || busy) return;
    const target = document.elementFromPoint(event.clientX, event.clientY);
    if (target?.closest?.('[data-history-date]')?.dataset.historyDate !== drag.dateKey) return;
    const index = getPointerSleepBlockIndex(event);
    if (index === null) return;
    paint(drag.dateKey, drag.index, index, drag.asleep);
    drag.index = index;
  };
  const saveChanges = async () => {
    if (!changes.length || busy || savePendingRef.current) return;
    savePendingRef.current = true;
    dragRef.current = null;
    setSavingDraft(true);
    setSaveError('');
    // An unsuccessful acknowledgement can follow a committed write. Keep every
    // attempted cell pending even if the user changes it back to its baseline.
    setAttemptedCells((previous) => new Set([...previous, ...changes.map((change) => `${change.dateKey}:${change.blockIndex}`)]));
    try {
      await onSaveHistory(changes);
      setSavedMessage(`Sleep saved for ${changedDates.size} ${changedDates.size === 1 ? 'day' : 'days'}.`);
      closeEditor();
    } catch (error) {
      setSaveError(`${error?.message || 'Unable to save sleep history.'} Your edits are kept.`);
    } finally {
      savePendingRef.current = false;
      setSavingDraft(false);
    }
  };
  useEffect(() => {
    if (!changes.length || typeof window === 'undefined') return undefined;
    const warnBeforeLeaving = (event) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warnBeforeLeaving);
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving);
  }, [changes.length]);
  const rangeTotals = useMemo(() => displayedDays.reduce((totals, day) => ({
    feeds: totals.feeds + day.summary.feedCount,
    feedMinutes: totals.feedMinutes + day.summary.totalFeedMinutes,
    sleepMinutes: totals.sleepMinutes + day.summary.sleep.totalMinutes,
  }), { feeds: 0, feedMinutes: 0, sleepMinutes: 0 }), [displayedDays]);

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-5" onPointerMove={continueDrag}
      onPointerUp={() => { dragRef.current = null; }} onPointerCancel={() => { dragRef.current = null; }} onPointerLeave={() => { dragRef.current = null; }}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-[18px] font-semibold text-slate-950">Sleep history</h2>
          <p className="mt-1 text-[13px] text-slate-500">{editSession?.rangeLabel || rangeLabel}</p>
          <p className="mt-1 text-[13px] leading-5 text-slate-600">{editSession ? 'Change marks across dates, then save once. On a phone, choose an hour and tap each 15-minute slot.' : 'Review several days, edit grid estimates or add exact times and notes.'}</p>
        </div>
        <button ref={editButtonRef} type="button" onClick={startEditing} disabled={Boolean(editSession) || rangeLoading || Boolean(rangeError) || busy}
          className="min-h-[44px] shrink-0 rounded-xl border border-indigo-200 bg-indigo-50 px-4 text-[14px] font-bold text-indigo-700 disabled:opacity-40">Edit history</button>
      </div>
      {onAddSleep ? <button type="button" disabled={busy || Boolean(editSession) || exactDisabled} onClick={onAddSleep} className="mt-3 min-h-[44px] rounded-xl border border-sky-200 bg-sky-50 px-3 text-[14px] font-semibold text-sky-800 disabled:opacity-40">+ Add sleep</button> : null}
        <div className="mt-3 flex gap-1 overflow-x-auto rounded-xl border border-slate-200 bg-slate-50 p-1 sm:flex-wrap">
          {PATTERN_RANGES.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => setPatternRange(option.value)}
              disabled={Boolean(editSession) || busy}
              className={`min-h-[44px] shrink-0 rounded-lg px-3 py-2 text-[13px] font-semibold transition ${
                patternRange === option.value
                  ? 'bg-slate-950 text-white shadow-sm'
                  : 'text-slate-500 hover:bg-white'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>

      {savedMessage ? <p role="status" className="mt-3 text-sm font-semibold text-emerald-700">{savedMessage}</p> : null}
      {editSession ? (
        <div className="sticky top-0 z-20 mt-4 rounded-2xl border border-indigo-200 bg-white/95 p-3 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p role="status" className="text-sm font-semibold text-slate-700">{changedDates.size ? `${changedDates.size} ${changedDates.size === 1 ? 'day' : 'days'} edited` : 'No changes yet'}</p>
            <div className="flex items-center gap-2">
              <button type="button" disabled={busy} onClick={() => closeEditor(true)} className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-3 text-[14px] font-bold text-slate-600 disabled:opacity-40">Cancel</button>
              <button type="button" disabled={busy || !changes.length} onClick={saveChanges} className="pm-toolbar-primary min-h-[44px] rounded-xl px-4 text-[14px] font-bold text-white disabled:opacity-50">{busy ? 'Saving...' : 'Save changes'}</button>
            </div>
          </div>
          {saveError ? <p role="alert" className="mt-2 text-sm text-rose-700">{saveError}</p> : null}
        </div>
      ) : null}

      <div className="mt-4 grid grid-cols-3 gap-2">
        <div className="rounded-xl bg-sky-50 px-2 py-2 text-[13px] font-semibold text-sky-800">{formatDuration(rangeTotals.sleepMinutes)} sleep</div>
        <div className="rounded-xl bg-rose-50 px-2 py-2 text-[13px] font-semibold text-rose-800">{rangeTotals.feeds} feeds</div>
        <div className="rounded-xl bg-slate-50 px-2 py-2 text-[13px] font-semibold text-slate-700">{formatDuration(rangeTotals.feedMinutes)} feeding</div>
      </div>

      {!editSession && rangeError ? (
        <div role="alert" className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
          <p>{rangeError} Reload history before editing a day.</p>
          <button type="button" onClick={onRetryRange} className="mt-2 min-h-11 rounded-xl border border-rose-200 bg-white px-3 font-bold">Retry history</button>
        </div>
      ) : !editSession && rangeLoading ? (
        <div className="mt-4 rounded-2xl border border-dashed border-slate-200 px-4 py-6 text-center text-sm font-semibold text-slate-500">
          Loading pattern...
        </div>
      ) : (
        <div className="mt-4">
          <SleepHistoryGrid days={displayedDays} selectedDate={selectedDate} editor={editor} disabled={busy} />
          <div className="mt-3 flex flex-wrap gap-2 text-[12px] font-medium text-slate-600">
            <span className="rounded-full bg-sky-100 px-2 py-1 text-sky-800">Pale blue = expected sleep</span>
            <span className="rounded-full bg-orange-100 px-2 py-1 text-orange-800">Orange = flexible sleep</span>
            <span className="rounded-full bg-sky-600 px-2 py-1 text-white">Solid blue = actual asleep</span>
            <span className="rounded-full bg-violet-500 px-2 py-1 text-white">Violet = actual outside guide</span>
            <span className={`rounded-full px-2 py-1 ${CARE_MARKER_STYLES.F.chip}`}>F = feed</span>
          </div>
        </div>
      )}
      {onEditSleep ? <SleepEntryList entries={sleepEntries.filter(entry => dateKeys.some(date => sleepEntryIntervalForDay(entry, date)))} onEdit={onEditSleep} disabled={busy || Boolean(editSession) || exactDisabled} title="History · exact sleep & notes" /> : null}
    </section>
  );
};
