import React, { useState } from 'react';
import CareDialog from './CareDialog';
import { formatBabyDateKey } from '../../utils/babyTracker';
import { SLEEP_GUIDE_CHART_SRC } from './babyViewHelpers';

export const SleepGuideChartModal = ({ onClose }) => (
  <CareDialog title="Baby sleep pattern guide" onClose={onClose} wide>
    <p className="mb-3 text-[13px] text-slate-600">Swipe sideways to review the full chart on a phone.</p>
    <div tabIndex="0" role="region" aria-label="Sleep guide chart. Scroll horizontally to read the full image." className="overflow-auto rounded-xl border border-slate-200 bg-slate-50">
      <img src={SLEEP_GUIDE_CHART_SRC} alt="Baby Sleep Pattern Plan showing expected and flexible sleep windows by month" className="block w-[1120px] max-w-none sm:w-full sm:max-w-full" />
    </div>
    <a className="mt-3 inline-flex min-h-[44px] items-center rounded-xl border border-slate-200 px-3 text-[14px] font-semibold text-sky-800" href={SLEEP_GUIDE_CHART_SRC} target="_blank" rel="noreferrer">Open full-size guide ↗</a>
  </CareDialog>
);

export const SummaryCard = ({ label, value, detail, tone = 'slate' }) => {
  const toneClass = {
    sky: 'border-sky-100 bg-sky-50 text-sky-800',
    emerald: 'border-emerald-100 bg-emerald-50 text-emerald-800',
    amber: 'border-amber-100 bg-amber-50 text-amber-800',
    rose: 'border-rose-100 bg-rose-50 text-rose-800',
    indigo: 'border-indigo-100 bg-indigo-50 text-indigo-800',
    slate: 'border-slate-100 bg-white text-slate-800',
  }[tone] || 'border-slate-100 bg-white text-slate-800';

  return (
    <div className={`rounded-[20px] border px-3 py-3 shadow-sm sm:rounded-[22px] sm:px-4 ${toneClass}`}>
      <p className="text-[13px] font-semibold">{label}</p>
      <p className="mt-1 text-[22px] font-semibold tracking-tight sm:mt-2 sm:text-2xl">{value}</p>
      {detail ? <p className="mt-1 text-[13px] leading-5 opacity-80">{detail}</p> : null}
    </div>
  );
};

export const BabySetupCard = ({ onCreate, saving }) => {
  const [name, setName] = useState('');
  const [birthDate, setBirthDate] = useState('');

  return (
    <div className="mx-auto mt-8 max-w-xl rounded-[32px] border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      <p className="pm-kicker">First setup</p>
      <h2 className="mt-2 text-3xl font-black tracking-[-0.05em] text-slate-950">Add baby profile</h2>
      <p className="mt-2 text-sm leading-6 text-slate-500">
        This creates the private household record used for feeds, nappies, sleep, and weight.
      </p>
      <form
        className="mt-5 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void onCreate({ name, birthDate });
        }}
      >
        <label className="block">
          <span className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Baby name</span>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm"
            placeholder="Baby"
            required
          />
        </label>
        <label className="block">
          <span className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Birth date optional</span>
          <input
            type="date"
            value={birthDate}
            onChange={(event) => setBirthDate(event.target.value)}
            className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm"
          />
        </label>
        <button type="submit" disabled={saving} className="pm-toolbar-primary w-full rounded-2xl px-4 py-3 text-sm font-bold text-white disabled:opacity-60">
          {saving ? 'Creating...' : 'Create baby profile'}
        </button>
      </form>
    </div>
  );
};

export const DateControls = ({
  selectedDate,
  setSelectedDate,
  goToPreviousDay,
  goToNextDay,
  goToToday,
  today,
  compact = false,
}) => (
  <div className={`flex items-center gap-1.5 rounded-[20px] border border-slate-200 bg-slate-50 ${compact ? 'p-1' : 'p-2'}`}>
    <button
      type="button"
      onClick={goToPreviousDay}
      className="pm-subtle-button min-h-[44px] min-w-[44px] shrink-0 rounded-xl px-2 text-xl font-semibold"
      aria-label="Previous day"
    >
      ‹
    </button>
    <input
      type="date"
      value={selectedDate}
      onChange={(event) => setSelectedDate(event.target.value || formatBabyDateKey())}
      className="pm-input min-h-[44px] min-w-0 flex-1 rounded-xl px-2 text-[16px] font-semibold"
      aria-label="Selected baby tracker date"
    />
    <button
      type="button"
      onClick={goToNextDay}
      className="pm-subtle-button min-h-[44px] min-w-[44px] shrink-0 rounded-xl px-2 text-xl font-semibold"
      aria-label="Next day"
    >
      ›
    </button>
    <button
      type="button"
      onClick={goToToday}
      className="min-h-[44px] shrink-0 rounded-xl border border-slate-200 bg-white px-2 text-[13px] font-semibold text-slate-700 disabled:opacity-50"
      disabled={selectedDate === today}
    >
      Today
    </button>
  </div>
);
