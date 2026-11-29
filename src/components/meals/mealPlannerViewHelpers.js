import { supabase } from '../../lib/supabase';
import { estimateRecipeNutritionFromStarterCatalog } from '../../utils/mealCalorieCatalog';
import { buildNewRecipeDraftStorageKey } from '../../utils/offlineState';

export const SLOT_ORDER = ['breakfast', 'lunch', 'dinner', 'snack'];
export const AUDIENCE_OPTIONS = ['all', 'adults', 'kids'];
export const INGREDIENT_UNIT_SUGGESTIONS = ['pcs', 'g', 'ml', 'tsp', 'tbsp', 'cup'];
export const MOBILE_LIBRARY_INITIAL_COUNT = 8;
export const DESKTOP_LIBRARY_INITIAL_COUNT = 8;
export const PICKER_INITIAL_COUNT = 18;
export const PERSONAL_DAILY_TARGETS = {
  proteinG: 77,
  fatG: 62,
  carbsG: 233,
  fiberG: 30,
  caloriesFor64KgKcal: 1485,
};
export const RECIPE_AI_CLEANUP_PROMPT = `Convert the recipe below into the exact PM Workspace Meal Planner format.

Return only the cleaned recipe. Do not add commentary, markdown tables, or code fences.

Use this exact top-level order:
Recipe name:
Meal slot: breakfast | lunch | dinner | snack
Suggested day:
Yield portions:
Calories per serving:
Protein per serving:
Carbs per serving:
Fibre per serving:
Ingredients:
- ingredient name | quantity | unit | kcal | notes
Method:

Rules:
- The app expects exactly 5 pipe-separated ingredient fields in this order:
  ingredient name | quantity | unit | kcal | notes
- Correct ingredient examples:
  - ghee | 20 | g | 175 | for sauteing
  - leek | 100 | g | 61 | chopped
  - onion | 100 | g | 40 | chopped
- Do not write kcal: in the ingredient kcal field.
- The 4th field must contain only the ingredient kcal number for the full amount used in the whole recipe.
- The 5th field is only for preparation notes such as chopped, drained, skinless, boneless, or for sauteing.
- Do not put ingredient kcal in notes.
- Do not add a 6th field.
- If calories/protein/carbs/fibre are not provided by the source, estimate them per serving from the ingredient quantities using standard nutrition references.
- Only write unknown for a nutrition field when ingredient quantities are too incomplete to make a reasonable estimate.
- Return nutrition values as numbers with units, for example 520 kcal, 34 g, 48 g, 7 g.
- Use one ingredient per line.
- Use simple units only: pcs, g, ml, tsp, tbsp, cup.
- Put alternatives in notes, not as a second grocery row.
- If a quantity is not clear, leave quantity, unit, and kcal blank rather than inventing.
- Keep the method short and practical.
- If you estimate nutrition, mention the main assumptions briefly in Method after the cooking steps.
- Do not add Suggested day, Ingredients, or any other labels inside Method.

Recipe to clean:
<<<PASTE RECIPE HERE>>>`;
export const RECIPE_AI_CLEANUP_SYSTEM_PROMPT = `You clean messy copied recipe text for PM Workspace Meal Planner.

Return only the cleaned recipe. Do not add commentary, markdown tables, or code fences.

Use this exact top-level order:
Recipe name:
Meal slot:
Suggested day:
Yield portions:
Calories per serving:
Protein per serving:
Carbs per serving:
Fibre per serving:
Ingredients:
- ingredient name | quantity | unit | kcal | notes
Method:

Rules:
- Meal slot must be one of: breakfast, lunch, dinner, snack.
- The app expects exactly 5 pipe-separated ingredient fields in this order:
  ingredient name | quantity | unit | kcal | notes
- Correct ingredient examples:
  - ghee | 20 | g | 175 | for sauteing
  - leek | 100 | g | 61 | chopped
  - onion | 100 | g | 40 | chopped
- Do not write kcal: in the ingredient kcal field.
- The 4th field must contain only the ingredient kcal number for the full amount used in the whole recipe.
- The 5th field is only for preparation notes such as chopped, drained, skinless, boneless, or for sauteing.
- Do not put ingredient kcal in notes.
- Do not add a 6th field.
- If calories/protein/carbs/fibre are not provided by the source, estimate them per serving from the ingredient quantities using standard nutrition references.
- Only write unknown for a nutrition field when ingredient quantities are too incomplete to make a reasonable estimate.
- Return nutrition values as numbers with units, for example 520 kcal, 34 g, 48 g, 7 g.
- Use one ingredient per line.
- Use simple units only: pcs, g, ml, tsp, tbsp, cup.
- Put alternatives in notes, not as a second grocery row.
- If a quantity is not clear, leave quantity, unit, and kcal blank rather than inventing.
- Keep the method short and practical.
- If you estimate nutrition, mention the main assumptions briefly in Method after the cooking steps.
- Do not add Suggested day, Ingredients, or any other labels inside Method.`;

