import React, { useEffect, useMemo, useState } from 'react';
import { useBabyData } from '../hooks/useBabyData';
import ProjectShareModal from './ProjectShareModal';
import SleepEntryEditor from './baby/SleepEntryEditor';
import SleepEntryList from './baby/SleepEntryList';
import { FeedModal, NappyModal, WeightModal } from './baby/BabyCareModals';
import { BabySetupCard, DateControls, SummaryCard } from './baby/BabySummaryControls';
import { SleepGrid } from './baby/BabySleepGrid';
import { PatternPanel } from './baby/BabyPatternPanel';
import {
  formatBreastSide,
  formatDateTime,
  formatDuration,
  getDateKeysBetween,
  getPatternRange,
} from './baby/babyViewHelpers';
import { useBabySleepEntries } from '../hooks/useBabySleepEntries';
import { sleepEntryIntervalForDay } from '../utils/babySleepEntries';
import {
  buildBabyActivityLog,
  formatBabyDisplayDate,
  getBabySleepGuidanceForDate,
  getNextBabySleepGuidanceForDate,
  summarizeBabyDay,
} from '../utils/babyTracker';

export default function BabyView({ currentUserId }) {
  const {
    addFeed,
    addNappy,
    addWeight,
    babyProfile,
    createBabyProfile,
    dayVersion,
    deleteFeed,
    deleteNappy,
    error,
    feeds,
    goToNextDay,
    goToPreviousDay,
    goToToday,
    householdProject,
    latestWeight,
    loadRangeData,
    loading,
    nappies,
    rangeFeeds,
    rangeError,
    rangeLoading,
    rangeNappies,
    rangeSleepBlocks,
    refresh,
    saveSleepBlocks,
    saveSleepHistory,
    saving,
    selectedDate,
    setSelectedDate,
    sleepBlocks,
    today,
    updateFeed,
    updateNappy,
    weights,
  } = useBabyData({ currentUserId });
  const [feedModal, setFeedModal] = useState(null);
  const [nappyModal, setNappyModal] = useState(null);
  const [activityExpanded, setActivityExpanded] = useState(false);
  const [patternRange, setPatternRange] = useState('week');
  const [shareOpen, setShareOpen] = useState(false);
  const [weightModalOpen, setWeightModalOpen] = useState(false);
  const [sleepModal, setSleepModal] = useState(null);
  const sleepScope = `${currentUserId}:${babyProfile?.id}`;
  const patternWindow = useMemo(() => getPatternRange(patternRange, selectedDate), [patternRange, selectedDate]);
  const exactSleep = useBabySleepEntries({ currentUserId, babyId: babyProfile?.id, startDate: patternWindow.startDate, endDate: patternWindow.endDate, revision: dayVersion });
  const sleepEntries = exactSleep.entries;
  const exactDisabled = !exactSleep.available || exactSleep.loading || Boolean(exactSleep.error) || saving;
  const openSleep = entry => setSleepModal({ scope: sleepScope, entry: entry || null, dateKey: selectedDate });

  const daySummary = useMemo(() => summarizeBabyDay({ feeds, nappies, sleepBlocks, sleepEntries, dateKey: selectedDate, latestWeight }), [feeds, latestWeight, nappies, sleepBlocks, sleepEntries, selectedDate]);
  const guidanceBirthDate = babyProfile?.birthDate || '';
  const sleepGuidance = useMemo(() => (
    getBabySleepGuidanceForDate({ birthDate: guidanceBirthDate, dateKey: selectedDate })
  ), [guidanceBirthDate, selectedDate]);
  const nextSleepGuidance = useMemo(() => (
    getNextBabySleepGuidanceForDate({ birthDate: guidanceBirthDate, dateKey: selectedDate })
  ), [guidanceBirthDate, selectedDate]);
  const householdMembers = useMemo(() => (
    Array.isArray(householdProject?.project_members) ? householdProject.project_members : []
  ), [householdProject?.project_members]);
  const householdIsShared = householdMembers.length > 0;
  const canManageHouseholdSharing = Boolean(householdProject?.isOwned);
  const sharingStatusLabel = householdIsShared
    ? `Shared with ${householdMembers.length}`
    : 'Private dashboard';
  const sharingActionLabel = canManageHouseholdSharing ? 'Manage sharing' : 'View access';
  const activityLog = useMemo(() => buildBabyActivityLog({ feeds, nappies, sleepBlocks, sleepEntries, dateKey: selectedDate }), [feeds, nappies, sleepBlocks, sleepEntries, selectedDate]);
  const latestActivity = activityLog[activityLog.length - 1] || null;
  const latestActivityTime = latestActivity
    ? (latestActivity.type === 'sleep' ? latestActivity.raw.startTime : formatDateTime(latestActivity.occurredAt))
    : '';
  const latestActivityExtra = latestActivity?.type === 'feed' && latestActivity.raw.breastSide
    ? formatBreastSide(latestActivity.raw.breastSide)
    : latestActivity?.detail || '';
  const patternDateKeys = useMemo(() => getDateKeysBetween(patternWindow.startDate, patternWindow.endDate), [patternWindow]);
  const rangeLabel = patternRange === 'day'
    ? formatBabyDisplayDate(selectedDate)
    : `${formatBabyDisplayDate(patternWindow.startDate)} to ${formatBabyDisplayDate(patternWindow.endDate)}`;

  useEffect(() => {
    if (!babyProfile?.id) return;
    void loadRangeData(patternWindow);
  }, [babyProfile?.id, dayVersion, loadRangeData, patternWindow]);

  useEffect(() => {
    setActivityExpanded(false);
  }, [selectedDate]);

  if (loading) {
    return <div className="flex min-h-[420px] items-center justify-center text-sm font-semibold text-slate-500">Loading Baby...</div>;
  }

  return (
    <div className="mx-auto w-full max-w-[1800px] px-3 py-3 sm:px-5 sm:py-6 2xl:px-8">
      <div className="min-w-0 sm:rounded-[24px] sm:border sm:border-slate-200 sm:bg-white sm:p-6 2xl:p-7">
        <div className="hidden flex-col gap-3 sm:flex sm:gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <p className="pm-kicker">Baby</p>
            <h1 className="mt-1 text-2xl font-black tracking-[-0.06em] text-slate-950 sm:mt-2 sm:text-5xl">
              Daily care
            </h1>
            <p className="mt-3 hidden max-w-2xl text-sm leading-6 text-slate-500 sm:block">
              Track sleep, feeds, and weight in one gentle daily view.
            </p>
          </div>
          <DateControls
            selectedDate={selectedDate}
            setSelectedDate={setSelectedDate}
            goToPreviousDay={goToPreviousDay}
            goToNextDay={goToNextDay}
            goToToday={goToToday}
            today={today}
          />
        </div>

        {error ? (
          <div className="mt-5 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div>
        ) : null}
        {babyProfile && exactSleep.error ? <div role="alert" className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"><p>{exactSleep.error} Displayed totals retain the last loaded information.</p><button type="button" onClick={exactSleep.refresh} disabled={exactSleep.loading} className="mt-2 min-h-[44px] rounded-lg border border-amber-300 bg-white px-3 font-semibold">Retry exact sleep & notes</button></div> : null}

        {!babyProfile ? (
          <BabySetupCard onCreate={createBabyProfile} saving={saving} />
        ) : (
          <>
            <div className="flex items-center justify-between gap-3 sm:mt-6">
              <div className="min-w-0">
                <h2 className="truncate text-[20px] font-semibold tracking-tight text-slate-950">{babyProfile.name}</h2>
                <p className="mt-1 text-[13px] leading-5 text-slate-500">
                  {formatBabyDisplayDate(selectedDate)} · {sleepGuidance.monthLabel} sleep guide
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShareOpen(true)}
                disabled={!householdProject}
                aria-label={sharingActionLabel}
                className="inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-[14px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
              >
                <span className={`hidden rounded-full px-2 py-1 sm:inline ${householdIsShared ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>
                  {sharingStatusLabel}
                </span>
                <span className="hidden text-slate-400 sm:inline">Shared access</span>
                <span className="hidden text-indigo-600 sm:inline">{householdProject ? sharingActionLabel : 'Open groceries to share'}</span>
                <span className="sm:hidden">Sharing</span>
              </button>
            </div>
            <div className="mt-3 sm:hidden"><DateControls compact selectedDate={selectedDate} setSelectedDate={setSelectedDate} goToPreviousDay={goToPreviousDay} goToNextDay={goToNextDay} goToToday={goToToday} today={today} /></div>

            <section aria-label="Daily overview" className="mt-4 rounded-2xl border border-slate-200 bg-white p-3 sm:p-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <h2 className="text-[18px] font-semibold text-slate-950">Daily overview</h2>
                  {latestActivity ? (
                    <p className="mt-1 text-[13px] leading-5 text-slate-500">
                      Last: {latestActivityTime} · {latestActivity.label}{latestActivityExtra ? ` · ${latestActivityExtra}` : ''}
                    </p>
                  ) : (
                    <p className="mt-1 text-[13px] text-slate-500">No entries for this day yet.</p>
                  )}
                </div>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2"><button type="button" onClick={() => setFeedModal({ dateKey: selectedDate })} className="min-h-[48px] rounded-xl border border-rose-200 bg-rose-50 px-3 text-[14px] font-semibold text-rose-800">+ Add feed</button><button type="button" disabled={exactDisabled || exactSleep.saving} onClick={() => openSleep()} className="min-h-[48px] rounded-xl border border-sky-200 bg-sky-50 px-3 text-[14px] font-semibold text-sky-800 disabled:opacity-40">+ Add sleep</button></div>
              <div className="mt-4 grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
                <SummaryCard label="Feeds" value={daySummary.feedCount} detail={`${formatDuration(daySummary.totalFeedMinutes)} total · ${daySummary.averageFeedMinutes} min average`} tone="rose" />
                <SummaryCard label="Sleep" value={formatDuration(daySummary.sleep.totalMinutes)} detail={`${daySummary.sleep.sessionCount} ${daySummary.sleep.sessionCount === 1 ? 'session' : 'sessions'}`} tone="sky" />
                <div className="hidden sm:block"><SummaryCard label="Avg feed" value={`${daySummary.averageFeedMinutes}m`} detail="per feed" tone="slate" /></div>
                <div className="hidden sm:block"><SummaryCard label="Weight" value={latestWeight?.weightValue ? `${latestWeight.weightValue}${latestWeight.weightUnit}` : '—'} detail={latestWeight?.measuredAt || 'optional'} tone="slate" /></div>
              </div>
            </section>

            <section className="mt-4 rounded-2xl border border-slate-200 bg-white p-3 sm:p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-[18px] font-semibold text-slate-950">Daily activity</h2>
                </div>
                <button
                  type="button"
                  onClick={() => setActivityExpanded((current) => !current)}
                  className="min-h-[44px] shrink-0 rounded-xl border border-slate-200 bg-white px-3 text-[14px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                  disabled={activityLog.length === 0}
                  aria-expanded={activityExpanded}
                >
                  {activityExpanded ? 'Minimise' : 'Show log'}
                </button>
              </div>

              <p className="mt-1 text-[13px] text-slate-500">{activityLog.length ? `${activityLog.length} ${activityLog.length === 1 ? 'event' : 'events'} logged for this day` : 'No events for this day yet.'}</p>

              {activityExpanded ? (
                <div className="mt-3 space-y-2">
                  {activityLog.map((event) => (
                    <div key={event.id} className={`rounded-2xl border px-3 py-3 ${event.type === 'sleep' ? 'border-sky-100 bg-sky-50/60' : 'border-slate-100 bg-slate-50'}`}>
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[14px] font-semibold text-slate-900">
                            {event.type === 'sleep' ? event.raw.startTime : formatDateTime(event.occurredAt)} · {event.label}
                          </div>
                          <div className="mt-0.5 text-[13px] leading-5 text-slate-600">{event.detail}</div>
                          {event.type === 'feed' && event.raw.breastSide ? (
                            <div className="mt-1 text-xs font-semibold text-rose-600">{formatBreastSide(event.raw.breastSide)}</div>
                          ) : null}
                        </div>
                        {event.type === 'feed' ? (
                          <div className="flex gap-2">
                            <button type="button" onClick={() => setFeedModal({ ...event.raw, dateKey: selectedDate })} className="min-h-[44px] rounded-lg px-3 text-[14px] font-semibold text-slate-600">Edit</button>
                            <button type="button" onClick={() => void deleteFeed(event.sourceId)} className="min-h-[44px] rounded-lg px-3 text-[14px] font-semibold text-rose-700">Delete</button>
                          </div>
                        ) : event.type === 'nappy' ? (
                          <div className="flex gap-2">
                            <button type="button" onClick={() => setNappyModal({ ...event.raw, dateKey: selectedDate })} className="min-h-[44px] rounded-lg px-3 text-[14px] font-semibold text-slate-600">Edit</button>
                            <button type="button" onClick={() => void deleteNappy(event.sourceId)} className="min-h-[44px] rounded-lg px-3 text-[14px] font-semibold text-rose-700">Delete</button>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </section>

            <div className="mt-4">
              <SleepGrid
                key={`${currentUserId}:${babyProfile.id}`}
                feeds={feeds}
                nappies={nappies}
                sleepBlocks={sleepBlocks}
                sleepGuidance={sleepGuidance}
                nextSleepGuidance={nextSleepGuidance}
                onSave={saveSleepBlocks}
                saving={saving || exactSleep.saving}
                dateKey={selectedDate} sleepEntries={sleepEntries}
                onAddSleep={() => openSleep()} exactDisabled={exactDisabled}
              />
              <SleepEntryList entries={sleepEntries.filter(entry => sleepEntryIntervalForDay(entry, selectedDate))} onEdit={openSleep} disabled={exactDisabled || exactSleep.saving} />
            </div>

            <div className="mt-5 space-y-5">
              <PatternPanel
                key={`${currentUserId}:${babyProfile.id}`}
                birthDate={guidanceBirthDate}
                dateKeys={patternDateKeys}
                feeds={rangeFeeds}
                nappies={rangeNappies}
                patternRange={patternRange}
                rangeLabel={rangeLabel}
                rangeLoading={rangeLoading}
                rangeError={rangeError}
                onRetryRange={() => loadRangeData(patternWindow)}
                selectedDate={selectedDate}
                setPatternRange={setPatternRange}
                sleepBlocks={rangeSleepBlocks}
                onSaveHistory={saveSleepHistory}
                saving={saving || exactSleep.saving}
                sleepEntries={sleepEntries} onAddSleep={() => openSleep()} onEditSleep={openSleep} exactDisabled={exactDisabled}
              />

              <aside className="space-y-5">
                <section className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-5">
                  <div className="flex items-center justify-between gap-3"><h2 className="text-[18px] font-semibold text-slate-950">Weight records</h2><button type="button" onClick={() => setWeightModalOpen(true)} className="min-h-[44px] shrink-0 rounded-xl border border-slate-200 bg-white px-3 text-[14px] font-semibold text-slate-700">+ Add weight</button></div>
                  <div className="mt-4 space-y-2">
                    {weights.length === 0 ? (
                      <p className="text-sm text-slate-500">No weight records yet.</p>
                    ) : weights.slice(0, 5).map((weight) => (
                      <div key={weight.id} className="flex items-center justify-between rounded-2xl bg-slate-50 px-3 py-2 text-sm">
                        <span className="font-semibold text-slate-700">{weight.measuredAt}</span>
                        <span className="font-bold text-slate-950">{weight.weightValue}{weight.weightUnit}</span>
                      </div>
                    ))}
                  </div>
                </section>
              </aside>
            </div>
          </>
        )}
      </div>

      {feedModal ? (
        <FeedModal
          dateKey={feedModal.dateKey || selectedDate}
          feed={feedModal}
          saving={saving}
          onClose={() => setFeedModal(null)}
          onSave={async (payload) => {
            if (feedModal.id) {
              await updateFeed(feedModal.id, { ...payload, dateKey: feedModal.dateKey || selectedDate });
            } else {
              await addFeed({ ...payload, dateKey: feedModal.dateKey || selectedDate });
            }
            setFeedModal(null);
          }}
        />
      ) : null}

      {nappyModal ? (
        <NappyModal
          dateKey={nappyModal.dateKey || selectedDate}
          nappy={nappyModal}
          saving={saving}
          onClose={() => setNappyModal(null)}
          onSave={async (payload) => {
            if (nappyModal.id) {
              await updateNappy(nappyModal.id, { ...payload, dateKey: nappyModal.dateKey || selectedDate });
            } else {
              await addNappy({ ...payload, dateKey: nappyModal.dateKey || selectedDate });
            }
            setNappyModal(null);
          }}
        />
      ) : null}

      {weightModalOpen ? (
        <WeightModal
          dateKey={selectedDate}
          saving={saving}
          onClose={() => setWeightModalOpen(false)}
          onSave={async (payload) => {
            await addWeight(payload);
            setWeightModalOpen(false);
          }}
        />
      ) : null}
      {sleepModal?.scope === sleepScope ? <SleepEntryEditor key={`${sleepScope}:${sleepModal.entry?.id || 'new'}`} entry={sleepModal.entry} dateKey={sleepModal.dateKey}
        disabled={saving} onClose={() => setSleepModal(null)} onSave={async (entry, archive) => {
          const saved = await exactSleep.save(entry, archive);
          if (!archive) setSelectedDate(saved.sleepDate);
        }} /> : null}

      <ProjectShareModal
        care
        isOpen={shareOpen && Boolean(householdProject)}
        readOnly={!canManageHouseholdSharing}
        project={householdProject}
        onClose={() => setShareOpen(false)}
        onMembershipChanged={refresh}
      />
    </div>
  );
}
