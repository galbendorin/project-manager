import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { usePlan } from '../contexts/PlanContext';
import { useMealPlannerData } from '../hooks/useMealPlannerData';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { formatSharedActorLabel } from '../utils/shoppingListViewState';
import {
  buildNextDayCopyPrompt,
  formatDateKey,
  formatIngredientQuantity,
  getMealAudienceLabel,
  getMealSlotLabel,
  summarizeRecipeIngredients,
} from '../utils/mealPlanner';
import { estimateRecipeNutritionFromStarterCatalog } from '../utils/mealCalorieCatalog';
import { isNameOnlyMeal } from '../utils/mealNamePlanning';
import { isAiConfigured, loadAiSettings } from '../utils/aiSettings';
import {
  DEFAULT_FORM_STATE,
  DESKTOP_LIBRARY_INITIAL_COUNT,
  MOBILE_LIBRARY_INITIAL_COUNT,
  PERSONAL_DAILY_TARGETS,
  SLOT_ORDER,
  buildRecipeFormState,
  createEmptyNutritionTotals,
  formatCarryoverDayLabel,
  formatCarryoverTargetDayLabel,
  formatPlannerNumberInput,
  formatWeekLabel,
  getAudiencePillClasses,
  getDisplayedNutritionMultiplier,
  parsePlannerNumberInput,
} from './meals/mealPlannerViewHelpers';
import {
  ChevronLeft,
  ChevronRight,
  Loader,
  Plus,
  Search,
} from './meals/MealPlannerPrimitives';
import { LazyPlannerDayCard } from './meals/LazyPlannerDayCard';
import { RecipeFormModal } from './meals/RecipeFormModal';
import {
  ChooseMoreDaysModal,
  ImportRecipesModal,
  QuickPlanRecipeModal,
  RecipePickerModal,
} from './meals/MealPlanningModals';
import { RecipeDetailModal } from './meals/RecipeDetailModal';
import {
  GroceryReviewModal,
  MissingMealIngredientsNotice,
} from './meals/GroceryReviewModal';

