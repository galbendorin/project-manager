import React, { useEffect, useMemo, useRef, useState } from 'react';
import PhoneSleepPicker from './PhoneSleepPicker';
import { SleepGuideChartModal } from './BabySummaryControls';
import {
  formatBabyDisplayDate,
  getSleepBlockTimeLabel,
  getSleepGuidanceBlockStatus,
  getSleepGuidanceStatusLabel,
  normalizeSleepBlocks,
  summarizeSleepGuidanceComparison,
} from '../../utils/babyTracker';
import {
  CARE_MARKER_STYLES,
  formatDuration,
  formatGuidanceDateRange,
  getPointerSleepBlockIndex,
} from './babyViewHelpers';

export const SleepGrid = ({
  sleepBlocks,
  sleepGuidance = null,
  nextSleepGuidance = null,
  onSave,
  saving,
  history = false,
  sleepEntries = [],
  dateKey = '',
  onAddSleep,
  exactDisabled = false,
}) => {
  const initialSet = useMemo(() => normalizeSleepBlocks(sleepBlocks), [sleepBlocks]);
  const guidanceComparison = useMemo(() => (
    summarizeSleepGuidanceComparison({ sleepBlocks, sleepEntries, dateKey, guidance: sleepGuidance })
  ), [sleepBlocks, sleepEntries, dateKey, sleepGuidance]);
  const [draftSet, setDraftSet] = useState(initialSet);
  const dragModeRef = useRef(null);
  const lastDragIndexRef = useRef(null);
  const [guideChartOpen, setGuideChartOpen] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saveStatus, setSaveStatus] = useState('');
  const [localSaving, setLocalSaving] = useState(false);
  const savePendingRef = useRef(false);
  const busy = saving || localSaving;

  const saveDraft = async () => {
    if (busy || savePendingRef.current) return;
    savePendingRef.current = true;
    setLocalSaving(true);
    setSaveError('');
    setSaveStatus('');
    try {
      await onSave(new Set(draftSet));
      setSaveStatus('Sleep saved.');
    } catch (error) {
      setSaveError(error?.message || 'Unable to save sleep. Your changes are kept; try again.');
    } finally {
      savePendingRef.current = false;
      setLocalSaving(false);
    }
  };

  useEffect(() => {
    setDraftSet(initialSet);
    lastDragIndexRef.current = null;
    dragModeRef.current = null;
  }, [initialSet]);

  const applyBlock = (index, mode) => {
    if (busy) return;
    setDraftSet((previous) => {
      const next = new Set(previous);
      if (mode === 'asleep') next.add(index);
      if (mode === 'awake') next.delete(index);
      return next;
    });
  };
  const applyBlockRange = (fromIndex, toIndex, mode) => {
    if (busy) return;
    const start = Math.min(fromIndex, toIndex);
    const end = Math.max(fromIndex, toIndex);
    setDraftSet((previous) => {
      const next = new Set(previous);
      for (let index = start; index <= end; index += 1) {
        if (mode === 'asleep') next.add(index);
        if (mode === 'awake') next.delete(index);
      }
      return next;
    });
  };

  const startToggle = (index) => {
    if (busy) return;
    setSaveStatus('');
    const mode = draftSet.has(index) ? 'awake' : 'asleep';
    dragModeRef.current = mode;
    lastDragIndexRef.current = index;
    applyBlock(index, mode);
  };
  const stopToggle = () => {
    dragModeRef.current = null;
    lastDragIndexRef.current = null;
  };
  const continueToggle = (event) => {
    if (!dragModeRef.current) return;
    const index = getPointerSleepBlockIndex(event);
    if (index === null) return;
    applyBlockRange(lastDragIndexRef.current ?? index, index, dragModeRef.current);
    lastDragIndexRef.current = index;
  };
  const hourLabels = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, '0')}:00`);

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-5">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="hidden text-[13px] text-slate-500 sm:block">{history ? 'Edit history' : 'Sleep pattern'}</p>
          <h2 className="text-[18px] font-semibold leading-6 text-slate-950 sm:mt-1">Sleep grid</h2>
          <p className="mt-1 hidden text-xs text-slate-500 sm:block">Tap or drag 15-minute blocks. Compare expected sleep with actual sleep.</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={() => setGuideChartOpen(true)}
            className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-3 text-[13px] font-semibold text-slate-700 hover:bg-slate-50"
          >
            Guide
          </button>
          <button
            type="button"
            onClick={saveDraft}
            disabled={busy}
            className="min-h-[44px] rounded-xl bg-sky-700 px-3 text-[13px] font-semibold text-white hover:bg-sky-800 disabled:opacity-60"
          >
            {busy ? 'Saving...' : 'Save sleep'}
          </button>
        </div>
      </div>
      {saveError ? <p role="alert" className="mt-3 rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{saveError}</p> : null}
      {saveStatus ? <p role="status" className="mt-2 text-sm font-semibold text-emerald-700">{saveStatus}</p> : null}
      {onAddSleep ? <button type="button" disabled={busy || exactDisabled} onClick={onAddSleep} className="mt-2 min-h-[44px] rounded-xl px-1 text-[14px] font-semibold text-sky-800 disabled:opacity-40">+ Add exact sleep & note</button> : null}
      <p className="mt-1 text-[13px] leading-5 text-slate-500">Grid marks are 15-minute estimates. Exact entries and notes stay separate.</p>

      {sleepGuidance && !history ? (
        <>
        <div className="mt-2 rounded-xl bg-slate-50 px-3 py-2 sm:hidden">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] leading-5 text-slate-600">
            <span className="font-semibold text-sky-800">{sleepGuidance.monthLabel} guide</span>
            <span>Recorded {formatDuration(guidanceComparison.actualMinutes)}</span>
            <span>Outside guide {formatDuration(guidanceComparison.actualOutsideGuideMinutes)}</span>
          </div>
        </div>
        <div className="mt-4 hidden gap-2 sm:grid lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          <div className="rounded-[22px] border border-sky-100 bg-sky-50 px-4 py-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-[11px] font-black uppercase tracking-[0.2em] text-sky-700">{sleepGuidance.monthLabel} guidance</p>
                <p className="mt-1 text-sm font-bold text-slate-800">{formatGuidanceDateRange(sleepGuidance)}</p>
              </div>
              {nextSleepGuidance && nextSleepGuidance.month !== sleepGuidance.month ? (
                <span className="rounded-full bg-white px-3 py-1 text-[11px] font-black text-slate-500 shadow-sm">
                  Next: {nextSleepGuidance.monthLabel} from {formatBabyDisplayDate(nextSleepGuidance.startDate)}
                </span>
              ) : null}
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded-2xl bg-white px-3 py-2 text-xs font-bold text-slate-700">Total {sleepGuidance.totalSleep || '-'}</div>
              <div className="rounded-2xl bg-white px-3 py-2 text-xs font-bold text-slate-700">Night {sleepGuidance.nightSleep || '-'}</div>
              <div className="rounded-2xl bg-white px-3 py-2 text-xs font-bold text-slate-700">Day {sleepGuidance.daySleep || '-'}</div>
              <div className="rounded-2xl bg-white px-3 py-2 text-xs font-bold text-slate-700">Naps {sleepGuidance.naps || '-'}</div>
            </div>
            <p className="mt-2 text-xs leading-5 text-sky-800">
              {sleepGuidance.sourceNote}
              {sleepGuidance.regression ? ` · ${sleepGuidance.regression}` : ''}
            </p>
          </div>
          <div className="rounded-[22px] border border-slate-200 bg-slate-50 px-4 py-3">
            <p className="text-[13px] font-semibold text-slate-600">Selected day vs guide</p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <div className="rounded-2xl bg-white px-3 py-2 text-xs font-bold text-slate-700">
                Actual <span className="block text-base text-slate-950">{formatDuration(guidanceComparison.actualMinutes)}</span>
              </div>
              <div className="rounded-2xl bg-white px-3 py-2 text-xs font-bold text-slate-700">
                Expected guide <span className="block text-base text-slate-950">{formatDuration(guidanceComparison.expectedMinutes)}</span>
              </div>
              <div className="rounded-2xl bg-sky-100 px-3 py-2 text-xs font-bold text-sky-800">
                In guide <span className="block text-base">{formatDuration(guidanceComparison.actualInExpectedMinutes + guidanceComparison.actualInFlexibleMinutes)}</span>
              </div>
              <div className="rounded-2xl bg-violet-100 px-3 py-2 text-xs font-bold text-violet-800">
                Outside <span className="block text-base">{formatDuration(guidanceComparison.actualOutsideGuideMinutes)}</span>
              </div>
            </div>
          </div>
        </div>
        </>
      ) : null}

      <div className="sm:hidden"><PhoneSleepPicker asleepSet={draftSet} sleepGuidance={sleepGuidance} disabled={busy}
        onToggle={index => { setSaveStatus(''); applyBlock(index, draftSet.has(index) ? 'awake' : 'asleep'); }} /></div>

      <div className="mt-4 hidden select-none rounded-[24px] border border-slate-100 bg-slate-50 p-3 sm:block" onPointerCancel={stopToggle} onPointerLeave={stopToggle} onPointerMove={continueToggle} onPointerUp={stopToggle}>
        <div className="relative mb-2 h-3 overflow-hidden rounded-full bg-slate-100">
          <span className="absolute inset-y-0 left-0 rounded-full bg-indigo-300" style={{ width: `${(7 / 24) * 100}%` }} />
          <span className="absolute inset-y-0 rounded-full bg-indigo-300" style={{ left: `${(22 / 24) * 100}%`, right: 0 }} />
        </div>
        <div className="grid overflow-hidden rounded-t-2xl border border-b-0 border-slate-300 bg-slate-100" style={{ gridTemplateColumns: 'repeat(24, minmax(0, 1fr))' }}>
          {hourLabels.map((label, hour) => (
            <div key={label} className={`border-r border-slate-300 px-0.5 py-1.5 text-center text-[10px] font-black tabular-nums last:border-r-0 ${hour < 7 || hour >= 22 ? 'bg-indigo-50 text-indigo-900' : 'bg-white text-slate-800'}`}>
              {label}
            </div>
          ))}
        </div>
        <div className="grid gap-px overflow-hidden rounded-b-2xl border border-slate-300 bg-slate-300" style={{ gridTemplateColumns: 'repeat(96, minmax(0, 1fr))' }}>
          {Array.from({ length: 96 }, (_, index) => {
            const asleep = draftSet.has(index);
            const hour = Math.floor(index / 4);
            const guideStatus = getSleepGuidanceBlockStatus(index, sleepGuidance);
            const guideClass = asleep && guideStatus === 'awake'
              ? 'bg-violet-500 hover:bg-violet-600'
              : asleep
                ? 'bg-sky-600 hover:bg-sky-700'
                : guideStatus === 'expected'
                  ? 'bg-sky-100 hover:bg-sky-200'
                  : guideStatus === 'flexible'
                    ? 'bg-orange-100 hover:bg-orange-200'
                    : hour < 7 || hour >= 22
                      ? 'bg-indigo-50 hover:bg-sky-50'
                      : 'bg-white hover:bg-sky-50';
            return (
              <button
                key={index}
                type="button"
                data-sleep-block-index={index}
                disabled={busy}
                aria-label={`${getSleepBlockTimeLabel(index)} ${asleep ? 'asleep' : 'awake'}`}
                aria-pressed={asleep}
                title={`${getSleepBlockTimeLabel(index)} · ${getSleepGuidanceStatusLabel(guideStatus)}`}
                onPointerDown={(event) => {
                  event.preventDefault();
                  event.currentTarget.setPointerCapture?.(event.pointerId);
                  startToggle(index);
                }}
                onPointerEnter={() => {
                  if (dragModeRef.current) applyBlock(index, dragModeRef.current);
                }}
                onClick={(event) => {
                  if (event.detail === 0 && !busy) applyBlock(index, asleep ? 'awake' : 'asleep');
                }}
                className={`h-8 transition ${guideClass} ${index % 4 === 0 ? 'shadow-[inset_2px_0_0_rgba(15,23,42,0.34)]' : ''}`}
              />
            );
          })}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-1 text-[12px] font-medium text-slate-600 sm:hidden">
        <span className="rounded-full bg-sky-100 px-1.5 py-0.5 text-sky-800">Expected</span>
        <span className="rounded-full bg-orange-100 px-1.5 py-0.5 text-orange-800">Flexible</span>
        <span className="rounded-full bg-sky-600 px-1.5 py-0.5 text-white">Actual</span>
        <span className="rounded-full bg-violet-500 px-1.5 py-0.5 text-white">Outside</span>
      </div>
      <div className="mt-3 hidden flex-wrap gap-2 text-[11px] font-bold text-slate-500 sm:flex">
        <span className="rounded-full bg-slate-100 px-2 py-1">Desktop shows one 24h row</span>
        <span className="rounded-full bg-sky-100 px-2 py-1 text-sky-800">Pale blue = expected sleep</span>
        <span className="rounded-full bg-orange-100 px-2 py-1 text-orange-800">Orange = flexible sleep</span>
        <span className="rounded-full bg-sky-600 px-2 py-1 text-white">Solid blue = actual asleep</span>
        <span className="rounded-full bg-violet-500 px-2 py-1 text-white">Violet = actual outside guide</span>
        <span className="rounded-full bg-white px-2 py-1">White = awake</span>
        <span className={`rounded-full px-2 py-1 ${CARE_MARKER_STYLES.F.chip}`}>F = feed</span>
      </div>
      {guideChartOpen ? (
        <SleepGuideChartModal onClose={() => setGuideChartOpen(false)} />
      ) : null}
    </section>
  );
};
