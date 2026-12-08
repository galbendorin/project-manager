import React, { useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import {
  checkMfaChallengeRequired,
  getMfaErrorMessage,
  isTotpCode,
  listVerifiedTotpFactors,
  verifyTotpCode,
} from '../utils/authMfa';
import TotpCodeInput from './TotpCodeInput';

const inputClass = 'mt-1 min-h-[44px] w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900 disabled:bg-slate-50 disabled:opacity-60';
const submitClass = 'min-h-[44px] w-full rounded-lg bg-indigo-700 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-800 disabled:opacity-55';
const cancelClass = 'pm-subtle-button min-h-[44px] rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-60';

function getPasswordUpdateErrorMessage(error, fallback) {
  const mfaMessage = getMfaErrorMessage(error, '');
  if (mfaMessage) return mfaMessage;

  const code = String(error?.code || '').toLowerCase();
  const message = String(error?.message || '').trim();
  const normalized = message.toLowerCase();

  if (code === 'same_password' || normalized.includes('different from the old password') || normalized.includes('same password')) {
    return 'Choose a different password from your current one.';
  }
  if (normalized.includes('session') || normalized.includes('expired') || normalized.includes('jwt') || error?.status === 401) {
    return 'Sign in again to change your password.';
  }
  if (error instanceof Error && message && !normalized.includes('fetch')) {
    return message;
  }
  return fallback;
}

export default function AccountPasswordPanel({ userId, isOnline }) {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [mfaFactorId, setMfaFactorId] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const ownerRef = useRef(null);
  const inFlight = useRef(null);
  const onlineRef = useRef(isOnline);
  onlineRef.current = isOnline;

  useEffect(() => {
    const owner = { userId };
    ownerRef.current = owner;
    setPassword('');
    setConfirmPassword('');
    setMfaFactorId('');
    setCode('');
    setBusy(false);
    setMessage('');
    setError('');
    return () => {
      if (ownerRef.current === owner) ownerRef.current = null;
    };
  }, [userId]);

  const handleSubmit = async (event) => {
    event.preventDefault();
    const owner = ownerRef.current;
    if (!onlineRef.current || !owner || inFlight.current?.owner === owner) return;

    setMessage('');
    setError('');

    if (!password.trim()) {
      setError('Enter a new password.');
      return;
    }
    if (password.length < 6) {
      setError('Use a password with at least 6 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    const request = { owner };
    inFlight.current = request;
    const isCurrent = () => ownerRef.current === owner && inFlight.current === request && onlineRef.current;
    setBusy(true);

    const checkSession = async () => {
      const { data, error: sessionError } = await supabase.auth.getSession();
      if (sessionError || !data?.session?.access_token || data.session.user?.id !== owner.userId || !isCurrent()) {
        throw new Error('Sign in again to change your password.');
      }
      return data.session;
    };

    try {
      const session = await checkSession();

      if (mfaFactorId) {
        const verifiedSession = await verifyTotpCode(supabase, {
          factorId: mfaFactorId,
          code,
          isCurrent,
        });
        if (!isCurrent()) return;
        if (verifiedSession?.user?.id !== owner.userId) {
          throw new Error('The sign-in session changed.');
        }
        await checkSession();
      } else {
        const assurance = await checkMfaChallengeRequired(supabase, {
          session,
          isOnline: onlineRef.current,
        });
        if (!isCurrent()) return;
        if (assurance.unavailable) {
          throw new Error('Unable to verify your sign-in security right now. Try again.');
        }
        if (assurance.required) {
          const verified = await listVerifiedTotpFactors(supabase);
          if (!isCurrent()) return;
          if (!verified.length) {
            throw new Error('Sign in again to change your password.');
          }
          setMfaFactorId(verified[0].id);
          setCode('');
          setMessage('Enter a 6-digit code from your authenticator app to confirm your password change.');
          return;
        }
      }

      const { error: updateError } = await supabase.auth.updateUser({ password });
      if (!isCurrent()) return;

      if (updateError) {
        const rawCode = String(updateError.code || '').toLowerCase();
        const rawMessage = String(updateError.message || '').toLowerCase();
        if (rawCode === 'insufficient_aal' || rawMessage.includes('aal2') || rawMessage.includes('mfa')) {
          const verified = await listVerifiedTotpFactors(supabase);
          if (!isCurrent()) return;
          if (verified.length) {
            setMfaFactorId(verified[0].id);
            setCode('');
            setError('Enter a 6-digit code from your authenticator app to confirm your password change.');
            return;
          }
          throw new Error('Two-factor verification is required before changing your password.');
        }
        throw updateError;
      }

      setPassword('');
      setConfirmPassword('');
      setMfaFactorId('');
      setCode('');
      setMessage('Password updated.');
    } catch (cause) {
      if (isCurrent()) {
        setError(getPasswordUpdateErrorMessage(cause, 'Unable to change your password right now. Try again.'));
      }
    } finally {
      if (inFlight.current === request) {
        inFlight.current = null;
        if (ownerRef.current === owner) setBusy(false);
      }
    }
  };

  const fieldsDisabled = !isOnline || busy;
  const submitDisabled = fieldsDisabled || (Boolean(mfaFactorId) && !isTotpCode(code));

  return (
    <div className="min-w-0 space-y-3 pt-3" aria-busy={busy}>
      {!isOnline && <p role="status" className="text-sm text-slate-600">Reconnect to change your password.</p>}
      <form className="min-w-0 space-y-3" onSubmit={handleSubmit}>
        <label className="block text-sm font-medium text-slate-800">
          New password
          <input
            type="password"
            autoComplete="new-password"
            minLength={6}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            disabled={fieldsDisabled}
            className={inputClass}
          />
        </label>
        <label className="block text-sm font-medium text-slate-800">
          Confirm new password
          <input
            type="password"
            autoComplete="new-password"
            minLength={6}
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
            disabled={fieldsDisabled}
            className={inputClass}
          />
        </label>
        {mfaFactorId && (
          <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
            <p className="text-xs text-slate-700">Enter a 6-digit code from your authenticator app to confirm your password change.</p>
            <TotpCodeInput value={code} onChange={setCode} disabled={fieldsDisabled} />
            <button
              type="button"
              className={cancelClass}
              disabled={busy}
              onClick={() => {
                setMfaFactorId('');
                setCode('');
                setError('');
                setMessage('');
              }}
            >
              Cancel verification
            </button>
          </div>
        )}
        <button type="submit" className={submitClass} disabled={submitDisabled}>
          {busy ? 'Updating password…' : mfaFactorId ? 'Verify and update password' : 'Update password'}
        </button>
      </form>
      {message && <p role="status" className="text-sm text-emerald-800">{message}</p>}
      {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
    </div>
  );
}
