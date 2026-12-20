import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { readLocalJson, writeLocalJson } from '../utils/offlineState';
import { useTodoCandidateData, useTodoViewDerivedData } from '../hooks/useTodoViewDerivedData';
import {
  buildTodoCalendarSections,
  getTodoCreationDueDate,
} from '../utils/todoCalendarSections';
import TodoBoardView from './TodoBoardView';
import TodoBucketSection from './TodoBucketSection';
import TodoKanbanBoard from './TodoKanbanBoard';
import TodoEisenhowerMatrix from './TodoEisenhowerMatrix';
import TodoCalendarView from './TodoCalendarView';
import { calendarEntries } from '../utils/todoCalendar';
import TaskPlanningControls from './TaskPlanningControls';
import TaskCreationDialog from './TaskCreationDialog';
import TaskPlanSourceControls from './TaskPlanSourceControls';
import TaskProjectAssignment from './TaskProjectAssignment';
import { useTodoEisenhowerMatrix } from '../hooks/useTodoEisenhowerMatrix';
import { useLocalCalendarDay } from '../hooks/useLocalCalendarDay';
import { groupMatrixTasks, taskViewIdentity, matrixReference, DEFAULT_MATRIX_QUADRANT } from '../utils/todoEisenhower';
import TodoDetailDialog from './TodoDetailDialog';
import TodoViewHeaderControls from './TodoViewHeaderControls';
import { buildTodoCardKey, useTodoKanbanBoard } from '../hooks/useTodoKanbanBoard';
import { useTaskCardChecklists } from '../hooks/useTaskCardChecklists';
import { useTaskCompletionSession } from '../contexts/TaskCompletionSessionContext';
import { createTaskCompletionSession } from '../utils/taskCompletionSession';
import {
  TODO_FOCUS_VIEWS,
  isShoppingListProject,
  normalizeTodoFocusView,
} from '../utils/todoCommandCentre';
import {
  RECURRENCE_OPTIONS,
  SOURCE_FILTER_OPTIONS,
  TODO_COMMAND_STATE_KEY,
  TODO_FUTURE_MONTHS_KEY,
  TODO_VIEW_MODE_KEY,
  dueHint,
  isMatrixCreation,
  readTodoCommandState,
  recurrenceLabel,
  statusClass,
} from './todo/todoViewHelpers';
import { useTodoDataSources } from './todo/useTodoDataSources';
import { useTodoMutations } from './todo/useTodoMutations';
import { useTodoCompletionWorkflow } from './todo/useTodoCompletionWorkflow';
import { useTodoQuickAdd } from './todo/useTodoQuickAdd';
import { useTodoReorder } from './todo/useTodoReorder';
import { useTaskReminderPushAlerts } from '../hooks/useTaskReminderPushAlerts';
import { renderTodoCreationControls, renderTodoQuadrantCreation } from './todo/TodoCreationControls';
import { TodoStatusBanners } from './todo/TodoStatusBanners';

