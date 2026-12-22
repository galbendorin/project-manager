import React, { useState } from 'react';
import { formatMonthName } from '../../utils/lifePlan';

export default function LifeYearlyDoneWall({
  year,
  summary,
  onChangeYear,
}) {
  const [groupBy, setGroupBy] = useState('pillar');

  const wantPercent = summary.totalCompleted > 0
    ? Math.round((summary.wantCount / summary.totalCompleted) * 100)
    : 0;

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="Previous year"
              onClick={() => onChangeYear(-1)}
              className="pm-subtle-button inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-base font-bold"
            >
              ‹
            </button>
            <h2 className="min-w-[80px] text-center text-lg font-bold text-slate-950">{year} Done Wall</h2>
            <button
              type="button"
              aria-label="Next year"
              onClick={() => onChangeYear(1)}
              className="pm-subtle-button inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-base font-bold"
            >
              ›
            </button>
          </div>

          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1" role="group" aria-label="Group accomplishments">
            <button
              type="button"
              aria-pressed={groupBy === 'pillar'}
              onClick={() => setGroupBy('pillar')}
              className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold transition ${
                groupBy === 'pillar' ? 'bg-white text-slate-950 shadow-sm' : 'text-slate-600'
              }`}
            >
              By pillar
            </button>
            <button
              type="button"
              aria-pressed={groupBy === 'month'}
              onClick={() => setGroupBy('month')}
              className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold transition ${
                groupBy === 'month' ? 'bg-white text-slate-950 shadow-sm' : 'text-slate-600'
              }`}
            >
              By month
            </button>
          </div>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-slate-100 bg-slate-50 px-3.5 py-3">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Accomplished</p>
            <p className="mt-1 text-2xl font-bold text-slate-950">{summary.totalCompleted}</p>
          </div>
          <div className="rounded-xl border border-sky-100 bg-sky-50/60 px-3.5 py-3">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-sky-700">Want</p>
            <p className="mt-1 text-2xl font-bold text-sky-950">
              {summary.wantCount} <span className="text-xs font-medium text-sky-700">({wantPercent}%)</span>
            </p>
          </div>
          <div className="rounded-xl border border-amber-100 bg-amber-50/60 px-3.5 py-3">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-amber-700">Must</p>
            <p className="mt-1 text-2xl font-bold text-amber-950">
              {summary.mustCount} <span className="text-xs font-medium text-amber-700">({summary.totalCompleted > 0 ? 100 - wantPercent : 0}%)</span>
            </p>
          </div>
        </div>

        {summary.byPillar.length > 0 ? (
          <div className="mt-4 space-y-2">
            <p className="text-xs font-semibold text-slate-700">Life balance by pillar</p>
            <div className="flex h-3 w-full overflow-hidden rounded-full bg-slate-100" role="img" aria-label="Completed task distribution across life pillars">
              {summary.byPillar.map(({ pillar, count }) => (
                <div
                  key={pillar.id}
                  style={{
                    width: `${(count / summary.totalCompleted) * 100}%`,
                    backgroundColor: pillar.color,
                  }}
                  title={`${pillar.name}: ${count}`}
                />
              ))}
            </div>
            <div className="flex flex-wrap gap-2 pt-1">
              {summary.byPillar.map(({ pillar, count, percent }) => (
                <span key={pillar.id} className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700">
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: pillar.color }} aria-hidden="true" />
                  <span>{pillar.name}</span>
                  <span className="text-slate-400">{count} ({percent}%)</span>
                </span>
              ))}
            </div>
          </div>
        ) : null}
      </section>

      {summary.totalCompleted === 0 ? (
        <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-6 text-center shadow-sm">
          <h3 className="text-base font-bold text-slate-950">No completed Life Plan tasks in {year} yet</h3>
          <p className="mt-1 text-sm text-slate-500">
            Complete a task in Monthly Plan, Matrix, Calendar, or Tasks and it will automatically appear here.
          </p>
        </div>
      ) : groupBy === 'pillar' ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {summary.byPillar.map(({ pillar, count, tasks }) => (
            <section
              key={pillar.id}
              className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
              style={{ borderTopWidth: '4px', borderTopColor: pillar.color }}
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="break-words text-sm font-bold text-slate-950">{pillar.name}</h3>
                <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                  {count} done
                </span>
              </div>
              <ul className="mt-3 space-y-1.5">
                {tasks.map(({ todo, link, doneMonth }) => (
                  <li key={todo._id} className="flex items-start justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs">
                    <span className="min-w-0 break-words font-medium text-slate-800">{todo.title}</span>
                    <span className="shrink-0 text-[11px] text-slate-500">
                      {formatMonthName(doneMonth, { short: true })} · {link.motivation === 'must' ? 'Must' : 'Want'}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : (
        <div className="space-y-3">
          {summary.byMonth.map(({ month, label, tasks }) => (
            <section key={month} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-950">{label} {year}</h3>
                <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                  {tasks.length} done
                </span>
              </div>
              <ul className="mt-3 space-y-1.5">
                {tasks.map(({ todo, pillar, link }) => (
                  <li key={todo._id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs">
                    <span className="min-w-0 flex-1 break-words font-medium text-slate-800">{todo.title}</span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700">
                        <span className="h-2 w-2 rounded-full" style={{ backgroundColor: pillar.color }} aria-hidden="true" />
                        {pillar.name}
                      </span>
                      <span className="text-[11px] text-slate-500">{link.motivation === 'must' ? 'Must' : 'Want'}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
