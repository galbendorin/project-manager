import React, { useEffect, useMemo, useState } from 'react';
import {
  formatIngredientQuantity,
  getAudienceServingMultiplier,
  getMealAudienceLabel,
  getMealSlotLabel,
  getRecipeYieldModeLabel,
} from '../../utils/mealPlanner';
import { isNameOnlyMeal } from '../../utils/mealNamePlanning';
import { Calendar, Close, Copy, Edit, ModalShell, Trash } from './MealPlannerPrimitives';
import {
  AUDIENCE_OPTIONS,
  getAudiencePillClasses,
  getIngredientDisplayKcal,
} from './mealPlannerViewHelpers';

export function RecipeDetailModal({
  context,
  onClose,
  onDeleteRecipe,
  onDuplicateRecipe,
  onEditRecipe,
  onOpenPicker,
  onRemoveFromDay,
  onSaveEntryDetails,
}) {
  const recipe = context?.recipe;
  const canEditEntry = context?.canEditEntry !== false;
  const sharedEntryOwnerLabel = context?.entryOwnerLabel || 'Shared';
  const audienceDefaultMultipliers = useMemo(() => ({
    all: getAudienceServingMultiplier({
      audience: 'all',
      adultCount: context?.adultCount ?? 1,
      kidCount: context?.kidCount ?? 0,
    }),
    adults: getAudienceServingMultiplier({
      audience: 'adults',
      adultCount: context?.adultCount ?? 1,
      kidCount: context?.kidCount ?? 0,
    }),
    kids: getAudienceServingMultiplier({
      audience: 'kids',
      adultCount: context?.adultCount ?? 1,
      kidCount: context?.kidCount ?? 0,
    }),
  }), [context?.adultCount, context?.kidCount]);
  const getDefaultMultiplierForAudience = (nextAudience) => (
    audienceDefaultMultipliers[nextAudience] ?? audienceDefaultMultipliers.all
  );
  const [audience, setAudience] = useState(context?.entry?.audience || 'all');
  const [servingMultiplier, setServingMultiplier] = useState(
    context?.entry?.servingMultiplier ?? getDefaultMultiplierForAudience(context?.entry?.audience || 'all')
  );

  useEffect(() => {
    const entryAudience = context?.entry?.audience || 'all';
    const defaultMultiplierForEntryAudience = audienceDefaultMultipliers[entryAudience] ?? audienceDefaultMultipliers.all;
    setServingMultiplier(context?.entry?.servingMultiplier ?? defaultMultiplierForEntryAudience);
    setAudience(context?.entry?.audience || 'all');
  }, [audienceDefaultMultipliers, context?.entry?.audience, context?.entry?.servingMultiplier, context?.recipe?.id]);

  if (!recipe) return null;

  const audienceDefaultMultiplier = getDefaultMultiplierForAudience(audience);

  return (
    <ModalShell onClose={onClose} wide>
      <div className="p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap gap-2 text-[11px] font-semibold text-slate-500">
              <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1">{getMealSlotLabel(recipe.mealSlot)}</span>
              {recipe.sourcePdf ? (
                <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1">{recipe.sourcePdf}</span>
              ) : null}
              {recipe.yieldMode === 'batch' && recipe.batchYieldPortions ? (
                <span className="rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 text-sky-700">
                  Batch {recipe.batchYieldPortions} portions
                </span>
              ) : null}
              {context?.entry ? (
                <span className={`rounded-full px-2.5 py-1 ${getAudiencePillClasses(audience)}`}>
                  {getMealAudienceLabel(audience)}
                </span>
              ) : null}
              {context?.entry && !canEditEntry ? (
                <span className="rounded-full border border-slate-200 bg-slate-100 px-2.5 py-1 text-slate-600">
                  {sharedEntryOwnerLabel}&apos;s plan
                </span>
              ) : null}
              {recipe.suggestedDay ? (
                <span className="rounded-full border border-[var(--pm-accent)]/20 bg-[var(--pm-accent-soft)] px-2.5 py-1 text-[var(--pm-accent-strong)]">
                  Suggested {recipe.suggestedDay.toUpperCase()}
                </span>
              ) : null}
            </div>
            <h3 className="mt-3 break-words text-3xl font-bold tracking-[-0.05em] text-slate-950">{recipe.name}</h3>
            {isNameOnlyMeal(recipe) ? <p className="mt-2 text-sm text-slate-500">Meal name saved. Add the recipe whenever you are ready.</p> : null}
            {recipe.estimatedKcal ? (
              <p className="mt-2 text-sm text-slate-500">{recipe.estimatedKcal} kcal</p>
            ) : null}
          </div>
          <button type="button" onClick={onClose} aria-label="Close modal" className="rounded-full border border-slate-200 p-2 text-slate-500 transition hover:bg-slate-50">
            <Close className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_320px]">
          <div>
            <div className="rounded-[26px] border border-slate-200 bg-slate-50/80 p-5">
              <h4 className="text-sm font-semibold uppercase tracking-[0.22em] text-slate-500">Ingredients</h4>
              {(recipe.ingredients || []).length === 0 ? (
                <p className="mt-3 text-sm leading-6 text-slate-600">No ingredients added yet. Add them to include this meal in your grocery draft.</p>
              ) : null}
              <div className="mt-4 space-y-2.5">
                {(recipe.ingredients || []).map((ingredient) => (
                  <div key={`${recipe.id}-${ingredient.rawText}`} className="flex items-center justify-between gap-3 rounded-2xl bg-white px-3 py-2 shadow-sm">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-900">{ingredient.ingredientName || ingredient.rawText}</p>
                      {ingredient.notes ? (
                        <p className="mt-1 text-xs text-slate-500">{ingredient.notes}</p>
                      ) : null}
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="text-sm font-semibold text-slate-500">
                        {ingredient.quantityValue !== null ? `${formatIngredientQuantity(ingredient.quantityValue)} ${ingredient.quantityUnit}`.trim() : ingredient.rawText}
                      </div>
                      {Number.isFinite(getIngredientDisplayKcal(ingredient)) ? (
                        <div className="mt-1 text-xs font-semibold text-amber-700">
                          {Math.round(getIngredientDisplayKcal(ingredient))} kcal
                        </div>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="mt-5 rounded-[26px] border border-slate-200 bg-white p-5 shadow-sm">
              <h4 className="text-sm font-semibold uppercase tracking-[0.22em] text-slate-500">How to make</h4>
              <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-slate-700">
                {recipe.howToMake || 'No method saved yet.'}
              </p>
            </div>

            <div className="mt-5 rounded-[26px] border border-slate-200 bg-white p-5 shadow-sm">
              <h4 className="text-sm font-semibold uppercase tracking-[0.22em] text-slate-500">Recipe scaling</h4>
              <p className="mt-3 text-sm leading-6 text-slate-700">
                {recipe.yieldMode === 'batch' && recipe.batchYieldPortions
                  ? `Batch recipe: one cook makes ${recipe.batchYieldPortions} portion${recipe.batchYieldPortions === 1 ? '' : 's'}, and the planner reuses leftovers later in the same week before adding more groceries.`
                  : `${getRecipeYieldModeLabel(recipe.yieldMode)}: ingredient quantities scale directly with the serving multiplier for this meal.`}
              </p>
            </div>
          </div>

          <div className="space-y-4">
            <div className="rounded-[26px] border border-slate-200 bg-white p-5 shadow-sm">
              <h4 className="text-sm font-semibold uppercase tracking-[0.22em] text-slate-500">Actions</h4>
              {context?.entry && !canEditEntry ? (
                <div className="mt-4 rounded-2xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-700">
                  This meal slot belongs to {sharedEntryOwnerLabel}. You can edit the shared recipe here, but changes to this calendar slot still need to be made from their plan or by adding it to yours.
                </div>
              ) : null}
              <div className="mt-4 space-y-2">
                <button type="button" onClick={() => onEditRecipe(recipe)} className="pm-subtle-button flex w-full items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold">
                  <Edit className="h-4 w-4" />
                  {isNameOnlyMeal(recipe) ? 'Add recipe details' : 'Edit recipe'}
                </button>
                <button type="button" onClick={() => onDuplicateRecipe(recipe)} className="pm-subtle-button flex w-full items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold">
                  <Copy className="h-4 w-4" />
                  Duplicate recipe
                </button>
                {context?.entry && canEditEntry ? (
                  <>
                    <button type="button" onClick={onOpenPicker} className="pm-subtle-button flex w-full items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold">
                      <Calendar className="h-4 w-4" />
                      Change recipe for this slot
                    </button>
                    <button type="button" onClick={onRemoveFromDay} className="flex w-full items-center justify-center gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700 transition hover:bg-rose-100">
                      <Trash className="h-4 w-4" />
                      Remove from this day
                    </button>
                  </>
                ) : null}
                <button type="button" onClick={() => onDeleteRecipe(recipe)} className="flex w-full items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50">
                  <Trash className="h-4 w-4" />
                  Delete recipe
                </button>
              </div>
            </div>

            {context?.entry && canEditEntry ? (
              <div className="rounded-[26px] border border-slate-200 bg-white p-5 shadow-sm">
                <h4 className="text-sm font-semibold uppercase tracking-[0.22em] text-slate-500">Meal details</h4>
                <p className="mt-2 text-sm text-slate-500">Choose who this meal is for and optionally override the default serving multiplier.</p>
                <label className="mt-4 block">
                  <span className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">Audience</span>
                  <select
                    value={audience}
                    onChange={(event) => {
                      const nextAudience = event.target.value;
                      const previousDefault = getDefaultMultiplierForAudience(audience);
                      setAudience(nextAudience);
                      setServingMultiplier((previous) => {
                        const numericPrevious = Number(previous);
                        return Number.isFinite(numericPrevious) && numericPrevious !== previousDefault
                          ? previous
                          : getDefaultMultiplierForAudience(nextAudience);
                      });
                    }}
                    className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm"
                  >
                    {AUDIENCE_OPTIONS.map((option) => (
                      <option key={option} value={option}>{getMealAudienceLabel(option)}</option>
                    ))}
                  </select>
                </label>
                <h4 className="mt-4 text-sm font-semibold uppercase tracking-[0.22em] text-slate-500">Serving multiplier</h4>
                <p className="mt-2 text-sm text-slate-500">
                  Leave it aligned to the audience default, or override it for this one meal.
                  <span className="mt-1 block font-semibold text-slate-700">Default for {getMealAudienceLabel(audience).toLowerCase()}: {audienceDefaultMultiplier}x</span>
                </p>
                <input
                  type="number"
                  min="0.5"
                  step="0.5"
                  value={servingMultiplier}
                  onChange={(event) => setServingMultiplier(event.target.value)}
                  className="pm-input mt-4 w-full rounded-2xl px-4 py-3 text-sm"
                />
                <button
                  type="button"
                  onClick={() => onSaveEntryDetails({
                    audience,
                    servingMultiplier: (() => {
                      const numericMultiplier = Number(servingMultiplier);
                      return Number.isFinite(numericMultiplier) && numericMultiplier !== audienceDefaultMultiplier
                        ? numericMultiplier
                        : null;
                    })(),
                  })}
                  className="pm-toolbar-primary mt-4 w-full rounded-2xl px-4 py-3 text-sm font-semibold text-white"
                >
                  Save meal details
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </ModalShell>
  );
}
