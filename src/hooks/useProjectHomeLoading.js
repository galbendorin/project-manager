import { useCallback, useEffect, useRef, useState } from 'react';
import { loadOfflineProjectHome, saveOfflineProjectHome } from '../utils/offlineState';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const initial = (owner, isOnline) => ({
  owner, isOnline, projects: [], loading: Boolean(owner),
  loadingMessage: isOnline ? 'Loading projects...' : 'Loading saved projects...',
  error: '',
});

// Keep request failure separate from a successful empty result. Only this
// mounted account's newest request may replace the last successful list.
export function useProjectHomeLoading({ userId, isOnline, queryProjects, normalizeProject }) {
  const [state, setState] = useState(() => initial(userId, isOnline));
  const scope = useRef({ owner: userId, isOnline, ticket: 0, active: true });
  if (scope.current.owner !== userId || scope.current.isOnline !== isOnline) {
    scope.current.owner = userId;
    scope.current.isOnline = isOnline;
    scope.current.ticket++;
  }
  const fetchProjects = useCallback(async (isRetry = false) => {
    if (!userId || !scope.current.active || scope.current.owner !== userId || scope.current.isOnline !== isOnline) return;
    const ticket = ++scope.current.ticket;
    const current = () => scope.current.active && scope.current.owner === userId && scope.current.ticket === ticket;
    const nextState = initial(userId, isOnline);
    setState(previous => ({
      ...(previous.owner === userId && previous.isOnline === isOnline ? previous : nextState),
      loading: true, loadingMessage: nextState.loadingMessage,
    }));
    if (!isOnline) {
      const summaries = await loadOfflineProjectHome(userId);
      if (current()) setState({ ...nextState, projects: summaries.map(normalizeProject), loading: false, loadingMessage: '' });
      return;
    }
    const query = async () => {
      try { return await queryProjects(); }
      catch (error) { return { data: null, error }; }
    };
    let response = await query();
    if (!current()) return;
    if ((response?.error || !Array.isArray(response?.data)) && !isRetry) {
      setState(previous => ({ ...previous, loadingMessage: 'Retrying connection...' }));
      await wait(3000);
      if (!current()) return;
      response = await query();
      if (!current()) return;
    }
    if (response?.error || !Array.isArray(response?.data)) {
      setState(previous => ({ ...previous, loading: false,
        error: 'We could not load your projects. Check your connection and try again.' }));
      return;
    }
    try {
      const projects = response.data.map(normalizeProject);
      saveOfflineProjectHome(userId, projects);
      setState({ ...nextState, projects, loading: false, loadingMessage: '' });
    } catch {
      setState(previous => ({ ...previous, loading: false,
        error: 'We could not load your projects. Check your connection and try again.' }));
    }
  }, [isOnline, normalizeProject, queryProjects, userId]);

  useEffect(() => {
    scope.current.active = true;
    void fetchProjects();
    return () => { scope.current.active = false; scope.current.ticket++; };
  }, [fetchProjects]);

  return { ...(state.owner === userId && state.isOnline === isOnline ? state : initial(userId, isOnline)), fetchProjects };
}
