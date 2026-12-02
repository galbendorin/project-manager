import React, { useEffect, useRef, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import {
  clearDeletionAttemptNotice, readDeletionAttemptNotice, saveDeletionAttemptNotice,
} from '../utils/deletionAttemptNotice';

const SUPPORT_REASONS = {
  organization_last_owner: 'In Organisation settings, promote another member to owner or close the workspace if it’s empty. Then check account deletion again.',
  organization_owned_data: 'This account owns organisation projects or billing records that must be preserved.',
  shared_contributions: 'This account has contributions or invitations tied to a shared space that needs to be preserved.',
  storage_objects: 'This account owns stored files that require a manual review.',
  storage_policy_review: 'The storage configuration needs a manual deletion review.',
  billing_review: 'This account’s billing history needs to be checked before deletion can continue.',
  administrative_account: 'This account has administrative access and requires a manual review.',
};
const STATUS_MESSAGES = {
  scope_changed: 'The shared spaces changed. Review the new list and confirm it before continuing.',
  email_mismatch: 'Enter the email address on this account.',
  busy: 'A deletion attempt is still running. Wait a moment, then check again.',
  retry: 'Deletion was interrupted. You can retry safely.',
  paused: 'Self-service deletion is temporarily paused.',
  unavailable: 'Account deletion is temporarily unavailable. Try again later.',
  unconfirmed: 'The account deletion outcome could not be confirmed. Contact privacy support if you can no longer sign in.',
  limited: 'Too many attempts. Wait before trying again.',
  deleted: 'Your PM Workspace account was deleted.',
};

export default function AccountDeletionPanel({ isOnline, onDownload, downloadPending }) {
  const { user, finishAccountDeletion } = useAuth();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [summary, setSummary] = useState(null);
  const [messageCode, setMessageCode] = useState(null);
  const [typedEmail, setTypedEmail] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const busy = useRef(false);
  const userId = user?.id;
  const owner = useRef(userId);
  useEffect(() => {
    owner.current = userId;
    return () => { owner.current = null; };
  }, [userId]);
  const localAttempt = readDeletionAttemptNotice();
  const reference = summary?.reference || (localAttempt?.userId === userId ? localAttempt?.reference : null);
  const shared = summary?.sharedSpaces?.length > 0;
  const matches = Boolean(user?.email && typedEmail.trim().toLowerCase() === user.email.trim().toLowerCase());
  const eligible = summary && ['eligible', 'scope_changed'].includes(summary.code);
  const retry = messageCode === 'retry' || messageCode === 'unconfirmed' || (summary?.stage && summary.stage !== 'none');

  const send = async (deleteAccount) => {
    if (!userId || !isOnline || busy.current) return;
    busy.current = true;
    setPending(true);
    setMessageCode(null);
    let requestReference;
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (owner.current !== userId) return;
      if (!session?.access_token || session.user?.id !== userId) {
        setMessageCode('unconfirmed');
        return;
      }
      if (deleteAccount) {
        requestReference = reference || globalThis.crypto.randomUUID();
        saveDeletionAttemptNotice(userId, requestReference);
      }
      const response = await fetch(deleteAccount ? '/api/account-delete' : '/api/account-deletion-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify(deleteAccount ? {
          email: typedEmail, scopeToken: summary.scopeToken, acknowledgeShared: acknowledged,
          reference: requestReference,
        } : {}),
      });
      const result = await response.json().catch(() => ({}));
      if (response.ok && result.code === 'deleted') {
        clearDeletionAttemptNotice(userId);
        if (owner.current === userId) setMessageCode('deleted');
        finishAccountDeletion?.(userId, result.reference);
        return;
      }
      if (owner.current !== userId) return;
      if (result.reference && result.stage && result.stage !== 'none') saveDeletionAttemptNotice(userId, result.reference);
      else if (deleteAccount && ['email_mismatch', 'invalid_request', 'scope_changed', 'support'].includes(result.code)
        && summary?.stage === 'none') clearDeletionAttemptNotice(userId);

      if (['eligible', 'scope_changed', 'support'].includes(result.code)) {
        setSummary(result);
        setAcknowledged(false);
      } else if (deleteAccount && result.stage && result.stage !== 'none') {
        setSummary(previous => ({ ...previous, stage: result.stage, reference: result.reference }));
      }
      if (!response.ok) {
        setMessageCode(response.status === 429 ? 'limited' : response.status === 401 ? 'unconfirmed' : result.code || 'unavailable');
      }
    } catch {
      if (owner.current === userId) setMessageCode(deleteAccount ? 'unconfirmed' : 'unavailable');
    } finally {
      busy.current = false;
      if (owner.current === userId) setPending(false);
    }
  };

  return (
    <div className="mt-5 border-t border-slate-200 pt-4">
      {!open ? (
        <button type="button" className="min-h-[44px] rounded-lg px-1 text-sm font-semibold text-rose-700 underline-offset-4 hover:underline disabled:opacity-60"
          disabled={!isOnline || !userId} onClick={() => { setOpen(true); void send(false); }}>
          Delete account
        </button>
      ) : (
        <div className="space-y-3" aria-busy={pending}>
          <div className="flex items-center justify-between gap-3">
            <h4 className="font-semibold text-gray-900">Delete your account</h4>
            <button type="button" className="min-h-[44px] px-2 text-sm text-slate-600 hover:underline"
              disabled={pending} onClick={() => { setOpen(false); setTypedEmail(''); setAcknowledged(false); }}>Back</button>
          </div>
          <p className="text-sm text-slate-700">Deletion is permanent. It removes your personal data and ends any active subscription immediately.</p>
          <button type="button" className="min-h-[44px] text-sm font-medium text-blue-700 underline disabled:opacity-60"
            disabled={pending || !isOnline || downloadPending} onClick={onDownload}>Download a copy first</button>
          {!isOnline && <p role="status" className="text-sm text-slate-700">Reconnect to check or retry account deletion.</p>}
          {pending && <p role="status" className="text-sm text-slate-700">{summary ? 'Working on your request…' : 'Checking your account…'}</p>}
          {summary?.code === 'support' && (
            <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
              {SUPPORT_REASONS[summary.supportReason] || 'Your account needs a manual deletion review.'} Privacy support can help.
            </p>
          )}
          {STATUS_MESSAGES[messageCode] && (
            <p role={messageCode === 'deleted' ? 'status' : 'alert'} className="rounded-lg bg-slate-100 p-3 text-sm text-slate-900">{STATUS_MESSAGES[messageCode]}</p>
          )}
          {summary?.stage === 'billing_verified' && (
            <p className="text-sm font-medium text-slate-800">Billing is settled. Account deletion is still awaiting confirmation.</p>
          )}
          {summary?.subscriptionStatus && summary.stage !== 'billing_verified' && (
            <p className="text-sm text-slate-700">Subscription status: {summary.subscriptionStatus.replaceAll('_', ' ')}.</p>
          )}
          {shared && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
              <p className="font-semibold">Shared spaces you own</p>
              <ul className="mt-2 list-disc space-y-1 pl-5">
                {summary.sharedSpaces.map((space, index) => (
                  <li key={`${space.kind}-${index}`} className="break-words">
                    {space.name} · {space.collaborators} {space.collaborators === 1 ? 'collaborator' : 'collaborators'}
                    {space.pendingInvitations > 0 && ` · ${space.pendingInvitations} pending`}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {eligible && messageCode !== 'deleted' && (
            <form className="space-y-3" onSubmit={event => {
              event.preventDefault();
              if (matches && (!shared || acknowledged)) void send(true);
            }}>
              {shared && (
                <label className="flex min-h-[44px] items-start gap-3 text-sm text-slate-950">
                  <input type="checkbox" checked={acknowledged} disabled={pending} onChange={event => setAcknowledged(event.target.checked)} className="mt-1 h-5 w-5 shrink-0" />
                  <span>I understand that these shared spaces and their data will be deleted for everyone.</span>
                </label>
              )}
              <label className="block text-sm font-medium text-slate-900">
                Type your account email
                <input type="email" required autoCapitalize="none" spellCheck={false} autoComplete="off" maxLength={320}
                  value={typedEmail} disabled={pending} onChange={event => setTypedEmail(event.target.value)}
                  className="mt-1 min-h-[44px] w-full min-w-0 rounded-lg border border-slate-300 px-3 text-base text-slate-900" />
              </label>
              <button type="submit" disabled={!isOnline || pending || !matches || (shared && !acknowledged)}
                className="min-h-[44px] w-full rounded-lg bg-rose-700 px-3 py-2 text-sm font-semibold text-white hover:bg-rose-800 disabled:cursor-not-allowed disabled:opacity-50">
                {retry ? 'Retry account deletion' : 'Permanently delete account'}
              </button>
            </form>
          )}
          {!pending && messageCode && (!summary || ['busy', 'unconfirmed'].includes(messageCode)) && (
            <button type="button" disabled={!isOnline} onClick={() => { void send(false); }}
              className="min-h-[44px] text-sm font-medium text-blue-700 underline disabled:opacity-60">Check deletion status</button>
          )}
          <p className="break-words text-sm text-slate-700">
            <a className="font-medium text-blue-700 underline" href="/privacy-requests">Contact privacy support</a>
            {reference && <> · Reference <span className="break-all">{reference}</span></>}
          </p>
        </div>
      )}
    </div>
  );
}
