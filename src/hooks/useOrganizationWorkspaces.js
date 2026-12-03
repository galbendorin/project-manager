import { useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { canManageOrganization, requestOrganizationOperation } from '../utils/organizationUi';

export function useOrganizationWorkspaces({
  userId, isOnline, schemaAvailable, memberships, refreshMemberships, refreshProjects, refreshProjectCount,
}) {
  const [selection, setSelection] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [notice, setNotice] = useState('');
  const account = useRef(userId);
  account.current = userId;
  const selectedMembership = selection?.userId === userId
    ? memberships.find(entry => entry.organizationId === selection?.id) ?? null : null;
  const dialogMode = dialog && dialog.userId === userId && (dialog.mode === 'create' || canManageOrganization(selectedMembership?.role))
    ? dialog.mode : null;

  useEffect(() => {
    if (!userId || !schemaAvailable || !isOnline) return;
    const controller = new AbortController();
    void (async () => {
      const result = await requestOrganizationOperation(supabase, userId, 'accept-invites', {}, controller.signal);
      if (!controller.signal.aborted && account.current === userId && result.acceptedCount > 0) {
        await Promise.allSettled([refreshMemberships(), refreshProjects(true)]);
      }
    })();
    return () => controller.abort();
  }, [isOnline, refreshMemberships, refreshProjects, schemaAvailable, userId]);

  const selectWorkspace = id => {
    setSelection({ userId, id: id || null });
    setNotice('');
    setDialog(null);
  };

  async function onSaved(operation, result, signal) {
    if (signal?.aborted || account.current !== userId) return;
    if (operation === 'save-unconfirmed') {
      await Promise.allSettled([refreshMemberships(), refreshProjects(true)]);
      if (!signal?.aborted && account.current === userId) refreshProjectCount();
    } else if (operation === 'create') {
      const updated = await refreshMemberships();
      if (signal?.aborted || account.current !== userId) return;
      selectWorkspace(result.organizationId);
      if (!updated?.some(entry => entry.organizationId === result.organizationId)) {
        setNotice('Organisation created. Reload Projects to open the workspace.');
      }
    } else if (operation === 'update' && result.deleted) {
      selectWorkspace(null);
      setNotice('Organisation closed.');
      await refreshMemberships();
    } else if (operation === 'assign-project') {
      await refreshProjects(true);
      if (!signal?.aborted && account.current === userId) refreshProjectCount();
    } else if (['update', 'member-role', 'member-remove', 'access-changed'].includes(operation)) {
      await refreshMemberships();
    }
  }

  return {
    selectedMembership,
    dialogMode,
    notice: selectedMembership ? '' : notice,
    selectWorkspace,
    openDialog: mode => setDialog({ userId, mode }),
    closeDialog: () => setDialog(null),
    onSaved,
  };
}
