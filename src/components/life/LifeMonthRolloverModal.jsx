import React, { useMemo, useState } from 'react';
import { formatPlanMonthLabel } from '../../utils/lifePlan';

export default function LifeMonthRolloverModal({
  isOpen,
  sourceYear,
  sourceMonth,
  targetYear,
  targetMonth,
  items = [],
  firstLane = 'Planned',
  saving = false,
  onClose,
  onApply,
}) {
  const signature = useMemo(
    () => `${sourceYear}-${sourceMonth}->${targetYear}-${targetMonth}:${items.map((item) => item.todo._id).join(',')}`,
    [items, sourceMonth, sourceYear, targetMonth, targetYear],
  );
  const [decisions, setDecisions] = useState({});
  const [resetLane, setResetLane] = useState(false);
  const [lastSignature, setLastSignature] = useState('');

  if (isOpen && lastSignature !== signature) {
    const defaults = {};
    items.forEach(({ todo }) => {
      defaults[todo._id] = 'move';
    });
    setDecisions(defaults);
    setResetLane(false);
    setLastSignature(signature);
  }

  if (!isOpen) return null;

  const sourceLabel = formatPlanMonthLabel(sourceYear, sourceMonth);
  const targetLabel = formatPlanMonthLabel(targetYear, targetMonth);
  const targetShort = formatPlanMonthLabel(targetYear, targetMonth, { short: true });

  const setAll = (value) => {
    const next = {};
    items.forEach(({ todo }) => {
      next[todo._id] = value;
    });
    setDecisions(next);
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    const actions = items.map(({ todo }) => ({
      todoId: todo._id,
      decision: decisions[todo._id] || 'move',
    }));
    const ok = await onApply({
      actions,
      targetYear,
      targetMonth,
      resetLaneTo: resetLane ? firstLane : '',
    });
    if (ok) {
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/45 p-0 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Month-end rollover"
    >
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-t-3xl bg-white p-5 shadow-xl sm:rounded-3xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-950">Month-end rollover</h2>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              {items.length} unfinished task{items.length === 1 ? '' : 's'} from <strong>{sourceLabel}</strong> → <strong>{targetLabel}</strong>.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close rollover modal"
            onClick={onClose}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 text-slate-500 hover:bg-slate-50"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setAll('move')}
              className="pm-subtle-button min-h-[36px] rounded-lg px-3 text-xs font-semibold"
            >
              Move all
            </button>
            <button
              type="button"
              onClick={() => setAll('keep')}
              className="pm-subtle-button min-h-[36px] rounded-lg px-3 text-xs font-semibold"
            >
              Keep all
            </button>
          </div>

          <ul className="space-y-2">
            {items.map(({ todo, link, pillar }) => {
              const choice = decisions[todo._id] || 'move';
              return (
                <li key={todo._id} className="rounded-2xl border border-slate-200 bg-slate-50/60 p-3">
                  <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <p className="break-words text-sm font-semibold text-slate-900">{todo.title}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                        <span
                          className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2 py-0.5 font-medium text-slate-700"
                        >
                          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: pillar.color }} aria-hidden="true" />
                          <span>{pillar.name}</span>
                        </span>
                        <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-slate-700">{link.kaizenLane}</span>
                        {todo.dueDate ? <span>Due {todo.dueDate}</span> : null}
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-1.5" role="group" aria-label={`Decision for ${todo.title}`}>
                      {[
                        { id: 'move', label: `Move to ${targetShort}` },
                        { id: 'keep', label: 'Keep' },
                        { id: 'unlink', label: 'Unlink' },
                      ].map((option) => {
                        const selected = choice === option.id;
                        return (
                          <button
                            key={option.id}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => setDecisions((prev) => ({ ...prev, [todo._id]: option.id }))}
                            className={`min-h-[38px] rounded-lg border px-2.5 text-xs font-semibold transition ${
                              selected
                                ? option.id === 'unlink'
                                  ? 'border-rose-600 bg-rose-600 text-white'
                                  : 'border-indigo-700 bg-indigo-700 text-white'
                                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            {option.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>

          <label className="flex min-h-[36px] items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={resetLane}
              onChange={(event) => setResetLane(event.target.checked)}
              className="h-4 w-4 rounded border-slate-300"
            />
            <span>Reset moved tasks to <strong>{firstLane}</strong></span>
          </label>

          <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="pm-subtle-button min-h-[44px] rounded-xl px-4 text-sm font-semibold"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="pm-toolbar-primary min-h-[44px] rounded-xl px-4 text-sm font-semibold text-white disabled:opacity-55"
            >
              {saving ? 'Applying…' : 'Apply rollover'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
