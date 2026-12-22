import React, { useEffect, useState } from 'react';
import {
  DEFAULT_LIFE_PILLAR_COLOR,
  LIFE_CADENCE_OPTIONS,
  LIFE_PILLAR_COLORS,
} from '../../utils/lifePlan';

export default function LifePillarEditorModal({
  isOpen,
  pillar = null,
  projects = [],
  saving = false,
  onClose,
  onSave,
}) {
  const [name, setName] = useState('');
  const [whyStatement, setWhyStatement] = useState('');
  const [color, setColor] = useState(DEFAULT_LIFE_PILLAR_COLOR);
  const [cadence, setCadence] = useState('monthly');
  const [linkedProjectId, setLinkedProjectId] = useState('');
  const [formError, setFormError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setName(pillar?.name || '');
    setWhyStatement(pillar?.whyStatement || '');
    setColor(pillar?.color || DEFAULT_LIFE_PILLAR_COLOR);
    setCadence(pillar?.cadence || 'monthly');
    setLinkedProjectId(pillar?.linkedProjectId || '');
    setFormError('');
  }, [isOpen, pillar]);

  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return undefined;
    const handleKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose?.();
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleSubmit = async (event) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError('Enter a name for this life pillar.');
      return;
    }
    setFormError('');
    const ok = await onSave({
      name: trimmedName,
      whyStatement: whyStatement.trim(),
      color,
      cadence,
      linkedProjectId: linkedProjectId || null,
    });
    if (ok) onClose?.();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4">
      <button
        type="button"
        aria-label="Close pillar editor"
        className="absolute inset-0 bg-slate-900/40 backdrop-blur-[1px]"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={pillar ? 'Edit life pillar' : 'New life pillar'}
        className="relative z-10 w-full max-w-lg rounded-t-3xl border border-slate-200 bg-white p-5 shadow-xl sm:rounded-3xl"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-bold text-slate-950">
            {pillar ? 'Edit life pillar' : 'New life pillar'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="pm-subtle-button min-h-[44px] rounded-xl px-3 text-sm font-semibold"
          >
            Close
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          {formError ? (
            <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {formError}
            </p>
          ) : null}

          <label className="block space-y-1">
            <span className="text-xs font-semibold text-slate-700">Pillar name</span>
            <input
              type="text"
              aria-label="Pillar name"
              value={name}
              maxLength={80}
              onChange={(event) => setName(event.target.value)}
              placeholder="e.g. Health, Family, Career"
              className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
              autoFocus
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-semibold text-slate-700">Why &amp; roles</span>
            <textarea
              aria-label="Why and roles"
              rows={2}
              maxLength={500}
              value={whyStatement}
              onChange={(event) => setWhyStatement(event.target.value)}
              placeholder="e.g. Partner, parent, energy, sleep…"
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
            />
          </label>

          <fieldset className="space-y-1.5">
            <legend className="text-xs font-semibold text-slate-700">Colour</legend>
            <div className="flex flex-wrap gap-2">
              {LIFE_PILLAR_COLORS.map((swatch) => {
                const selected = color.toLowerCase() === swatch.toLowerCase();
                return (
                  <button
                    key={swatch}
                    type="button"
                    aria-label={`Select colour ${swatch}`}
                    aria-pressed={selected}
                    onClick={() => setColor(swatch)}
                    className={`h-9 w-9 rounded-full border-2 transition ${
                      selected ? 'scale-105 border-slate-900 ring-2 ring-slate-900/20' : 'border-white shadow-sm'
                    }`}
                    style={{ backgroundColor: swatch }}
                  />
                );
              })}
            </div>
          </fieldset>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-xs font-semibold text-slate-700">Planning cadence</span>
              <select
                aria-label="Planning cadence"
                value={cadence}
                onChange={(event) => setCadence(event.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
              >
                {LIFE_CADENCE_OPTIONS.map((option) => (
                  <option key={option.id} value={option.id}>{option.label}</option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-semibold text-slate-700">Default project (optional)</span>
              <select
                aria-label="Default project"
                value={linkedProjectId}
                onChange={(event) => setLinkedProjectId(event.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
              >
                <option value="">Other / personal</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>{project.name}</option>
                ))}
              </select>
            </label>
          </div>

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="pm-subtle-button min-h-[44px] rounded-xl px-4 text-sm font-semibold"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !name.trim()}
              className="pm-toolbar-primary min-h-[44px] rounded-xl px-5 text-sm font-semibold text-white disabled:opacity-60"
            >
              {saving ? 'Saving…' : pillar ? 'Save pillar' : 'Create pillar'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
