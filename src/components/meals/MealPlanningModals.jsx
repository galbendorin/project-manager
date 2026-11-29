import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  getMealAudienceLabel,
  getMealSlotLabel,
  parseRecipeImportText,
  summarizeRecipeIngredients,
} from '../../utils/mealPlanner';
import { isNameOnlyMeal, MEAL_NAME_MAX_LENGTH } from '../../utils/mealNamePlanning';
import { Close, ModalShell, Search } from './MealPlannerPrimitives';
import { AUDIENCE_OPTIONS, PICKER_INITIAL_COUNT, SLOT_ORDER } from './mealPlannerViewHelpers';

export function ImportRecipesModal({ onClose, onImport, saving }) {
  const [mealSlot, setMealSlot] = useState('breakfast');
  const [rawText, setRawText] = useState('');
  const [errors, setErrors] = useState([]);

  const handleSubmit = async (event) => {
    event.preventDefault();
    const parsed = parseRecipeImportText(rawText, mealSlot);
    setErrors(parsed.errors);
    if (parsed.rows.length === 0) return;
    await onImport(parsed.rows);
  };

  return (
    <ModalShell onClose={onClose}>
      <form onSubmit={handleSubmit} className="p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="pm-kicker">Import recipes</p>
            <h3 className="mt-2 text-2xl font-bold tracking-[-0.04em] text-slate-950">Paste recipe rows</h3>
            <p className="mt-2 text-sm text-slate-500">Use the same pipe-delimited row format you already shared.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close modal" className="rounded-full border border-slate-200 p-2 text-slate-500 transition hover:bg-slate-50">
            <Close className="h-4 w-4" />
          </button>
        </div>

        <label className="mt-5 block">
          <span className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">Meal slot</span>
          <select
            value={mealSlot}
            onChange={(event) => setMealSlot(event.target.value)}
            className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm"
          >
            {SLOT_ORDER.map((slot) => (
              <option key={slot} value={slot}>{getMealSlotLabel(slot)}</option>
            ))}
          </select>
        </label>

        <label className="mt-4 block">
          <span className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">Rows</span>
          <textarea
            value={rawText}
            onChange={(event) => setRawText(event.target.value)}
            rows={12}
            className="pm-input mt-2 w-full rounded-[24px] px-4 py-3 text-sm"
            placeholder="id|source_pdf|day|name|ingredients|how_to_make|estimated_kcal|image_ref"
          />
        </label>

        {errors.length > 0 ? (
          <div className="mt-4 rounded-[24px] border border-rose-200 bg-rose-50 px-4 py-3">
            <p className="text-sm font-semibold text-rose-700">Some rows could not be parsed</p>
            <ul className="mt-2 space-y-1 text-xs text-rose-700">
              {errors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="mt-6 flex justify-end gap-3">
          <button type="button" onClick={onClose} className="pm-subtle-button rounded-full px-4 py-2.5 text-sm font-semibold">
            Cancel
          </button>
          <button type="submit" disabled={saving || !rawText.trim()} className="pm-toolbar-primary rounded-full px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60">
            {saving ? 'Importing…' : 'Import rows'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

export function ChooseMoreDaysModal({ days, onClose, onConfirm }) {
  const [selectedDays, setSelectedDays] = useState(days.filter((day) => day.defaultSelected).map((day) => day.key));

  return (
    <ModalShell onClose={onClose}>
      <div className="p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="pm-kicker">Copy forward</p>
            <h3 className="mt-2 text-2xl font-bold tracking-[-0.04em] text-slate-950">Choose more days</h3>
            <p className="mt-2 text-sm text-slate-500">Apply the same recipe to other days for this meal slot.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close modal" className="rounded-full border border-slate-200 p-2 text-slate-500 transition hover:bg-slate-50">
            <Close className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 space-y-3">
          {days.map((day) => (
            <label key={day.key} className="flex items-center gap-3 rounded-[20px] border border-slate-200 bg-slate-50/80 px-4 py-3">
              <input
                type="checkbox"
                checked={selectedDays.includes(day.key)}
                onChange={(event) => setSelectedDays((previous) => (
                  event.target.checked
                    ? [...previous, day.key]
                    : previous.filter((value) => value !== day.key)
                ))}
              />
              <span className="text-sm font-medium text-slate-800">{day.dayLabel}</span>
            </label>
          ))}
        </div>

        <div className="mt-6 flex justify-end gap-3">
          <button type="button" onClick={onClose} className="pm-subtle-button rounded-full px-4 py-2.5 text-sm font-semibold">
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onConfirm(selectedDays)}
            className="pm-toolbar-primary rounded-full px-4 py-2.5 text-sm font-semibold text-white"
          >
            Apply to selected days
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

export function QuickPlanRecipeModal({ recipe, weekDays, initialDateKey, initialSlot, initialAudience = 'all', onClose, onAdd }) {
  const [selectedDateKeys, setSelectedDateKeys] = useState(() => [initialDateKey || weekDays?.[0]?.key || ''].filter(Boolean));
  const [mealSlot, setMealSlot] = useState(initialSlot || recipe?.mealSlot || 'breakfast');
  const [audience, setAudience] = useState(initialAudience);
  const [isAdding, setIsAdding] = useState(false);

  useEffect(() => {
    setSelectedDateKeys([initialDateKey || weekDays?.[0]?.key || ''].filter(Boolean));
    setIsAdding(false);
  }, [initialDateKey, weekDays]);

  useEffect(() => {
    setMealSlot(initialSlot || recipe?.mealSlot || 'breakfast');
  }, [initialSlot, recipe?.id, recipe?.mealSlot]);

  useEffect(() => {
    setAudience(initialAudience || 'all');
  }, [initialAudience]);

  if (!recipe) return null;

  const toggleDateKey = (nextDateKey) => {
    setSelectedDateKeys((previous) => {
      if (previous.includes(nextDateKey)) {
        return previous.length > 1
          ? previous.filter((value) => value !== nextDateKey)
          : previous;
      }
      return weekDays
        .filter((day) => previous.includes(day.key) || day.key === nextDateKey)
        .map((day) => day.key);
    });
  };

  const selectMatchingDays = (predicate) => {
    const nextDateKeys = weekDays.filter(predicate).map((day) => day.key);
    setSelectedDateKeys(nextDateKeys.length > 0 ? nextDateKeys : [initialDateKey || weekDays?.[0]?.key || ''].filter(Boolean));
  };

  const actionLabel = selectedDateKeys.length === 1
    ? 'Add to planner'
    : `Add to ${selectedDateKeys.length} days`;
  const canAdd = selectedDateKeys.length > 0 && !isAdding;

  const handleAdd = async () => {
    if (!canAdd) return;
    setIsAdding(true);
    try {
      await onAdd({ dateKeys: selectedDateKeys, mealSlot, audience });
    } finally {
      setIsAdding(false);
    }
  };

  return (
    <ModalShell onClose={onClose}>
      <div className="p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="pm-kicker">Add to planner</p>
            <h3 className="mt-2 text-2xl font-bold tracking-[-0.04em] text-slate-950">{recipe.name}</h3>
            <p className="mt-2 text-sm text-slate-500">Pick a day, slot, and audience for this recipe. Any recipe can be used in any slot.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close modal" className="rounded-full border border-slate-200 p-2 text-slate-500 transition hover:bg-slate-50">
            <Close className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 grid gap-5">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">Day</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => selectMatchingDays((day) => ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(day.shortLabel))}
                className="pm-subtle-button rounded-full px-3 py-2 text-xs font-semibold"
              >
                Weekdays
              </button>
              <button
                type="button"
                onClick={() => setSelectedDateKeys(weekDays.map((day) => day.key))}
                className="pm-subtle-button rounded-full px-3 py-2 text-xs font-semibold"
              >
                All week
              </button>
              <button
                type="button"
                onClick={() => setSelectedDateKeys([initialDateKey || weekDays?.[0]?.key || ''].filter(Boolean))}
                className="pm-subtle-button rounded-full px-3 py-2 text-xs font-semibold"
              >
                Reset
              </button>
            </div>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {weekDays.map((day) => (
                <button
                  key={day.key}
                  type="button"
                  onClick={() => toggleDateKey(day.key)}
                  className={`rounded-2xl border px-3 py-3 text-left text-sm font-semibold transition ${
                    selectedDateKeys.includes(day.key)
                      ? 'border-[var(--pm-accent)] bg-[var(--pm-accent-soft)] text-[var(--pm-accent-strong)]'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <span className="block">{day.dayLabel}</span>
                  <span className="mt-1 block text-xs font-medium opacity-80">
                    {selectedDateKeys.includes(day.key) ? 'Selected' : 'Tap to include'}
                  </span>
                </button>
              ))}
            </div>
            <p className="mt-2 text-xs text-slate-500">
              Choose one or more days. This is the fastest way to place the same recipe across the week.
            </p>
          </div>

          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">Slot</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {SLOT_ORDER.map((slot) => (
                <button
                  key={slot}
                  type="button"
                  onClick={() => setMealSlot(slot)}
                  className={`rounded-full px-3 py-2 text-xs font-semibold transition ${
                    mealSlot === slot
                      ? 'bg-[var(--pm-accent)] text-white'
                      : 'border border-slate-200 bg-white text-slate-600'
                  }`}
                >
                  {getMealSlotLabel(slot)}
                </button>
              ))}
            </div>
          </div>

          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">Audience</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {AUDIENCE_OPTIONS.map((option) => (
                <button
                  key={option}
                  type="button"
                  onClick={() => setAudience(option)}
                  className={`rounded-full px-3 py-2 text-xs font-semibold transition ${
                    audience === option
                      ? 'bg-[var(--pm-accent)] text-white'
                      : 'border border-slate-200 bg-white text-slate-600'
                  }`}
                >
                  {getMealAudienceLabel(option)}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="mt-6 flex justify-end gap-3">
          <button type="button" onClick={onClose} className="pm-subtle-button rounded-full px-4 py-2.5 text-sm font-semibold">
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleAdd()}
            disabled={!canAdd}
            className={`pm-toolbar-primary rounded-full px-4 py-2.5 text-sm font-semibold text-white ${!canAdd ? 'cursor-not-allowed opacity-60' : ''}`}
          >
            {isAdding ? 'Adding...' : actionLabel}
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

export function RecipePickerModal({ recipes, slot, audience = 'all', onAudienceChange, onClose, onPick, onCreateFromName }) {
  const [search, setSearch] = useState('');
  const [entryMode, setEntryMode] = useState('recipe');
  const [mealName, setMealName] = useState('');
  const [pickError, setPickError] = useState('');
  const pendingRef = useRef(false);
  const namedMealsRef = useRef(new Map());
  const [selectedMealFilters, setSelectedMealFilters] = useState([slot]);
  const [visibleCount, setVisibleCount] = useState(PICKER_INITIAL_COUNT);
  const [pendingRecipeId, setPendingRecipeId] = useState('');
  const deferredSearch = useDeferredValue(search);

  useEffect(() => {
    setSelectedMealFilters([slot]);
  }, [slot]);

  useEffect(() => {
    setVisibleCount(PICKER_INITIAL_COUNT);
  }, [deferredSearch, selectedMealFilters, slot]);

  const toggleMealFilter = (nextSlot) => {
    setSelectedMealFilters((previous) => {
      if (previous.includes(nextSlot)) {
        const remaining = previous.filter((value) => value !== nextSlot);
        return remaining.length > 0 ? remaining : [slot];
      }
      return [...previous, nextSlot];
    });
  };

  const filteredRecipes = useMemo(() => (
    (recipes || [])
      .filter((recipe) => {
        if (selectedMealFilters.length > 0 && !selectedMealFilters.includes(recipe.mealSlot)) {
          return false;
        }
        const haystack = `${recipe.name} ${recipe.sourcePdf} ${summarizeRecipeIngredients(recipe, 4)} ${getMealSlotLabel(recipe.mealSlot)}`.toLowerCase();
        return haystack.includes(deferredSearch.toLowerCase());
      })
      .sort((left, right) => (
        Number(right.mealSlot === slot) - Number(left.mealSlot === slot)
        || left.name.localeCompare(right.name)
      ))
  ), [deferredSearch, recipes, selectedMealFilters, slot]);
  const visibleRecipes = useMemo(() => (
    filteredRecipes.slice(0, visibleCount)
  ), [filteredRecipes, visibleCount]);

  const handlePick = async (recipe) => {
    if (!recipe?.id || pendingRef.current) return;
    pendingRef.current = true;
    setPickError('');
    setPendingRecipeId(recipe.id);
    try {
      await onPick(recipe);
    } catch (error) {
      setPickError(error?.message || 'Unable to add this meal. Please try again.');
    } finally {
      pendingRef.current = false;
      setPendingRecipeId('');
    }
  };

  const handleNameSubmit = async (event) => {
    event.preventDefault();
    const name = mealName.trim();
    if (!name || pendingRef.current) return;
    pendingRef.current = true;
    setPendingRecipeId('meal-name');
    setPickError('');
    const requestKey = `${slot}:${name}`;
    let request = namedMealsRef.current.get(requestKey);
    try {
      if (!request) {
        request = { id: crypto.randomUUID(), recipe: null };
        namedMealsRef.current.set(requestKey, request);
      }
      if (!request.recipe) {
        request.recipe = await onCreateFromName({ name, mealSlot: slot, id: request.id });
      }
      await onPick(request.recipe);
    } catch (error) {
      setPickError(request?.recipe
        ? 'Your meal name is saved, but it could not be added to this day. Try again, or choose it from your recipes later.'
        : (error?.message || 'Unable to save this meal name. Please try again.'));
    } finally {
      pendingRef.current = false;
      setPendingRecipeId('');
    }
  };
  const handleClose = () => {
    if (!pendingRef.current) onClose();
  };

  return (
    <ModalShell onClose={handleClose} wide label="Add a meal">
      <div className="p-5 sm:p-6">
        <div className="sticky top-0 z-20 -mx-5 -mt-5 flex items-start justify-between gap-3 border-b border-slate-100 bg-white/95 px-5 pb-3 pt-5 backdrop-blur sm:-mx-6 sm:-mt-6 sm:px-6 sm:pt-6">
          <div>
            <p className="pm-kicker">{getMealSlotLabel(slot)}</p>
            <h3 className="mt-2 text-2xl font-bold tracking-[-0.04em] text-slate-950">Add a meal</h3>
            <p className="mt-2 text-sm text-slate-500">
              This meal will be planned for <span className="font-semibold text-slate-700">{getMealAudienceLabel(audience).toLowerCase()}</span>.
            </p>
          </div>
          <button type="button" onClick={handleClose} disabled={Boolean(pendingRecipeId)} aria-label="Close modal" className="min-h-11 min-w-11 rounded-full border border-slate-200 p-3 text-slate-500 transition hover:bg-slate-50 disabled:opacity-50">
            <Close className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 flex flex-wrap gap-2">
          {AUDIENCE_OPTIONS.map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => onAudienceChange?.(option)}
              disabled={Boolean(pendingRecipeId)}
              aria-pressed={audience === option}
              className={`rounded-full px-3 py-2 text-xs font-semibold transition ${
                audience === option
                  ? 'bg-[var(--pm-accent)] text-white'
                  : 'border border-slate-200 bg-white text-slate-600'
              }`}
            >
              {getMealAudienceLabel(option)}
            </button>
          ))}
        </div>

        <div className="mt-5 grid grid-cols-2 gap-2" aria-label="Meal entry options">
          {[['recipe', 'Choose recipe'], ['name', 'Type meal name']].map(([mode, title]) => (
            <button
              key={mode}
              type="button"
              aria-pressed={entryMode === mode}
              disabled={Boolean(pendingRecipeId)}
              onClick={() => { setEntryMode(mode); setPickError(''); }}
              className={`min-h-11 rounded-2xl border px-3 py-3 text-sm font-semibold disabled:opacity-60 ${entryMode === mode ? 'border-[var(--pm-accent)] bg-[var(--pm-accent-soft)] text-[var(--pm-accent-strong)]' : 'border-slate-200 bg-white text-slate-600'}`}
            >
              {title}
            </button>
          ))}
        </div>

        {pickError ? <p role="alert" className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{pickError}</p> : null}

        {entryMode === 'name' ? (
          <form onSubmit={handleNameSubmit} className="mt-5">
            <label htmlFor="planned-meal-name" className="block text-sm font-semibold text-slate-800">Meal name</label>
            <input
              id="planned-meal-name"
              value={mealName}
              onChange={(event) => setMealName(event.target.value)}
              maxLength={MEAL_NAME_MAX_LENGTH}
              required
              autoFocus
              disabled={Boolean(pendingRecipeId)}
              aria-describedby="planned-meal-name-hint"
              placeholder="e.g. Roast chicken or dinner out"
              className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-base"
            />
            <p id="planned-meal-name-hint" className="mt-3 text-sm leading-6 text-slate-500">
              No recipe needed. The name is saved in your recipe library, so you can add details later. Ingredients will appear in your grocery draft once you add them.
            </p>
            <button type="submit" disabled={!mealName.trim() || Boolean(pendingRecipeId)} className="pm-toolbar-primary mt-5 min-h-11 w-full rounded-2xl px-4 py-3 text-sm font-semibold text-white disabled:opacity-60">
              {pendingRecipeId ? 'Adding meal…' : 'Add to plan'}
            </button>
          </form>
        ) : (
          <>
        <div className="mt-5">
          <p className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">Recipe types to show</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setSelectedMealFilters([])}
              className={`rounded-full px-3 py-2 text-xs font-semibold transition ${
                selectedMealFilters.length === 0
                  ? 'bg-[var(--pm-accent)] text-white'
                  : 'border border-slate-200 bg-white text-slate-600'
              }`}
            >
              All
            </button>
            {SLOT_ORDER.map((filterSlot) => (
              <button
                key={filterSlot}
                type="button"
                onClick={() => toggleMealFilter(filterSlot)}
                className={`rounded-full px-3 py-2 text-xs font-semibold transition ${
                  selectedMealFilters.includes(filterSlot)
                    ? 'bg-[var(--pm-accent)] text-white'
                    : 'border border-slate-200 bg-white text-slate-600'
                }`}
              >
                {getMealSlotLabel(filterSlot)}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs text-slate-500">
            {selectedMealFilters.length === 0
              ? 'Showing recipes from every meal type.'
              : `Showing ${selectedMealFilters.map((value) => getMealSlotLabel(value).toLowerCase()).join(', ')} recipes.`}
          </p>
        </div>

        <div className="mt-5">
          <label className="relative block">
            <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="pm-input w-full rounded-2xl py-3 pl-11 pr-4 text-sm"
              placeholder={`Search ${getMealSlotLabel(slot).toLowerCase()} recipes`}
            />
          </label>
          <p className="mt-2 text-xs text-slate-500">
            {filteredRecipes.length} recipe{filteredRecipes.length === 1 ? '' : 's'} available
            {deferredSearch.trim() ? ` for "${deferredSearch.trim()}"` : ''}.
          </p>
        </div>

        {filteredRecipes.length > 0 ? (
          <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {visibleRecipes.map((recipe) => {
              const isPicking = pendingRecipeId === recipe.id;
              const isLocked = Boolean(pendingRecipeId);
              return (
                <button
                  key={recipe.id}
                  type="button"
                  onClick={() => void handlePick(recipe)}
                  disabled={isLocked}
                  className={`rounded-[24px] border border-slate-200 bg-white px-4 py-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-[var(--pm-accent)] hover:shadow-[0_20px_40px_rgba(15,23,42,0.12)] disabled:cursor-not-allowed disabled:opacity-60 ${isPicking ? 'border-[var(--pm-accent)] ring-2 ring-[var(--pm-accent)]/15' : ''}`}
                >
                  <div className="flex flex-wrap gap-2 text-[11px] font-semibold text-slate-500">
                    <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1">
                      {getMealSlotLabel(recipe.mealSlot)}
                    </span>
                    {recipe.sourcePdf ? (
                      <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1">{recipe.sourcePdf}</span>
                    ) : null}
                    {recipe.suggestedDay ? (
                      <span className="rounded-full border border-[var(--pm-accent)]/20 bg-[var(--pm-accent-soft)] px-2.5 py-1 text-[var(--pm-accent-strong)]">
                        Suggested {recipe.suggestedDay.toUpperCase()}
                      </span>
                    ) : null}
                  </div>
                  <h4 className="mt-3 break-words text-base font-semibold text-slate-950">{recipe.name}</h4>
                  <p className="mt-2 text-sm text-slate-500">{isNameOnlyMeal(recipe) ? 'Recipe can be added later' : summarizeRecipeIngredients(recipe, 4)}</p>
                  <div className="mt-3 flex flex-wrap gap-2 text-[11px]">
                    {recipe.estimatedKcal ? (
                      <span className="rounded-full bg-amber-50 px-2.5 py-1 font-semibold text-amber-700">{recipe.estimatedKcal} kcal</span>
                    ) : null}
                    {recipe.yieldMode === 'batch' && recipe.batchYieldPortions ? (
                      <span className="rounded-full bg-sky-50 px-2.5 py-1 font-semibold text-sky-700">
                        Batch {recipe.batchYieldPortions} portions
                      </span>
                    ) : null}
                    <span className="rounded-full bg-slate-100 px-2.5 py-1 font-semibold text-slate-600">
                      {(recipe.ingredients || []).length} ingredients
                    </span>
                    {isPicking ? (
                      <span className="rounded-full bg-emerald-50 px-2.5 py-1 font-semibold text-emerald-700">
                        Adding...
                      </span>
                    ) : null}
                  </div>
                </button>
              );
            })}
            {filteredRecipes.length > visibleRecipes.length ? (
              <button
                type="button"
                onClick={() => setVisibleCount((previous) => previous + PICKER_INITIAL_COUNT)}
                className="pm-subtle-button flex min-h-[220px] items-center justify-center rounded-[24px] border-dashed px-4 py-4 text-sm font-semibold"
              >
                Show {Math.min(PICKER_INITIAL_COUNT, filteredRecipes.length - visibleRecipes.length)} more recipes
              </button>
            ) : null}
          </div>
        ) : (
          <div className="mt-5 rounded-[24px] border border-slate-200 bg-slate-50 px-4 py-5 text-sm text-slate-600">
            No recipes match the selected meal-type filters and search.
          </div>
        )}
          </>
        )}
      </div>
    </ModalShell>
  );
}