const TodoView = ({
  todos,
  projectData,
  registers,
  tracker,
  currentProject,
  currentUserId,
  currentUserName,
  isExternalView,
  readOnly = false,
  organizationMemberships,
  organizationAccessConfirmed = false,
  pendingFocusTodoId,
  onTodoFocusHandled,
  onAddTodo,
  onUpdateTodo,
  onRetryRecurringFollowUp,
  onDeleteTodo,
  onCompleteTodo,
  onOpenSourceTodo,
  onQuickCapture,
  quickCaptureStatus,
  onMoveToPlan,
  onReturnFromPlan,
  onOpenPlan,
  completionSession = null,
  isWorkspaceMounted = null,
}) => {
  const contextSession = useTaskCompletionSession();
  const fallbackSessionRef = useRef(null);
  const usingFallbackSession = !completionSession && !contextSession;
  if (usingFallbackSession && !fallbackSessionRef.current) {
    fallbackSessionRef.current = createTaskCompletionSession({ initialUserId: currentUserId });
  }
  if (usingFallbackSession && fallbackSessionRef.current) {
    fallbackSessionRef.current.setOwner(currentUserId);
  }
  const activeSession = completionSession || contextSession || fallbackSessionRef.current;
  const [sessionSnapshot, setSessionSnapshot] = useState(() => activeSession.getSnapshot());
  const mountedRef = useRef(true);
  const applyManualMutationResultRef = useRef(null);
  const initialCommandStateRef = useRef(null);
  if (!initialCommandStateRef.current) {
    initialCommandStateRef.current = readTodoCommandState();
  }
  const initialCommandState = initialCommandStateRef.current;
  const [searchQuery, setSearchQuery] = useState('');
  const matrixMemoryKey = `pmworkspace:todo-matrix-focus:v1:${currentUserId}`;
  const initialMatrixMemory = useRef(readLocalJson(matrixMemoryKey,{}));
  const [focusView, setFocusView] = useState(() => readLocalJson(TODO_VIEW_MODE_KEY,{})?.mode==='matrix'
    ? normalizeTodoFocusView(initialMatrixMemory.current.matrixFocus || TODO_FOCUS_VIEWS.today) : initialCommandState.focusView);
  const reminderAlerts = useTaskReminderPushAlerts({ enabled: !isExternalView, userId: currentUserId });
  const today = useLocalCalendarDay();
  const [calendarSelection, setCalendarSelection] = useState({ owner: currentUserId, day: today });
  const calendarDay = calendarSelection.owner === currentUserId ? calendarSelection.day : today;
  const matrixFocus = useRef(normalizeTodoFocusView(initialMatrixMemory.current.matrixFocus || TODO_FOCUS_VIEWS.today));
  const previousFocus = useRef(normalizeTodoFocusView(initialMatrixMemory.current.previousFocus || initialCommandState.focusView));
  const [scope, setScope] = useState(initialCommandState.scope);
  const [projectFilter, setProjectFilter] = useState(initialCommandState.projectFilter);
  const [sourceFilter, setSourceFilter] = useState(initialCommandState.sourceFilter);
  const [ownerFilter, setOwnerFilter] = useState(initialCommandState.ownerFilter);
  const [recurrenceFilter, setRecurrenceFilter] = useState(initialCommandState.recurrenceFilter);
  const [bucketFilter, setBucketFilter] = useState(initialCommandState.bucketFilter);

  const [projectOptions, setProjectOptions] = useState([]);
  const [allProjectsData, setAllProjectsData] = useState([]);
  const [allProjectManualTodos, setAllProjectManualTodos] = useState([]);
  const [loadingAllProjects, setLoadingAllProjects] = useState(false);
  const [sourceLoadState, setSourceLoadState] = useState({ owner: currentUserId, confirmed: false, error: '' });
  const [sourceReloadNonce, setSourceReloadNonce] = useState(0);
  const [planNotice, setPlanNotice] = useState('');
  const [planningDrafts, setPlanningDrafts] = useState({ owner: currentUserId, values: {} });
  const updatePlanningDraft = (todo, field, value, expected) => setPlanningDrafts((previous) => {
    if (currentOwner.current !== currentUserId) return previous;
    const values = previous.owner === currentUserId ? previous.values : {};
    const key = taskViewIdentity(todo);
    const next = { ...values[key] };
    if (value === undefined && expected !== undefined && next[field] !== expected) return previous;
    if (value === undefined) delete next[field]; else next[field] = value;
    return { owner: currentUserId, values: { ...values, [key]: next } };
  });
  const currentDrafts = planningDrafts.owner === currentUserId ? planningDrafts.values : {};
  const sourceOwner = useRef(currentUserId);
  const currentOwner = useRef(currentUserId);
  currentOwner.current = currentUserId;
  const sourceMutationRevision = useRef(0);
  const deadlineOperations = useRef({ owner: currentUserId, ids: new Set() });
  if (deadlineOperations.current.owner !== currentUserId) deadlineOperations.current = { owner: currentUserId, ids: new Set() };
  const [deadlineSaves, setDeadlineSaves] = useState({ owner: currentUserId, ids: {} });
  const currentDeadlineSaves = deadlineSaves.owner === currentUserId ? deadlineSaves.ids : {};
  const sourceCurrent = sourceLoadState.owner === currentUserId;
  const [showMobileFilters, setShowMobileFilters] = useState(false);
  const [selectedTodo, setSelectedTodo] = useState(null);
  const [viewMode, setViewMode] = useState(() => {
    const cached = readLocalJson(TODO_VIEW_MODE_KEY, {});
    if (cached?.mode === 'matrix') return 'matrix';
    if (cached?.mode === 'calendar' && !isExternalView) return 'calendar';
    if (cached?.mode === 'kanban') return 'kanban';
    if (cached?.mode === 'board' || cached?.mode === 'timeline') return 'timeline';
    return 'list';
  });
  const [showFutureMonths, setShowFutureMonths] = useState(() => {
    const cached = readLocalJson(TODO_FUTURE_MONTHS_KEY, {});
    return cached?.show === true;
  });
  const [quickAddValues, setQuickAddValues] = useState({});
  const [creationDrafts, setCreationDrafts] = useState({ owner: currentUserId, values: {} });
  const [creationOpen, setCreationOpen] = useState(false);
  const [creationKey, setCreationKey] = useState('matrix');
  const [, setCreationRevision] = useState(0);
  const creationRecords = useRef({ owner: currentUserId, records: new Map() });
  if (creationRecords.current.owner !== currentUserId) creationRecords.current = { owner: currentUserId, records: new Map() };
  const [quickAddProjectId, setQuickAddProjectId] = useState(initialCommandState.quickAddProjectId);
  const creationProjectContext = JSON.stringify([scope, currentProject?.id || null, [...projectFilter].sort()]);
  const defaultCreationProjectId = projectFilter.length === 1
    ? (projectFilter[0] === 'other' ? null : projectFilter[0])
    : projectFilter.length > 1 ? null : scope === 'project' ? currentProject?.id || null : null;
  const quickAddContext = `${currentUserId}:${creationProjectContext}:${quickAddProjectId}`;
  const quickAddUiScope = useRef({ context: quickAddContext });
  if (quickAddUiScope.current.context !== quickAddContext) quickAddUiScope.current = { context: quickAddContext };
  const quickAddOperations = useRef({ owner: currentUserId, pending: new Set() });
  if (quickAddOperations.current.owner !== currentUserId) {
    quickAddOperations.current = { owner: currentUserId, pending: new Set() };
  }
  const quickAddDraftVersions = useRef({});
  const [quickAddStatus, setQuickAddStatus] = useState({ context: quickAddContext, values: {} });
  const currentQuickAddStatus = { ...(quickAddStatus.context === quickAddContext ? quickAddStatus.values : {}) };
  quickAddOperations.current.pending.forEach((key) => { currentQuickAddStatus[key] = { saving: true }; });
  const [statusSavingId, setStatusSavingId] = useState('');
  const pendingCompletedTodos = useMemo(() => {
    const entries = sessionSnapshot?.userId === currentUserId
      ? sessionSnapshot.pendingEntries
      : [];
    return Object.fromEntries(
      entries
        .filter((entry) => entry.userId === currentUserId)
        .map((entry) => [
          entry.key,
          {
            todo: {
              ...entry.todo,
              status: 'Done',
              completedAt: entry.completedAt || entry.todo.completedAt || '',
            },
            bucketKey: entry.bucketKey,
            displayIndex: entry.displayIndex,
            committing: entry.committing,
          },
        ])
    );
  }, [currentUserId, sessionSnapshot]);
  const sessionAlert = sessionSnapshot?.userId === currentUserId ? (sessionSnapshot.alert || '') : '';
  const recurringRecoveries = useMemo(() => (
    sessionSnapshot?.userId === currentUserId ? (sessionSnapshot.recurringRecoveries || []) : []
  ), [currentUserId, sessionSnapshot]);
  const quickAddInputRefs = useRef(new Map());
  const previousProjectIdRef = useRef(currentProject?.id || null);
  const isMobile = useMediaQuery('(max-width: 768px)');
  const kanbanProjectMatches = projectFilter.length === 0 || (projectFilter.length === 1 && projectFilter[0] === currentProject?.id);
  const changeViewMode = (next) => {
    if (next === 'kanban' && !kanbanProjectMatches) {
      setPlanNotice('Kanban columns belong to the current project. Use List, Timeline or Matrix for your selected projects.');
      return;
    }
    if (next === 'matrix' && viewMode !== 'matrix') {
      previousFocus.current = focusView; setFocusView(matrixFocus.current);
    } else if (viewMode === 'matrix' && next !== 'matrix') {
      matrixFocus.current = focusView; setFocusView(previousFocus.current);
    }
    setViewMode(next);
  };
  useEffect(() => {
    if (viewMode === 'kanban' && !kanbanProjectMatches) setViewMode('list');
  }, [viewMode, kanbanProjectMatches]);

  const setQuickAddInputRef = (bucketKey, element) => {
    if (!bucketKey) return;
    if (element) {
      quickAddInputRefs.current.set(bucketKey, element);
      return;
    }
    quickAddInputRefs.current.delete(bucketKey);
  };

  const setQuickAddValue = (bucketKey, value) => {
    quickAddDraftVersions.current[bucketKey] = (quickAddDraftVersions.current[bucketKey] || 0) + 1;
    setQuickAddValues((prev) => ({
      ...prev,
      [bucketKey]: value
    }));
    if (!creationRecords.current.records.has(bucketKey) && !quickAddOperations.current.pending.has(bucketKey)) setQuickAddStatus(previous => {
      const values = { ...previous.values }; delete values[bucketKey]; return { ...previous, values };
    });
  };

  const creationDraft = (bucketKey) => {
    const fallbackDay = bucketKey.startsWith('calendar:') ? bucketKey.slice(9) : focusView === 'today' || focusView === 'tomorrow' ? getTodoCreationDueDate('today', today, focusView) : '';
    const dueDate = isMatrixCreation(bucketKey) ? '' : getTodoCreationDueDate(bucketKey, today, focusView);
    const stored = creationDrafts.owner === currentUserId ? creationDrafts.values[bucketKey] : undefined;
    const defaultOrganization = getProject(defaultCreationProjectId)?.organization_id;
    const viewerDefault = defaultOrganization && organizationMemberships?.some(entry =>
      entry.organizationId === defaultOrganization && entry.role === 'viewer');
    const projectId = stored?.projectExplicit && stored.projectContext === creationProjectContext
      ? stored.projectId : viewerDefault ? null : defaultCreationProjectId;
    return { dueDate, workDay: dueDate || fallbackDay, fallbackDay, repeat: 'none', quadrant: bucketKey.startsWith('matrix:') ? bucketKey.slice(7) : DEFAULT_MATRIX_QUADRANT, ...stored, projectId };
  };
  const changeCreationDraft = (bucketKey, patch) => {
    quickAddDraftVersions.current[bucketKey] = (quickAddDraftVersions.current[bucketKey] || 0) + 1;
    const base = creationDraft(bucketKey);
    setCreationDrafts(previous => ({ owner: currentUserId, values: { ...(previous.owner === currentUserId ? previous.values : {}), [bucketKey]: { ...base, ...patch, ...(Object.hasOwn(patch, 'projectId') ? { projectExplicit: true, projectContext: creationProjectContext } : {}) } } }));
  };
  const formatQuickAddDueHint = bucketKey => dueHint(creationDraft(bucketKey).dueDate);

  useEffect(() => {
    // Keep title/date drafts, but do not resurrect a destination override from
    // a project workspace the user has left.
    setCreationDrafts(previous => {
      if (previous.owner !== currentUserId) return previous;
      let changed = false;
      const values = Object.fromEntries(Object.entries(previous.values).map(([key, draft]) => {
        if (!draft.projectExplicit || draft.projectContext === creationProjectContext) return [key, draft];
        changed = true;
        return [key, { ...draft, projectExplicit: false }];
      }));
      return changed ? { ...previous, values } : previous;
    });
  }, [creationProjectContext, currentUserId]);

  useEffect(() => {
    writeLocalJson(TODO_VIEW_MODE_KEY, { mode: viewMode });
  }, [viewMode]);
  useEffect(() => {
    if (currentUserId && !isExternalView) writeLocalJson(matrixMemoryKey,{
      matrixFocus: viewMode==='matrix'?focusView:matrixFocus.current,
      previousFocus: viewMode==='matrix'?previousFocus.current:focusView,
    });
  }, [currentUserId, isExternalView, matrixMemoryKey, viewMode, focusView]);

  useEffect(() => {
    writeLocalJson(TODO_FUTURE_MONTHS_KEY, { show: showFutureMonths });
  }, [showFutureMonths]);

  useEffect(() => {
    writeLocalJson(TODO_COMMAND_STATE_KEY, {
      focusView,
      scope,
      projectFilter,
      sourceFilter,
      ownerFilter,
      recurrenceFilter,
      bucketFilter,
      quickAddProjectId,
    });
  }, [
    bucketFilter,
    focusView,
    ownerFilter,
    projectFilter,
    quickAddProjectId,
    recurrenceFilter,
    scope,
    sourceFilter,
  ]);

  useEffect(() => {
    if (!isMobile && showMobileFilters) {
      setShowMobileFilters(false);
    }
  }, [isMobile, showMobileFilters]);

  useEffect(() => {
    if (showFutureMonths) return;
    setBucketFilter((prev) => {
      const next = prev.filter((value) => !String(value).startsWith('month:'));
      return next.length === prev.length ? prev : next;
    });
  }, [showFutureMonths]);

  useEffect(() => {
    mountedRef.current = true;
    setSessionSnapshot(activeSession.getSnapshot());
    const unsubscribe = activeSession.subscribe(setSessionSnapshot);
    const unregisterSink = activeSession.registerViewSink({
      onManualResult: (result) => {
        applyManualMutationResultRef.current(result);
      },
      onProjectConfirmed: (confirmedProject) => {
        sourceMutationRevision.current += 1;
        setAllProjectsData((prev) => prev.map((project) => (
          project.id === confirmedProject.id ? { ...project, ...confirmedProject } : project
        )));
      },
    });
    return () => {
      mountedRef.current = false;
      unregisterSink();
      unsubscribe();
      if (usingFallbackSession && fallbackSessionRef.current) {
        fallbackSessionRef.current.dispose();
      }
    };
  }, [activeSession, usingFallbackSession]);

  useEffect(() => {
    const nextProjectId = currentProject?.id || null;
    if (previousProjectIdRef.current === nextProjectId) return;
    previousProjectIdRef.current = nextProjectId;
    if (scope === 'project') setProjectFilter([]);
  }, [currentProject?.id, scope]);

  useEffect(() => {
    if (sourceOwner.current === currentUserId) return;
    sourceOwner.current = currentUserId;
    setProjectOptions([]);
    setAllProjectsData([]);
    setAllProjectManualTodos([]);
    setSourceLoadState({ owner: currentUserId, confirmed: false, error: '' });
    setSelectedTodo(null);
    setStatusSavingId('');
    setPlanNotice('');
    setPlanningDrafts({ owner: currentUserId, values: {} });
    setQuickAddValues({}); setCreationDrafts({ owner: currentUserId, values: {} }); setCreationOpen(false);
  }, [currentUserId]);

  useTodoDataSources({
    activeSession,
    currentUserId,
    scope,
    sourceReloadNonce,
    sourceMutationRevision,
    setProjectOptions,
    setAllProjectsData,
    setAllProjectManualTodos,
    setLoadingAllProjects,
    setSourceLoadState,
    setSourceReloadNonce,
  });

  useEffect(() => {
    setQuickAddProjectId((currentValue) => {
      if (currentValue === 'other') return currentValue;
      if (projectOptions.some((project) => project.id === currentValue)) return currentValue;
      if (currentProject?.id && !isShoppingListProject(currentProject)) return currentProject.id;
      return projectOptions[0]?.id || 'other';
    });
  }, [currentProject, projectOptions]);

  const getProject = useCallback(projectId => projectId === currentProject?.id ? currentProject
    : sourceCurrent ? projectOptions.find(item => item.id === projectId) : null, [currentProject, projectOptions, sourceCurrent]);
  const canEditProject = useCallback((projectId) => {
    if (readOnly || isExternalView) return false;
    if (!projectId || projectId === 'other') return true;
    const project = getProject(projectId);
    if (!project) return false;
    if (!project.organization_id) return true;
    return Boolean(organizationMemberships?.some(entry => entry.organizationId === project.organization_id
      && ['owner', 'admin', 'member'].includes(entry.role)));
  }, [getProject, isExternalView, organizationMemberships, readOnly]);
  useEffect(() => {
    if (usingFallbackSession && organizationAccessConfirmed) activeSession.setOrganizationMemberships(currentUserId, organizationMemberships || []);
  }, [activeSession, currentUserId, organizationAccessConfirmed, organizationMemberships, usingFallbackSession]);
  const canEditTodo = useCallback(todo => Boolean(todo && canEditProject(todo.projectId)
    && canEditProject(todo.planLink?.projectId || todo.meta?.projectPlanLink?.projectId)), [canEditProject]);
  const projectOrganization = projectId => getProject(projectId)?.organization_id ?? null;
  const getTaskOrganizationIds = todo => [...new Set([
    projectOrganization(todo?.projectId),
    projectOrganization(todo?.planLink?.projectId || todo?.meta?.projectPlanLink?.projectId),
  ].filter(Boolean))];
  const canAssignTodo = (todo, projectId) => canEditTodo(todo) && canEditProject(projectId)
    && projectOrganization(todo.projectId) === projectOrganization(projectId);
  const accessRef = useRef({ canEditTodo, canAssignTodo, getTaskOrganizationIds });
  accessRef.current = { canEditTodo, canAssignTodo, getTaskOrganizationIds };
  const isOrganizationTodo = todo => getTaskOrganizationIds(todo).length > 0;
  const canPlanTodo = todo => canEditTodo(todo) && !(todo.isDerived && isOrganizationTodo(todo));
  const canChangePlanLink = todo => canEditTodo(todo) && !isOrganizationTodo(todo);
  const canReorderTodo = todo => canEditTodo(todo) && !(todo.isDerived && isOrganizationTodo(todo));
  const writableProjects = projectOptions.filter(item => canEditProject(item.id));
  const canWrite = !isExternalView && !readOnly;
  const supportsKanban = !currentProject?.organization_id;
  const accessibleSources = useMemo(() => {
    const canReadProject = item => !organizationAccessConfirmed || !item.organization_id
      || organizationMemberships?.some(entry => entry.organizationId === item.organization_id);
    const options = projectOptions.filter(canReadProject);
    const projects = allProjectsData.filter(canReadProject);
    const projectIds = new Set(projects.map(item => item.id));
    return { options, projects, manualTodos: allProjectManualTodos.filter(todo => !todo.projectId || projectIds.has(todo.projectId)) };
  }, [allProjectManualTodos, allProjectsData, organizationAccessConfirmed, organizationMemberships, projectOptions]);
  const candidates = useTodoCandidateData({
    sourcesConfirmed: sourceCurrent && sourceLoadState.confirmed,
    allProjectManualTodos: sourceCurrent ? accessibleSources.manualTodos : [],
    allProjectsData: sourceCurrent ? accessibleSources.projects : [],
    currentProject, projectData, projectOptions: sourceCurrent ? accessibleSources.options : [], registers, scope, todos, tracker,
  });
  const personalPlanTodos = [...new Map([...candidates.mergedOpenTodos, ...[...creationRecords.current.records.values()].map(record => record.task ? allProjectManualTodos.find(task => task._id === record.task._id) || record.task : null).filter(Boolean)].map(task => [taskViewIdentity(task), task])).values()];
  const personalPlan = useTodoEisenhowerMatrix({
    currentUserId, isExternalView, enabled: !isExternalView || viewMode === 'matrix',
    todos: personalPlanTodos, today, calendarEnabled: viewMode === 'calendar',
    computeGroups: false,
    canPlanTodo,
  });
  const latestPersonalPlan = useRef(personalPlan);
  latestPersonalPlan.current = personalPlan;
  const {
    activeFilterCount,
    calendarOpenTodos,
    allTodoItems,
    filteredTransientTodos,
    focusCounts,
    mergedOpenTodos,
    ownerOptions,
    projectSelectOptions,
    visibleOpenTodos,
  } = useTodoViewDerivedData({
    candidates,
    preferences: personalPlan.preferences,
    today,
    bucketFilter,
    currentProject,
    currentUserId,
    currentUserName,
    focusView: viewMode === 'calendar' ? 'all' : focusView,
    isExternalView,
    ownerFilter,
    pendingCompletedTodos,
    projectFilter,
    projectOptions: accessibleSources.options,
    recurrenceFilter,
    scope,
    searchQuery,
    sourceFilter,
  });

  useEffect(() => {
    if (!pendingFocusTodoId) return undefined;

    const matchingTodo = mergedOpenTodos.find((item) => item._id === pendingFocusTodoId);
    if (!matchingTodo) return undefined;

    setSelectedTodo(matchingTodo);
    onTodoFocusHandled?.();
    return undefined;
  }, [mergedOpenTodos, onTodoFocusHandled, pendingFocusTodoId]);

  useEffect(() => {
    if (!sourceCurrent || !selectedTodo) return;
    const nextSelected = allTodoItems.find((item) => taskViewIdentity(item) === taskViewIdentity(selectedTodo)) || null;
    if (!nextSelected) {
      setSelectedTodo(null);
      return;
    }
    if (nextSelected !== selectedTodo) {
      setSelectedTodo(nextSelected);
    }
  }, [allTodoItems, selectedTodo, sourceCurrent]);

  const {
    applyManualMutationResult,
    handleUpdateTodo,
    textDrafts,
    handleDeleteTodo,
  } = useTodoMutations({
    accessRef,
    allTodoItems,
    currentOwner,
    currentUserId,
    deadlineOperations,
    latestPersonalPlan,
    mountedRef,
    onDeleteTodo,
    onUpdateTodo,
    pendingCompletedTodos,
    projectOptions,
    setAllProjectManualTodos,
    setDeadlineSaves,
    setPlanNotice,
    setPlanningDrafts,
    setSelectedTodo,
    sourceMutationRevision,
  });

  const allProjectsDataRef = useRef(allProjectsData);
  allProjectsDataRef.current = allProjectsData;
  const allTodoItemsRef = useRef(allTodoItems);
  allTodoItemsRef.current = allTodoItems;
  const currentProjectRef = useRef(currentProject);
  currentProjectRef.current = currentProject;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const onUpdateTodoRef = useRef(onUpdateTodo);
  onUpdateTodoRef.current = onUpdateTodo;
  const onCompleteTodoRef = useRef(onCompleteTodo);
  onCompleteTodoRef.current = onCompleteTodo;
  const onRetryRecurringFollowUpRef = useRef(onRetryRecurringFollowUp);
  onRetryRecurringFollowUpRef.current = onRetryRecurringFollowUp;
  const isWorkspaceMountedRef = useRef(isWorkspaceMounted);
  isWorkspaceMountedRef.current = isWorkspaceMounted;
  const textDraftsRef = useRef(textDrafts);
  textDraftsRef.current = textDrafts;
  const handleUpdateTodoRef = useRef(handleUpdateTodo);
  handleUpdateTodoRef.current = handleUpdateTodo;
  applyManualMutationResultRef.current = applyManualMutationResult;

  const {
    retryRecurringRecovery,
    handleCompleteTodo,
    handleDetailStatusChange,
  } = useTodoCompletionWorkflow({
    accessRef,
    activeSession,
    allProjectsDataRef,
    allTodoItemsRef,
    applyManualMutationResultRef,
    currentOwner,
    currentProjectRef,
    currentUserId,
    deadlineOperations,
    handleUpdateTodo,
    handleUpdateTodoRef,
    isExternalView,
    isMobile,
    isWorkspaceMountedRef,
    mountedRef,
    onCompleteTodo,
    onCompleteTodoRef,
    onRetryRecurringFollowUpRef,
    onUpdateTodoRef,
    pendingCompletedTodos,
    setAllProjectsData,
    setPlanNotice,
    setStatusSavingId,
    sourceMutationRevision,
    textDrafts,
    textDraftsRef,
  });

  const showCompletionTick = canWrite;
  const showQuickAdd = canWrite;

  const {
    addColumn,
    cardOrderOverrides,
    columns,
    columnsLoading,
    createCardInColumn,
    kanbanAvailable: boardAvailable,
    kanbanMessage,
    moveCardToColumn,
    moveCardToPosition,
    renameColumn,
  } = useTodoKanbanBoard({
    enabled: supportsKanban && viewMode !== 'matrix',
    currentProject,
    currentUserId,
    isExternalView,
    onAddTodo,
    onUpdateTodo: handleUpdateTodo,
    preferences: personalPlan.preferences,
    scope,
    visibleOpenTodos,
  });
  const kanbanAvailable = supportsKanban && boardAvailable && kanbanProjectMatches;

  const visibleOpenTodosWithCardOrder = useMemo(() => (
    visibleOpenTodos.map((todo) => {
      const savedPosition = cardOrderOverrides[buildTodoCardKey(todo)];
      return Number.isFinite(Number(savedPosition))
        ? { ...todo, boardPosition: Number(savedPosition) }
        : todo;
    })
  ), [cardOrderOverrides, visibleOpenTodos]);

  const {
    sections: allBucketSections,
    futureMonthSections,
    futureItemCount,
  } = buildTodoCalendarSections(visibleOpenTodosWithCardOrder, {
    today,
    showFutureMonths,
    preferences: personalPlan.preferences,
  });

  const filterableBucketSections = showFutureMonths
    ? allBucketSections
    : allBucketSections.filter((bucket) => !bucket.key.startsWith('month:'));
  const matrixSections = useMemo(
    () => buildTodoCalendarSections(visibleOpenTodos, {
      today,
      showFutureMonths: true,
      preferences: personalPlan.preferences,
    }).sections,
    [personalPlan.preferences, today, visibleOpenTodos],
  );
  const matrixTodos = useMemo(
    () => matrixSections
      .filter((section) => !bucketFilter.length || bucketFilter.includes(section.key))
      .flatMap((section) => section.items)
      .filter((item) => {
        if (isExternalView) return true;
        const ref = matrixReference(item);
        return !ref || personalPlan.isKeyCovered(ref.task_key);
      }),
    [bucketFilter, isExternalView, matrixSections, personalPlan],
  );
  const matrix = useMemo(
    () => ({ ...personalPlan, groups: groupMatrixTasks(matrixTodos, personalPlan.preferences, today) }),
    [matrixTodos, personalPlan, today],
  );

  const filteredBucketSections = filterableBucketSections.filter((bucket) => (
    bucketFilter.length === 0 || bucketFilter.includes(bucket.key)
  ));

  const bucketSections = filteredBucketSections.map((bucket) => {
    const displayItems = [...bucket.items];
    filteredTransientTodos
      .filter((entry) => entry.bucketKey === bucket.key)
      .sort((a, b) => a.displayIndex - b.displayIndex)
      .forEach((entry) => {
        const insertAt = Math.max(0, Math.min(entry.displayIndex, displayItems.length));
        displayItems.splice(insertAt, 0, entry.todo);
      });

    return {
      ...bucket,
      displayItems,
    };
  });

  const { handleQuickAddSubmit, showCreatedTask } = useTodoQuickAdd({
    activeFilterCount,
    cardOrderOverrides,
    creationDraft,
    creationRecords,
    currentOwner,
    currentProject,
    currentUserId,
    focusView,
    isExternalView: !canWrite,
    latestPersonalPlan,
    mergedOpenTodos,
    onAddTodo,
    personalPlan,
    personalPlanTodos,
    projectOptions: writableProjects,
    quickAddContext,
    quickAddDraftVersions,
    quickAddInputRefs,
    quickAddOperations,
    quickAddUiScope,
    quickAddValues,
    scope,
    searchQuery,
    setAllProjectManualTodos,
    setBucketFilter,
    setCreationDrafts,
    setCreationOpen,
    setCreationRevision,
    setFocusView,
    setOwnerFilter,
    setQuickAddStatus,
    setQuickAddValues,
    setRecurrenceFilter,
    setScope,
    setSearchQuery,
    setSelectedTodo,
    setShowFutureMonths,
    setSourceFilter,
    sourceMutationRevision,
    today,
  });

  const creationControls = bucketKey => renderTodoCreationControls({
    bucketKey,
    creationDraft,
    creationRecords,
    currentQuickAddStatus,
    handleQuickAddSubmit,
    onChangeCreationDraft: changeCreationDraft,
    personalPlan,
    projectOptions: writableProjects,
    quickAddValues,
    scope,
    showCreatedTask,
    today,
  });
  const openCreation = key => { setCreationKey(key); setCreationOpen(true); };
  const quadrantCreation = quadrant => renderTodoQuadrantCreation({
    quadrant,
    creationDraft,
    currentQuickAddStatus,
    handleQuickAddSubmit,
    openCreation,
    projectOptions: writableProjects,
    quickAddValues,
    setQuickAddInputRef,
    setQuickAddValue,
    showCreatedTask,
  });

  const {
    todoDragState,
    canDragReorderTodo,
    canMoveTodoByOffset,
    handleTodoReorderMove,
    handleTodoReorderDragStart,
    handleTodoReorderDragOver,
    handleTodoReorderDrop,
    handleTodoReorderDragEnd,
  } = useTodoReorder({
    bucketSections,
    canReorderTodo,
    handleUpdateTodo,
    isExternalView: !canWrite,
    moveCardToPosition,
    onUpdateTodo,
    preferences: personalPlan.preferences,
    scope,
    today,
  });

  const clearAllFilters = useCallback(() => {
    setProjectFilter([]);
    setSourceFilter([]);
    setOwnerFilter([]);
    setRecurrenceFilter([]);
    setBucketFilter([]);
  }, []);

  const handleFocusViewChange = useCallback((nextFocusView) => {
    setFocusView(normalizeTodoFocusView(nextFocusView));
    setSourceFilter([]);
    setOwnerFilter([]);
    setRecurrenceFilter([]);
    setBucketFilter([]);
    setSearchQuery('');
    if (viewMode === 'kanban') setViewMode('list');
  }, [viewMode]);

  const handleScopeChange = useCallback((nextScope) => {
    setFocusView(TODO_FOCUS_VIEWS.all);
    setScope(nextScope === 'all' ? 'all' : 'project');
    setProjectFilter([]);
    if (nextScope === 'all' && viewMode === 'kanban') setViewMode('list');
  }, [viewMode]);

  const handleProjectFilterChange = nextProjects => {
    setProjectFilter(nextProjects);
    // Kanban columns belong to the current project; use the cross-project
    // list composer when the selected destination cannot use that board.
    if (viewMode === 'kanban' && nextProjects.length > 0 && (nextProjects.length !== 1 || nextProjects[0] !== currentProject?.id)) setViewMode('list');
  };

  const selectedTodoCanEdit = canEditTodo(selectedTodo) && !currentDeadlineSaves[selectedTodo?._id] && !selectedTodo?.isDerived && selectedTodo?.status !== 'Done';
  const checklistSourceTodos = useMemo(() => {
    const todoMap = new Map();
    visibleOpenTodos.forEach((todo) => {
      if (todo?._id) todoMap.set(taskViewIdentity(todo), todo);
    });
    if (selectedTodo?._id) {
      todoMap.set(taskViewIdentity(selectedTodo), selectedTodo);
    }
    return [...todoMap.values()];
  }, [selectedTodo, visibleOpenTodos]);

  const {
    addChecklist,
    addChecklistItems,
    checklistMessage,
    checklistsAvailable,
    checklistsLoading,
    checklistsSaving,
    retryChecklists,
    deleteChecklist,
    deleteChecklistItem,
    getChecklistSummaryForTodo,
    getChecklistsForTodo,
    moveChecklistItem,
    renameChecklist,
    renameChecklistItem,
    toggleChecklistItem,
  } = useTaskCardChecklists({
    currentUserId,
    isExternalView: !canWrite,
    todos: checklistSourceTodos.filter(todo => !isOrganizationTodo(todo)),
  });
  const selectedTodoChecklists = selectedTodo ? getChecklistsForTodo(selectedTodo) : [];
  const checklistSupported = !isOrganizationTodo(selectedTodo);
  const selectedTodoCanEditChecklist = checklistSupported && canEditTodo(selectedTodo) && selectedTodo?.status !== 'Done';
  const selectedPlanningControls = selectedTodo && canPlanTodo(selectedTodo) && selectedTodo.status !== 'Done' ? <TaskPlanningControls presentation="editor" key={taskViewIdentity(selectedTodo)} todo={selectedTodo} matrix={personalPlan} today={today} deadlinePending={Boolean(currentDeadlineSaves[selectedTodo._id])} draft={currentDrafts[taskViewIdentity(selectedTodo)]} onDraftChange={(field, value, expected) => updatePlanningDraft(selectedTodo, field, value, expected)} onUpdateTodo={handleUpdateTodo} onOpenSourceTodo={onOpenSourceTodo} onNotice={setPlanNotice} /> : null;
  const selectedPlanLink = selectedTodo?.planLink || selectedTodo?.meta?.projectPlanLink;
  const selectedCanChangePlanLink = canChangePlanLink(selectedTodo);
  const selectedSourcePlanControls = !isExternalView && selectedTodo && (selectedPlanLink || (selectedCanChangePlanLink && onMoveToPlan))
    ? <TaskPlanSourceControls key={`promotion:${taskViewIdentity(selectedTodo)}`} todo={selectedTodo} projects={writableProjects.filter(item => !item.organization_id)} onMove={selectedCanChangePlanLink ? onMoveToPlan : undefined} onOpen={onOpenPlan} onReturn={selectedCanChangePlanLink ? onReturnFromPlan : undefined} /> : null;
  const selectedProjectAssignment = selectedTodo ? <TaskProjectAssignment key={`assignment:${taskViewIdentity(selectedTodo)}`} todo={selectedTodo} projects={writableProjects.filter(item => canAssignTodo(selectedTodo, item.id))} allowUnassigned={canAssignTodo(selectedTodo, null)} canEdit={selectedTodoCanEdit} onUpdateTodo={handleUpdateTodo} /> : null;
  const retryAllProjects = () => {
    setSourceReloadNonce((value) => value + 1);
    void personalPlan.reload();
    void retryChecklists();
  };

  return (
    <div className="pm-task-ui w-full h-full p-4 sm:p-6 overflow-auto">
      <div className="max-w-[1480px] mx-auto bg-white rounded-xl shadow-sm border border-slate-200 flex flex-col min-h-[500px]">
        <TodoViewHeaderControls
          activeFilterCount={activeFilterCount}
          bucketFilter={bucketFilter}
          bucketOptions={(viewMode === 'calendar' ? [] : viewMode==='matrix'?matrixSections:filterableBucketSections).map((bucket) => ({ value: bucket.key, label: bucket.label }))}
          clearAllFilters={clearAllFilters}
          focusCounts={focusCounts}
          focusView={focusView}
          futureItemCount={futureItemCount}
          futureMonthCount={futureMonthSections.length}
          isMobile={isMobile}
          loadingAllProjects={loadingAllProjects}
          ownerFilter={ownerFilter}
          ownerOptions={ownerOptions}
          onFocusViewChange={handleFocusViewChange}
          onQuickCapture={isExternalView ? undefined : onQuickCapture}
          onAddMatrixTask={canWrite && onAddTodo ? () => openCreation(viewMode === 'calendar' ? `calendar:${calendarDay}` : 'matrix') : undefined}
          quickCaptureStatus={isExternalView ? undefined : quickCaptureStatus}
          onScopeChange={handleScopeChange}
          onRefreshTasks={scope === 'all' ? retryAllProjects : undefined}
          projectFilter={projectFilter}
          projectSelectOptions={projectSelectOptions}
          recurrenceFilter={recurrenceFilter}
          recurrenceOptions={RECURRENCE_OPTIONS}
          scope={scope}
          searchQuery={searchQuery}
          setBucketFilter={setBucketFilter}
          setOwnerFilter={setOwnerFilter}
          setProjectFilter={handleProjectFilterChange}
          setRecurrenceFilter={setRecurrenceFilter}
          setSearchQuery={setSearchQuery}
          setShowFutureMonths={setShowFutureMonths}
          setShowMobileFilters={setShowMobileFilters}
          setViewMode={changeViewMode}
          showFutureMonths={showFutureMonths}
          showMobileFilters={showMobileFilters}
          sourceFilter={sourceFilter}
          sourceOptions={SOURCE_FILTER_OPTIONS.filter((option) => option.value !== 'all')}
          setSourceFilter={setSourceFilter}
          viewMode={viewMode}
          calendarAvailable={!isExternalView}
          reminderAlerts={!isExternalView ? reminderAlerts : null}
          visibleOpenTodos={viewMode === 'calendar' ? calendarOpenTodos : visibleOpenTodos}
        />

        <TodoStatusBanners
          activeSession={activeSession}
          isExternalView={isExternalView}
          loadingAllProjects={loadingAllProjects}
          onRetryAllProjects={retryAllProjects}
          personalPlan={personalPlan}
          planNotice={planNotice}
          recurringRecoveries={recurringRecoveries.filter(record => canEditTodo(record.sourceTodo))}
          retryRecurringRecovery={retryRecurringRecovery}
          scope={scope}
          sessionAlert={sessionAlert}
          sourceCurrent={sourceCurrent}
          sourceLoadState={sourceLoadState}
        />
        {!isExternalView ? <div hidden={viewMode !== 'calendar'}><TodoCalendarView key={currentUserId} owner={currentUserId} enabled={viewMode === 'calendar'} today={today} selectedDay={calendarDay} onSelectDay={day => setCalendarSelection({ owner: currentUserId, day })}
          entries={calendarEntries(calendarOpenTodos, personalPlan.preferences)} allEntries={calendarEntries(mergedOpenTodos, personalPlan.preferences)}
          plan={personalPlan} isMobile={isMobile} onOpenTodo={setSelectedTodo} canPlanTodo={canPlanTodo} canEditTodo={canEditTodo}
          isLocked={todo => !sourceCurrent || scope === 'all' && !sourceLoadState.confirmed || Boolean(currentDeadlineSaves[todo._id] || deadlineOperations.current.ids.has(todo._id) || pendingCompletedTodos[taskViewIdentity(todo)])}
          onPlanSlot={(todo, slot, expected) => {
            if (currentOwner.current !== currentUserId || !sourceCurrent || scope === 'all' && !sourceLoadState.confirmed || deadlineOperations.current.ids.has(todo._id) || pendingCompletedTodos[taskViewIdentity(todo)] || !mergedOpenTodos.some(item => taskViewIdentity(item) === taskViewIdentity(todo))) return Promise.resolve(false);
            return personalPlan.planSlot(todo, slot, expected);
          }} handleCompleteTodo={handleCompleteTodo} transientTodos={Object.values(pendingCompletedTodos)} /></div> : null}
        {((scope === 'all' && !sourceLoadState.confirmed) || (!isExternalView && !personalPlan.ready)) && !visibleOpenTodos.length ? null : viewMode === 'matrix' ? (
          <TodoEisenhowerMatrix readOnly={readOnly} canEditTodo={canEditTodo} canPlanTodo={canPlanTodo} matrix={matrix} currentUserId={currentUserId} today={today} isMobile={isMobile} isExternalView={isExternalView} onOpenTodo={setSelectedTodo} onOpenSourceTodo={onOpenSourceTodo} onUpdateTodo={handleUpdateTodo} onNotice={setPlanNotice} planningDrafts={currentDrafts} onPlanningDraftChange={updatePlanningDraft} deadlineSaves={currentDeadlineSaves} handleCompleteTodo={handleCompleteTodo} getChecklistSummary={getChecklistSummaryForTodo} transientTodos={filteredTransientTodos} renderCreation={canWrite && onAddTodo ? quadrantCreation : undefined}/>
        ) : viewMode === 'calendar' && !isExternalView ? null : viewMode === 'timeline' ? (
          <TodoBoardView
            canEditTodo={canEditTodo}
            bucketSections={bucketSections}
            canReorderTodo={canDragReorderTodo}
            canMoveTodo={canMoveTodoByOffset}
            draggedTodoId={todoDragState.todo?._id || ''}
            dropTarget={todoDragState.target}
            formatQuickAddDueHint={formatQuickAddDueHint}
            handleCompleteTodo={handleCompleteTodo}
            handleQuickAddSubmit={handleQuickAddSubmit}
            isExternalView={isExternalView}
            matrixPreferences={personalPlan.preferences}
            onDeleteTodo={handleDeleteTodo}
            onReorderDragEnd={handleTodoReorderDragEnd}
            onReorderDragOver={handleTodoReorderDragOver}
            onReorderDragStart={handleTodoReorderDragStart}
            onReorderDrop={handleTodoReorderDrop}
            onReorderMove={handleTodoReorderMove}
            onOpenTodo={setSelectedTodo}
            pendingCompletedTodos={pendingCompletedTodos}
            projectOptions={projectOptions}
            quickAddProjectId={quickAddProjectId}
            quickAddValues={quickAddValues}
            quickAddStatus={currentQuickAddStatus}
            creationControls={creationControls}
            setQuickAddInputRef={setQuickAddInputRef}
            setQuickAddProjectId={setQuickAddProjectId}
            setQuickAddValue={setQuickAddValue}
            showProjectPicker={scope === 'all'}
            showCompletionTick={showCompletionTick}
            showQuickAdd={showQuickAdd}
            statusClass={statusClass}
            getChecklistSummary={getChecklistSummaryForTodo}
          />
        ) : viewMode === 'kanban' ? (
          <TodoKanbanBoard
            addColumn={addColumn}
            columns={columns}
            columnsLoading={columnsLoading}
            createCardInColumn={createCardInColumn}
            handleCompleteTodo={handleCompleteTodo}
            isExternalView={isExternalView}
            kanbanAvailable={kanbanAvailable}
            kanbanMessage={kanbanMessage}
            matrixPreferences={personalPlan.preferences}
            unavailableMessage={supportsKanban ? undefined : "Kanban is available in Personal projects."}
            moveCardToColumn={moveCardToColumn}
            onDeleteTodo={handleDeleteTodo}
            onOpenTodo={setSelectedTodo}
            pendingCompletedTodos={pendingCompletedTodos}
            renameColumn={renameColumn}
            showCompletionTick={showCompletionTick}
            statusClass={statusClass}
            getChecklistSummary={getChecklistSummaryForTodo}
          />
        ) : (
          <div className="space-y-3 px-3 py-3 sm:px-4">
            {bucketSections.map((bucket) => (
              <TodoBucketSection
                canEditTodo={canEditTodo}
                key={bucket.key}
                bucket={bucket}
                canReorderTodo={canDragReorderTodo}
                canMoveTodo={canMoveTodoByOffset}
                displayItems={bucket.displayItems}
                draggedTodoId={todoDragState.todo?._id || ''}
                dropTarget={todoDragState.target}
                formatQuickAddDueHint={formatQuickAddDueHint}
                getChecklistSummary={getChecklistSummaryForTodo}
                handleCompleteTodo={handleCompleteTodo}
                handleQuickAddSubmit={handleQuickAddSubmit}
                isExternalView={isExternalView}
                isMobile={isMobile}
                matrixPreferences={personalPlan.preferences}
                onDeleteTodo={handleDeleteTodo}
                onReorderDragEnd={handleTodoReorderDragEnd}
                onReorderDragOver={handleTodoReorderDragOver}
                onReorderDragStart={handleTodoReorderDragStart}
                onReorderDrop={handleTodoReorderDrop}
                onReorderMove={handleTodoReorderMove}
                pendingCompletedTodos={pendingCompletedTodos}
                projectOptions={projectOptions}
                quickAddProjectId={quickAddProjectId}
                quickAddValues={quickAddValues}
                quickAddStatus={currentQuickAddStatus}
                creationControls={creationControls}
                setSelectedMobileTodo={setSelectedTodo}
                setQuickAddInputRef={setQuickAddInputRef}
                setQuickAddProjectId={setQuickAddProjectId}
                setQuickAddValue={setQuickAddValue}
                showProjectPicker={scope === 'all'}
                showCompletionTick={showCompletionTick}
                showQuickAdd={showQuickAdd}
                statusClass={statusClass}
              />
            ))}
          </div>
        )}
      </div>

      {creationOpen && canWrite ? <TaskCreationDialog key={`${currentUserId}:${creationKey}`} title={quickAddValues[creationKey] || ''} setTitle={value => setQuickAddValue(creationKey, value)} draft={creationDraft(creationKey)} onChange={patch => changeCreationDraft(creationKey, patch)} today={today} projects={writableProjects} onSubmit={() => handleQuickAddSubmit(creationKey)} onReviewRetry={() => handleQuickAddSubmit(creationKey, true)} currentPersonalDay={personalPlan.preferences[matrixReference(currentQuickAddStatus[creationKey]?.task)?.task_key]?.planned_day} requestedPersonalDay={creationRecords.current.records.get(creationKey)?.draft.workDay} onClose={() => setCreationOpen(false)} status={currentQuickAddStatus[creationKey]} onShowTask={showCreatedTask} /> : null}
      {sourceCurrent && selectedTodo ? (
        <TodoDetailDialog
          key={`${currentUserId}:${taskViewIdentity(selectedTodo)}`}
          isMobile={isMobile}
          sourcePlanControls={selectedSourcePlanControls}
          projectAssignmentControls={selectedProjectAssignment}
          planningControls={selectedPlanningControls}
          todo={selectedTodo}
          canEdit={selectedTodoCanEdit}
          projectOptions={projectOptions}
          onClose={() => setSelectedTodo(null)}
          onDeleteTodo={handleDeleteTodo}
          onUpdateTodo={handleUpdateTodo}
          onChangeStatus={handleDetailStatusChange}
          statusSaving={Boolean(statusSavingId && statusSavingId === selectedTodo._id)}
          titleDraft={textDrafts.read(selectedTodo, 'title')}
          onTitleChange={value => textDrafts.change(selectedTodo, value, 'title')}
          onSaveTitle={() => textDrafts.save(selectedTodo, 'title')}
          descriptionDraft={textDrafts.read(selectedTodo)}
          onDescriptionChange={value => textDrafts.change(selectedTodo, value)}
          onSaveDescription={() => textDrafts.save(selectedTodo)}
          recurrenceLabel={recurrenceLabel}
          recurrenceOptions={RECURRENCE_OPTIONS}
          statusClass={statusClass}
          checklists={selectedTodoChecklists}
          checklistCanEdit={selectedTodoCanEditChecklist}
          checklistsAvailable={checklistSupported && checklistsAvailable}
          checklistsLoading={checklistsLoading}
          checklistMessage={checklistSupported ? checklistMessage : "Checklists are available in Personal projects."}
          checklistsSaving={checklistsSaving}
          onRetryChecklists={checklistSupported ? retryChecklists : undefined}
          onAddChecklist={() => addChecklist(selectedTodo)}
          onAddChecklistItems={addChecklistItems}
          onDeleteChecklist={deleteChecklist}
          onDeleteChecklistItem={deleteChecklistItem}
          onMoveChecklistItem={moveChecklistItem}
          onRenameChecklist={renameChecklist}
          onRenameChecklistItem={renameChecklistItem}
          onToggleChecklistItem={toggleChecklistItem}
          reminderAlerts={!isExternalView ? reminderAlerts : null}
        />
      ) : null}
    </div>
  );
};

export default TodoView;
