import React, { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import {
  disableTotpFactor, getMfaErrorMessage, isTotpCode, listVerifiedTotpFactors, startTotpEnrollment, verifyTotpCode,
} from '../utils/authMfa';
import TotpCodeInput from './TotpCodeInput';

const actionClass = 'pm-subtle-button min-h-[44px] rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-60';
const confirmClass = 'min-h-[44px] w-full rounded-lg bg-indigo-700 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-800 disabled:opacity-55';

export default function AccountSecurityPanel({ userId, isOnline }) {
  const [factors, setFactors] = useState(null);
  const [enrollment, setEnrollment] = useState(null);
  const [disableId, setDisableId] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const ownerRef = useRef(null);
  const inFlight = useRef(null);
  const onlineRef = useRef(isOnline);
  onlineRef.current = isOnline;

  useEffect(() => {
    const owner = { userId };
    ownerRef.current = owner;
    return () => { if (ownerRef.current === owner) ownerRef.current = null; };
  }, [userId]);

  const run = useCallback(async (action, operation, fallback) => {
    const owner = ownerRef.current;
    if (!onlineRef.current || !owner || inFlight.current?.owner === owner) return;
    const request = { owner };
    inFlight.current = request;
    const isCurrent = () => ownerRef.current === owner && inFlight.current === request && onlineRef.current;
    setBusy(action);
    setError('');
    setMessage('');
    const checkSession = async () => {
      const { data, error: sessionError } = await supabase.auth.getSession();
      if (sessionError || !data?.session?.access_token || data.session.user?.id !== owner?.userId || !isCurrent()) {
        throw new Error('Sign in again to manage your authenticator.');
      }
    };
    try {
      await checkSession();
      await operation(isCurrent, checkSession);
    } catch (cause) {
      if (isCurrent()) setError(getMfaErrorMessage(cause, fallback));
    } finally {
      if (inFlight.current === request) {
        inFlight.current = null;
        if (ownerRef.current === owner) setBusy('');
      }
    }
  }, []);

  const loadFactors = useCallback(() => run('load', async isCurrent => {
    const verified = await listVerifiedTotpFactors(supabase);
    if (isCurrent()) setFactors(verified);
  }, 'Unable to load your authenticator settings. Try again.'), [run]);

  useEffect(() => {
    if (isOnline) void loadFactors();
  }, [isOnline, loadFactors]);

  const start = () => run('start', async isCurrent => {
    // An abandoned setup has its own factor and cannot prevent a later setup.
    const friendlyName = `PM Workspace authenticator ${globalThis.crypto.randomUUID().slice(0, 8)}`;
    const pending = await startTotpEnrollment(supabase, friendlyName);
    if (isCurrent()) {
      setEnrollment(pending);
      setCode('');
    }
  }, 'Unable to start authenticator setup. Try again.');

  const cancelEnrollment = () => {
    // If a response was lost, the factor may already be verified. Only the
    // explicit disable flow can remove an authenticator.
    setEnrollment(null);
    setCode('');
    setError('');
    void loadFactors();
  };

  const finishEnrollment = () => run('enroll', async (isCurrent, checkSession) => {
    let verifiedSession;
    try {
      verifiedSession = await verifyTotpCode(supabase, { factorId: enrollment.factorId, code, isCurrent });
    } catch (error) {
      if (error?.code !== 'mfa_factor_not_found' || !isCurrent()) throw error;
      setEnrollment(null);
      setCode('');
      setError('This setup expired. Start again and use the new setup key in your authenticator app.');
      return;
    }
    if (verifiedSession?.user?.id !== userId) throw new Error('The sign-in session changed.');
    if (!isCurrent()) return;
    const factorId = enrollment.factorId;
    setEnrollment(null);
    setCode('');
    setFactors(previous => [...previous, { id: factorId, friendly_name: 'Authenticator app' }]);
    setMessage('Two-factor authentication is on.');
    try {
      await checkSession();
      const verified = await listVerifiedTotpFactors(supabase);
      if (isCurrent() && verified.some(factor => factor.id === factorId)) setFactors(verified);
    } catch { /* The successful verification already confirmed enrollment. */ }
  }, 'Unable to finish verifying your authenticator. Try again.');

  const disable = () => run('disable', async (isCurrent, checkSession) => {
    const verified = await verifyTotpCode(supabase, { factorId: disableId, code, isCurrent });
    if (verified?.user?.id !== userId || !isCurrent()) throw new Error('The sign-in session changed.');
    await checkSession();
    await disableTotpFactor(supabase, disableId);
    if (!isCurrent()) return;
    const remaining = factors.filter(factor => factor.id !== disableId);
    setFactors(remaining);
    setCode('');
    setDisableId('');
    setMessage(remaining.length ? 'Authenticator device removed.' : 'Authenticator app disabled.');
    // Supabase refreshes the current token to reflect the removed factor.
    void supabase.auth.refreshSession().catch(() => {});
  }, 'Unable to disable this authenticator. Try again with a fresh code.');

  const copySecret = async () => {
    try {
      await navigator.clipboard.writeText(enrollment.secret);
      setMessage('Setup key copied.');
    } catch {
      setError('Select the setup key and copy it manually.');
    }
  };
  const disabled = !isOnline || Boolean(busy);

  return (
    <div className="min-w-0 space-y-3 pt-3" aria-busy={Boolean(busy)}>
      {!isOnline && <p role="status" className="text-sm text-slate-600">Reconnect to manage your authenticator.</p>}
      {busy === 'load' && <p role="status" className="text-sm text-slate-600">Loading authenticator settings…</p>}
      {isOnline && factors === null && !busy && <button type="button" className={actionClass} onClick={loadFactors}>Try again</button>}
      {factors && !enrollment && !disableId && (
        factors.length ? (
          <>
            <p className="text-sm font-medium text-emerald-800">Authenticator app enabled</p>
            <ul className="space-y-2">
              {factors.map((factor, index) => (
                <li key={factor.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-2.5">
                  <span className="min-w-0 break-words text-sm text-slate-800">{factor.friendly_name || `Authenticator ${index + 1}`}</span>
                  <button type="button" className={actionClass} disabled={disabled}
                    onClick={() => { setDisableId(factor.id); setCode(''); setMessage(''); setError(''); }}>
                    {factors.length === 1 ? 'Disable 2FA' : 'Remove device'}
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <button type="button" onClick={start} disabled={disabled} className={actionClass}>
            {busy === 'start' ? 'Preparing setup…' : 'Set up authenticator app'}
          </button>
        )
      )}
      {enrollment && (
        <form className="min-w-0 space-y-3" onSubmit={event => {
          event.preventDefault();
          if (!disabled && isTotpCode(code)) void finishEnrollment();
        }}>
          <p className="text-sm text-slate-700">Scan this QR code in your authenticator app or enter the setup key manually.</p>
          {enrollment.qrCode && <img src={enrollment.qrCode} width={180} height={180} className="mx-auto h-auto max-w-full rounded-lg border border-slate-200 p-2" alt="Scan this QR code with your authenticator app" />}
          <label className="block text-sm font-medium text-slate-800">
            Manual setup key
            <input value={enrollment.secret} readOnly autoComplete="off" className="mt-1 min-h-[44px] w-full min-w-0 rounded-lg border border-slate-300 bg-slate-50 px-2 font-mono text-base" onFocus={event => event.target.select()} />
          </label>
          <button type="button" className={actionClass} onClick={copySecret}>Copy setup key</button>
          <TotpCodeInput value={code} onChange={setCode} disabled={disabled} />
          <button type="submit" className={confirmClass} disabled={disabled || !isTotpCode(code)}>{busy === 'enroll' ? 'Verifying…' : 'Verify and enable 2FA'}</button>
          <button type="button" className={actionClass} disabled={Boolean(busy)} onClick={cancelEnrollment}>Cancel setup</button>
        </form>
      )}
      {disableId && (
        <form className="space-y-3" onSubmit={event => {
          event.preventDefault();
          if (!disabled && isTotpCode(code)) void disable();
        }}>
          <p className="text-sm text-slate-700">Enter a fresh code from this authenticator to remove it.</p>
          <TotpCodeInput value={code} onChange={setCode} disabled={disabled} />
          <button type="submit" className={confirmClass} disabled={disabled || !isTotpCode(code)}>{busy === 'disable' ? 'Verifying…' : 'Verify and remove authenticator'}</button>
          <button type="button" className={actionClass} disabled={Boolean(busy)} onClick={() => { setDisableId(''); setCode(''); setError(''); }}>Cancel</button>
        </form>
      )}
      {message && <p role="status" className="text-sm text-emerald-800">{message}</p>}
      {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
    </div>
  );
}
