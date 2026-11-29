import React, { useRef, useState } from 'react';
import CareDialog from './CareDialog';
import { formatBabyTime } from '../../utils/babyTracker';
import {
  BREAST_SIDES,
  FEED_TYPES,
  getDefaultFeedStartedAt,
  NAPPY_TYPES,
} from './babyViewHelpers';

const ModalShell = ({ title, children, onClose, busy = false }) => <CareDialog title={title} onClose={onClose} busy={busy}>{children}</CareDialog>;

const useCareFormSave = (onSave, saving) => {
  const [pending, setPending] = useState(false), [error, setError] = useState('');
  const inFlight = useRef(false);
  const submit = async payload => {
    if (saving || inFlight.current) return;
    inFlight.current = true; setPending(true); setError('');
    try { await onSave(payload); }
    catch (failure) { setError(`${failure?.message || 'Unable to save.'} Your entries are kept; try again.`); }
    finally { inFlight.current = false; setPending(false); }
  };
  return { busy: saving || pending, error, submit };
};

export const FeedModal = ({ dateKey, feed = null, onClose, onSave, saving }) => {
  const isEditing = Boolean(feed?.id);
  const date = feed?.occurredAt ? new Date(feed.occurredAt) : new Date();
  const [time, setTime] = useState(feed?.occurredAt ? formatBabyTime(date) : formatBabyTime(getDefaultFeedStartedAt()));
  const [durationMinutes, setDurationMinutes] = useState(feed?.durationMinutes || 20);
  const [feedType, setFeedType] = useState(feed?.feedType || 'breastfeeding');
  const [breastSide, setBreastSide] = useState(feed?.breastSide || 'both');
  const [notes, setNotes] = useState(feed?.notes || '');
  const showBreastSide = feedType === 'breastfeeding';
  const form = useCareFormSave(onSave, saving);

  return (
    <ModalShell title={isEditing ? 'Edit feed' : 'Add feed'} onClose={onClose} busy={form.busy}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void form.submit({ time, durationMinutes, feedType, breastSide: showBreastSide ? breastSide : '', notes });
        }}
      >
        <fieldset disabled={form.busy} className="min-w-0 space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <label>
            <span className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Date</span>
            <input disabled value={dateKey} className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm opacity-70" />
          </label>
          <label>
            <span className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Time</span>
            <input type="time" value={time} onInput={(event) => setTime(event.target.value)} onChange={(event) => setTime(event.target.value)} className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm" />
          </label>
        </div>
        <label className="block">
          <span className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Duration minutes</span>
          <input type="number" min="0" value={durationMinutes} onChange={(event) => setDurationMinutes(event.target.value)} className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm" />
        </label>
        <label className="block">
          <span className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Feed type optional</span>
          <select value={feedType} onChange={(event) => setFeedType(event.target.value)} className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm">
            {FEED_TYPES.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        {showBreastSide ? (
          <label className="block">
            <span className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Breast side optional</span>
            <select value={breastSide} onChange={(event) => setBreastSide(event.target.value)} className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm">
              {BREAST_SIDES.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
        ) : null}
        <label className="block">
          <span className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Notes optional</span>
          <textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={3} className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm" />
        </label>
        {form.error ? <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{form.error}</p> : null}
        <button type="submit" disabled={form.busy} className="pm-toolbar-primary w-full rounded-xl px-4 py-3 text-sm font-semibold text-white disabled:opacity-60">
          {form.busy ? 'Saving...' : 'Save feed'}
        </button>
        </fieldset>
      </form>
    </ModalShell>
  );
};

export const WeightModal = ({ dateKey, onClose, onSave, saving }) => {
  const [measuredAt, setMeasuredAt] = useState(dateKey);
  const [weightValue, setWeightValue] = useState('');
  const [weightUnit, setWeightUnit] = useState('kg');
  const [notes, setNotes] = useState('');
  const form = useCareFormSave(onSave, saving);

  return (
    <ModalShell title="Add weight" onClose={onClose} busy={form.busy}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void form.submit({ measuredAt, weightValue, weightUnit, notes });
        }}
      >
        <fieldset disabled={form.busy} className="min-w-0 space-y-4">
        <label className="block">
          <span className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Date</span>
          <input type="date" value={measuredAt} onChange={(event) => setMeasuredAt(event.target.value)} className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm" />
        </label>
        <div className="grid grid-cols-[1fr_96px] gap-3">
          <label>
            <span className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Weight</span>
            <input type="number" min="0" step="0.01" value={weightValue} onChange={(event) => setWeightValue(event.target.value)} className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm" required />
          </label>
          <label>
            <span className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Unit</span>
            <select value={weightUnit} onChange={(event) => setWeightUnit(event.target.value)} className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm">
              <option value="kg">kg</option>
              <option value="lb">lb</option>
            </select>
          </label>
        </div>
        <label className="block">
          <span className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Notes optional</span>
          <textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={3} className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm" />
        </label>
        {form.error ? <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{form.error}</p> : null}
        <button type="submit" disabled={form.busy} className="pm-toolbar-primary w-full rounded-xl px-4 py-3 text-sm font-semibold text-white disabled:opacity-60">
          {form.busy ? 'Saving...' : 'Save weight'}
        </button>
        </fieldset>
      </form>
    </ModalShell>
  );
};

export const NappyModal = ({ dateKey, nappy, onClose, onSave, saving }) => {
  const isEditing = Boolean(nappy?.id);
  const date = nappy?.occurredAt ? new Date(nappy.occurredAt) : new Date();
  const [time, setTime] = useState(nappy?.occurredAt ? formatBabyTime(date) : formatBabyTime());
  const [nappyType, setNappyType] = useState(nappy?.nappyType || 'wet');
  const [notes, setNotes] = useState(nappy?.notes || '');
  const form = useCareFormSave(onSave, saving);

  return (
    <ModalShell title={isEditing ? 'Edit nappy' : 'Add nappy'} onClose={onClose} busy={form.busy}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void form.submit({ time, nappyType, notes });
        }}
      >
        <fieldset disabled={form.busy} className="min-w-0 space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <label>
            <span className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Date</span>
            <input disabled value={dateKey} className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm opacity-70" />
          </label>
          <label>
            <span className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Time</span>
            <input type="time" value={time} onInput={(event) => setTime(event.target.value)} onChange={(event) => setTime(event.target.value)} className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm" />
          </label>
        </div>
        <label className="block">
          <span className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Type</span>
          <select value={nappyType} onChange={(event) => setNappyType(event.target.value)} className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm">
            {NAPPY_TYPES.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label className="block">
          <span className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-500">Notes optional</span>
          <textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={3} className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm" />
        </label>
        {form.error ? <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{form.error}</p> : null}
        <button type="submit" disabled={form.busy} className="pm-toolbar-primary w-full rounded-xl px-4 py-3 text-sm font-semibold text-white disabled:opacity-60">
          {form.busy ? 'Saving...' : 'Save nappy'}
        </button>
        </fieldset>
      </form>
    </ModalShell>
  );
};
