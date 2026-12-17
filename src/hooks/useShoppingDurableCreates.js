import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { createShoppingCreateJournal } from '../utils/shoppingCreateJournal';
import { createShoppingSessionTransport } from '../utils/shoppingSessionTransport';
import { shoppingCreateProgress } from '../utils/shoppingCreateOperation';
import { createShoppingCreateWorkspace, projectShoppingCreates, shoppingCreateErrorMessage, shoppingCreatePendingState } from '../utils/shoppingCreateWorkspace';
import { applyShoppingQueueToTodos, loadShoppingOfflineState, sortTodos } from '../utils/shoppingListViewState';
import { mapManualTodoRow } from './projectData/manualTodoUtils';

export function useShoppingDurableCreates({ currentUserId, isOnline, enabled, selectedProjectId,
  baseTodos, setTodos, persistOfflineState, beginTodoRefresh }) {
  const live = useRef(null);
  live.current = { currentUserId, isOnline, selectedProjectId, setTodos, persistOfflineState, beginTodoRefresh };
  const runtime = useRef(null);
  const [snapshot, setSnapshot] = useState({ owner: '', ready: false, records: [], errors: new Map(), refreshed: new Set(), busy: false });
  const [error, setError] = useState('');

  useEffect(() => {
    setError('');
    setSnapshot({ owner: currentUserId, ready: false, records: [], errors: new Map(), refreshed: new Set(), busy: false });
    if (!currentUserId) return undefined;
    let active = true;
    const abort = new AbortController();
    const owner = () => active && live.current.currentUserId === currentUserId ? currentUserId : '';
    const journal = createShoppingCreateJournal({ userId: currentUserId, getCurrentUserId: owner });
    const transport = createShoppingSessionTransport({ supabaseClient: supabase, userId: currentUserId,
      getCurrentUserId: owner, url: import.meta.env.VITE_SUPABASE_URL, anonKey: import.meta.env.VITE_SUPABASE_ANON_KEY, signal: abort.signal });
    const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(`pmworkspace:shopping-creates:${currentUserId}`) : null;
    const workspace = createShoppingCreateWorkspace({ journal, transport, getCurrentUserId: owner,
      getSelectedProjectId: () => active ? live.current.selectedProjectId : null,
      isOnline: () => active && live.current.isOnline,
      onChange: next => { if (owner()) setSnapshot({ owner: currentUserId, ready: true, ...next }); },
      broadcast: () => channel?.postMessage('changed'),
      beginRefresh: projectId => live.current.beginTodoRefresh?.(projectId) ?? null,
      onRefresh: (projectId, rows) => {
        if (!owner()) return false;
        const cached = loadShoppingOfflineState(currentUserId);
        const nextTodos = applyShoppingQueueToTodos({ todos: rows.map(mapManualTodoRow), queue: cached.queue, projectId });
        live.current.persistOfflineState({ ...cached, todosByProject: { ...cached.todosByProject, [projectId]: nextTodos },
          lastSyncedAt: cached.queue?.length ? cached.lastSyncedAt : new Date().toISOString() });
        if (live.current.selectedProjectId === projectId) live.current.setTodos(sortTodos(nextTodos));
      },
    });
    runtime.current = workspace;
    const report = cause => { if (owner()) setError(shoppingCreateErrorMessage(cause)); };
    const wake = () => { void workspace.reload().then(() => workspace.sync()).catch(report); };
    const subscription = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || (session?.user?.id && session.user.id !== currentUserId)) {
        active = false; abort.abort(); workspace.close();
        if (runtime.current === workspace) runtime.current = null;
        setSnapshot({ owner: '', ready: false, records: [], errors: new Map(), refreshed: new Set(), busy: false });
      }
    }).data.subscription;
    if (channel) channel.onmessage = wake;
    window.addEventListener('online', wake);
    window.addEventListener('focus', wake);
    wake();
    return () => {
      active = false; abort.abort(); workspace.close(); subscription.unsubscribe(); channel?.close();
      window.removeEventListener('online', wake); window.removeEventListener('focus', wake);
      if (runtime.current === workspace) runtime.current = null;
    };
  }, [currentUserId]);

  useEffect(() => {
    // Recovery of already accepted v2 drafts remains enabled after rollback.
    // This does not open a v2 writer or enable new transactional submissions.
    const workspace = runtime.current;
    if (workspace && selectedProjectId) void workspace.sync().catch(() => {});
  }, [currentUserId, selectedProjectId]);

  const ownsSnapshot = snapshot.owner === currentUserId;
  const records = useMemo(() => ownsSnapshot ? snapshot.records : [], [ownsSnapshot, snapshot.records]);
  const ready = ownsSnapshot && snapshot.ready;
  const hasProjectRecords = records.some(record => record.projectId === selectedProjectId);
  const workspace = runtime.current;
  const isCurrent = useCallback(() => Boolean(workspace) && runtime.current === workspace
    && live.current.currentUserId === currentUserId, [workspace, currentUserId]);
  const todos = useMemo(() => sortTodos(projectShoppingCreates({ todos: baseTodos, records,
    projectId: selectedProjectId, refreshed: snapshot.refreshed })), [baseTodos, records, selectedProjectId, snapshot.refreshed]);
  const resolvedRowIdsByOperationId = useMemo(() => {
    const map = new Map();
    for (const record of records) {
      if (record.projectId !== selectedProjectId || !record.operationId) continue;
      const rowId = shoppingCreateProgress(record).contribution?.row_id;
      if (rowId) map.set(record.operationId, rowId);
    }
    return map;
  }, [records, selectedProjectId]);
  const retry = useCallback(async () => {
    if (!isCurrent()) return;
    setError('');
    try { await workspace.sync(); } catch (cause) { if (isCurrent()) setError(shoppingCreateErrorMessage(cause)); }
  }, [isCurrent, workspace]);
  const refresh = useCallback(async () => {
    if ((!enabled && !hasProjectRecords) || !selectedProjectId || !isOnline || !ready || !isCurrent()) return;
    try {
      const applied = await workspace.refresh(selectedProjectId);
      if (applied && isCurrent()) setError('');
    } catch {
      // This read may supersede the ordinary loader, so it owns its error too.
      if (isCurrent() && live.current.selectedProjectId === selectedProjectId) {
        setError('The latest grocery list could not load. Your saved changes are kept. Retry to refresh it.');
      }
    }
  }, [enabled, hasProjectRecords, selectedProjectId, isOnline, ready, isCurrent, workspace]);
  const add = useCallback(async (items, options) => {
    if (!ready || !isCurrent() || !selectedProjectId) throw new Error('Shopping is still opening. Please try again.');
    return workspace.add(selectedProjectId, items, options);
  }, [ready, selectedProjectId, isCurrent, workspace]);
  const edit = useCallback(async (todo, patch) => {
    try {
      if (!isCurrent() || !ready) throw new Error('Shopping is still opening.');
      await workspace.edit(todo, patch);
      if (!isCurrent()) return { ok: false, cancelled: true };
      return { ok: true, queued: true };
    } catch (cause) {
      if (!isCurrent()) return { ok: false, cancelled: true };
      return { ok: false, message: shoppingCreateErrorMessage(cause) };
    }
  }, [ready, isCurrent, workspace]);
  const pending = shoppingCreatePendingState({ records,
    batches: ownsSnapshot ? snapshot.batches || [] : [], errors: ownsSnapshot ? snapshot.errors : new Map(), projectId: selectedProjectId });
  const showErrors = enabled || records.length || pending.pendingCount || pending.errors.size;
  return { enabled, ready, todos, resolvedRowIdsByOperationId, sessionKey: workspace, ...pending,
    add, edit, retry, refresh,
    busy: ownsSnapshot && snapshot.busy, error: showErrors ? error : '' };
}
