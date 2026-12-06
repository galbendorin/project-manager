import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import {
  advanceClosedOrganizationCreate, canManageOrganization, finishOrganizationSave, getOrganizationErrorMessage, getOrganizationMemberActions,
  getOrganizationRoleOptions, isPendingOrganizationInvite, ORGANIZATION_ROLE_LABELS,
  prepareOrganizationSave, requestOrganizationOperation,
} from '../utils/organizationUi';

const field = 'pm-input block min-h-[44px] w-full min-w-0 rounded-xl px-3 py-2 text-base text-slate-900';
const button = 'pm-subtle-button inline-flex min-h-[44px] items-center justify-center rounded-xl px-3 py-2 text-sm font-semibold disabled:opacity-50';
const primary = 'pm-toolbar-primary inline-flex min-h-[44px] items-center justify-center rounded-xl px-4 py-2 text-sm font-semibold text-white disabled:opacity-50';
const section = 'space-y-3 border-t border-slate-200 py-5';

function keepDialogFocus(event) {
  if (event.key !== 'Tab') return;
  const controls = [...event.currentTarget.querySelectorAll('button:enabled, input:enabled, select:enabled')]
    .filter(control => control.getClientRects().length > 0);
  const first = controls[0];
  const last = controls.at(-1);
  if ((event.shiftKey && event.target === first) || (!event.shiftKey && event.target === last)) {
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }
}