export const buildRecipeAiCleanupUserMessage = (rawRecipeText = '') => (
  `Clean this recipe for PM Workspace Meal Planner:\n\n${rawRecipeText}`
);

export const getAudiencePillClasses = (audience) => {
  if (audience === 'adults') {
    return 'bg-sky-50 text-sky-700';
  }
  if (audience === 'kids') {
    return 'bg-violet-50 text-violet-700';
  }
  return 'bg-emerald-50 text-emerald-700';
};

export const DEFAULT_FORM_STATE = {
  id: '',
  name: '',
  mealSlot: 'breakfast',
  sourcePdf: '',
  suggestedDay: '',
  estimatedKcal: '',
  estimatedProteinG: '',
  estimatedCarbsG: '',
  estimatedFiberG: '',
  imageRef: '',
  howToMake: '',
  ingredientLines: [
    {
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
    },
  ],
  yieldMode: 'flexible',
  batchYieldPortions: '',
  recipeOrigin: 'manual',
  externalId: '',
};

export const LEGACY_NEW_RECIPE_DRAFT_STORAGE_KEY = 'pmworkspace.mealPlanner.newRecipeDraft.v1';

export const compileIngredientRow = (row = {}) => {
  const ingredientName = String(row.ingredientName || '').trim();
  const quantityValue = String(row.quantityValue || '').trim();
  const quantityUnit = String(row.quantityUnit || '').trim();
  const notes = String(row.notes || '').trim();
  const rawText = [ingredientName, quantityValue, quantityUnit].filter(Boolean).join(' ').trim();
  return {
    rawText,
    ingredientName: ingredientName || rawText,
    quantityValue: quantityValue === '' ? null : Number(quantityValue),
    quantityUnit,
    notes,
    estimatedKcal: row.estimatedKcal === '' || row.estimatedKcal === null || row.estimatedKcal === undefined
      ? null
      : Number(row.estimatedKcal),
    manualKcal: row.manualKcal === '' || row.manualKcal === null || row.manualKcal === undefined
      ? null
      : Number(row.manualKcal),
    kcalSource: String(row.kcalSource || '').trim(),
    kcalPer100: row.kcalPer100 === '' || row.kcalPer100 === null || row.kcalPer100 === undefined
      ? null
      : Number(row.kcalPer100),
    linkedFdcId: row.linkedFdcId === '' || row.linkedFdcId === null || row.linkedFdcId === undefined
      ? null
      : Number(row.linkedFdcId),
    matchedFoodLabel: String(row.matchedFoodLabel || '').trim(),
    parseConfidence: ingredientName && quantityValue ? 1 : 0.6,
  };
};

export const createIngredientFormLine = (ingredient = {}) => ({
  ingredientName: ingredient.ingredientName || '',
  quantityValue: ingredient.quantityValue ?? '',
  quantityUnit: ingredient.quantityUnit || '',
  notes: ingredient.notes || '',
  estimatedKcal: ingredient.estimatedKcal ?? '',
  manualKcal: ingredient.manualKcal ?? '',
  kcalSource: ingredient.kcalSource || '',
  kcalPer100: ingredient.kcalPer100 ?? '',
  linkedFdcId: ingredient.linkedFdcId ?? '',
  matchedFoodLabel: ingredient.matchedFoodLabel || '',
});

export const hasRecipeDraftContent = (formState = {}) => {
  const textFields = [
    formState.name,
    formState.sourcePdf,
    formState.suggestedDay,
    formState.estimatedKcal,
    formState.estimatedProteinG,
    formState.estimatedCarbsG,
    formState.estimatedFiberG,
    formState.imageRef,
    formState.howToMake,
    formState.batchYieldPortions,
  ];
  if (textFields.some((value) => String(value || '').trim())) return true;
  return Array.isArray(formState.ingredientLines) && formState.ingredientLines.some((line) => (
    String(line?.ingredientName || '').trim()
    || String(line?.quantityValue || '').trim()
    || String(line?.quantityUnit || '').trim()
    || String(line?.notes || '').trim()
    || String(line?.manualKcal || '').trim()
    || String(line?.estimatedKcal || '').trim()
  ));
};

export const normalizeDraftRecipeFormState = (formState = {}) => ({
  ...DEFAULT_FORM_STATE,
  ...formState,
  id: '',
  recipeOrigin: 'manual',
  ingredientLines: Array.isArray(formState.ingredientLines) && formState.ingredientLines.length > 0
    ? formState.ingredientLines.map(createIngredientFormLine)
    : DEFAULT_FORM_STATE.ingredientLines.map(createIngredientFormLine),
});