export default function MealPlannerView({ currentUserEmail, currentUserId }) {
  const isMobile = useMediaQuery('(max-width: 768px)');
  const { canUsePlatformAi, limits } = usePlan();
  const {
    applyMealToDates,
    canUseStarterLibrary,
    clearMealEntry,
    confirmGroceryDraft,
    createCarryoverForNextDay,
    createRecipe,
    createMealFromName,
    defaultServingMultiplier,
    deleteRecipe,
    duplicateRecipe,
    entryUsageById,
    entries,
    error,
    excludeGroceryDraftItem,
    groceryDraft,
    hasApprovedGroceryBatch,
    hiddenHouseholdGroceryDraft,
    hiddenGroceryDraft,
    householdEntryUsageById,
    householdGroceryDraft,
    importRowsIntoLibrary,
    lastApprovedCount,
    lastImportedCount,
    loadGrocerySyncPreview,
    loading,
    plannerProject,
    recipes,
    saving,
    seedStarterLibrary,
    selectedWeekStart,
    setSelectedWeekStart,
    moveCarryoverToNextDay,
    removeCarryover,
    restoreAllExcludedGroceryDraftItems,
    restoreExcludedGroceryDraftItem,
    updateRecipe,
    updateWeekCounts,
    upsertMealEntry,
    visibleEntries,
    visibleWeeks,
    week,
    weekDays,
  } = useMealPlannerData({ currentUserEmail, currentUserId });

  const [librarySlotFilter, setLibrarySlotFilter] = useState('all');
  const [librarySearch, setLibrarySearch] = useState('');
  const [pickerContext, setPickerContext] = useState(null);
  const [detailContext, setDetailContext] = useState(null);
  const [formState, setFormState] = useState(null);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showReviewModal, setShowReviewModal] = useState(false);
  const [showRecipeActions, setShowRecipeActions] = useState(false);
  const [quickPlanContext, setQuickPlanContext] = useState(null);
  const [copyPrompt, setCopyPrompt] = useState(null);
  const [multiDayPrompt, setMultiDayPrompt] = useState(null);
  const [statusMessage, setStatusMessage] = useState('');
  const [groceryReviewPending, setGroceryReviewPending] = useState(false);
  const [grocerySyncPreview, setGrocerySyncPreview] = useState(null);
  const [grocerySyncPreviewError, setGrocerySyncPreviewError] = useState('');
  const [grocerySyncPreviewLoading, setGrocerySyncPreviewLoading] = useState(false);
  const [showMobilePlannerDetails, setShowMobilePlannerDetails] = useState(false);
  const [showMobileSetup, setShowMobileSetup] = useState(false);
  const [activeMobileDayKey, setActiveMobileDayKey] = useState('');
  const [mobileActivePanel, setMobileActivePanel] = useState('planner');
  const [planViewMode, setPlanViewMode] = useState('mine');
  const [libraryVisibleCount, setLibraryVisibleCount] = useState(DESKTOP_LIBRARY_INITIAL_COUNT);
  const [partnerInput, setPartnerInput] = useState('');
  const [kidsInput, setKidsInput] = useState('');
  const [householdSaving, setHouseholdSaving] = useState(false);
  const [aiSettings, setAiSettings] = useState(() => loadAiSettings());
  const deferredLibrarySearch = useDeferredValue(librarySearch);
  const autoResolvedPlanViewKeyRef = useRef('');
  const hasByokAi = isAiConfigured(aiSettings);
  const useRecipePlatformAi = Boolean(limits?.canUseAi && canUsePlatformAi && !hasByokAi);
  const aiCleanupConfig = useMemo(() => {
    if (!limits?.canUseAi) return { available: false };
    if (hasByokAi) {
      return {
        available: true,
        provider: aiSettings.provider,
        apiKey: aiSettings.apiKey,
        model: aiSettings.model,
        usePlatformKey: false,
      };
    }
    if (useRecipePlatformAi) {
      return {
        available: true,
        provider: 'gemini',
        apiKey: '',
        model: 'gemini-3.1-flash-lite',
        usePlatformKey: true,
      };
    }
    return { available: false };
  }, [aiSettings.apiKey, aiSettings.model, aiSettings.provider, hasByokAi, limits?.canUseAi, useRecipePlatformAi]);

  useEffect(() => {
    const refreshAiSettings = () => setAiSettings(loadAiSettings());
    window.addEventListener('focus', refreshAiSettings);
    window.addEventListener('storage', refreshAiSettings);
    return () => {
      window.removeEventListener('focus', refreshAiSettings);
      window.removeEventListener('storage', refreshAiSettings);
    };
  }, []);

  useEffect(() => {
    if (lastImportedCount > 0) {
      setStatusMessage(`Imported ${lastImportedCount} recipe${lastImportedCount === 1 ? '' : 's'} into your library.`);
    }
  }, [lastImportedCount]);

  useEffect(() => {
    if (lastApprovedCount > 0) {
      setStatusMessage(`Added ${lastApprovedCount} grocery item${lastApprovedCount === 1 ? '' : 's'} into Shopping List.`);
    }
  }, [lastApprovedCount]);

  useEffect(() => {
    if (!weekDays.length) {
      setActiveMobileDayKey('');
      return;
    }

    setActiveMobileDayKey((previous) => (
      weekDays.some((day) => day.key === previous) ? previous : weekDays[0].key
    ));
  }, [weekDays]);

  const recipeMap = useMemo(() => new Map(recipes.map((recipe) => [recipe.id, recipe])), [recipes]);
  const recipeDisplayMetaById = useMemo(() => (
    recipes.reduce((accumulator, recipe) => {
      accumulator[recipe.id] = {
        cardIngredients: summarizeRecipeIngredients(recipe, 3),
        libraryIngredients: summarizeRecipeIngredients(recipe, 4),
        searchText: `${recipe.name} ${recipe.sourcePdf} ${summarizeRecipeIngredients(recipe, 5)}`.toLowerCase(),
      };
      return accumulator;
    }, {})
  ), [recipes]);
  const plannerIsShared = useMemo(() => (
    Array.isArray(plannerProject?.project_members) && plannerProject.project_members.length > 0
  ), [plannerProject?.project_members]);
  const householdSharedWeeks = useMemo(() => (
    visibleWeeks.filter((visibleWeek) => visibleWeek?.userId && visibleWeek.userId !== currentUserId)
  ), [currentUserId, visibleWeeks]);
  const isCombinedPlanView = plannerIsShared && planViewMode === 'both';
  const plannerEntries = isCombinedPlanView ? visibleEntries : entries;
  const plannerEntryUsageById = isCombinedPlanView ? householdEntryUsageById : entryUsageById;
  const plannerGroceryDraft = isCombinedPlanView ? householdGroceryDraft : groceryDraft;
  const plannerHiddenGroceryDraft = isCombinedPlanView ? hiddenHouseholdGroceryDraft : hiddenGroceryDraft;
  const planViewHeadline = isCombinedPlanView ? 'Family total' : 'Your total';
  const refreshGrocerySyncPreview = useCallback(async () => {
    if (!showReviewModal) return;
    setGrocerySyncPreviewLoading(true);
    setGrocerySyncPreviewError('');

    try {
      const nextPreview = await loadGrocerySyncPreview({
        draft: plannerGroceryDraft,
        hiddenDraft: plannerHiddenGroceryDraft,
      });
      setGrocerySyncPreview(nextPreview);
    } catch (nextError) {
      setGrocerySyncPreviewError(nextError?.message || 'Unable to compare Shopping List right now.');
    } finally {
      setGrocerySyncPreviewLoading(false);
    }
  }, [loadGrocerySyncPreview, plannerGroceryDraft, plannerHiddenGroceryDraft, showReviewModal]);

  useEffect(() => {
    if (!showReviewModal) {
      setGrocerySyncPreview(null);
      setGrocerySyncPreviewError('');
      setGrocerySyncPreviewLoading(false);
      return;
    }

    void refreshGrocerySyncPreview();
  }, [refreshGrocerySyncPreview, showReviewModal]);

  const entryMap = useMemo(() => new Map(visibleEntries.map((entry) => [entry.id, entry])), [visibleEntries]);
  const resolvedRecipeByEntryId = useMemo(() => (
    visibleEntries.reduce((accumulator, entry) => {
      let resolvedRecipe = recipeMap.get(entry.mealId) || null;
      if (entry.entryKind === 'carryover' && entry.carryoverSourceEntryId) {
        const sourceEntry = entryMap.get(entry.carryoverSourceEntryId);
        const sourceRecipe = sourceEntry ? recipeMap.get(sourceEntry.mealId) : null;
        resolvedRecipe = sourceRecipe || resolvedRecipe;
      }
      accumulator[entry.id] = resolvedRecipe;
      return accumulator;
    }, {})
  ), [entryMap, recipeMap, visibleEntries]);
  const ownEntriesBySlotKey = useMemo(() => (
    entries.reduce((accumulator, entry) => {
      const key = `${entry.date}:${entry.mealSlot}`;
      if (!accumulator[key]) accumulator[key] = [];
      accumulator[key].push(entry);
      return accumulator;
    }, {})
  ), [entries]);
  const plannerEntriesBySlotKey = useMemo(() => (
    plannerEntries.reduce((accumulator, entry) => {
      const key = `${entry.date}:${entry.mealSlot}`;
      if (!accumulator[key]) accumulator[key] = [];
      accumulator[key].push(entry);
      return accumulator;
    }, {})
  ), [plannerEntries]);
  const slotEntriesByKey = useMemo(() => (
    Object.entries(plannerEntriesBySlotKey).reduce((accumulator, [slotKey, slotEntries]) => {
      accumulator[slotKey] = slotEntries
        .map((entry) => ({
          entry,
          recipe: resolvedRecipeByEntryId[entry.id] || null,
        }))
        .filter(({ recipe }) => Boolean(recipe));
      return accumulator;
    }, {})
  ), [plannerEntriesBySlotKey, resolvedRecipeByEntryId]);
  const mealsWithoutIngredients = useMemo(() => (
    [...new Map(plannerEntries
      .filter((entry) => entry.entryKind !== 'carryover')
      .map((entry) => resolvedRecipeByEntryId[entry.id])
      .filter((recipe) => recipe && !(recipe.ingredients || []).length)
      .map((recipe) => [recipe.id, recipe])).values()]
  ), [plannerEntries, resolvedRecipeByEntryId]);

  const activeMobileDay = useMemo(() => (
    weekDays.find((day) => day.key === activeMobileDayKey) || weekDays[0] || null
  ), [activeMobileDayKey, weekDays]);
  const visibleWeekDays = useMemo(() => (
    isMobile
      ? (activeMobileDay ? [activeMobileDay] : [])
      : weekDays
  ), [activeMobileDay, isMobile, weekDays]);
  const isPlannerVisible = !isMobile || mobileActivePanel === 'planner';
  const isRecipeLibraryVisible = !isMobile || mobileActivePanel === 'recipes';
  const isShoppingGenerationVisible = !isMobile || mobileActivePanel === 'groceries';

  const filteredLibraryRecipes = useMemo(() => (
    isRecipeLibraryVisible ? recipes.filter((recipe) => {
      if (librarySlotFilter !== 'all' && recipe.mealSlot !== librarySlotFilter) {
        return false;
      }
      const haystack = recipeDisplayMetaById[recipe.id]?.searchText || '';
      return haystack.includes(deferredLibrarySearch.toLowerCase());
    }) : []
  ), [deferredLibrarySearch, isRecipeLibraryVisible, librarySlotFilter, recipeDisplayMetaById, recipes]);

  const weekLabel = useMemo(() => formatWeekLabel(weekDays), [weekDays]);
  const partnerServingMultiplier = Math.max(0, (week?.adultCount ?? 1.75) - 1);
  useEffect(() => {
    setPartnerInput(formatPlannerNumberInput(partnerServingMultiplier));
    setKidsInput(formatPlannerNumberInput(week?.kidCount ?? 0));
  }, [partnerServingMultiplier, week?.kidCount]);
  useEffect(() => {
    if (!plannerProject?.id || !Array.isArray(plannerProject?.project_members)) {
      return;
    }

    const nextPlanViewDefaultKey = `${plannerProject.id}:${plannerIsShared ? 'shared' : 'private'}`;
    if (autoResolvedPlanViewKeyRef.current !== nextPlanViewDefaultKey) {
      autoResolvedPlanViewKeyRef.current = nextPlanViewDefaultKey;
      setPlanViewMode(plannerIsShared ? 'both' : 'mine');
      return;
    }

    if (!plannerIsShared && planViewMode !== 'mine') {
      setPlanViewMode('mine');
    }
  }, [planViewMode, plannerIsShared, plannerProject?.id, plannerProject?.project_members]);
  const plannedRecipeIds = useMemo(() => {
    const ids = new Set();
    plannerEntries.forEach((entry) => {
      const recipe = resolvedRecipeByEntryId[entry.id];
      if (recipe?.id) ids.add(recipe.id);
    });
    return ids;
  }, [plannerEntries, resolvedRecipeByEntryId]);
  const plannedRecipeNutritionById = useMemo(() => {
    const accumulator = {};
    plannedRecipeIds.forEach((recipeId) => {
      const recipe = recipeMap.get(recipeId);
      if (recipe) {
        accumulator[recipeId] = estimateRecipeNutritionFromStarterCatalog(recipe);
      }
    });
    return accumulator;
  }, [plannedRecipeIds, recipeMap]);
  const daySummaryByKey = useMemo(() => {
    const visibleDayKeys = new Set(visibleWeekDays.map((day) => day.key));
    const summary = visibleWeekDays.reduce((accumulator, day) => {
      accumulator[day.key] = {
        calories: 0,
        mealCount: 0,
        missingNutritionCount: 0,
        nutrition: createEmptyNutritionTotals(),
      };
      return accumulator;
    }, {});

    plannerEntries.forEach((entry) => {
      if (!visibleDayKeys.has(entry.date)) return;
      const daySummary = summary[entry.date];
      if (!daySummary) return;

      const recipe = resolvedRecipeByEntryId[entry.id];
      daySummary.mealCount += 1;
      if (!recipe?.estimatedKcal) daySummary.missingNutritionCount += 1;
      if (!recipe) return;

      const entryUsage = plannerEntryUsageById?.[entry.id] || null;
      const multiplier = getDisplayedNutritionMultiplier(entry, entryUsage);
      if (multiplier <= 0) return;

      if (recipe.estimatedKcal) {
        daySummary.calories += recipe.estimatedKcal * multiplier;
      }

      const nutrition = plannedRecipeNutritionById[recipe.id];
      if (!nutrition) return;

      daySummary.nutrition.proteinG += (nutrition.proteinG || 0) * multiplier;
      daySummary.nutrition.carbsG += (nutrition.carbsG || 0) * multiplier;
      daySummary.nutrition.fiberG += (nutrition.fiberG || 0) * multiplier;
    });

    Object.values(summary).forEach((daySummary) => {
      daySummary.calories = Math.round(daySummary.calories);
    });

    return summary;
  }, [plannedRecipeNutritionById, plannerEntries, plannerEntryUsageById, resolvedRecipeByEntryId, visibleWeekDays]);
  const visibleLibraryRecipes = useMemo(() => (
    filteredLibraryRecipes.slice(0, libraryVisibleCount)
  ), [filteredLibraryRecipes, libraryVisibleCount]);
  const mobileRecipeLibraryCount = isRecipeLibraryVisible ? filteredLibraryRecipes.length : recipes.length;
  const parsedPartnerInput = parsePlannerNumberInput(partnerInput);
  const parsedKidsInput = parsePlannerNumberInput(kidsInput);
  const householdCanSave = parsedPartnerInput !== null && parsedKidsInput !== null;
  const householdDirty = householdCanSave && (
    Math.abs(parsedPartnerInput - partnerServingMultiplier) > 0.001
    || Math.abs(parsedKidsInput - (week?.kidCount ?? 0)) > 0.001
  );

  useEffect(() => {
    setLibraryVisibleCount(isMobile ? MOBILE_LIBRARY_INITIAL_COUNT : DESKTOP_LIBRARY_INITIAL_COUNT);
  }, [deferredLibrarySearch, isMobile, librarySlotFilter]);

  const resetHouseholdInputs = () => {
    setPartnerInput(formatPlannerNumberInput(partnerServingMultiplier));
    setKidsInput(formatPlannerNumberInput(week?.kidCount ?? 0));
  };

  const persistHouseholdInputs = async () => {
    if (!householdCanSave || !householdDirty) return;
    setHouseholdSaving(true);
    try {
      await updateWeekCounts({
        adultCount: 1 + parsedPartnerInput,
        kidCount: parsedKidsInput,
      });
    } finally {
      setHouseholdSaving(false);
    }
  };

  const handleMoveWeek = (offset) => {
    const date = new Date(selectedWeekStart);
    date.setDate(date.getDate() + (offset * 7));
    setSelectedWeekStart(formatDateKey(date));
    setCopyPrompt(null);
  };

  const getPreferredDayKeyForSlot = (mealSlot) => {
    const firstEmpty = weekDays.find((day) => (ownEntriesBySlotKey[`${day.key}:${mealSlot}`] || []).length === 0);
    return firstEmpty?.key || weekDays[0]?.key || '';
  };

  const getEntryOwnerLabel = (entry) => {
    if (!entry?.weekOwnerUserId || entry.weekOwnerUserId === currentUserId) {
      return 'You';
    }
    if (entry.weekOwnerUserId === plannerProject?.user_id) {
      return 'Owner';
    }
    const matchingMember = (plannerProject?.project_members || []).find((member) => member?.user_id === entry.weekOwnerUserId);
    return formatSharedActorLabel(matchingMember?.member_email) || 'Shared';
  };

  const dismissCopyUiForEntry = (entryId) => {
    setCopyPrompt((previous) => (
      previous && previous.sourceEntryId === entryId
        ? null
        : previous
    ));
    setMultiDayPrompt((previous) => (
      previous && previous.sourceEntryId === entryId
        ? null
        : previous
    ));
  };

  const openPicker = (dateKey, mealSlot, options = {}) => {
    setPickerContext({
      dateKey,
      mealSlot,
      entryId: options.entryId || '',
      audience: options.audience || 'all',
    });
  };

  const openQuickPlan = (recipe) => {
    if (!recipe) return;
    const initialSlot = recipe.mealSlot || 'breakfast';
    setQuickPlanContext({
      recipe,
      initialSlot,
      initialDateKey: getPreferredDayKeyForSlot(initialSlot),
      initialAudience: 'all',
    });
  };

  const applyCopyToDates = async ({ recipeId, mealSlot, dates, sourceEntryId, audience }) => {
    const sourceEntry = entries.find((entry) => entry.id === sourceEntryId) || null;
    await applyMealToDates({
      dates,
      mealSlot,
      mealId: recipeId,
      servingMultiplier: sourceEntry?.servingMultiplier ?? null,
      audience: sourceEntry?.audience || audience || 'all',
    });
  };

  const handleRecipePicked = async (recipe) => {
    if (!pickerContext) return;
    const selectionContext = pickerContext;
    const savedEntry = await upsertMealEntry({
      entryId: selectionContext.entryId,
      date: selectionContext.dateKey,
      mealSlot: selectionContext.mealSlot,
      mealId: recipe.id,
      audience: selectionContext.audience,
      servingMultiplier: selectionContext.entryId
        ? (entries.find((entry) => entry.id === selectionContext.entryId)?.servingMultiplier ?? null)
        : null,
    });
    if (!savedEntry?.id) {
      throw new Error('This week is not ready yet. Please try adding the meal again.');
    }

    const nextCopyPrompt = buildNextDayCopyPrompt({
      weekDays,
      dateKey: selectionContext.dateKey,
      mealSlot: selectionContext.mealSlot,
      recipeId: recipe.id,
      sourceEntryId: savedEntry?.id || '',
      audience: selectionContext.audience,
    });

    setPickerContext(null);
    setStatusMessage(`${recipe.name} added to ${getMealSlotLabel(selectionContext.mealSlot).toLowerCase()}.`);

    if (nextCopyPrompt) {
      setCopyPrompt(nextCopyPrompt);
    } else if (selectionContext.mealSlot !== 'snack') {
      setCopyPrompt(null);
    }
    if (isMobile) {
      setMobileActivePanel('planner');
    }
  };

  const handleCopyToTomorrow = async () => {
    if (!copyPrompt) return;
    const currentIndex = weekDays.findIndex((day) => day.key === copyPrompt.dateKey);
    const nextDay = weekDays[currentIndex + 1];
    if (!nextDay) {
      setCopyPrompt(null);
      return;
    }

    try {
      await applyCopyToDates({
        recipeId: copyPrompt.recipeId,
        mealSlot: copyPrompt.mealSlot,
        dates: [nextDay.key],
        sourceEntryId: copyPrompt.sourceEntryId,
        audience: copyPrompt.audience,
      });
      setCopyPrompt(null);
    } catch {
      // Error banner already set in the data hook.
    }
  };

  const handleChooseMoreDays = () => {
    if (!copyPrompt) return;
    const currentIndex = weekDays.findIndex((day) => day.key === copyPrompt.dateKey);
    const remainingDays = weekDays.slice(currentIndex + 1).map((day, index) => ({
      ...day,
      defaultSelected: index === 0,
    }));
    setMultiDayPrompt({
      ...copyPrompt,
      days: remainingDays,
    });
  };

  const handleCreateOrUpdateRecipe = async (nextFormState) => {
    if (nextFormState.id) {
      await updateRecipe(nextFormState.id, nextFormState);
    } else {
      await createRecipe(nextFormState);
    }
    setFormState(null);
  };

  const handleApproveGroceries = async (draftOverride = plannerGroceryDraft) => {
    try {
      const result = await confirmGroceryDraft(draftOverride);
      setShowReviewModal(false);
      if (result?.count === 0) {
        setStatusMessage('Updated Shopping List and removed generated Meal plan groceries for this week.');
      } else {
        const syncedCount = result?.count ?? draftOverride.length;
        setStatusMessage(`Updated Shopping List with ${syncedCount} generated Meal plan grocer${syncedCount === 1 ? 'y' : 'ies'} for this week.`);
      }
    } catch {
      // Error is surfaced through the shared banner state.
    }
  };

  const handleExcludeGroceryDraftItem = async (item) => {
    setGroceryReviewPending(true);
    try {
      await excludeGroceryDraftItem(item);
    } catch {
      // Error is surfaced through the shared banner state.
    } finally {
      setGroceryReviewPending(false);
    }
  };

  const handleRestoreExcludedGroceryDraftItem = async (item) => {
    setGroceryReviewPending(true);
    try {
      await restoreExcludedGroceryDraftItem(item);
    } catch {
      // Error is surfaced through the shared banner state.
    } finally {
      setGroceryReviewPending(false);
    }
  };

  const handleRestoreAllExcludedGroceryDraftItems = async () => {
    setGroceryReviewPending(true);
    try {
      await restoreAllExcludedGroceryDraftItems();
    } catch {
      // Error is surfaced through the shared banner state.
    } finally {
      setGroceryReviewPending(false);
    }
  };

  const handleQuickPlanRecipe = async ({ recipe, dateKeys = [], mealSlot, audience }) => {
    const normalizedDateKeys = dateKeys.filter(Boolean);
    if (normalizedDateKeys.length === 0) return;

    try {
      if (normalizedDateKeys.length > 1) {
        await applyMealToDates({
          dates: normalizedDateKeys,
          mealSlot,
          mealId: recipe.id,
          servingMultiplier: null,
          audience,
        });
        setQuickPlanContext(null);
        setCopyPrompt(null);
        setStatusMessage(`${recipe.name} added to ${normalizedDateKeys.length} day${normalizedDateKeys.length === 1 ? '' : 's'}.`);
        if (isMobile) {
          setMobileActivePanel('planner');
        }
        return;
      }

      const [dateKey] = normalizedDateKeys;
      const savedEntry = await upsertMealEntry({
        date: dateKey,
        mealSlot,
        mealId: recipe.id,
        audience,
        servingMultiplier: null,
      });

      const nextCopyPrompt = buildNextDayCopyPrompt({
        weekDays,
        dateKey,
        mealSlot,
        recipeId: recipe.id,
        sourceEntryId: savedEntry?.id || '',
        audience,
      });

      setQuickPlanContext(null);
      setStatusMessage(`${recipe.name} added to ${getMealSlotLabel(mealSlot).toLowerCase()}.`);

      if (nextCopyPrompt) {
        setCopyPrompt(nextCopyPrompt);
      }
      if (isMobile) {
        setMobileActivePanel('planner');
      }
    } catch {
      // Error banner already set in the data hook.
    }
  };

  const handleCreateCarryover = async (sourceEntryId) => {
    try {
      await createCarryoverForNextDay(sourceEntryId);
    } catch {
      // Error banner already set in the data hook.
    }
  };

  const handleMoveCarryover = async (carryoverEntryId) => {
    try {
      await moveCarryoverToNextDay(carryoverEntryId);
    } catch {
      // Error banner already set in the data hook.
    }
  };

  const handleRemoveCarryover = async (carryoverEntryId) => {
    try {
      await removeCarryover(carryoverEntryId);
      setStatusMessage('Carryover removed. Review groceries and update Shopping List if this week already has generated groceries.');
    } catch {
      // Error banner already set in the data hook.
    }
  };

  const handleRemovePlannedMeal = async (entryId) => {
    try {
      dismissCopyUiForEntry(entryId);
      await clearMealEntry({ entryId });
      setStatusMessage('Meal removed from the plan. Review groceries, then Update Shopping List to refresh this week\'s generated batch.');
    } catch {
      // Error banner already set in the data hook.
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-[420px] items-center justify-center px-4 py-10">
        <div className="inline-flex items-center gap-3 rounded-full border border-slate-200 bg-white px-5 py-3 text-sm font-semibold text-slate-600 shadow-sm">
          <Loader className="h-4 w-4 animate-spin" />
          Loading Meal Planner...
        </div>
      </div>
    );
  }

  return (
    <div className="pm-shell-bg min-h-full w-full overflow-x-hidden px-3 py-4 sm:px-6 sm:py-6">
      <div className="mx-auto w-full max-w-7xl space-y-5">
        <section className="pm-home-panel pm-meal-planner-shell w-full min-w-0 overflow-hidden rounded-[24px] p-3.5 sm:rounded-[30px] sm:p-6">
          <div className="flex w-full min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {plannerIsShared ? (
                <div className="inline-flex rounded-full border border-slate-200 bg-slate-50 p-1">
                  {[
                    { id: 'mine', label: 'Mine', meta: `${entries.length}` },
                    { id: 'both', label: 'Both', meta: householdSharedWeeks.length > 0 ? `${visibleEntries.length}` : 'You' },
                  ].map((option) => {
                    const isActive = planViewMode === option.id;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        onClick={() => setPlanViewMode(option.id)}
                        className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                          isActive
                            ? 'bg-[var(--pm-accent)] text-white shadow-sm'
                            : 'text-slate-600 hover:bg-white'
                        }`}
                      >
                        <span>{option.label}</span>
                        <span className={`ml-1 ${isActive ? 'text-white/75' : 'text-slate-400'}`}>{option.meta}</span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <span className="rounded-full border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-600">
                  My plan
                </span>
              )}
              <span className="rounded-full border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-500">
                {recipes.length} recipes
              </span>
              <span className="rounded-full border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-500">
                {plannerGroceryDraft.length} groceries
              </span>
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 sm:flex sm:w-auto">
              <button
                type="button"
                onClick={() => {
                  setShowRecipeActions(false);
                  setFormState(DEFAULT_FORM_STATE);
                }}
                className="pm-toolbar-primary w-full rounded-full px-4 py-2.5 text-sm font-semibold text-white sm:w-auto"
              >
                <span className="inline-flex items-center justify-center gap-2">
                  <Plus className="h-4 w-4" />
                  New recipe
                </span>
              </button>
              <button
                type="button"
                onClick={() => setShowRecipeActions((value) => !value)}
                aria-expanded={showRecipeActions}
                className="pm-subtle-button rounded-full px-4 py-2.5 text-sm font-semibold"
              >
                More
              </button>
            </div>
          </div>

          {showRecipeActions ? (
            <div className="mt-3 grid gap-2 rounded-[22px] border border-slate-200 bg-white/90 p-2 shadow-sm sm:grid-cols-2 lg:max-w-xl">
              {canUseStarterLibrary ? (
                <button
                  type="button"
                  onClick={() => {
                    setShowRecipeActions(false);
                    void seedStarterLibrary();
                  }}
                  className="pm-subtle-button rounded-full px-4 py-2.5 text-sm font-semibold"
                >
                  Starter meals
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  setShowRecipeActions(false);
                  setShowImportModal(true);
                }}
                className="pm-subtle-button rounded-full px-4 py-2.5 text-sm font-semibold"
              >
                Import recipes
              </button>
            </div>
          ) : null}

          {error ? (
            <div className="mt-5 rounded-[24px] border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
              {error}
            </div>
          ) : null}

          {statusMessage ? (
            <div className="mt-5 rounded-[24px] border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">
              {statusMessage}
            </div>
          ) : null}

          {isMobile ? (
            <div className="mt-3 rounded-[18px] border border-slate-200 bg-white/90 p-1.5 shadow-sm">
              <div className="grid grid-cols-3 gap-1.5">
                {[
                  { id: 'planner', label: 'Plan', meta: activeMobileDay?.shortLabel || 'Week' },
                  { id: 'recipes', label: 'Recipes', meta: `${mobileRecipeLibraryCount}` },
                  { id: 'groceries', label: 'Groceries', meta: `${plannerGroceryDraft.length}` },
                ].map((panel) => {
                  const isActive = mobileActivePanel === panel.id;
                  return (
                    <button
                      key={panel.id}
                      type="button"
                      onClick={() => setMobileActivePanel(panel.id)}
                      className={`rounded-[15px] border px-2.5 py-2 text-left transition ${
                        isActive
                          ? 'border-[var(--pm-accent)] bg-[var(--pm-accent-soft)] text-[var(--pm-accent-strong)] shadow-sm'
                          : 'border-slate-200 bg-slate-50 text-slate-600'
                      }`}
                    >
                      <span className="block text-[11px] font-semibold">{panel.label}</span>
                      <span className="mt-1 block text-[10px] font-medium uppercase tracking-[0.16em] text-current/70">
                        {panel.meta}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className="mt-3 grid w-full min-w-0 gap-3 sm:mt-5 sm:gap-4 2xl:grid-cols-[minmax(0,1.65fr)_360px]">
            <div className="pm-scroll-optimize-section pm-meal-planner-panel w-full min-w-0 rounded-[22px] border border-slate-200 bg-white p-3 shadow-sm sm:rounded-[28px] sm:p-5">
              <div className="grid min-w-0 gap-3 2xl:grid-cols-[auto_minmax(0,1fr)] 2xl:items-start">
                <div className="flex min-w-0 items-center gap-2 sm:gap-3">
                  <button type="button" onClick={() => handleMoveWeek(-1)} className="pm-subtle-button shrink-0 rounded-full p-2.5">
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <div className="min-w-0 flex-1 rounded-[18px] border border-slate-200 bg-slate-50 px-3 py-2 text-center text-sm font-semibold leading-tight text-slate-700 sm:flex-none sm:rounded-full sm:px-4 sm:py-2.5">
                    {weekLabel}
                  </div>
                  <button type="button" onClick={() => handleMoveWeek(1)} className="pm-subtle-button shrink-0 rounded-full p-2.5">
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>

                <div className="sm:hidden">
                  <div className="rounded-[18px] border border-slate-200 bg-slate-50 px-3 py-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-slate-500">Portions</p>
                        <p className="mt-0.5 truncate text-xs font-semibold text-slate-900">
                          You 1.0 · Partner {partnerInput || '0'} · Kids {kidsInput || '0'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowMobileSetup((previous) => !previous)}
                        aria-expanded={showMobileSetup}
                        className="pm-subtle-button shrink-0 rounded-full px-3 py-2 text-xs font-semibold"
                      >
                        {showMobileSetup ? 'Done' : 'Setup'}
                      </button>
                    </div>

                    {showMobileSetup ? (
                      <div className="mt-2 grid grid-cols-2 gap-2">
                        <div className="rounded-2xl bg-white px-3 py-2 shadow-sm">
                          <span className="block text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">You</span>
                          <span className="mt-1 block text-sm font-semibold text-slate-900">1.0</span>
                        </div>
                        <label className="rounded-2xl bg-white px-3 py-2 shadow-sm">
                          <span className="block text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">Partner</span>
                          <input
                            type="number"
                            min="0"
                            step="0.05"
                            value={partnerInput}
                            onChange={(event) => setPartnerInput(event.target.value)}
                            className="mt-1 w-full min-w-0 bg-transparent text-sm font-semibold text-slate-900 outline-none"
                          />
                        </label>
                        <label className="rounded-2xl bg-white px-3 py-2 shadow-sm">
                          <span className="block text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">Kids</span>
                          <input
                            type="number"
                            min="0"
                            value={kidsInput}
                            onChange={(event) => setKidsInput(event.target.value)}
                            className="mt-1 w-full min-w-0 bg-transparent text-sm font-semibold text-slate-900 outline-none"
                          />
                        </label>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={resetHouseholdInputs}
                            disabled={!householdDirty || householdSaving}
                            className="pm-subtle-button flex-1 rounded-full px-3 py-2 text-[11px] font-semibold disabled:opacity-50"
                          >
                            Reset
                          </button>
                          <button
                            type="button"
                            onClick={() => void persistHouseholdInputs()}
                            disabled={!householdCanSave || !householdDirty || householdSaving}
                            className="pm-toolbar-primary flex-1 rounded-full px-3 py-2 text-[11px] font-semibold text-white disabled:opacity-50"
                          >
                            {householdSaving ? 'Saving...' : 'Save'}
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                </div>

                <div className="hidden gap-2 sm:grid sm:grid-cols-3 2xl:justify-self-end">
                  <div className="min-w-0 rounded-[18px] border border-slate-200 bg-slate-50 px-4 py-2.5">
                    <span className="block text-[11px] font-semibold uppercase tracking-[0.2em] text-slate-500">You</span>
                    <span className="mt-1 block text-sm font-semibold text-slate-900 sm:text-[15px]">1.0</span>
                  </div>
                  <label className="min-w-0 rounded-[18px] border border-slate-200 bg-slate-50 px-4 py-2.5">
                    <span className="block text-[11px] font-semibold uppercase tracking-[0.2em] text-slate-500">Partner</span>
                    <input
                      type="number"
                      min="0"
                      step="0.05"
                      value={partnerInput}
                      onChange={(event) => setPartnerInput(event.target.value)}
                      className="mt-1 w-full min-w-0 bg-transparent text-sm font-semibold text-slate-900 outline-none sm:text-[15px]"
                    />
                  </label>
                  <label className="min-w-0 rounded-[18px] border border-slate-200 bg-slate-50 px-4 py-2.5">
                    <span className="block text-[11px] font-semibold uppercase tracking-[0.2em] text-slate-500">Kids</span>
                    <input
                      type="number"
                      min="0"
                      value={kidsInput}
                      onChange={(event) => setKidsInput(event.target.value)}
                      className="mt-1 w-full min-w-0 bg-transparent text-sm font-semibold text-slate-900 outline-none sm:text-[15px]"
                    />
                  </label>
                  <div className="sm:col-span-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-[18px] border border-slate-200 bg-slate-50 px-3 py-2.5">
                      <p className="text-[11px] font-medium text-slate-500">
                        Household portions now save together, which keeps planning smoother and avoids extra writes while typing.
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={resetHouseholdInputs}
                          disabled={!householdDirty || householdSaving}
                          className="pm-subtle-button rounded-full px-3 py-2 text-[11px] font-semibold disabled:opacity-50"
                        >
                          Reset
                        </button>
                        <button
                          type="button"
                          onClick={() => void persistHouseholdInputs()}
                          disabled={!householdCanSave || !householdDirty || householdSaving}
                          className="pm-toolbar-primary rounded-full px-3 py-2 text-[11px] font-semibold text-white disabled:opacity-50"
                        >
                          {householdSaving ? 'Saving household…' : 'Save household'}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div className="mt-3 sm:hidden">
                <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
                  <button
                    type="button"
                    onClick={() => setShowMobilePlannerDetails((previous) => !previous)}
                    className="pm-subtle-button min-w-0 truncate rounded-full px-3 py-2 text-xs font-semibold"
                  >
                    {showMobilePlannerDetails
                      ? 'Hide details'
                      : `Details · ${defaultServingMultiplier}x · ${PERSONAL_DAILY_TARGETS.caloriesFor64KgKcal} kcal`}
                  </button>
                  <button
                    type="button"
                    onClick={() => setMobileActivePanel('groceries')}
                    className="pm-toolbar-primary rounded-full px-3 py-2 text-xs font-semibold text-white"
                  >
                    Groceries
                  </button>
                </div>

                {showMobilePlannerDetails ? (
                  <div className="mt-2 rounded-[18px] border border-slate-200 bg-slate-50 px-3 py-3">
                    <div className="grid grid-cols-2 gap-2 text-[11px] font-semibold">
                      <span className="rounded-2xl bg-white px-3 py-2 text-sky-700 shadow-sm">Protein {PERSONAL_DAILY_TARGETS.proteinG}g</span>
                      <span className="rounded-2xl bg-white px-3 py-2 text-rose-700 shadow-sm">Fat {PERSONAL_DAILY_TARGETS.fatG}g</span>
                      <span className="rounded-2xl bg-white px-3 py-2 text-indigo-700 shadow-sm">Carbs {PERSONAL_DAILY_TARGETS.carbsG}g</span>
                      <span className="rounded-2xl bg-white px-3 py-2 text-emerald-700 shadow-sm">Fibre {PERSONAL_DAILY_TARGETS.fiberG}g</span>
                    </div>
                    <p className="mt-2 text-[11px] leading-5 text-slate-500">
                      Groceries use the household portions. Your calories use the 1.0 serving reference.
                    </p>
                  </div>
                ) : null}
              </div>

              <div className="mt-4 hidden flex-col gap-3 sm:flex xl:flex-row xl:items-center xl:justify-between">
                <div className="space-y-2">
                  <div className="flex flex-wrap gap-2 text-[11px] font-semibold text-slate-500">
                    <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1">Household total {defaultServingMultiplier}x</span>
                    <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1">Adults total {week?.adultCount ?? 1.75}x</span>
                    <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1">Your calories use 1.0 serving only</span>
                    <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1">Kids count as 0.5 portion</span>
                    <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1">Daily P / C / Fib are approximate from recipe ingredients</span>
                    <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1">Breakfast, lunch, and dinner can copy forward</span>
                  </div>
                  <div className="flex flex-wrap gap-2 text-[11px] font-semibold">
                    <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-amber-700">64kg calories ~{PERSONAL_DAILY_TARGETS.caloriesFor64KgKcal} kcal</span>
                    <span className="rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 text-sky-700">Protein target {PERSONAL_DAILY_TARGETS.proteinG}g</span>
                    <span className="rounded-full border border-rose-200 bg-rose-50 px-2.5 py-1 text-rose-700">Fat target {PERSONAL_DAILY_TARGETS.fatG}g</span>
                    <span className="rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-indigo-700">Carbs target {PERSONAL_DAILY_TARGETS.carbsG}g</span>
                    <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-emerald-700">Fibre reference {PERSONAL_DAILY_TARGETS.fiberG}g</span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowReviewModal(true)}
                  className="pm-toolbar-primary w-full shrink-0 rounded-full px-4 py-3 text-sm font-semibold text-white sm:w-auto xl:self-start"
                >
                  Review groceries
                </button>
              </div>

              {isMobile && isPlannerVisible ? (
                <div className="-mx-1 mt-3 flex gap-2 overflow-x-auto px-1 pb-1 no-scrollbar">
                    {weekDays.map((day) => {
                      const isActive = day.key === activeMobileDayKey;
                      return (
                        <button
                          key={`mobile-day-${day.key}`}
                          type="button"
                          onClick={() => setActiveMobileDayKey(day.key)}
                          className={`min-w-[74px] shrink-0 rounded-[15px] border px-2.5 py-2 text-left transition ${
                            isActive
                              ? 'border-[var(--pm-accent)] bg-[var(--pm-accent-soft)] text-[var(--pm-accent-strong)] shadow-sm'
                              : 'border-slate-200 bg-white text-slate-600'
                          }`}
                        >
                          <span className="block text-[10px] font-semibold uppercase tracking-[0.18em]">
                            {day.shortLabel}
                          </span>
                          <span className="mt-1 block text-sm font-semibold">
                            {day.key.split('-')[2]?.replace(/^0/, '') || day.key}
                          </span>
                        </button>
                      );
                    })}
                </div>
              ) : null}

              {isPlannerVisible ? (
              <div className={`${isMobile ? 'mt-3 space-y-3' : 'mt-5 space-y-4'}`}>
                {visibleWeekDays.map((day) => {
                  const currentDayIndex = weekDays.findIndex((candidate) => candidate.key === day.key);
                  const hasNextDayInWeek = currentDayIndex >= 0 && currentDayIndex < weekDays.length - 1;

                  return (
                  <LazyPlannerDayCard
                    key={day.key}
                    day={day}
                    daySummary={daySummaryByKey[day.key]}
                    forceRender={isMobile || currentDayIndex < 2 || copyPrompt?.dateKey === day.key}
                    planViewHeadline={planViewHeadline}
                    renderDetails={() => (
                    <div className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(min(100%,13.5rem),1fr))] gap-2.5">
                      {SLOT_ORDER.map((slot) => {
                        const slotEntries = slotEntriesByKey[`${day.key}:${slot}`] || [];

                        return (
                          <div key={`${day.key}-${slot}`} className="pm-scroll-optimize-card pm-meal-planner-repeated-card min-w-0 rounded-[18px] border border-slate-200 bg-white p-2.5 sm:rounded-[24px] sm:p-3">
                            <div className="flex items-center justify-between gap-3">
                              <p className="text-xs font-semibold uppercase tracking-[0.22em] text-slate-500">{getMealSlotLabel(slot)}</p>
                              <div className="flex items-center gap-2">
                                {slotEntries.length > 1 ? (
                                  <span className="rounded-full bg-slate-100 px-2 py-1 text-[10px] font-semibold text-slate-600">
                                    {slotEntries.length} meals
                                  </span>
                                ) : null}
                              </div>
                            </div>

                            <div className="mt-3 space-y-2.5">
                              {slotEntries.map(({ entry, recipe }) => {
                                const isCarryoverEntry = entry.entryKind === 'carryover';
                                const isOwnedEntry = !entry.weekOwnerUserId || entry.weekOwnerUserId === currentUserId;
                                const canModifyEntry = isOwnedEntry || (plannerIsShared && isCombinedPlanView);
                                const entryOwnerLabel = getEntryOwnerLabel(entry);
                                const isCopyPromptVisible = isOwnedEntry && Boolean(recipe) && copyPrompt?.sourceEntryId === entry.id;
                                const entryUsage = plannerEntryUsageById?.[entry.id] || null;
                                const carryoverNutritionMultiplier = getDisplayedNutritionMultiplier(entry, entryUsage);
                                const carryoverKcal = recipe?.estimatedKcal && carryoverNutritionMultiplier > 0
                                  ? Math.round(recipe.estimatedKcal * carryoverNutritionMultiplier)
                                  : 0;
                                const canCreateCarryover = canModifyEntry
                                  && !isCarryoverEntry
                                  && Boolean(recipe)
                                  && entryUsage?.yieldMode === 'batch'
                                  && (entryUsage?.createdCarryoverPortions || 0) > 0
                                  && !entryUsage?.hasCarryoverChild
                                  && hasNextDayInWeek;
                                const canMoveCarryover = canModifyEntry
                                  && isCarryoverEntry
                                  && entryUsage?.carryoverStatus === 'active'
                                  && hasNextDayInWeek;
                                const cardBody = (
                                  <>
                                    <div className="flex flex-wrap gap-1.5 text-[10px] font-semibold sm:text-[11px]">
                                      {plannerIsShared && isCombinedPlanView ? (
                                        <span className={`rounded-full px-2.5 py-1 ${isOwnedEntry ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>
                                          {entryOwnerLabel}
                                        </span>
                                      ) : null}
                                      {isCarryoverEntry ? (
                                        <>
                                          <span className="rounded-full bg-sky-100 px-2.5 py-1 text-sky-700">
                                            Carryover
                                          </span>
                                          {entry.audience ? (
                                            <span className={`rounded-full px-2.5 py-1 ${getAudiencePillClasses(entry.audience)}`}>
                                              {getMealAudienceLabel(entry.audience)}
                                            </span>
                                          ) : null}
                                        </>
                                      ) : (
                                        <span className={`rounded-full px-2.5 py-1 ${getAudiencePillClasses(entry.audience)}`}>
                                          {getMealAudienceLabel(entry.audience)}
                                        </span>
                                      )}
                                      {entry.servingMultiplier ? (
                                        <span className="rounded-full bg-slate-100 px-2.5 py-1 text-slate-600">
                                          {entry.servingMultiplier}x
                                        </span>
                                      ) : null}
                                    </div>
                                    <h4 className="mt-2 break-words text-[15px] font-semibold leading-5 text-slate-950 sm:text-base">{recipe.name}</h4>
                                    {isNameOnlyMeal(recipe) ? <p className="mt-1 text-xs font-medium text-slate-600">Recipe not added yet</p> : null}
                                    <div className="mt-2 flex flex-wrap gap-2 text-[11px] font-semibold">
                                      {(isCarryoverEntry ? carryoverKcal : recipe.estimatedKcal) ? (
                                        <span className="rounded-full bg-amber-50 px-2.5 py-1 text-amber-700">
                                          {isCarryoverEntry ? carryoverKcal : recipe.estimatedKcal} kcal
                                        </span>
                                      ) : null}
                                    </div>
                                    {isCarryoverEntry ? (
                                      entryUsage?.carryoverStatus === 'active' ? (
                                        <p className="mt-2 text-[10px] font-semibold uppercase tracking-[0.18em] text-sky-700">
                                          {formatIngredientQuantity(entryUsage.carryoverPortions)} portions
                                          {entryUsage.carryoverSourceDate ? ` from ${formatCarryoverTargetDayLabel(entryUsage.carryoverSourceDate)}` : ''}
                                          {entryUsage.batchYieldPortions ? ` · batch ${entryUsage.batchYieldPortions}` : ''}
                                        </p>
                                      ) : (
                                        <div className="mt-2 rounded-2xl border border-amber-200 bg-amber-50 px-3 py-2 text-[10px] font-semibold text-amber-700">
                                          {entryUsage?.warningMessage || 'Carryover is no longer available from the source meal.'}
                                        </div>
                                      )
                                    ) : (
                                      <div className="mt-2 space-y-2">
                                        {entryUsage?.usedCarryoverPortions > 0 ? (
                                          <div className="rounded-2xl border border-sky-200 bg-sky-50 px-3 py-2 text-[11px] font-semibold text-sky-700">
                                            Carryover {formatIngredientQuantity(entryUsage.usedCarryoverPortions)} portions
                                            {entryUsage.carryoverSourceDate ? ` from ${formatCarryoverDayLabel(entryUsage.carryoverSourceDate)}` : ''}
                                          </div>
                                        ) : null}
                                        {entryUsage?.usedCarryoverPortions === 0 && entryUsage?.createdCarryoverPortions > 0 ? (
                                          <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] font-semibold text-emerald-700">
                                            Carryover ready: {formatIngredientQuantity(entryUsage.createdCarryoverPortions)} portions
                                          </div>
                                        ) : null}
                                      </div>
                                    )}
                                  </>
                                );
                                return (
                                  <div key={entry.id} className={`pm-scroll-optimize-card pm-meal-planner-repeated-card min-w-0 rounded-[16px] border px-2.5 py-2.5 sm:rounded-[22px] sm:px-3 sm:py-3 ${isCarryoverEntry ? 'border-sky-100 bg-white' : 'border-slate-200 bg-slate-50/60'}`}>
                                    {isCarryoverEntry ? (
                                      <div className="block w-full text-left">
                                        {cardBody}
                                      </div>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => setDetailContext({
                                          recipe,
                                          entry,
                                          dateKey: day.key,
                                          mealSlot: slot,
                                          defaultServingMultiplier,
                                          adultCount: week?.adultCount ?? 1,
                                          kidCount: week?.kidCount ?? 0,
                                          canEditEntry: canModifyEntry,
                                          entryOwnerLabel,
                                        })}
                                        className="block w-full text-left transition hover:text-[var(--pm-accent-strong)]"
                                      >
                                        {cardBody}
                                      </button>
                                    )}

                                    <div className={`grid ${isCarryoverEntry ? 'mt-2 grid-cols-2 gap-1.5' : 'mt-3 grid-cols-2 gap-2'}`}>
                                      {isCarryoverEntry ? (
                                        <>
                                          {canMoveCarryover ? (
                                            <button
                                              type="button"
                                              onClick={() => void handleMoveCarryover(entry.id)}
                                              className="pm-subtle-button rounded-full px-2.5 py-2 text-[10px] font-semibold"
                                            >
                                              Move forward
                                            </button>
                                          ) : null}
                                          {canModifyEntry ? (
                                            <button
                                              type="button"
                                              onClick={() => void handleRemoveCarryover(entry.id)}
                                              className="rounded-full border border-rose-200 bg-rose-50 px-2.5 py-2 text-[10px] font-semibold text-rose-700 transition hover:bg-rose-100"
                                            >
                                              Remove
                                            </button>
                                          ) : (
                                            <span className="rounded-full border border-slate-200 bg-slate-100 px-2.5 py-2 text-[10px] font-semibold text-slate-600">
                                              Read only
                                            </span>
                                          )}
                                        </>
                                      ) : (
                                        canModifyEntry ? (
                                          <>
                                            <button
                                              type="button"
                                              onClick={() => openPicker(day.key, slot, { entryId: entry.id, audience: entry.audience || 'all' })}
                                              className="pm-subtle-button rounded-full px-3 py-2 text-[11px] font-semibold sm:text-xs"
                                            >
                                              Change
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => void handleRemovePlannedMeal(entry.id)}
                                              className="rounded-full border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] font-semibold text-rose-700 transition hover:bg-rose-100 sm:text-xs"
                                            >
                                              Remove
                                            </button>
                                            {canCreateCarryover ? (
                                              <button
                                                type="button"
                                                onClick={() => void handleCreateCarryover(entry.id)}
                                                className="col-span-2 rounded-full border border-sky-200 bg-sky-50 px-3 py-2 text-[11px] font-semibold text-sky-700 transition hover:bg-sky-100 sm:text-xs"
                                              >
                                                Carry over to next day
                                              </button>
                                            ) : null}
                                            {entryUsage?.hasCarryoverChild && entryUsage?.carryoverChildDate ? (
                                              <span className="col-span-2 rounded-full border border-sky-200 bg-sky-50 px-3 py-2 text-center text-[11px] font-semibold text-sky-700 sm:text-xs">
                                                Carried to {formatCarryoverTargetDayLabel(entryUsage.carryoverChildDate)}
                                              </span>
                                            ) : null}
                                          </>
                                        ) : (
                                          <>
                                            <span className="rounded-full border border-slate-200 bg-white px-3 py-2 text-[11px] font-semibold text-slate-600 sm:text-xs">
                                              {entryOwnerLabel}&apos;s plan
                                            </span>
                                            <span className="rounded-full border border-slate-200 bg-slate-100 px-3 py-2 text-[11px] font-semibold text-slate-600 sm:text-xs">
                                              Read only
                                            </span>
                                          </>
                                        )
                                      )}
                                    </div>

                                    {isCopyPromptVisible && !isCarryoverEntry ? (
                                      <div className="mt-3 rounded-[20px] border border-[var(--pm-accent)]/20 bg-[var(--pm-accent-soft)] px-3 py-3">
                                        <p className="text-sm font-semibold text-[var(--pm-accent-strong)]">Use the same for tomorrow?</p>
                                        <div className="mt-3 flex flex-wrap gap-2">
                                          <button type="button" onClick={() => void handleCopyToTomorrow()} className="rounded-full bg-white px-3 py-2 text-xs font-semibold text-[var(--pm-accent-strong)] shadow-sm">
                                            Yes, add to next day
                                          </button>
                                          <button type="button" onClick={() => setCopyPrompt(null)} className="rounded-full border border-white/70 px-3 py-2 text-xs font-semibold text-[var(--pm-accent-strong)]">
                                            No
                                          </button>
                                          <button type="button" onClick={handleChooseMoreDays} className="rounded-full border border-white/70 px-3 py-2 text-xs font-semibold text-[var(--pm-accent-strong)]">
                                            Choose more days
                                          </button>
                                        </div>
                                      </div>
                                    ) : null}
                                  </div>
                                );
                              })}

                              <button
                                type="button"
                                onClick={() => openPicker(day.key, slot, { audience: 'all' })}
                                className="flex w-full items-center justify-center gap-2 rounded-[18px] border border-dashed border-slate-300 px-3 py-3 text-[13px] font-semibold text-slate-500 transition hover:border-[var(--pm-accent)] hover:text-[var(--pm-accent-strong)] sm:rounded-[22px] sm:py-4 sm:text-sm"
                              >
                                <Plus className="h-4 w-4" />
                                {slotEntries.length > 0 ? (plannerIsShared ? 'Add to your plan' : 'Add another meal') : 'Add meal'}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    )}
                  />
                )})}
              </div>
              ) : null}
            </div>

            {(isRecipeLibraryVisible || isShoppingGenerationVisible) ? (
            <div className="w-full min-w-0 space-y-4">
              <div className={`pm-scroll-optimize-section pm-meal-planner-panel w-full min-w-0 rounded-[28px] border border-slate-200 bg-white p-4 shadow-sm sm:p-5 ${!isRecipeLibraryVisible ? 'hidden' : ''}`}>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="pm-kicker">Recipe library</p>
                    <h3 className="mt-2 text-xl font-semibold tracking-[-0.03em] text-slate-950">Pick from imported or manual meals</h3>
                  </div>
                  <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
                    <button type="button" onClick={() => setFormState(DEFAULT_FORM_STATE)} className="pm-subtle-button w-full rounded-full px-3 py-2 text-xs font-semibold sm:w-auto">
                      Add recipe
                    </button>
                  </div>
                </div>

                {isRecipeLibraryVisible ? (
                  <>
                    <div className="mt-4 flex flex-wrap gap-2">
                      <button type="button" onClick={() => setLibrarySlotFilter('all')} className={`rounded-full px-3 py-2 text-xs font-semibold ${librarySlotFilter === 'all' ? 'bg-[var(--pm-accent)] text-white' : 'border border-slate-200 bg-white text-slate-600'}`}>
                        All
                      </button>
                      {SLOT_ORDER.map((slot) => (
                        <button
                          key={slot}
                          type="button"
                          onClick={() => setLibrarySlotFilter(slot)}
                          className={`rounded-full px-3 py-2 text-xs font-semibold ${librarySlotFilter === slot ? 'bg-[var(--pm-accent)] text-white' : 'border border-slate-200 bg-white text-slate-600'}`}
                        >
                          {getMealSlotLabel(slot)}
                        </button>
                      ))}
                    </div>

                    <label className="relative mt-4 block">
                      <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        value={librarySearch}
                        onChange={(event) => setLibrarySearch(event.target.value)}
                        className="pm-input w-full rounded-2xl py-3 pl-11 pr-4 text-sm"
                        placeholder="Search recipe library"
                      />
                    </label>
                    <p className="mt-2 text-xs text-slate-500">
                      Showing {visibleLibraryRecipes.length} of {filteredLibraryRecipes.length} recipe{filteredLibraryRecipes.length === 1 ? '' : 's'}
                      {deferredLibrarySearch.trim() ? ` for "${deferredLibrarySearch.trim()}"` : ''}.
                    </p>

                    <div className="mt-4 max-h-[720px] space-y-3 overflow-y-auto pr-1">
                      {visibleLibraryRecipes.map((recipe) => (
                        <div key={recipe.id} className="pm-scroll-optimize-card pm-meal-planner-repeated-card rounded-[24px] border border-slate-200 bg-slate-50/70 p-4">
                          <button type="button" onClick={() => setDetailContext({
                            recipe,
                            entry: null,
                            dateKey: '',
                            mealSlot: recipe.mealSlot,
                            defaultServingMultiplier,
                            adultCount: week?.adultCount ?? 1,
                            kidCount: week?.kidCount ?? 0,
                          })} className="block w-full text-left">
                            <div className="flex flex-wrap gap-2 text-[11px] font-semibold text-slate-500">
                              <span className="rounded-full bg-white px-2.5 py-1 text-slate-600 shadow-sm">{getMealSlotLabel(recipe.mealSlot)}</span>
                              {recipe.sourcePdf ? (
                                <span className="hidden rounded-full bg-white px-2.5 py-1 text-slate-600 shadow-sm sm:inline-flex">{recipe.sourcePdf}</span>
                              ) : null}
                            </div>
                            <h4 className="mt-3 break-words text-base font-semibold text-slate-950">{recipe.name}</h4>
                            <p className="mt-2 text-sm text-slate-500">{isNameOnlyMeal(recipe) ? 'Recipe not added yet' : (recipeDisplayMetaById[recipe.id]?.libraryIngredients || '')}</p>
                          </button>
                          <div className="mt-3 flex flex-wrap gap-2">
                            {recipe.estimatedKcal ? (
                              <span className="rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-700">{recipe.estimatedKcal} kcal</span>
                            ) : null}
                            {recipe.yieldMode === 'batch' && recipe.batchYieldPortions ? (
                              <span className="rounded-full bg-sky-50 px-2.5 py-1 text-[11px] font-semibold text-sky-700">
                                Batch {recipe.batchYieldPortions} portions
                              </span>
                            ) : null}
                            <span className="rounded-full bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600 shadow-sm">
                              {recipe.recipeOrigin === 'manual' ? 'Manual' : 'Imported'}
                            </span>
                          </div>
                          <div className="mt-3 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
                            <button type="button" onClick={() => openQuickPlan(recipe)} className="pm-subtle-button rounded-full px-3 py-2 text-xs font-semibold">Add to week</button>
                            <button type="button" onClick={() => setFormState(buildRecipeFormState(recipe))} className="pm-subtle-button rounded-full px-3 py-2 text-xs font-semibold">{isNameOnlyMeal(recipe) ? 'Add recipe details' : 'Edit'}</button>
                            <button type="button" onClick={() => void duplicateRecipe(recipe)} className="pm-subtle-button rounded-full px-3 py-2 text-xs font-semibold">Duplicate</button>
                            <button type="button" onClick={() => void deleteRecipe(recipe.id)} className="rounded-full border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 transition hover:bg-rose-100">Delete</button>
                          </div>
                        </div>
                      ))}
                    </div>

                    {filteredLibraryRecipes.length > visibleLibraryRecipes.length ? (
                      <button
                        type="button"
                        onClick={() => setLibraryVisibleCount((previous) => previous + (isMobile ? MOBILE_LIBRARY_INITIAL_COUNT : DESKTOP_LIBRARY_INITIAL_COUNT))}
                        className="pm-subtle-button mt-4 w-full rounded-2xl px-4 py-3 text-sm font-semibold"
                      >
                        Show {Math.min(isMobile ? MOBILE_LIBRARY_INITIAL_COUNT : DESKTOP_LIBRARY_INITIAL_COUNT, filteredLibraryRecipes.length - visibleLibraryRecipes.length)} more recipes
                      </button>
                    ) : null}
                  </>
                ) : (
                  <div className="mt-4 rounded-[22px] border border-slate-200 bg-slate-50 px-4 py-4 text-sm text-slate-600">
                    Open the recipe library when you want to search, edit, or add meals to the week.
                  </div>
                )}
              </div>

              <div className={`pm-scroll-optimize-section pm-meal-planner-panel w-full min-w-0 rounded-[28px] border border-slate-200 bg-white p-4 shadow-sm sm:p-5 ${!isShoppingGenerationVisible ? 'hidden' : ''}`}>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="pm-kicker">Shopping generation</p>
                    <h3 className="mt-2 text-xl font-semibold tracking-[-0.03em] text-slate-950">Review before adding groceries</h3>
                  </div>
                </div>
                {isShoppingGenerationVisible ? (
                  <>
                    <p className="mt-2 text-sm leading-6 text-slate-500">
                      {isCombinedPlanView
                        ? 'The planner aggregates ingredients across every visible household plan for this week, including repeated meals across family members.'
                        : 'The planner aggregates ingredients across your week, including repeated meals like oats on multiple days.'}
                    </p>
                    <div className="mt-4 rounded-[20px] border border-sky-100 bg-sky-50 px-4 py-3 text-[13px] leading-5 text-sky-800">
                      <p className="font-semibold text-sky-900">Meal plan groceries are synced as one weekly batch.</p>
                      <p className="mt-1">
                        If you remove or change recipes after approving groceries, open this review again and press Update Shopping List. The generated batch is replaced, while manual groceries stay as they are.
                      </p>
                    </div>
                    <div className="mt-4 space-y-2 text-sm text-slate-600">
                      <div className="flex items-center justify-between gap-3 rounded-2xl bg-slate-50 px-3 py-2.5">
                        <span>Planned slots</span>
                        <span className="font-semibold text-slate-900">{plannerEntries.length}</span>
                      </div>
                      <div className="flex items-center justify-between gap-3 rounded-2xl bg-slate-50 px-3 py-2.5">
                        <span>Draft batch lines</span>
                        <span className="font-semibold text-slate-900">{plannerGroceryDraft.length}</span>
                      </div>
                      {hasApprovedGroceryBatch ? (
                        <div className="flex items-center justify-between gap-3 rounded-2xl bg-emerald-50 px-3 py-2.5 text-emerald-800">
                          <span>Shopping List batch</span>
                          <span className="font-semibold">Already synced</span>
                        </div>
                      ) : null}
                    </div>
                    <MissingMealIngredientsNotice meals={mealsWithoutIngredients} />
                    <button type="button" onClick={() => setShowReviewModal(true)} className="pm-toolbar-primary mt-4 w-full rounded-2xl px-4 py-3 text-sm font-semibold text-white">
                      {hasApprovedGroceryBatch ? 'Review / update groceries' : 'Review groceries'}
                    </button>
                  </>
                ) : (
                  <div className="mt-4 rounded-[22px] border border-slate-200 bg-slate-50 px-4 py-4 text-sm text-slate-600">
                    Open this summary when you want to review counts and send the week into Shopping List.
                  </div>
                )}
              </div>
            </div>
            ) : null}
          </div>
        </section>
      </div>

      {pickerContext ? (
        <RecipePickerModal
          recipes={recipes}
          slot={pickerContext.mealSlot}
          audience={pickerContext.audience || 'all'}
          onAudienceChange={(audience) => setPickerContext((previous) => (
            previous ? { ...previous, audience } : previous
          ))}
          onClose={() => setPickerContext(null)}
          onPick={handleRecipePicked}
          onCreateFromName={createMealFromName}
        />
      ) : null}

      {quickPlanContext ? (
        <QuickPlanRecipeModal
          recipe={quickPlanContext.recipe}
          weekDays={weekDays}
          initialDateKey={quickPlanContext.initialDateKey}
          initialSlot={quickPlanContext.initialSlot}
          initialAudience={quickPlanContext.initialAudience}
          onClose={() => setQuickPlanContext(null)}
          onAdd={({ dateKeys, mealSlot, audience }) => handleQuickPlanRecipe({
            recipe: quickPlanContext.recipe,
            dateKeys,
            mealSlot,
            audience,
          })}
        />
      ) : null}

      {detailContext ? (
        <RecipeDetailModal
          context={detailContext}
          onClose={() => setDetailContext(null)}
          onDeleteRecipe={async (recipe) => {
            try {
              await deleteRecipe(recipe.id);
              setDetailContext(null);
            } catch {
              // Error banner already set in the data hook.
            }
          }}
          onDuplicateRecipe={async (recipe) => {
            try {
              await duplicateRecipe(recipe);
            } catch {
              // Error banner already set in the data hook.
            }
          }}
          onEditRecipe={(recipe) => {
            setDetailContext(null);
            setFormState(buildRecipeFormState(recipe));
          }}
          onOpenPicker={() => {
            setDetailContext(null);
            setPickerContext({
              dateKey: detailContext.dateKey,
              mealSlot: detailContext.mealSlot,
              entryId: detailContext.entry?.id || '',
              audience: detailContext.entry?.audience || 'all',
            });
          }}
          onRemoveFromDay={async () => {
            try {
              await handleRemovePlannedMeal(detailContext.entry?.id || '');
              setDetailContext(null);
            } catch {
              // Error banner already set in the data hook.
            }
          }}
          onSaveEntryDetails={async ({ audience, servingMultiplier }) => {
            try {
              await upsertMealEntry({
                entryId: detailContext.entry?.id || '',
                date: detailContext.dateKey,
                mealSlot: detailContext.mealSlot,
                mealId: detailContext.recipe.id,
                audience,
                servingMultiplier,
                entryPosition: detailContext.entry?.entryPosition ?? null,
              });
              setDetailContext((previous) => previous ? {
                ...previous,
                entry: {
                  ...previous.entry,
                  audience,
                  servingMultiplier,
                },
              } : previous);
              setDetailContext(null);
            } catch {
              // Error banner already set in the data hook.
            }
          }}
        />
      ) : null}

      {formState ? (
        <RecipeFormModal
          initialState={formState}
          onClose={() => setFormState(null)}
          onSave={handleCreateOrUpdateRecipe}
          saving={saving}
          aiCleanupConfig={aiCleanupConfig}
          currentUserId={currentUserId}
        />
      ) : null}

      {showImportModal ? (
        <ImportRecipesModal
          onClose={() => setShowImportModal(false)}
          onImport={async (rows) => {
            try {
              await importRowsIntoLibrary(rows, { origin: 'imported' });
              setShowImportModal(false);
            } catch {
              // Error banner already set in the data hook.
            }
          }}
          saving={saving}
        />
      ) : null}

      {multiDayPrompt ? (
        <ChooseMoreDaysModal
          days={multiDayPrompt.days}
          onClose={() => setMultiDayPrompt(null)}
          onConfirm={async (selectedDays) => {
            try {
              await applyCopyToDates({
                recipeId: multiDayPrompt.recipeId,
                mealSlot: multiDayPrompt.mealSlot,
                dates: selectedDays,
                sourceEntryId: multiDayPrompt.sourceEntryId,
                audience: multiDayPrompt.audience,
              });
              setMultiDayPrompt(null);
              setCopyPrompt(null);
            } catch {
              // Error banner already set in the data hook.
            }
          }}
        />
      ) : null}

      {showReviewModal ? (
        <GroceryReviewModal
          draft={plannerGroceryDraft}
          mealsWithoutIngredients={mealsWithoutIngredients}
          canClearApprovedBatch={hasApprovedGroceryBatch}
          hiddenDraft={plannerHiddenGroceryDraft}
          onApprove={(draftOverride) => void handleApproveGroceries(draftOverride)}
          onClose={() => setShowReviewModal(false)}
          onExclude={(item) => handleExcludeGroceryDraftItem(item)}
          onRefreshSyncPreview={() => void refreshGrocerySyncPreview()}
          onRestore={(item) => handleRestoreExcludedGroceryDraftItem(item)}
          onRestoreAll={() => handleRestoreAllExcludedGroceryDraftItems()}
          reviewPending={groceryReviewPending}
          saving={saving}
          syncPreview={grocerySyncPreview}
          syncPreviewError={grocerySyncPreviewError}
          syncPreviewLoading={grocerySyncPreviewLoading}
          weekLabel={weekLabel}
        />
      ) : null}
    </div>
  );
}
