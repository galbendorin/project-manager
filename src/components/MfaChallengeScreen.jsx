import React, { useRef, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { getMfaErrorMessage, isTotpCode } from '../utils/authMfa';
import { SUPPORT_EMAIL } from '../utils/feedback';
import AuthenticatedFooter from './AuthenticatedFooter';
import PmWorkspaceLogo from './PmWorkspaceLogo';
import TotpCodeInput from './TotpCodeInput';

export default function MfaChallengeScreen({ isOnline, isPasswordRecovery = false }) {
  const {
    mfaChecking, mfaFactors, mfaUnavailable, completeMfaChallenge, refreshMfaState, signOut,
  } = useAuth();
  const [selectedId, setSelectedId] = useState('');
  const [code, setCode] = useState('');
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const factorId = mfaFactors?.find(factor => factor.id === selectedId)?.id || mfaFactors?.[0]?.id;

  const run = async (action, operation, fallback) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(action);
    setError('');
    try {
      const result = await operation();
      if (result?.error) throw result.error;
    } catch (cause) {
      if (action === 'verify') setCode('');
      setError(getMfaErrorMessage(cause, fallback));
    } finally {
      inFlight.current = false;
      setPending('');
    }
  };

  return (
    <main className="pm-accent-scope pm-shell-bg flex min-h-screen flex-col">
      <div className="grid flex-1 place-items-center px-4 py-8">
        <section aria-labelledby="mfa-heading" className="w-full min-w-0 max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
          <PmWorkspaceLogo size="sm" />
          <h1 id="mfa-heading" className="mt-5 text-xl font-bold text-slate-950 sm:text-2xl">
            {isPasswordRecovery ? 'Verify to reset your password' : 'Verify your sign-in'}
          </h1>
          {mfaChecking ? (
            <p role="status" className="mt-3 text-sm text-slate-600">Checking sign-in security…</p>
          ) : mfaUnavailable ? (
            <div className="mt-3 space-y-3 text-sm text-slate-700">
              <p role="alert">We couldn’t check your sign-in security. Reconnect and try again.</p>
              <button type="button" className="pm-subtle-button min-h-[44px] rounded-lg px-3 font-semibold disabled:opacity-60"
                disabled={!isOnline || Boolean(pending)} onClick={refreshMfaState}>Try again</button>
            </div>
          ) : factorId ? (
            <form className="mt-3 space-y-4" onSubmit={event => {
              event.preventDefault();
              if (isOnline && isTotpCode(code)) void run('verify', () => completeMfaChallenge(factorId, code), 'Unable to verify your code. Try again.');
            }}>
              <p className="text-sm text-slate-700">Enter the six-digit code from your authenticator app.</p>
              {mfaFactors.length > 1 && (
                <label className="block text-sm font-medium text-slate-800">
                  Authenticator device
                  <select value={factorId} disabled={Boolean(pending)} onChange={event => { setSelectedId(event.target.value); setCode(''); }}
                    className="mt-1.5 min-h-[44px] w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-base">
                    {mfaFactors.map((factor, index) => <option key={factor.id} value={factor.id}>{factor.friendly_name || `Authenticator ${index + 1}`}</option>)}
                  </select>
                </label>
              )}
              <TotpCodeInput value={code} onChange={setCode} disabled={Boolean(pending)} />
              <button type="submit" disabled={!isOnline || !isTotpCode(code) || Boolean(pending)}
                className="min-h-[44px] w-full rounded-lg bg-indigo-700 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-800 disabled:opacity-55">
                {pending === 'verify' ? 'Verifying…' : 'Verify'}
              </button>
            </form>
          ) : (
            <p role="alert" className="mt-3 text-sm text-slate-700">
              This account uses another verification method. <a className="underline" href={`mailto:${SUPPORT_EMAIL}`}>Contact support</a> for help signing in.
            </p>
          )}
          {error && <p role="alert" className="mt-3 text-sm text-rose-800">{error}</p>}
          <button type="button" disabled={Boolean(pending)} onClick={() => { void run('signout', signOut, 'Unable to sign out. Try again.'); }}
            className="mt-4 min-h-[44px] rounded-lg px-1 text-sm font-semibold text-slate-700 hover:underline disabled:opacity-60">
            {pending === 'signout' ? 'Signing out…' : 'Sign out'}
          </button>
        </section>
      </div>
      <AuthenticatedFooter compact />
    </main>
  );
}