export const clearNewRecipeDraft = (currentUserId = '') => {
  if (typeof window === 'undefined') return;
  try {
    const storageKey = buildNewRecipeDraftStorageKey(currentUserId);
    if (storageKey) {
      window.sessionStorage.removeItem(storageKey);
    }
    window.sessionStorage.removeItem(LEGACY_NEW_RECIPE_DRAFT_STORAGE_KEY);
  } catch {
    // Session storage may be unavailable in private or restricted browser modes.
  }
};

export const readNewRecipeDraft = (currentUserId = '') => {
  if (typeof window === 'undefined') return null;
  const storageKey = buildNewRecipeDraftStorageKey(currentUserId);
  if (!storageKey) return null;
  try {
    const rawDraft = window.sessionStorage.getItem(storageKey);
    if (!rawDraft) return null;
    const parsedDraft = JSON.parse(rawDraft);
    const formState = normalizeDraftRecipeFormState(parsedDraft?.formState || {});
    if (!hasRecipeDraftContent(formState)) return null;
    return {
      formState,
      quickPasteText: String(parsedDraft?.quickPasteText || ''),
      quickPasteMessage: String(parsedDraft?.quickPasteMessage || ''),
      savedAt: parsedDraft?.savedAt || null,
    };
  } catch {
    return null;
  }
};

export const writeNewRecipeDraft = ({
  formState,
  quickPasteText = '',
  quickPasteMessage = '',
  currentUserId = '',
} = {}) => {
  if (typeof window === 'undefined') return;
  if (formState?.id) return;
  const storageKey = buildNewRecipeDraftStorageKey(currentUserId);
  if (!storageKey) return;
  if (!hasRecipeDraftContent(formState) && !String(quickPasteText || '').trim()) {
    clearNewRecipeDraft(currentUserId);
    return;
  }
  try {
    window.sessionStorage.setItem(storageKey, JSON.stringify({
      formState: normalizeDraftRecipeFormState(formState),
      quickPasteText,
      quickPasteMessage,
      savedAt: new Date().toISOString(),
    }));
  } catch {
    // Ignore storage quota or restricted-mode failures; the user can still save normally.
  }
};

export const buildRecipeFormModalStart = (initialState = DEFAULT_FORM_STATE, currentUserId = '') => {
  if (initialState?.id) {
    return {
      formState: initialState,
      quickPasteText: '',
      quickPasteMessage: '',
      draftRestored: false,
    };
  }

  const draft = readNewRecipeDraft(currentUserId);
  if (!draft) {
    return {
      formState: initialState,
      quickPasteText: '',
      quickPasteMessage: '',
      draftRestored: false,
    };
  }

  return {
    formState: {
      ...initialState,
      ...draft.formState,
    },
    quickPasteText: draft.quickPasteText,
    quickPasteMessage: draft.quickPasteMessage || 'Unsaved recipe draft restored.',
    draftRestored: true,
  };
};

export const getIngredientDisplayKcal = (ingredient = {}) => {
  const manual = ingredient.manualKcal === '' || ingredient.manualKcal === null || ingredient.manualKcal === undefined
    ? null
    : Number(ingredient.manualKcal);
  if (Number.isFinite(manual)) return manual;
  const estimated = ingredient.estimatedKcal === '' || ingredient.estimatedKcal === null || ingredient.estimatedKcal === undefined
    ? null
    : Number(ingredient.estimatedKcal);
  return Number.isFinite(estimated) ? estimated : null;
};

export const getKcalSourceBadgeLabel = (source = '') => {
  if (source === 'manual') return 'Manual';
  if (source === 'remembered') return 'Saved recipe';
  if (source === 'starter') return 'Starter catalog';
  if (source === 'cached') return 'Saved lookup';
  if (source === 'usda') return 'USDA lookup';
  return '';
};

export const formatMacroTotal = (value) => {
  const next = Number(value);
  if (!Number.isFinite(next)) return '0';
  if (Math.abs(next - Math.round(next)) < 0.05) return String(Math.round(next));
  return next.toFixed(1).replace(/\.0$/, '');
};

export const roundNutritionField = (value) => {
  const next = Number(value);
  if (!Number.isFinite(next)) return '';
  return Math.round(next * 10) / 10;
};

export const createEmptyNutritionTotals = () => ({
  proteinG: 0,
  carbsG: 0,
  fiberG: 0,
});

export const estimateFormNutritionPerServing = (formState = {}) => {
  const ingredientLines = (formState.ingredientLines || []).map(compileIngredientRow);
  const totals = estimateRecipeNutritionFromStarterCatalog({ ingredients: ingredientLines });
  const batchYield = Number(formState.batchYieldPortions);
  const divisor = formState.yieldMode === 'batch' && Number.isFinite(batchYield) && batchYield > 0
    ? batchYield
    : 1;

  return {
    estimatedProteinG: roundNutritionField((totals.proteinG || 0) / divisor),
    estimatedCarbsG: roundNutritionField((totals.carbsG || 0) / divisor),
    estimatedFiberG: roundNutritionField((totals.fiberG || 0) / divisor),
  };
};

