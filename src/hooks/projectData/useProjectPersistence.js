import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { createEmptyRegisters, createEmptyStatusReport } from './defaults';
import { readPromotionSnapshot, writePromotionTransaction } from './taskPlanTransactions';
import { mapManualTodoRow } from './manualTodoUtils';
import { normalizeLoadedProjectState, buildProjectUpdatePayload } from './loadSave';
import {
  enqueueProjectSyncOp,
  applyProjectSyncQueueToState,
} from './projectSync';
import {
  buildProjectSnapshotKey,
  readOfflineJson,
  writeLocalJson,
} from '../../utils/offlineState';
import {
  isDirectProjectMutationFallbackError,
  syncProjectRegisterDelete,
  syncProjectRegisterPatch,
  syncProjectRegisterUpsert,
  syncProjectStatusReportField,
} from './directProjectMutations';

const buildProjectPlanSignature = ({
  projectData,
  tracker,
  baseline,
}) => JSON.stringify({
  tasks: projectData,
  tracker,
  baseline,
});

const buildProjectCollaborativeSignature = ({
  registers,
  statusReport,
}) => JSON.stringify({
  registers,
  statusReport,
});

export function useProjectPersistence({
  baseline,
  isOnline,
  loadTodos,
  now,
  projectData,
  projectId,
  readOnly = false,
  registers,
  setBaselineState,
  setLastSaved,
  setOfflinePendingSync,
  setProjectData,
  setRegisters,
  setStatusReport,
  setTodoQueue,
  setTodos,
  setTracker,
  setUsingOfflineSnapshot,
  statusReport,
  todoQueue,
  todoQueueRef,
  todos,
  tracker,
  userId,
}) {
  const [saving, setSaving] = useState(false);
  const [loadingData, setLoadingData] = useState(true);
  const [saveConflict, setSaveConflict] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [remoteUpdateAvailable, setRemoteUpdateAvailable] = useState(false);
  const [readyProjectId, setReadyProjectId] = useState(null);
  const [projectSyncQueue, setProjectSyncQueue] = useState([]);
  const [projectSyncRetryToken, setProjectSyncRetryToken] = useState(0);
  const [planTransactionBusy, setPlanTransactionBusy] = useState(false);
  const planTransactionRef = useRef(null);
  const livePlanState = useRef(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const initialLoadDone = useRef(false);
  const saveTimeoutRef = useRef(null);
  const projectVersionRef = useRef(1);
  const projectSyncQueueRef = useRef([]);
  const syncingProjectQueueRef = useRef(false);
  const supportsDirectProjectMutationsRef = useRef(true);
  const registersRef = useRef(createEmptyRegisters());
  const statusReportRef = useRef(createEmptyStatusReport());
  const lastPersistedPlanSignatureRef = useRef('');
  const lastPersistedCollaborativeSignatureRef = useRef('');
  // Keep the editor's pending offline work separate from the viewer snapshot.
  const snapshotKey = buildProjectSnapshotKey(projectId, userId || 'anon') + (readOnly ? ':viewer' : '');
  const planSignature = buildProjectPlanSignature({ projectData, tracker, baseline });
  const collaborativeSignature = buildProjectCollaborativeSignature({ registers, statusReport });
  livePlanState.current = { projectId, userId, planSignature, collaborativeSignature, blocked: !isOnline || loadingData || readyProjectId !== projectId || saving || saveConflict || Boolean(saveError) || projectSyncQueue.length > 0 || todoQueue.length > 0 || syncingProjectQueueRef.current || planSignature !== lastPersistedPlanSignatureRef.current || collaborativeSignature !== lastPersistedCollaborativeSignatureRef.current };

  useEffect(() => {
    projectSyncQueueRef.current = projectSyncQueue;
  }, [projectSyncQueue]);

  useEffect(() => {
    registersRef.current = registers;
  }, [registers]);

  useEffect(() => {
    statusReportRef.current = statusReport;
  }, [statusReport]);

  const loadProject = useCallback(async () => {
    if (!projectId || planTransactionRef.current) return;

    setLoadingData(true);
    setReadyProjectId(null);
    initialLoadDone.current = false;
    supportsDirectProjectMutationsRef.current = true;
    setSaveConflict(false);
    setSaveError(null);
    setRemoteUpdateAvailable(false);

    const cachedSnapshot = await readOfflineJson(snapshotKey, null);
    const cachedTodoQueue = Array.isArray(cachedSnapshot?.todoQueue) ? cachedSnapshot.todoQueue : [];
    const cachedProjectSyncQueue = Array.isArray(cachedSnapshot?.projectSyncQueue) ? cachedSnapshot.projectSyncQueue : [];
    const pendingTodoQueue = todoQueueRef.current.length > 0 ? todoQueueRef.current : cachedTodoQueue;
    const pendingProjectSyncQueue = projectSyncQueueRef.current.length > 0
      ? projectSyncQueueRef.current
      : cachedProjectSyncQueue;

    if (cachedSnapshot) {
      const cachedProjectState = applyProjectSyncQueueToState({
        tasks: cachedSnapshot.tasks || [],
        registers: cachedSnapshot.registers || createEmptyRegisters(),
        baseline: cachedSnapshot.baseline || null,
        tracker: cachedSnapshot.tracker || [],
        statusReport: cachedSnapshot.statusReport || createEmptyStatusReport(),
      }, pendingProjectSyncQueue);

      setProjectData(cachedProjectState.tasks || []);
      setRegisters(cachedProjectState.registers || createEmptyRegisters());
      setBaselineState(cachedProjectState.baseline || null);
      setTracker(cachedProjectState.tracker || []);
      setStatusReport(cachedProjectState.statusReport || createEmptyStatusReport());
      setTodos(cachedSnapshot.todos || []);
      setTodoQueue(pendingTodoQueue);
      setProjectSyncQueue(pendingProjectSyncQueue);
      projectVersionRef.current = Number.isInteger(cachedSnapshot.version) ? cachedSnapshot.version : 1;
      lastPersistedPlanSignatureRef.current = buildProjectPlanSignature({
        projectData: cachedProjectState.tasks || [],
        tracker: cachedProjectState.tracker || [],
        baseline: cachedProjectState.baseline || null,
      });
      lastPersistedCollaborativeSignatureRef.current = pendingProjectSyncQueue.length === 0
        ? buildProjectCollaborativeSignature({
            registers: cachedProjectState.registers || createEmptyRegisters(),
            statusReport: cachedProjectState.statusReport || createEmptyStatusReport(),
          })
        : '';
      setUsingOfflineSnapshot(true);
      setOfflinePendingSync(pendingTodoQueue.length > 0 || pendingProjectSyncQueue.length > 0);
      setLoadingData(false);
    }

    const { data, error } = await supabase
      .from('projects')
      .select('tasks, registers, baseline, tracker, status_report, version')
      .eq('id', projectId)
      .single();

    if (!error && data) {
      const normalizedState = normalizeLoadedProjectState(data, now);
      const nextTodos = await loadTodos(pendingTodoQueue);

      const mergedProjectState = applyProjectSyncQueueToState({
        tasks: normalizedState.tasks,
        registers: normalizedState.registers,
        baseline: normalizedState.baseline,
        tracker: normalizedState.tracker,
        statusReport: normalizedState.statusReport,
      }, pendingProjectSyncQueue);

      setProjectData(mergedProjectState.tasks);
      setRegisters(mergedProjectState.registers);
      setBaselineState(mergedProjectState.baseline);
      setTracker(mergedProjectState.tracker);
      setStatusReport(mergedProjectState.statusReport);
      setTodoQueue(pendingTodoQueue);
      setProjectSyncQueue(pendingProjectSyncQueue);
      projectVersionRef.current = normalizedState.version;
      lastPersistedPlanSignatureRef.current = buildProjectPlanSignature({
        projectData: mergedProjectState.tasks,
        tracker: mergedProjectState.tracker,
        baseline: mergedProjectState.baseline,
      });
      lastPersistedCollaborativeSignatureRef.current = pendingProjectSyncQueue.length === 0
        ? buildProjectCollaborativeSignature({
            registers: mergedProjectState.registers,
            statusReport: mergedProjectState.statusReport,
          })
        : '';
      setUsingOfflineSnapshot(false);
      setOfflinePendingSync(pendingTodoQueue.length > 0 || pendingProjectSyncQueue.length > 0);
      writeLocalJson(snapshotKey, {
        tasks: mergedProjectState.tasks,
        registers: mergedProjectState.registers,
        baseline: mergedProjectState.baseline,
        tracker: mergedProjectState.tracker,
        statusReport: mergedProjectState.statusReport,
        todos: nextTodos,
        todoQueue: pendingTodoQueue,
        projectSyncQueue: pendingProjectSyncQueue,
        version: normalizedState.version,
        cachedAt: now(),
      });
    } else if (error) {
      if (cachedSnapshot) {
        setSaveError(null);
      } else {
        setSaveError(`Unable to load project: ${error.message}`);
      }
    }

    setLoadingData(false);
    setReadyProjectId(projectId);
    window.setTimeout(() => {
      initialLoadDone.current = true;
    }, 500);
  }, [
    loadTodos,
    now,
    projectId,
    setBaselineState,
    setOfflinePendingSync,
    setProjectData,
    setRegisters,
    setStatusReport,
    setTodoQueue,
    setTodos,
    setTracker,
    setUsingOfflineSnapshot,
    snapshotKey,
    todoQueueRef,
  ]);

  useEffect(() => {
    loadProject();
  }, [loadProject]);

  useEffect(() => {
    if (readOnly || !projectId || !initialLoadDone.current || saveConflict || planTransactionRef.current) return undefined;

    if (saveTimeoutRef.current) {
      window.clearTimeout(saveTimeoutRef.current);
    }

    const currentPlanSignature = buildProjectPlanSignature({
      projectData,
      tracker,
      baseline,
    });
    const currentCollaborativeSignature = buildProjectCollaborativeSignature({
      registers,
      statusReport,
    });

    if (supportsDirectProjectMutationsRef.current && projectSyncQueue.length > 0) {
      return undefined;
    }

    if (
      currentPlanSignature === lastPersistedPlanSignatureRef.current
      && currentCollaborativeSignature === lastPersistedCollaborativeSignatureRef.current
    ) {
      return undefined;
    }

    if (!isOnline) {
      setOfflinePendingSync(true);
      setSaving(false);
      return undefined;
    }

    saveTimeoutRef.current = window.setTimeout(async () => {
      if (!mounted.current || planTransactionRef.current) return;
      setSaving(true);
      setSaveError(null);
      const updateData = buildProjectUpdatePayload({
        projectData,
        registers,
        tracker,
        statusReport,
        baseline,
      });

      const expectedVersion = projectVersionRef.current;

      const { data, error } = await supabase
        .from('projects')
        .update(updateData)
        .eq('id', projectId)
        .eq('version', expectedVersion)
        .select('version')
        .maybeSingle();

      if (!error && data && Number.isInteger(data.version)) {
        projectVersionRef.current = data.version;
        lastPersistedPlanSignatureRef.current = currentPlanSignature;
        lastPersistedCollaborativeSignatureRef.current = currentCollaborativeSignature;
        setLastSaved(new Date());
        setSaveConflict(false);
        setRemoteUpdateAvailable(false);
        setOfflinePendingSync(false);
        setUsingOfflineSnapshot(false);
        setProjectSyncQueue([]);
      } else if (!error && !data) {
        setSaveConflict(true);
        setSaveError('Save conflict detected. This project was changed in another tab or session. Click Reload Latest.');
      } else if (error) {
        setSaveError(`Save failed: ${error.message}`);
      }

      setSaving(false);
    }, 1500);

    return () => {
      if (saveTimeoutRef.current) {
        window.clearTimeout(saveTimeoutRef.current);
      }
    };
  }, [
    baseline,
    isOnline,
    projectData,
    projectId,
    projectSyncQueue.length,
    projectSyncRetryToken,
    readOnly,
    registers,
    saveConflict,
    setLastSaved,
    setOfflinePendingSync,
    setUsingOfflineSnapshot,
    statusReport,
    tracker,
    planTransactionBusy,
  ]);

  useEffect(() => {
    if (!projectId || !initialLoadDone.current) return;

    writeLocalJson(snapshotKey, {
      tasks: projectData,
      registers,
      baseline,
      tracker,
      statusReport,
      todos,
      todoQueue,
      projectSyncQueue,
      version: projectVersionRef.current,
      cachedAt: now(),
    });
  }, [baseline, now, projectData, projectId, projectSyncQueue, registers, snapshotKey, statusReport, todoQueue, todos, tracker]);

  useEffect(() => {
    const handleBeforeUnload = (e) => {
      if (saveTimeoutRef.current) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, []);

  useEffect(() => {
    if (!projectId || loadingData || !isOnline || planTransactionRef.current) return undefined;

    let cancelled = false;

    const checkForRemoteUpdates = async () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

      const { data, error } = await supabase
        .from('projects')
        .select('version')
        .eq('id', projectId)
        .maybeSingle();

      if (cancelled || error || !data || !Number.isInteger(data.version)) return;

      if (data.version > projectVersionRef.current) {
        setRemoteUpdateAvailable(true);
      }
    };

    const intervalId = window.setInterval(() => {
      void checkForRemoteUpdates();
    }, 20_000);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [isOnline, loadingData, projectId, planTransactionBusy]);

  useEffect(() => {
    if (readOnly || !projectId || !isOnline || projectSyncQueue.length === 0 || !supportsDirectProjectMutationsRef.current || planTransactionRef.current) {
      return undefined;
    }

    if (syncingProjectQueueRef.current) return undefined;

    let cancelled = false;

    const syncProjectQueue = async () => {
      syncingProjectQueueRef.current = true;

      try {
        while (!cancelled && projectSyncQueueRef.current.length > 0) {
          const [op] = projectSyncQueueRef.current;
          if (!op?.kind) break;

          let result = { data: null, error: null };

          if (op.kind === 'status-update') {
            result = await syncProjectStatusReportField({
              projectId,
              key: op.payload?.key,
              value: op.payload?.value ?? '',
            });
          } else if (op.kind === 'register-add') {
            const items = Array.isArray(op.payload?.itemsData) ? op.payload.itemsData : [];

            if (items.length > 0) {
              for (const item of items) {
                if (cancelled || !mounted.current) break;
                result = await syncProjectRegisterUpsert({
                  projectId,
                  registerType: op.payload?.registerType,
                  itemData: item,
                });

                if (result.error) break;
              }
            } else {
              result = await syncProjectRegisterUpsert({
                projectId,
                registerType: op.payload?.registerType,
                itemData: op.payload?.itemData,
              });
            }
          } else if (op.kind === 'register-update') {
            result = await syncProjectRegisterPatch({
              projectId,
              registerType: op.payload?.registerType,
              itemId: op.payload?.itemId,
              patch: op.payload?.patch,
            });
          } else if (op.kind === 'register-delete') {
            result = await syncProjectRegisterDelete({
              projectId,
              registerType: op.payload?.registerType,
              itemId: op.payload?.itemId,
            });
          } else {
            setProjectSyncQueue((prev) => prev.slice(1));
            continue;
          }

          if (cancelled || !mounted.current) break;
          if (result.error) {
            if (isDirectProjectMutationFallbackError(result.error)) {
              supportsDirectProjectMutationsRef.current = false;
              setProjectSyncRetryToken((value) => value + 1);
              break;
            }

            setSaveError(`Project sync failed: ${result.error.message}`);
            break;
          }

          if (result.data?.version && Number.isInteger(result.data.version)) {
            projectVersionRef.current = result.data.version;
          }

          setSaveError(null);
          setSaveConflict(false);
          setRemoteUpdateAvailable(false);
          setUsingOfflineSnapshot(false);
          setLastSaved(new Date());

          const remainingQueue = projectSyncQueueRef.current.slice(1);
          projectSyncQueueRef.current = remainingQueue;
          setProjectSyncQueue(remainingQueue);

          if (remainingQueue.length === 0) {
            lastPersistedCollaborativeSignatureRef.current = buildProjectCollaborativeSignature({
              registers: registersRef.current,
              statusReport: statusReportRef.current,
            });
            setOfflinePendingSync(todoQueueRef.current.length > 0);
          }
        }
      } finally {
        syncingProjectQueueRef.current = false;
      }
    };

    void syncProjectQueue();

    return () => {
      cancelled = true;
    };
  }, [isOnline, projectId, projectSyncQueue.length, projectSyncRetryToken, planTransactionBusy, readOnly, setLastSaved, setOfflinePendingSync, setUsingOfflineSnapshot, todoQueueRef]);

  const assertPlanGate = useCallback(() => {
    const state = livePlanState.current;
    if (readOnly) throw Object.assign(new Error('This project is view only.'), { transactionRejected: true });
    if (!mounted.current || !userId || state.userId !== userId || state.projectId !== projectId) throw Object.assign(new Error('The signed-in workspace changed. Reopen this task.'), { transactionRejected: true });
    if (!initialLoadDone.current || state.blocked || planTransactionRef.current) throw Object.assign(new Error('Reconnect and wait for this project and its pending edits to finish saving before continuing.'), { transactionRejected: true });
    return state;
  }, [projectId, readOnly, userId]);

  const adoptPlanSnapshot = useCallback((project, source, reference) => {
    const state = normalizeLoadedProjectState(project, now);
    lastPersistedPlanSignatureRef.current = buildProjectPlanSignature({ projectData: state.tasks, tracker: state.tracker, baseline: state.baseline });
    lastPersistedCollaborativeSignatureRef.current = buildProjectCollaborativeSignature({ registers: state.registers, statusReport: state.statusReport });
    projectVersionRef.current = state.version;
    registersRef.current = state.registers; statusReportRef.current = state.statusReport;
    setProjectData(state.tasks); setTracker(state.tracker); setRegisters(state.registers); setBaselineState(state.baseline); setStatusReport(state.statusReport);
    if (reference.kind === 'manual') setTodos((items) => {
      const saved = mapManualTodoRow(source);
      return items.some((item) => item._id === saved._id) ? items.map((item) => item._id === saved._id ? saved : item) : [...items, saved];
    });
    setSaveError(null); setSaveConflict(false); setRemoteUpdateAvailable(false); setUsingOfflineSnapshot(false);
  }, [now, setProjectData, setTracker, setRegisters, setBaselineState, setStatusReport, setTodos, setUsingOfflineSnapshot]);

  const preparePlanPromotion = useCallback(async (reference, { adoptLatest = false } = {}) => {
    assertPlanGate();
    const snapshot = await readPromotionSnapshot(supabase, projectId, reference);
    assertPlanGate();
    if (snapshot.project.version < projectVersionRef.current) throw new Error('The project read was stale. Review latest again before continuing.');
    if (snapshot.project.version !== projectVersionRef.current) {
      if (!adoptLatest) throw new Error('The project changed in another session. Review latest before continuing.');
      adoptPlanSnapshot(snapshot.project, snapshot.source, reference);
    }
    return snapshot;
  }, [assertPlanGate, adoptPlanSnapshot, projectId]);

  const commitPlanPromotion = useCallback(async (operation) => {
    const start = assertPlanGate();
    if (operation.snapshot.projectId !== projectId || (!operation.replay && operation.snapshot.project.version !== projectVersionRef.current)) throw Object.assign(new Error('Review the latest project before saving.'), { transactionRejected: true });
    const token = { userId, projectId };
    planTransactionRef.current = token;
    if (saveTimeoutRef.current) { window.clearTimeout(saveTimeoutRef.current); saveTimeoutRef.current = null; }
    setPlanTransactionBusy(true);
    try {
      const ack = await writePromotionTransaction(supabase, operation);
      const latest = livePlanState.current;
      if (!mounted.current || latest.userId !== userId || latest.projectId !== projectId) throw new Error('The workspace changed while saving. Reopen the original source to check its saved state.');
      if (ack.project.version < projectVersionRef.current) throw new Error('The saved response is older than the current project. Review latest to resolve the original save; your inputs are retained.');
      if (latest.planSignature !== start.planSignature || latest.collaborativeSignature !== start.collaborativeSignature || projectSyncQueueRef.current.length || todoQueueRef.current.length) {
        setSaveConflict(true); setRemoteUpdateAvailable(true);
        throw new Error('The transaction saved on the server, but newer local edits were retained. Reload Latest after preserving those edits.');
      }
      adoptPlanSnapshot(ack.project, ack.source, operation.reference); setLastSaved(new Date());
      return ack;
    } finally {
      if (planTransactionRef.current === token) planTransactionRef.current = null;
      if (mounted.current && livePlanState.current.userId === userId && livePlanState.current.projectId === projectId) setPlanTransactionBusy(false);
    }
  }, [assertPlanGate, adoptPlanSnapshot, projectId, userId, setLastSaved, todoQueueRef]);

  useEffect(() => {
    if (todoQueue.length === 0 && projectSyncQueue.length === 0 && !saveTimeoutRef.current && !saving) {
      setOfflinePendingSync(false);
    } else if (todoQueue.length > 0 || projectSyncQueue.length > 0) {
      setOfflinePendingSync(true);
    }
  }, [projectSyncQueue.length, saving, setOfflinePendingSync, todoQueue.length]);

  const reloadProject = useCallback(async () => {
    await loadProject();
  }, [loadProject]);

  const retryProjectSync = useCallback(() => {
    setSaveConflict(false);
    setSaveError(null);
    setProjectSyncRetryToken((value) => value + 1);
  }, []);

  const queueProjectSyncOp = useCallback((op) => {
    if (readOnly || !mounted.current) return;
    setProjectSyncQueue((prev) => enqueueProjectSyncOp(prev, op));
    setOfflinePendingSync(true);
  }, [readOnly, setOfflinePendingSync]);

  return {
    planTransactionBusy,
    preparePlanPromotion,
    commitPlanPromotion,
    hasPendingProjectSave: !readOnly && readyProjectId === projectId && (
      saving || projectSyncQueue.length > 0 ||
      buildProjectPlanSignature({ projectData, tracker, baseline }) !== lastPersistedPlanSignatureRef.current ||
      buildProjectCollaborativeSignature({ registers, statusReport }) !== lastPersistedCollaborativeSignatureRef.current
    ),
    loadingData,
    projectSyncQueue,
    readyProjectId,
    queueProjectSyncOp,
    reloadProject,
    remoteUpdateAvailable,
    retryProjectSync,
    saveConflict,
    saveError,
    saving,
  };
}
