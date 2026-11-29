import React, { useEffect, useRef, useState } from 'react';
import { getMealSlotLabel, parsePastedRecipeText } from '../../utils/mealPlanner';
import { generateAiContent } from '../../utils/aiClient';
import { Close, ModalShell, Plus, Trash } from './MealPlannerPrimitives';
import {
  INGREDIENT_UNIT_SUGGESTIONS,
  RECIPE_AI_CLEANUP_PROMPT,
  RECIPE_AI_CLEANUP_SYSTEM_PROMPT,
  SLOT_ORDER,
  buildRecipeAiCleanupUserMessage,
  buildRecipeFormModalStart,
  clearNewRecipeDraft,
  compileIngredientRow,
  createIngredientFormLine,
  estimateFormNutritionPerServing,
  fetchRecipeCalorieEstimate,
  getIngredientDisplayKcal,
  getKcalSourceBadgeLabel,
  writeNewRecipeDraft,
} from './mealPlannerViewHelpers';

export function RecipeFormModal({ initialState, onClose, onSave, saving, aiCleanupConfig, currentUserId }) {
  const initialModalStateRef = useRef(null);
  if (!initialModalStateRef.current) {
    initialModalStateRef.current = buildRecipeFormModalStart(initialState, currentUserId);
  }

  const [form, setForm] = useState(initialModalStateRef.current.formState);
  const [quickPasteText, setQuickPasteText] = useState(initialModalStateRef.current.quickPasteText);
  const [quickPasteOpen, setQuickPasteOpen] = useState(!initialState?.id);
  const [quickPasteMessage, setQuickPasteMessage] = useState(initialModalStateRef.current.quickPasteMessage);
  const [draftRestored, setDraftRestored] = useState(initialModalStateRef.current.draftRestored);
  const [aiCleanupLoading, setAiCleanupLoading] = useState(false);
  const [estimateState, setEstimateState] = useState({
    loading: false,
    error: '',
    result: null,
  });

  const clearEstimateFeedback = () => {
    setEstimateState((previous) => (
      previous.loading || (!previous.error && !previous.result)
        ? previous
        : { loading: false, error: '', result: null }
    ));
  };

  useEffect(() => {
    const nextStart = buildRecipeFormModalStart(initialState, currentUserId);
    setForm(nextStart.formState);
    setQuickPasteText(nextStart.quickPasteText);
    setQuickPasteOpen(!initialState?.id);
    setQuickPasteMessage(nextStart.quickPasteMessage);
    setDraftRestored(nextStart.draftRestored);
    setEstimateState({
      loading: false,
      error: '',
      result: null,
    });
    setAiCleanupLoading(false);
  }, [initialState, currentUserId]);

  useEffect(() => {
    if (form.id) return;
    writeNewRecipeDraft({
      formState: form,
      quickPasteText,
      quickPasteMessage,
      currentUserId,
    });
  }, [form, quickPasteText, quickPasteMessage, currentUserId]);

  const handleIngredientChange = (index, key, value) => {
    clearEstimateFeedback();
    setForm((previous) => ({
      ...previous,
      ingredientLines: previous.ingredientLines.map((line, lineIndex) => (
        lineIndex === index ? {
          ...line,
          [key]: value,
          ...(key === 'manualKcal'
            ? { kcalSource: value === '' ? (line.estimatedKcal ? line.kcalSource : '') : 'manual' }
            : {}),
          ...(key !== 'manualKcal'
            ? {
              estimatedKcal: ['ingredientName', 'quantityValue', 'quantityUnit', 'notes'].includes(key) ? '' : line.estimatedKcal,
              kcalSource: ['ingredientName', 'quantityValue', 'quantityUnit', 'notes'].includes(key) && line.manualKcal === '' ? '' : line.kcalSource,
              kcalPer100: ['ingredientName', 'quantityValue', 'quantityUnit', 'notes'].includes(key) ? '' : line.kcalPer100,
              linkedFdcId: ['ingredientName', 'quantityValue', 'quantityUnit', 'notes'].includes(key) ? '' : line.linkedFdcId,
              matchedFoodLabel: ['ingredientName', 'quantityValue', 'quantityUnit', 'notes'].includes(key) ? '' : line.matchedFoodLabel,
            }
            : {}),
        } : line
      )),
    }));
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    const ingredientLines = form.ingredientLines
      .map(compileIngredientRow)
      .filter((row) => row.rawText);

    try {
      await onSave({
        ...form,
        estimatedKcal: form.estimatedKcal === '' ? null : Number(form.estimatedKcal),
        estimatedProteinG: form.estimatedProteinG === '' ? null : Number(form.estimatedProteinG),
        estimatedCarbsG: form.estimatedCarbsG === '' ? null : Number(form.estimatedCarbsG),
        estimatedFiberG: form.estimatedFiberG === '' ? null : Number(form.estimatedFiberG),
        batchYieldPortions: form.yieldMode === 'batch' && form.batchYieldPortions !== ''
          ? Number(form.batchYieldPortions)
          : null,
        ingredientLines,
        ingredientsRaw: ingredientLines.map((line) => line.rawText).join(', '),
      });
      if (!form.id) {
        clearNewRecipeDraft(currentUserId);
      }
    } catch {
      // Error banner already set in the data hook.
    }
  };

  const applyCalorieEstimate = async (targetForm = form, { replaceForm = false } = {}) => {
    const compiledRows = targetForm.ingredientLines.map(compileIngredientRow);
    const estimationIndexes = [];
    const ingredientLines = compiledRows.filter((row, index) => {
      const canEstimate = row.ingredientName && row.quantityValue !== null && Number.isFinite(row.quantityValue);
      if (canEstimate) estimationIndexes.push(index);
      return canEstimate;
    });

    if (ingredientLines.length === 0) {
      if (replaceForm) {
        setForm(targetForm);
      }
      setEstimateState({
        loading: false,
        error: 'Add ingredient names and quantities before estimating calories.',
        result: null,
      });
      return null;
    }

    setEstimateState({
      loading: true,
      error: '',
      result: null,
    });

    try {
      const result = await fetchRecipeCalorieEstimate({
        ingredientLines,
        yieldMode: targetForm.yieldMode,
        batchYieldPortions: targetForm.yieldMode === 'batch' && targetForm.batchYieldPortions !== ''
          ? Number(targetForm.batchYieldPortions)
          : null,
      });

      const ingredientResultByFormIndex = new Map();
      estimationIndexes.forEach((formIndex, resultIndex) => {
        ingredientResultByFormIndex.set(formIndex, result.ingredientResults?.[resultIndex]);
      });

      setForm((previous) => {
        const baseForm = replaceForm ? targetForm : previous;
        return {
          ...baseForm,
          ingredientLines: baseForm.ingredientLines.map((line, index) => {
            const ingredientResult = ingredientResultByFormIndex.get(index);
            if (!ingredientResult) return line;
            const hasManualKcal = line.manualKcal !== '' && line.manualKcal !== null && line.manualKcal !== undefined;
            return {
              ...line,
              estimatedKcal: ingredientResult.estimatedKcal ?? '',
              kcalSource: hasManualKcal
                ? 'manual'
                : (ingredientResult.lookupSource || ''),
              kcalPer100: ingredientResult.kcalPer100 ?? '',
              linkedFdcId: ingredientResult.matchedFood?.fdcId ?? '',
              matchedFoodLabel: ingredientResult.matchedFood?.description || '',
            };
          }),
          ...(result.perServingKcal !== null ? { estimatedKcal: String(result.perServingKcal) } : {}),
          ...estimateFormNutritionPerServing(baseForm),
        };
      });

      setEstimateState({
        loading: false,
        error: '',
        result,
      });
      return result;
    } catch (error) {
      if (replaceForm) {
        setForm(targetForm);
      }
      setEstimateState({
        loading: false,
        error: error?.message || 'Unable to estimate calories right now.',
        result: null,
      });
      return null;
    }
  };

  const handleEstimateCalories = async () => {
    await applyCalorieEstimate(form);
  };

  const handleQuickPasteRecipe = async () => {
    const rawText = quickPasteText.trim();
    if (!rawText) return;

    const parsed = parsePastedRecipeText(rawText, form.mealSlot);
    const parsedIngredientLines = parsed.ingredientLines.map(createIngredientFormLine);
    const nextForm = {
      ...form,
      name: parsed.name || form.name,
      mealSlot: parsed.mealSlot || form.mealSlot,
      sourcePdf: parsed.sourcePdf || form.sourcePdf,
      suggestedDay: parsed.suggestedDay || form.suggestedDay,
      estimatedKcal: parsed.estimatedKcal || form.estimatedKcal,
      estimatedProteinG: parsed.estimatedProteinG || form.estimatedProteinG,
      estimatedCarbsG: parsed.estimatedCarbsG || form.estimatedCarbsG,
      estimatedFiberG: parsed.estimatedFiberG || form.estimatedFiberG,
      imageRef: parsed.imageRef || form.imageRef,
      howToMake: parsed.howToMake || form.howToMake,
      yieldMode: parsed.yieldMode || form.yieldMode,
      batchYieldPortions: parsed.yieldMode === 'batch'
        ? parsed.batchYieldPortions
        : form.batchYieldPortions,
      ingredientLines: parsedIngredientLines.length > 0 ? parsedIngredientLines : form.ingredientLines,
    };

    const parsedMessage = parsed.warnings.length > 0
      ? `Parsed ${parsedIngredientLines.length} ingredient${parsedIngredientLines.length === 1 ? '' : 's'} with ${parsed.warnings.length} thing${parsed.warnings.length === 1 ? '' : 's'} to review.`
      : `Parsed ${parsedIngredientLines.length} ingredient${parsedIngredientLines.length === 1 ? '' : 's'}. Review, adjust if needed, then save.`;
    setQuickPasteMessage(parsedMessage);
    setDraftRestored(false);
    writeNewRecipeDraft({
      formState: nextForm,
      quickPasteText: rawText,
      quickPasteMessage: parsedMessage,
      currentUserId,
    });

    const result = await applyCalorieEstimate(nextForm, { replaceForm: true });
    if (result) {
      setQuickPasteMessage(`${parsedMessage} Calories checked against ${result.resolvedIngredientCount}/${result.totalIngredients} matched ingredient${result.totalIngredients === 1 ? '' : 's'}.`);
    }
  };

  const handleAiCleanupRecipe = async () => {
    const rawText = quickPasteText.trim();
    if (!rawText) {
      setQuickPasteMessage('Paste the recipe text first, then use AI cleanup.');
      return;
    }

    if (!aiCleanupConfig?.available) {
      setQuickPasteMessage('AI cleanup is unavailable. Use Copy AI cleanup prompt or configure AI Settings.');
      return;
    }

    setAiCleanupLoading(true);
    setQuickPasteMessage('Cleaning recipe with AI...');

    try {
      const result = await generateAiContent({
        provider: aiCleanupConfig.provider,
        apiKey: aiCleanupConfig.apiKey,
        model: aiCleanupConfig.model,
        usePlatformKey: aiCleanupConfig.usePlatformKey,
        systemPrompt: RECIPE_AI_CLEANUP_SYSTEM_PROMPT,
        userMessage: buildRecipeAiCleanupUserMessage(rawText),
        maxTokens: 1800,
      });

      if (!result.ok || !String(result.text || '').trim()) {
        setQuickPasteMessage(result.error || 'AI cleanup could not return a usable recipe. Your pasted text was kept.');
        return;
      }

      const cleanedText = String(result.text || '').trim();
      const parsed = parsePastedRecipeText(cleanedText, form.mealSlot);
      if (parsed.ingredientLines.length === 0 && !parsed.name) {
        setQuickPasteMessage('AI cleanup returned an unexpected format. Your pasted text was kept.');
        return;
      }

      const parsedIngredientLines = parsed.ingredientLines.map(createIngredientFormLine);
      const nextForm = {
        ...form,
        name: parsed.name || form.name,
        mealSlot: parsed.mealSlot || form.mealSlot,
        sourcePdf: parsed.sourcePdf || form.sourcePdf || 'AI cleaned',
        suggestedDay: parsed.suggestedDay || form.suggestedDay,
        estimatedKcal: parsed.estimatedKcal || form.estimatedKcal,
        estimatedProteinG: parsed.estimatedProteinG || form.estimatedProteinG,
        estimatedCarbsG: parsed.estimatedCarbsG || form.estimatedCarbsG,
        estimatedFiberG: parsed.estimatedFiberG || form.estimatedFiberG,
        imageRef: parsed.imageRef || form.imageRef,
        howToMake: parsed.howToMake || form.howToMake,
        yieldMode: parsed.yieldMode || form.yieldMode,
        batchYieldPortions: parsed.yieldMode === 'batch'
          ? parsed.batchYieldPortions
          : form.batchYieldPortions,
        ingredientLines: parsedIngredientLines.length > 0 ? parsedIngredientLines : form.ingredientLines,
      };

      const cleanupMessage = parsed.warnings.length > 0
        ? `AI cleaned the recipe. Review ${parsed.warnings.length} warning${parsed.warnings.length === 1 ? '' : 's'} before saving.`
        : 'AI cleaned the recipe. Review before saving.';

      setQuickPasteText(cleanedText);
      setQuickPasteMessage(cleanupMessage);
      setDraftRestored(false);
      writeNewRecipeDraft({
        formState: nextForm,
        quickPasteText: cleanedText,
        quickPasteMessage: cleanupMessage,
        currentUserId,
      });

      const estimateResult = await applyCalorieEstimate(nextForm, { replaceForm: true });
      if (estimateResult) {
        setQuickPasteMessage(`${cleanupMessage} Calories checked against ${estimateResult.resolvedIngredientCount}/${estimateResult.totalIngredients} matched ingredient${estimateResult.totalIngredients === 1 ? '' : 's'}.`);
      }
    } catch {
      setQuickPasteMessage('AI cleanup could not finish. Your pasted text was kept.');
    } finally {
      setAiCleanupLoading(false);
    }
  };

  const handleCopyAiCleanupPrompt = async () => {
    try {
      await navigator.clipboard.writeText(RECIPE_AI_CLEANUP_PROMPT);
      setQuickPasteMessage('AI cleanup prompt copied. Paste it into ChatGPT, Claude, or Gemini with the recipe, then paste the cleaned result back here.');
    } catch {
      setQuickPasteMessage('Could not copy the AI prompt automatically. I can still share the prompt text with you.');
    }
  };

  const handleDiscardDraft = () => {
    clearNewRecipeDraft(currentUserId);
    setForm(initialState);
    setQuickPasteText('');
    setQuickPasteMessage('');
    setDraftRestored(false);
    clearEstimateFeedback();
  };

  const canEstimateCalories = form.ingredientLines.some((line) => (
    String(line.ingredientName || '').trim()
    && String(line.quantityValue || '').trim()
  ));
  const ingredientTotalKcal = form.ingredientLines.reduce((sum, ingredient) => {
    const next = getIngredientDisplayKcal(ingredient);
    return sum + (Number.isFinite(next) ? next : 0);
  }, 0);
  const ingredientKcalCount = form.ingredientLines.filter((ingredient) => Number.isFinite(getIngredientDisplayKcal(ingredient))).length;
  const ingredientDerivedPerServing = form.yieldMode === 'batch'
    ? (
      form.batchYieldPortions !== ''
      && Number(form.batchYieldPortions) > 0
        ? Math.round((ingredientTotalKcal / Number(form.batchYieldPortions)) * 10) / 10
        : null
    )
    : Math.round(ingredientTotalKcal * 10) / 10;

  return (
    <ModalShell onClose={onClose} wide>
      <form onSubmit={handleSubmit} className="p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="pm-kicker">{form.id ? 'Edit recipe' : 'New recipe'}</p>
            <h3 className="mt-2 text-2xl font-bold tracking-[-0.04em] text-slate-950">
              {form.id ? 'Update recipe' : 'Create recipe'}
            </h3>
          </div>
          <button type="button" onClick={onClose} aria-label="Close modal" className="rounded-full border border-slate-200 p-2 text-slate-500 transition hover:bg-slate-50">
            <Close className="h-4 w-4" />
          </button>
        </div>

        {draftRestored && !form.id ? (
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-[22px] border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            <span className="font-semibold">Unsaved recipe draft restored.</span>
            <button
              type="button"
              onClick={handleDiscardDraft}
              className="rounded-full border border-amber-200 bg-white px-3 py-1.5 text-xs font-semibold text-amber-800 transition hover:bg-amber-100"
            >
              Discard draft
            </button>
          </div>
        ) : null}

        <div className="mt-5 rounded-[26px] border border-sky-100 bg-sky-50/70 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="pm-kicker text-sky-700">Quick paste</p>
              <p className="mt-1 text-sm font-semibold text-slate-800">Paste a recipe from anywhere and let the app fill the form.</p>
              <p className="mt-1 text-xs text-slate-500">
                No strict format needed. The app parses locally, then estimates nutrition from saved ingredient memory and lookups.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setQuickPasteOpen((previous) => !previous)}
              className="pm-subtle-button rounded-full px-3 py-2 text-xs font-semibold"
            >
              {quickPasteOpen ? 'Hide paste box' : 'Paste recipe'}
            </button>
          </div>

          {quickPasteOpen ? (
            <div className="mt-4">
              <textarea
                value={quickPasteText}
                onChange={(event) => {
                  setQuickPasteText(event.target.value);
                  setQuickPasteMessage('');
                }}
                rows={7}
                className="pm-input w-full rounded-[24px] px-4 py-3 text-sm"
                placeholder={`Chicken rice bowl
Serves 4
Ingredients:
- chicken breast 600g
- basmati rice 240g
- olive oil 10 ml
Method: cook rice, grill chicken, combine.`}
              />
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleQuickPasteRecipe}
                  disabled={!quickPasteText.trim() || estimateState.loading || aiCleanupLoading}
                  className="pm-toolbar-primary rounded-full px-4 py-2.5 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {estimateState.loading ? 'Parsing and estimating...' : 'Parse and estimate'}
                </button>
                {aiCleanupConfig?.available ? (
                  <button
                    type="button"
                    onClick={handleAiCleanupRecipe}
                    disabled={!quickPasteText.trim() || aiCleanupLoading || estimateState.loading}
                    className="pm-subtle-button rounded-full px-4 py-2.5 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {aiCleanupLoading ? 'Cleaning with AI...' : 'Clean with AI'}
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    setQuickPasteText('');
                    setQuickPasteMessage('');
                  }}
                  className="pm-subtle-button rounded-full px-4 py-2.5 text-xs font-semibold"
                >
                  Clear paste
                </button>
                <button
                  type="button"
                  onClick={handleCopyAiCleanupPrompt}
                  className="pm-subtle-button rounded-full px-4 py-2.5 text-xs font-semibold"
                >
                  Copy AI cleanup prompt
                </button>
                <span className="text-xs text-slate-500">You can still edit every field before saving.</span>
              </div>
              <p className="mt-2 text-xs text-slate-500">
                {aiCleanupConfig?.available
                  ? 'Best for messy web recipes. Recipe text is sent to your configured AI provider only when you press Clean with AI. Review before saving.'
                  : 'AI cleanup is unavailable. Use Copy AI cleanup prompt or configure AI Settings.'}
              </p>
              {quickPasteMessage ? (
                <div className="mt-3 rounded-[18px] border border-sky-200 bg-white/80 px-3 py-2 text-xs font-semibold text-sky-800">
                  {quickPasteMessage}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">Recipe name</span>
            <input
              value={form.name}
              onChange={(event) => setForm((previous) => ({ ...previous, name: event.target.value }))}
              className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm"
              placeholder="Chicken stew with vegetables"
              required
            />
          </label>

          <label className="block">
            <span className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">Meal slot</span>
            <select
              value={form.mealSlot}
              onChange={(event) => setForm((previous) => ({ ...previous, mealSlot: event.target.value }))}
              className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm"
            >
              {SLOT_ORDER.map((slot) => (
                <option key={slot} value={slot}>{getMealSlotLabel(slot)}</option>
              ))}
            </select>
          </label>

          <label className="block">
            <span className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">Source / diet</span>
            <input
              value={form.sourcePdf}
              onChange={(event) => setForm((previous) => ({ ...previous, sourcePdf: event.target.value }))}
              className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm"
              placeholder="Dieta1 or Personal"
            />
          </label>

          <label className="block">
            <span className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">Suggested day</span>
            <select
              value={form.suggestedDay}
              onChange={(event) => setForm((previous) => ({ ...previous, suggestedDay: event.target.value }))}
              className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm"
            >
              <option value="">Any day</option>
              <option value="mon">Monday</option>
              <option value="tue">Tuesday</option>
              <option value="wed">Wednesday</option>
              <option value="thu">Thursday</option>
              <option value="fri">Friday</option>
              <option value="sat">Saturday</option>
              <option value="sun">Sunday</option>
            </select>
          </label>

          <label className="block">
            <span className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">Estimated kcal</span>
            <input
              type="number"
              min="0"
              value={form.estimatedKcal}
              onChange={(event) => setForm((previous) => ({ ...previous, estimatedKcal: event.target.value }))}
              className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm"
              placeholder="450"
            />
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleEstimateCalories}
                disabled={estimateState.loading || !canEstimateCalories}
                className="pm-subtle-button rounded-full px-3 py-2 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-60"
              >
                {estimateState.loading ? 'Estimating...' : 'Estimate from ingredients'}
              </button>
              <span className="text-xs text-slate-500">Fills this field from the ingredient rows below. You can still edit it manually.</span>
            </div>
            {estimateState.error ? (
              <div className="mt-3 rounded-[18px] border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                {estimateState.error}
              </div>
            ) : null}
            {estimateState.result ? (
              <div className="mt-3 rounded-[18px] border border-emerald-200 bg-emerald-50/70 px-3 py-3 text-xs text-slate-700">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-white px-2.5 py-1 font-semibold text-slate-700">
                    Total recipe: {estimateState.result.totalKcal} kcal
                  </span>
                  {estimateState.result.perServingKcal !== null ? (
                    <span className="rounded-full bg-white px-2.5 py-1 font-semibold text-emerald-700">
                      Saved here as {estimateState.result.perServingKcal} kcal per 1 serving
                    </span>
                  ) : null}
                  <span className="rounded-full bg-white px-2.5 py-1 font-semibold text-slate-600">
                    {estimateState.result.resolvedIngredientCount}/{estimateState.result.totalIngredients} ingredients matched
                  </span>
                </div>
                {estimateState.result.warnings?.length ? (
                  <p className="mt-3 text-slate-600">{estimateState.result.warnings.join(' ')}</p>
                ) : null}
                {estimateState.result.unresolvedIngredients?.length ? (
                  <p className="mt-2 text-slate-600">
                    Review: {estimateState.result.unresolvedIngredients.map((item) => item.ingredientName).join(', ')}.
                  </p>
                ) : null}
                <p className="mt-2 text-slate-500">
                  Source: {estimateState.result.source}
                  {estimateState.result.usesDemoKey ? ' using the shared demo key.' : '.'}
                </p>
              </div>
            ) : null}
          </label>

          <div className="sm:col-span-2 rounded-[22px] border border-slate-200 bg-slate-50/70 p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <span className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">Nutrition per serving</span>
                <p className="mt-1 text-xs text-slate-500">Used for daily protein, carbs, and fibre totals. AI cleanup can fill these, and you can edit them.</p>
              </div>
              <button
                type="button"
                onClick={() => setForm((previous) => ({
                  ...previous,
                  ...estimateFormNutritionPerServing(previous),
                }))}
                disabled={!canEstimateCalories}
                className="pm-subtle-button rounded-full px-3 py-2 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-60"
              >
                Estimate macros
              </button>
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              <label className="block">
                <span className="text-[11px] font-semibold uppercase tracking-[0.2em] text-slate-500">Protein g</span>
                <input
                  type="number"
                  min="0"
                  step="0.1"
                  value={form.estimatedProteinG}
                  onChange={(event) => setForm((previous) => ({ ...previous, estimatedProteinG: event.target.value }))}
                  className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm"
                  placeholder="34"
                />
              </label>
              <label className="block">
                <span className="text-[11px] font-semibold uppercase tracking-[0.2em] text-slate-500">Carbs g</span>
                <input
                  type="number"
                  min="0"
                  step="0.1"
                  value={form.estimatedCarbsG}
                  onChange={(event) => setForm((previous) => ({ ...previous, estimatedCarbsG: event.target.value }))}
                  className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm"
                  placeholder="48"
                />
              </label>
              <label className="block">
                <span className="text-[11px] font-semibold uppercase tracking-[0.2em] text-slate-500">Fibre g</span>
                <input
                  type="number"
                  min="0"
                  step="0.1"
                  value={form.estimatedFiberG}
                  onChange={(event) => setForm((previous) => ({ ...previous, estimatedFiberG: event.target.value }))}
                  className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm"
                  placeholder="7"
                />
              </label>
            </div>
          </div>

          <label className="block">
            <span className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">Image ref</span>
            <input
              value={form.imageRef}
              onChange={(event) => setForm((previous) => ({ ...previous, imageRef: event.target.value }))}
              className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm"
              placeholder="D1_R1"
            />
          </label>
        </div>

        <div className="mt-4 rounded-[26px] border border-slate-200 bg-slate-50/70 p-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">Recipe scaling</span>
              <select
                value={form.yieldMode}
                onChange={(event) => {
                  clearEstimateFeedback();
                  setForm((previous) => ({
                    ...previous,
                    yieldMode: event.target.value,
                    batchYieldPortions: event.target.value === 'batch' ? previous.batchYieldPortions : '',
                  }));
                }}
                className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm"
              >
                <option value="flexible">Flexible portions</option>
                <option value="batch">Batch recipe</option>
              </select>
            </label>

            <label className="block">
              <span className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">Batch yields</span>
              <input
                type="number"
                min="0.5"
                step="0.5"
                value={form.yieldMode === 'batch' ? form.batchYieldPortions : ''}
                onChange={(event) => {
                  clearEstimateFeedback();
                  setForm((previous) => ({ ...previous, batchYieldPortions: event.target.value }));
                }}
                className="pm-input mt-2 w-full rounded-2xl px-4 py-3 text-sm disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400"
                placeholder="4 portions"
                disabled={form.yieldMode !== 'batch'}
                required={form.yieldMode === 'batch'}
              />
            </label>
          </div>
          <p className="mt-3 text-sm text-slate-500">
            {form.yieldMode === 'batch'
              ? 'Batch recipes cook once and then reuse leftovers on later days before adding more ingredients to groceries.'
              : 'Flexible recipes scale ingredient quantities directly from the serving multiplier on each planned meal.'}
          </p>
        </div>

        <label className="mt-4 block">
          <span className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">How to make</span>
          <textarea
            value={form.howToMake}
            onChange={(event) => setForm((previous) => ({ ...previous, howToMake: event.target.value }))}
            rows={4}
            className="pm-input mt-2 w-full rounded-3xl px-4 py-3 text-sm"
            placeholder="Short cooking method..."
          />
        </label>

        <div className="mt-5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">Ingredients</p>
              <p className="mt-1 text-sm text-slate-500">Enter one structured line per ingredient. Supported units: {INGREDIENT_UNIT_SUGGESTIONS.join(', ')}.</p>
            </div>
            <button
              type="button"
              onClick={() => {
                clearEstimateFeedback();
                setForm((previous) => ({
                  ...previous,
                  ingredientLines: [...previous.ingredientLines, {
                    ingredientName: '',
                    quantityValue: '',
                    quantityUnit: '',
                    notes: '',
                    estimatedKcal: '',
                    manualKcal: '',
                    kcalSource: '',
                    kcalPer100: '',
                    linkedFdcId: '',
                    matchedFoodLabel: '',
                  }],
                }));
              }}
              className="pm-subtle-button rounded-full px-3 py-2 text-xs font-semibold"
            >
              <span className="inline-flex items-center gap-2">
                <Plus className="h-3.5 w-3.5" />
                Add ingredient
              </span>
            </button>
          </div>

          <div className="mt-3 flex flex-wrap gap-2 text-[11px] text-slate-500">
            {INGREDIENT_UNIT_SUGGESTIONS.map((unit) => (
              <span key={unit} className="rounded-full border border-slate-200 bg-white px-2.5 py-1 font-semibold">
                {unit}
              </span>
            ))}
            {ingredientKcalCount > 0 ? (
              <>
                <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 font-semibold text-amber-700">
                  Ingredient total {Math.round(ingredientTotalKcal)} kcal
                </span>
                {ingredientDerivedPerServing !== null ? (
                  <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-semibold text-emerald-700">
                    {Math.round(ingredientDerivedPerServing)} kcal per serving
                  </span>
                ) : null}
              </>
            ) : null}
          </div>

          <div className="mt-3 space-y-3">
            {form.ingredientLines.map((line, index) => (
              <div key={`ingredient-${index}`} className="rounded-[24px] border border-slate-200 bg-slate-50/70 p-3">
                <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_110px_110px_150px_minmax(0,1.2fr)_auto]">
                  <input
                    value={line.ingredientName}
                    onChange={(event) => handleIngredientChange(index, 'ingredientName', event.target.value)}
                    className="pm-input rounded-2xl px-4 py-3 text-sm"
                    placeholder="Ingredient name"
                  />
                  <input
                    value={line.quantityValue}
                    onChange={(event) => handleIngredientChange(index, 'quantityValue', event.target.value)}
                    className="pm-input rounded-2xl px-4 py-3 text-sm"
                    placeholder="Qty"
                  />
                  <input
                    value={line.quantityUnit}
                    onChange={(event) => handleIngredientChange(index, 'quantityUnit', event.target.value)}
                    className="pm-input rounded-2xl px-4 py-3 text-sm"
                    placeholder="pcs / g / ml"
                    list={`ingredient-unit-suggestions-${index}`}
                  />
                  <datalist id={`ingredient-unit-suggestions-${index}`}>
                    {INGREDIENT_UNIT_SUGGESTIONS.map((unit) => (
                      <option key={unit} value={unit} />
                    ))}
                  </datalist>
                  <input
                    value={line.manualKcal !== '' && line.manualKcal !== null && line.manualKcal !== undefined
                      ? line.manualKcal
                      : (line.estimatedKcal ?? '')}
                    onChange={(event) => handleIngredientChange(index, 'manualKcal', event.target.value)}
                    className="pm-input rounded-2xl px-4 py-3 text-sm"
                    placeholder="kcal"
                    type="number"
                    min="0"
                  />
                  <input
                    value={line.notes}
                    onChange={(event) => handleIngredientChange(index, 'notes', event.target.value)}
                    className="pm-input rounded-2xl px-4 py-3 text-sm"
                    placeholder="Notes (optional)"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      clearEstimateFeedback();
                      setForm((previous) => ({
                        ...previous,
                        ingredientLines: previous.ingredientLines.filter((_, lineIndex) => lineIndex !== index),
                      }));
                    }}
                    className="inline-flex items-center justify-center rounded-full border border-slate-200 bg-white px-3 py-2 text-slate-500 transition hover:bg-slate-100"
                    aria-label="Remove ingredient"
                  >
                    <Trash className="h-4 w-4" />
                  </button>
                </div>
                <div className="mt-2 flex flex-wrap gap-2 text-[11px] text-slate-500">
                  <span className="rounded-full bg-white px-2.5 py-1 font-semibold text-slate-600">
                    Units: pcs, g, ml, tsp, tbsp, cup
                  </span>
                  {Number.isFinite(getIngredientDisplayKcal(line)) ? (
                    <span className="rounded-full bg-amber-50 px-2.5 py-1 font-semibold text-amber-700">
                      {Math.round(getIngredientDisplayKcal(line))} kcal
                    </span>
                  ) : null}
                  {line.manualKcal !== '' && line.manualKcal !== null && line.manualKcal !== undefined ? (
                    <span className="rounded-full bg-emerald-50 px-2.5 py-1 font-semibold text-emerald-700">
                      Manual
                    </span>
                  ) : getKcalSourceBadgeLabel(line.kcalSource) ? (
                    <span className="rounded-full bg-sky-50 px-2.5 py-1 font-semibold text-sky-700">
                      {getKcalSourceBadgeLabel(line.kcalSource)}
                    </span>
                  ) : null}
                  {line.kcalPer100 ? (
                    <span className="rounded-full bg-white px-2.5 py-1 font-semibold text-slate-600">
                      {Math.round(line.kcalPer100)} kcal / 100g
                    </span>
                  ) : null}
                  {line.matchedFoodLabel ? (
                    <span className="rounded-full bg-white px-2.5 py-1 font-semibold text-slate-600">
                      {line.matchedFoodLabel}
                    </span>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-end gap-3">
          <button type="button" onClick={onClose} className="pm-subtle-button rounded-full px-4 py-2.5 text-sm font-semibold">
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="pm-toolbar-primary rounded-full px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60"
          >
            {saving ? 'Saving…' : 'Save recipe'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}
