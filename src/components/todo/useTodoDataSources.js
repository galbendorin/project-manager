import { useEffect } from 'react';
import { supabase } from '../../lib/supabase';
import { readCompleteTodoRows } from '../../utils/todoSourceLoading';
import { mapManualTodoRow } from '../../hooks/projectData/manualTodoUtils';
import { isShoppingListProject } from '../../utils/todoCommandCentre';
import { loadAllManualTodos } from './todoViewHelpers';

async function readTodoProjects(fields) {
  const read = columns => readCompleteTodoRows(() => supabase.from('projects')
    .select(columns, { count: 'exact' }).order('id', { ascending: true }));
  const result = await read(`${fields}, organization_id`);
  if (['42703', 'PGRST204'].includes(result.error?.code) && result.error?.message?.includes('organization_id')) {
    return read(fields);
  }
  return result;
}

export function useTodoDataSources({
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
}) {
  useEffect(() => {
    let cancelled = false;

    const loadProjectOptions = async () => {
      if (!currentUserId || scope === 'all') return;

      const { data, error } = await readTodoProjects('id, name');

      if (cancelled) return;
      if (error) {
        console.error('Failed to load project options:', error);
        return;
      }

      setProjectOptions((data || []).filter((project) => !isShoppingListProject(project)));
    };

    loadProjectOptions();
    return () => {
      cancelled = true;
    };
  }, [currentUserId, scope, setProjectOptions, sourceReloadNonce]);

  useEffect(() => {
    let cancelled = false;

    const loadAllProjectData = async () => {
      if (scope !== 'all' || !currentUserId) {
        setLoadingAllProjects(false);
        return;
      }

      setLoadingAllProjects(true);
      const revision = sourceMutationRevision.current;
      try {
      const [projectResponse, manualTodoResponse] = await Promise.all([
        readTodoProjects('id, name, tasks, registers, tracker, version'),
        loadAllManualTodos(),
      ]);

      if (cancelled) return;
      if (revision !== sourceMutationRevision.current) {
        setSourceReloadNonce((value) => value + 1);
        return;
      }
      if (projectResponse.error || manualTodoResponse.error) {
        setSourceLoadState((previous) => ({ ...previous, owner: currentUserId, error: 'Some projects or tasks could not be checked. Confirmed tasks are retained; retry loading for a complete Today view.' }));
      } else {
        const professionalProjects = (projectResponse.data || [])
          .filter((project) => !isShoppingListProject(project));
        const professionalProjectIds = new Set(professionalProjects.map((project) => project.id));
        activeSession.syncConfirmedProjects(professionalProjects);
        setAllProjectsData(professionalProjects);
          setAllProjectManualTodos((manualTodoResponse.data || [])
            .map(mapManualTodoRow)
            .filter((todo) => !todo.projectId || professionalProjectIds.has(todo.projectId)));
        setProjectOptions(professionalProjects.map(({ id, name, organization_id }) => ({ id, name, organization_id })));
        setSourceLoadState({ owner: currentUserId, confirmed: true, error: '' });
      }
      } catch {
        if (!cancelled) setSourceLoadState((previous) => ({ ...previous, owner: currentUserId, error: 'Unable to check all projects. Retry loading; confirmed tasks are retained.' }));
      } finally {
        if (!cancelled) setLoadingAllProjects(false);
      }
    };

    loadAllProjectData();

    return () => {
      cancelled = true;
    };
  }, [
    activeSession,
    currentUserId,
    scope,
    setAllProjectManualTodos,
    setAllProjectsData,
    setLoadingAllProjects,
    setProjectOptions,
    setSourceLoadState,
    setSourceReloadNonce,
    sourceMutationRevision,
    sourceReloadNonce,
  ]);
}