export default function OrganizationSettingsModal({
  membership, userId, isOnline, projects, organizationHasProjects, onClose, onSaved,
}) {
  const organization = membership?.organization;
  const organizationId = membership?.organizationId;
  const actorRole = membership?.role;
  const creating = !organizationId;
  const [name, setName] = useState(organization?.name ?? '');
  const [email, setEmail] = useState('');
  const [inviteRole, setInviteRole] = useState('member');
  const [moveProjectId, setMoveProjectId] = useState('');
  const [roleDrafts, setRoleDrafts] = useState({});
  const [removeMemberId, setRemoveMemberId] = useState(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [notice, setNotice] = useState(null);
  const [working, setWorking] = useState(null);
  const [unconfirmed, setUnconfirmed] = useState(null);
  const [roster, setRoster] = useState({ loading: !creating, error: false, members: [], invites: [] });
  const dialogRef = useRef(null);
  const nameRef = useRef(null);
  const closeRef = useRef(null);
  const lifetime = useRef(null);
  const submitting = useRef(false);
  const rosterRequest = useRef(0);
  const dialogId = useId();
  const roles = getOrganizationRoleOptions(actorRole);
  const selectedInviteRole = roles.includes(inviteRole) ? inviteRole : 'member';

  const loadRoster = useCallback(async signal => {
    if (!organizationId || signal?.aborted) return;
    const request = ++rosterRequest.current;
    const current = () => !signal?.aborted && request === rosterRequest.current;
    setRoster(previous => ({ ...previous, loading: true, error: false }));
    try {
      const now = new Date().toISOString();
      const [members, invites] = await Promise.all([
        supabase.from('organization_members').select('user_id,member_email,role')
          .eq('organization_id', organizationId).order('created_at').abortSignal(signal),
        supabase.from('organization_invites').select('id,member_email,role,expires_at,accepted_at,revoked_at')
          .eq('organization_id', organizationId).is('accepted_at', null).is('revoked_at', null)
          .or(`expires_at.is.null,expires_at.gt.${now}`).order('created_at').abortSignal(signal),
      ]);
      if (!current()) return;
      if (members.error || invites.error || !Array.isArray(members.data) || !Array.isArray(invites.data)) {
        throw new Error('Roster unavailable');
      }
      setRoster({ loading: false, error: false, members: members.data, invites: invites.data });
    } catch {
      if (current()) setRoster(previous => ({ ...previous, loading: false, error: true }));
    }
  }, [organizationId]);

  useEffect(() => {
    const dialog = dialogRef.current;
    const focusedBefore = document.activeElement;
    const controller = new AbortController();
    lifetime.current = controller;
    dialog.showModal();
    (creating ? nameRef.current : closeRef.current)?.focus();
    return () => {
      controller.abort();
      dialog.close();
      if (focusedBefore instanceof HTMLElement && focusedBefore.isConnected) focusedBefore.focus();
    };
  }, [creating]);

  useEffect(() => {
    if (isOnline && lifetime.current) void loadRoster(lifetime.current.signal);
  }, [isOnline, loadRoster]);

  const pendingInvites = roster.invites.filter(invite => isPendingOrganizationInvite(invite));
  const ownerCount = roster.members.filter(member => member.role === 'owner').length;
  const usedSeats = roster.members.length + pendingInvites.length;
  const rosterReady = !roster.loading && !roster.error;
  const full = rosterReady && usedSeats >= organization?.seat_limit;
  const saveDisabled = !isOnline || Boolean(working) || (!creating && !canManageOrganization(actorRole));
  const disabled = saveDisabled || Boolean(unconfirmed);
  const membersDisabled = disabled || !rosterReady;
  const closing = working === 'close';
  const canClose = rosterReady && roster.members.length === 1
    && roster.members[0].user_id === userId && !organizationHasProjects;

  async function save(operation, input, success, reset = () => {}, retry = null) {
    const signal = lifetime.current?.signal;
    if (saveDisabled || (unconfirmed && retry !== unconfirmed) || submitting.current || !signal || signal.aborted) return;
    submitting.current = true;
    const closingOrganization = operation === 'update' && input.delete === true;
    setWorking(closingOrganization ? 'close' : operation);
    setNotice(null);
    try {
      let attempt = retry?.attempt ?? await prepareOrganizationSave(userId, operation, input).catch(() => null);
      if (signal.aborted) return;
      if (!attempt) {
        setNotice({ error: true, message: getOrganizationErrorMessage('unavailable') });
        return;
      }
      const submit = current => requestOrganizationOperation(supabase, userId, operation,
        { ...input, requestId: current.requestId }, signal);
      let result = await submit(attempt);
      if (signal.aborted) return;
      if (creating && operation === 'create' && !retry) {
        const replacement = advanceClosedOrganizationCreate(attempt, result);
        if (replacement) {
          attempt = replacement;
          result = await submit(attempt);
        }
      }
      if (signal.aborted) return;
      const canTryLater = result.code === 'rate_limited' || result.code === 'unauthorized';
      if (result.code === 'unavailable') {
        setUnconfirmed({ operation, input, success, reset, attempt });
        setNotice({ error: true, message: 'We couldn’t confirm this save. Retry to check the result safely.' });
        await Promise.allSettled([loadRoster(signal), onSaved('save-unconfirmed', result, signal)]);
        return;
      }
      if (!canTryLater) finishOrganizationSave(attempt);
      if (!canTryLater || !retry) setUnconfirmed(null);
      if (result.code !== 'ok') {
        setNotice({ error: true, message: getOrganizationErrorMessage(result.code) });
        if (['last_owner', 'not_found', 'seat_limit', 'conflict', 'forbidden', 'organization_has_members'].includes(result.code)) {
          await loadRoster(signal);
        }
        if (!signal.aborted && result.code === 'forbidden') {
          await onSaved('access-changed', result, signal);
        }
        return;
      }
      reset();
      setNotice({ error: false, message: success });
      if (['invite', 'invite-revoke', 'member-role', 'member-remove'].includes(operation)) await loadRoster(signal);
      if (!signal.aborted) await onSaved(operation, result, signal);
    } finally {
      submitting.current = false;
      if (!signal.aborted) setWorking(null);
    }
  }

  const saveName = event => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName || trimmedName === organization?.name) return;
    void save(creating ? 'create' : 'update', creating ? { name: trimmedName } : { name: trimmedName, organizationId },
      creating ? 'Organisation created.' : 'Organisation name saved.');
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={`${dialogId}-title`}
      onCancel={event => { event.preventDefault(); if (!closing) onClose(); }}
      onKeyDown={keepDialogFocus}
      className="m-auto max-h-[calc(100dvh_-_1.5rem)] w-[calc(100%_-_1.5rem)] max-w-2xl overflow-y-auto overscroll-contain rounded-2xl border border-slate-200 bg-white p-0 text-slate-950 shadow-xl backdrop:bg-slate-950/45"
    >
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white px-4 py-3 sm:px-6">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id={`${dialogId}-title`} className="text-lg font-semibold">{creating ? 'Create team workspace' : 'Organisation settings'}</h2>
            {organization && <p className="break-words text-sm text-slate-600">{organization.name}</p>}
          </div>
          <button ref={closeRef} className={button} type="button" onClick={onClose} disabled={closing}>Close</button>
        </div>
        {!isOnline && <p className="mt-2 text-sm font-medium text-amber-900" role="status">Reconnect to make changes.</p>}
        {notice && <p role={notice.error ? 'alert' : 'status'} className={`mt-2 rounded-xl p-3 text-sm ${notice.error ? 'bg-rose-50 text-rose-900' : 'bg-emerald-50 text-emerald-900'}`}>
          {notice.message}
        </p>}
        {unconfirmed && <button className={`${button} mt-2`} type="button" disabled={saveDisabled}
          onClick={() => void save(unconfirmed.operation, unconfirmed.input, unconfirmed.success, unconfirmed.reset, unconfirmed)}>
          {working ? 'Checking save…' : 'Retry save'}
        </button>}
      </header>

      <div className="px-4 sm:px-6">
        <form className="space-y-3 py-5" onSubmit={saveName}>
          {!creating && <h3 className="font-semibold">Details</h3>}
          <label className="block space-y-1 text-sm font-medium">
            <span>Organisation name</span>
            <input ref={nameRef} className={field} value={name} onChange={event => setName(event.target.value)}
              required maxLength={120} disabled={disabled} />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-3">
            {!creating && <p className="min-w-0 text-sm text-slate-600">
              {rosterReady ? `${usedSeats} of ${organization.seat_limit} seats used`
                : roster.loading && isOnline ? 'Checking seats…' : 'Seat usage unavailable'}
              {rosterReady && pendingInvites.length > 0 && ` · ${pendingInvites.length} pending`}
            </p>}
            <button type="submit" className={creating ? primary : button}
              disabled={disabled || !name.trim() || name.trim() === organization?.name}>
              {working === 'create' || working === 'update' ? 'Saving…' : creating ? 'Create organisation' : 'Save name'}
            </button>
          </div>
        </form>

        {!creating && <>
          <form className={section} onSubmit={event => {
            event.preventDefault();
            if (membersDisabled || full) return;
            void save('invite', { organizationId, email, role: selectedInviteRole },
              'Invitation saved. They can join by opening Projects with that verified email.', () => setEmail(''));
          }}>
            <h3 className="font-semibold">Invite member</h3>
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_9rem]">
              <label className="block min-w-0 space-y-1 text-sm font-medium">
                <span>Email address</span>
                <input type="email" autoComplete="email" className={field} value={email}
                  required maxLength={320} disabled={membersDisabled || full} onChange={event => setEmail(event.target.value)} />
              </label>
              <div className="min-w-0 space-y-1 text-sm font-medium">
                <label htmlFor={`${dialogId}-invite-role`} className="block">Invitation role</label>
                <select id={`${dialogId}-invite-role`} className={field} value={selectedInviteRole} onChange={event => setInviteRole(event.target.value)}
                  disabled={membersDisabled || full}>
                  {roles.map(role => <option key={role} value={role}>{ORGANIZATION_ROLE_LABELS[role]}</option>)}
                </select>
              </div>
            </div>
            {full && <p className="text-sm text-slate-600">All seats are in use or reserved by pending invitations.</p>}
            <button className={primary} type="submit" disabled={membersDisabled || full || !email.trim()}>
              {working === 'invite' ? 'Saving invitation…' : 'Invite member'}
            </button>
          </form>

          <section className={section} aria-labelledby={`${dialogId}-members`} aria-busy={roster.loading}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id={`${dialogId}-members`} className="font-semibold">Members and pending invites</h3>
              {rosterReady && <button className={button} type="button" disabled={!isOnline || Boolean(working)}
                onClick={() => { if (lifetime.current) void loadRoster(lifetime.current.signal); }}>Refresh</button>}
            </div>
            {roster.loading && isOnline && <p role="status" className="text-sm text-slate-600">Loading members and invitations…</p>}
            {roster.error && <div className="rounded-xl bg-amber-50 p-3 text-sm text-amber-950" role="alert">
              <p>Members and invitations could not load.</p>
              <button className={button} type="button" disabled={!isOnline || Boolean(working)}
                onClick={() => { if (lifetime.current) void loadRoster(lifetime.current.signal); }}>Retry</button>
            </div>}
            {rosterReady && roster.members.length === 0 && <p className="text-sm text-slate-600">No members found.</p>}
            <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 empty:hidden">
              {roster.members.map(member => {
                const actions = getOrganizationMemberActions(actorRole, member.role, ownerCount);
                const options = roles.includes(member.role) ? roles : [member.role, ...roles];
                const draft = roleDrafts[member.user_id] ?? member.role;
                const confirming = removeMemberId === member.user_id;
                return (
                  <li key={member.user_id} className="min-w-0 space-y-2 px-3 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="min-w-0 flex-1 text-sm font-semibold [overflow-wrap:anywhere]">{member.member_email}
                        {member.user_id === userId && <span className="ml-2 text-xs font-normal text-slate-600">(you)</span>}
                      </p>
                      <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">
                        {ORGANIZATION_ROLE_LABELS[member.role]}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <select className={`${field} max-w-[10rem]`} aria-label={`Role for ${member.member_email}`}
                        disabled={membersDisabled || !actions.canChangeRole} value={draft} onChange={event => {
                          const role = event.target.value;
                          setRoleDrafts(previous => ({ ...previous, [member.user_id]: role }));
                        }}>
                        {options.map(role => <option key={role} value={role}>{ORGANIZATION_ROLE_LABELS[role]}</option>)}
                      </select>
                      {draft !== member.role && <button className={button} type="button"
                        disabled={membersDisabled || !actions.canChangeRole || !roles.includes(draft)}
                        aria-label={`Save role for ${member.member_email}`}
                        onClick={() => void save('member-role', { organizationId, userId: member.user_id, role: draft },
                          'Member role saved.', () => setRoleDrafts(previous => {
                            const next = { ...previous };
                            delete next[member.user_id];
                            return next;
                          }))}>
                        Save role
                      </button>}
                      {!confirming && <button className={`${button} ml-auto text-rose-700`} type="button"
                        aria-label={`Remove ${member.member_email}`} disabled={membersDisabled || !actions.canRemove}
                        onClick={() => setRemoveMemberId(member.user_id)}>
                        Remove
                      </button>}
                    </div>
                    {actions.lastOwner && <p className="text-sm text-slate-600">This is the only owner. Promote another member before changing this role or removing them.</p>}
                    {confirming && actions.canRemove && <div className="space-y-2 rounded-xl bg-rose-50 p-3 text-sm text-rose-900">
                      <p>Remove this member’s access to the organisation and its projects?</p>
                      <div className="flex flex-wrap gap-2">
                        <button className={`${button} text-rose-800`} type="button" disabled={membersDisabled}
                          onClick={() => void save('member-remove', { organizationId, userId: member.user_id },
                            'Member removed.', () => setRemoveMemberId(null))}>Remove member</button>
                        <button className={button} type="button" disabled={Boolean(working)}
                          onClick={() => setRemoveMemberId(null)}>Cancel</button>
                      </div>
                    </div>}
                  </li>
                );
              })}
            </ul>
            <h4 className="text-sm font-semibold">Pending invitations</h4>
            {pendingInvites.length > 0 ? <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200">
              {pendingInvites.map(invite => <li key={invite.id} className="flex flex-wrap items-center gap-2 px-3 py-3 text-sm">
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{invite.member_email}</span>
                <span className="text-xs text-slate-600">{ORGANIZATION_ROLE_LABELS[invite.role]}</span>
                {(invite.role !== 'owner' || actorRole === 'owner') && (
                  <button className={button} type="button" disabled={membersDisabled}
                    aria-label={`Revoke invitation for ${invite.member_email}`}
                    onClick={() => void save('invite-revoke', { organizationId, inviteId: invite.id }, 'Invitation revoked.')}>
                    Revoke
                  </button>
                )}
              </li>)}
            </ul> : rosterReady && <p className="text-sm text-slate-600">No pending invitations.</p>}
          </section>

          <form className={section} onSubmit={event => {
            event.preventDefault();
            if (!projects.some(project => project.id === moveProjectId)) return;
            void save('assign-project', { targetOrgId: organizationId, projectId: moveProjectId }, 'Project moved to the organisation.',
              () => setMoveProjectId(''));
          }}>
            <h3 className="font-semibold">Move a personal project</h3>
            {projects.length ? <>
              <p className="text-sm text-slate-600">After the move, everyone in this organisation can see the project.</p>
              <div className="space-y-1 text-sm font-medium">
                <label htmlFor={`${dialogId}-move-project`} className="block">Personal project</label>
                <select id={`${dialogId}-move-project`} className={field} value={moveProjectId}
                  onChange={event => setMoveProjectId(event.target.value)} disabled={disabled}>
                  <option value="">Select a project</option>
                  {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
                </select>
              </div>
              <button className={button} type="submit" disabled={disabled || !projects.some(project => project.id === moveProjectId)}>
                {working === 'assign-project' ? 'Moving project…' : 'Move to organisation'}
              </button>
            </> : <p className="text-sm text-slate-600">No personal projects are available to move.</p>}
          </form>
          {actorRole === 'owner' && <section className={section} aria-labelledby={`${dialogId}-close-workspace`}>
            <h3 id={`${dialogId}-close-workspace`} className="font-semibold">Close organisation</h3>
            <p className="text-sm text-slate-600">
              You can close a workspace when you are its only member and it has no projects or billing records.
            </p>
            {canClose && (confirmClose ? <div className="space-y-2 rounded-xl bg-rose-50 p-3 text-sm text-rose-900">
              <p>This permanently closes the organisation and cancels any pending invitations.</p>
              <div className="flex flex-wrap gap-2">
                <button className={`${button} text-rose-800`} type="button" disabled={membersDisabled}
                  onClick={() => void save('update', { organizationId, delete: true }, 'Organisation closed.')}>
                  {closing ? 'Closing…' : 'Confirm closure'}
                </button>
                <button className={button} type="button" disabled={closing} onClick={() => setConfirmClose(false)}>Cancel</button>
              </div>
            </div> : <button className={`${button} text-rose-800`} type="button" disabled={membersDisabled}
              onClick={() => setConfirmClose(true)}>Close organisation</button>)}
          </section>}
        </>}
      </div>
    </dialog>
  );
}