export const parsePlannerNumberInput = (value) => {
  const normalized = String(value ?? '').trim().replace(',', '.');
  if (!normalized) return null;
  const next = Number(normalized);
  return Number.isFinite(next) ? Math.max(0, next) : null;
};

export const formatPlannerNumberInput = (value) => {
  const next = Number(value);
  if (!Number.isFinite(next)) return '';
  if (Math.abs(next - Math.round(next)) < 0.001) return String(Math.round(next));
  return String(next);
};

export const formatWeekLabel = (weekDays = []) => {
  if (weekDays.length === 0) return 'This week';
  const start = weekDays[0].date;
  const end = weekDays[weekDays.length - 1].date;
  return `${start.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} - ${end.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`;
};

export const formatCarryoverDayLabel = (dateKey = '') => {
  if (!dateKey) return '';
  const [year, month, day] = String(dateKey).split('-').map(Number);
  if (!year || !month || !day) return '';
  return new Date(year, month - 1, day).toLocaleDateString('en-GB', { weekday: 'short' });
};

export const formatCarryoverTargetDayLabel = (dateKey = '') => {
  if (!dateKey) return '';
  const [year, month, day] = String(dateKey).split('-').map(Number);
  if (!year || !month || !day) return '';
  return new Date(year, month - 1, day).toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
};

export const getDisplayedNutritionMultiplier = (entry, entryUsage) => {
  if (!entry || entry.audience === 'kids') return 0;
  if (entry.entryKind === 'carryover') {
    return entryUsage?.carryoverStatus === 'active'
      ? Number(entryUsage?.carryoverPortions || 0)
      : 0;
  }
  return 1;
};

export const buildRecipeFormState = (recipe) => {
  if (!recipe) return DEFAULT_FORM_STATE;
  return {
    id: recipe.id,
    name: recipe.name || '',
    mealSlot: recipe.mealSlot || 'breakfast',
    sourcePdf: recipe.sourcePdf || '',
    suggestedDay: recipe.suggestedDay || '',
    estimatedKcal: recipe.estimatedKcal ?? '',
    estimatedProteinG: recipe.estimatedProteinG ?? '',
    estimatedCarbsG: recipe.estimatedCarbsG ?? '',
    estimatedFiberG: recipe.estimatedFiberG ?? '',
    imageRef: recipe.imageRef || '',
    howToMake: recipe.howToMake || '',
    ingredientLines: (recipe.ingredients || []).map((ingredient) => ({
      ingredientName: ingredient.ingredientName || '',
      quantityValue: ingredient.quantityValue ?? '',
      quantityUnit: ingredient.quantityUnit || '',
      notes: ingredient.notes || '',
      estimatedKcal: ingredient.estimatedKcal ?? '',
      manualKcal: ingredient.manualKcal ?? '',
      kcalSource: ingredient.kcalSource || '',
      kcalPer100: ingredient.kcalPer100 ?? '',
      linkedFdcId: ingredient.linkedFdcId ?? '',
      matchedFoodLabel: ingredient.matchedFoodLabel || '',
    })).concat((recipe.ingredients || []).length === 0 ? [{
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
    }] : []),
    yieldMode: recipe.yieldMode || 'flexible',
    batchYieldPortions: recipe.batchYieldPortions ?? '',
    recipeOrigin: recipe.recipeOrigin || 'manual',
    externalId: recipe.externalId || '',
  };
};

export const fetchRecipeCalorieEstimate = async ({
  ingredientLines = [],
  yieldMode = 'flexible',
  batchYieldPortions = null,
}) => {
  const { data } = await supabase.auth.getSession();
  const accessToken = data?.session?.access_token || '';

  let response;
  try {
    response = await fetch('/api/meal-estimate-calories', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: JSON.stringify({
        ingredientLines,
        yieldMode,
        batchYieldPortions,
      }),
    });
  } catch {
    const isLocal = typeof window !== 'undefined' && ['localhost', '127.0.0.1'].includes(window.location.hostname);
    throw new Error(
      isLocal
        ? 'Local API is not running. Start `vercel dev --listen 3001` in a second terminal, then try again.'
        : 'Unable to estimate calories right now.'
    );
  }

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const isLocal = typeof window !== 'undefined' && ['localhost', '127.0.0.1'].includes(window.location.hostname);
    const fallbackMessage = isLocal
      ? 'Local calorie API did not respond. Check that `vercel dev --listen 3001` is running, then try again.'
      : 'Unable to estimate calories right now.';
    throw new Error(payload.error || fallbackMessage);
  }

  return payload;
};
