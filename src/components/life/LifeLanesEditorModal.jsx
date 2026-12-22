import React, { useMemo, useState } from 'react';
import { IconArrowDown, IconArrowUp } from '../Icons';
import { DEFAULT_KAIZEN_LANES, MAX_KAIZEN_LANES } from '../../utils/lifePlan';

export default function LifeLanesEditorModal({
  isOpen,
  lanes = DEFAULT_KAIZEN_LANES,
  saving = false,
  onClose,
  onSave,
}) {
  const [rows, setRows] = useState(() => (
    (lanes && lanes.length > 0 ? lanes : DEFAULT_KAIZEN_LANES).map((name, idx) => ({
      key: `${idx}:${name}`,
      original: name,
      name,
    }))
  ));
  const [newLaneName, setNewLaneName] = useState('');
  const [localError, setLocalError] = useState('');

  const keySignature = useMemo(() => (lanes || []).join('\u0000'), [lanes]);
  const [lastSignature, setLastSignature] = useState(keySignature);
  if (isOpen && lastSignature !== keySignature) {
    setLastSignature(keySignature);
    setRows((lanes && lanes.length > 0 ? lanes : DEFAULT_KAIZEN_LANES).map((name, idx) => ({
      key: `${idx}:${name}`,
      original: name,
      name,
    })));
    setNewLaneName('');
    setLocalError('');
  }

  if (!isOpen) return null;

  const handleRename = (index, nextValue) => {
    setRows((prev) => prev.map((row, idx) => (idx === index ? { ...row, name: nextValue } : row)));
  };

  const handleMove = (index, delta) => {
    const target = index + delta;
    if (target < 0 || target >= rows.length) return;
    setRows((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  };

  const handleRemove = (index) => {
    if (rows.length <= 1) return;
    setRows((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleAddLane = () => {
    const trimmed = newLaneName.trim().slice(0, 60);
    if (!trimmed) return;
    if (rows.length >= MAX_KAIZEN_LANES) {
      setLocalError(`You can have up to ${MAX_KAIZEN_LANES} flow lanes.`);
      return;
    }
    if (rows.some((row) => row.name.trim().toLowerCase() === trimmed.toLowerCase())) {
      setLocalError('A lane with that name already exists.');
      return;
    }
    setRows((prev) => [...prev, { key: `new:${Date.now()}:${trimmed}`, original: null, name: trimmed }]);
    setNewLaneName('');
    setLocalError('');
  };

  const handleResetDefaults = () => {
    setRows(DEFAULT_KAIZEN_LANES.map((name, idx) => ({
      key: `default:${idx}:${name}`,
      original: null,
      name,
    })));
    setLocalError('');
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    const cleaned = [];
    const seen = new Set();
    const renames = {};

    for (const row of rows) {
      const trimmed = String(row.name || '').trim().slice(0, 60);
      if (!trimmed) {
        setLocalError('Lane names cannot be empty.');
        return;
      }
      const lower = trimmed.toLowerCase();
      if (seen.has(lower)) {
        setLocalError(`Duplicate lane name: "${trimmed}".`);
        return;
      }
      seen.add(lower);
      cleaned.push(trimmed);
      if (row.original && row.original !== trimmed) {
        renames[row.original] = trimmed;
      }
    }

    if (cleaned.length === 0) {
      setLocalError('Keep at least one flow lane.');
      return;
    }

    setLocalError('');
    const ok = await onSave(cleaned, { renames });
    if (ok) {
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/45 p-0 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Edit Kaizen flow lanes"
    >
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5 shadow-xl sm:rounded-3xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-950">Edit Kaizen flow lanes</h2>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              Rename, reorder, or remove lanes. Tasks in removed lanes move automatically to the first lane.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close lanes editor"
            onClick={onClose}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 text-slate-500 hover:bg-slate-50"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          {localError ? (
            <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {localError}
            </p>
          ) : null}

          <ul className="space-y-2">
            {rows.map((row, index) => (
              <li key={row.key} className="flex items-center gap-1.5">
                <input
                  type="text"
                  aria-label={`Lane ${index + 1} name`}
                  value={row.name}
                  maxLength={60}
                  onChange={(event) => handleRename(index, event.target.value)}
                  className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
                />
                <button
                  type="button"
                  disabled={saving || index === 0}
                  aria-label={`Move lane ${row.name || index + 1} up`}
                  onClick={() => handleMove(index, -1)}
                  className="inline-flex h-11 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                >
                  <IconArrowUp className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={saving || index === rows.length - 1}
                  aria-label={`Move lane ${row.name || index + 1} down`}
                  onClick={() => handleMove(index, 1)}
                  className="inline-flex h-11 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                >
                  <IconArrowDown className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={saving || rows.length <= 1}
                  aria-label={`Remove lane ${row.name || index + 1}`}
                  onClick={() => handleRemove(index)}
                  className="inline-flex h-11 shrink-0 items-center justify-center rounded-xl border border-rose-200 px-2.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-40"
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>

          {rows.length < MAX_KAIZEN_LANES ? (
            <div className="flex flex-col gap-2 border-t border-slate-100 pt-3 sm:flex-row">
              <input
                type="text"
                aria-label="New lane name"
                value={newLaneName}
                maxLength={60}
                onChange={(event) => setNewLaneName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    handleAddLane();
                  }
                }}
                placeholder="Add another lane (e.g. Blocked, Next week)…"
                className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
              />
              <button
                type="button"
                onClick={handleAddLane}
                disabled={!newLaneName.trim()}
                className="pm-subtle-button min-h-[44px] shrink-0 rounded-xl px-4 text-xs font-semibold disabled:opacity-50"
              >
                + Add lane
              </button>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={handleResetDefaults}
              className="min-h-[44px] rounded-xl px-2 text-xs font-semibold text-slate-600 hover:bg-slate-100"
            >
              Reset defaults
            </button>
            <div className="flex gap-2">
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
                {saving ? 'Saving…' : 'Save lanes'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
