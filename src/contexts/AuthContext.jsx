import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { clearDeletedAuthSession, supabase } from '../lib/supabase';
import { clearAiSettings } from '../utils/aiSettings';
import { clearDeletedAccountShoppingJournal } from '../utils/shoppingCreateJournal';
import { accountDeletedByStorageEvent, publishAccountDeletion } from '../utils/deletionAttemptNotice';
import { startAuthBootstrap } from '../utils/authBootstrap';
import {
  checkMfaChallengeRequired, getMfaInspectionKey, hasAal2Session, hasVerifiedMfaFactor, isSessionTokenExpired,
  verifiedTotpFactors, verifyTotpCode,
} from '../utils/authMfa';
import { createShoppingDraftOwner } from '../utils/shoppingDraftOwner';
import { createTaskCompletionSession } from '../utils/taskCompletionSession';
import { TaskCompletionSessionContext } from './TaskCompletionSessionContext';
import {
  clearCachedOfflineUser,
  clearOfflineDataForUser,
  loadCachedOfflineUser,
  saveCachedOfflineUser,
} from '../utils/offlineState';

const AuthContext = createContext({});

export const useAuth = () => useContext(AuthContext);

const isPasswordRecoveryUrl = () => {
  if (typeof window === 'undefined') return false;

  const searchParams = new URLSearchParams(window.location.search);
  if (searchParams.get('type') === 'recovery') {
    return true;
  }

  const hash = window.location.hash.startsWith('#')
    ? window.location.hash.slice(1)
    : window.location.hash;
  const hashParams = new URLSearchParams(hash);
  return hashParams.get('type') === 'recovery';
};

const clearRecoveryUrl = () => {
  if (typeof window === 'undefined') return;

  const url = new URL(window.location.href);
  let changed = false;

  if (url.searchParams.get('type') === 'recovery') {
    url.searchParams.delete('type');
    changed = true;
  }

  if (url.hash) {
    const hash = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash;
    const hashParams = new URLSearchParams(hash);
    [
      'access_token',
      'refresh_token',
      'expires_at',
      'expires_in',
      'token_type',
      'type'
    ].forEach((key) => {
      if (hashParams.has(key)) {
        hashParams.delete(key);
        changed = true;
      }
    });
    url.hash = hashParams.toString() ? `#${hashParams.toString()}` : '';
  }

  if (changed) {
    window.history.replaceState({}, document.title, `${url.pathname}${url.search}${url.hash}`);
  }
};

const buildAuthRedirectUrl = () => (
  typeof window !== 'undefined'
    ? `${window.location.origin}/`
    : undefined
);

const clearSignedOutDeviceState = async (userId) => {
  clearAiSettings();
  clearCachedOfflineUser(userId);
  await clearOfflineDataForUser(userId);
};

const browserStartsOffline = () => (
  typeof navigator !== 'undefined' && navigator.onLine === false
);
const openMfaGate = { status: 'open', factors: [] };

export const AuthProvider = ({ children }) => {
  const cachedOfflineUserRef = useRef(loadCachedOfflineUser());
  const initialOfflineUser = browserStartsOffline() ? cachedOfflineUserRef.current : null;
  const [user, setUser] = useState(initialOfflineUser);
  const [loading, setLoading] = useState(() => !initialOfflineUser);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(() => isPasswordRecoveryUrl());
  const recoveryRef = useRef(isPasswordRecovery);
  const [mfaGate, setMfaGate] = useState(openMfaGate);
  const mfaActions = useRef(null);
  const authEpochRef = useRef(0);
  const pendingSignOutCleanupRef = useRef(null);
  const [accountDeletionNotice, setAccountDeletionNotice] = useState(null);
  const deletedUsersRef = useRef(new Set());
  const activeUserIdRef = useRef(initialOfflineUser?.id || null);
  const shoppingDraftOwnerRef = useRef(null);
  if (!shoppingDraftOwnerRef.current) {
    // Construction is storage-free, including StrictMode's discarded render.
    // Only an opt-in consumer's capability.acquire() creates a draft writer.
    shoppingDraftOwnerRef.current = createShoppingDraftOwner({
      enabled: (import.meta.env.VITE_SHOPPING_DURABLE_CREATES ?? 'true') === 'true', initialUserId: initialOfflineUser?.id || null,
    });
  }
  const taskCompletionSessionRef = useRef(null);
  if (!taskCompletionSessionRef.current) {
    taskCompletionSessionRef.current = createTaskCompletionSession({
      initialUserId: initialOfflineUser?.id || null,
    });
  }
  const [shoppingDraftScope, setShoppingDraftScope] = useState(() => shoppingDraftOwnerRef.current.getScope());
  const setDraftOwner = useCallback(userId => {
    taskCompletionSessionRef.current.setOwner(userId);
    setShoppingDraftScope(shoppingDraftOwnerRef.current.setOwner(userId));
  }, []);

  const clearDeletedAccount = useCallback((deletedUserId, reference = null) => {
    if (deletedUsersRef.current.has(deletedUserId)) return;
    deletedUsersRef.current.add(deletedUserId);
    const activeId = mfaActions.current?.userId() || activeUserIdRef.current;
    if (activeId === deletedUserId || (!activeId && (reference || cachedOfflineUserRef.current?.id === deletedUserId))) {
      // The stored session may have switched before this tab receives its
      // auth event. Revoke its old UI in either case, but keep the new session.
      const clearedSession = clearDeletedAuthSession(deletedUserId);
      if (activeId === deletedUserId || clearedSession) {
        if (mfaActions.current?.userId() === deletedUserId) mfaActions.current.reset();
        taskCompletionSessionRef.current.revoke({ clearPersisted: true, userId: deletedUserId });
        setDraftOwner(null);
        activeUserIdRef.current = null;
        cachedOfflineUserRef.current = null;
        if (clearedSession) {
          clearAiSettings();
          clearRecoveryUrl();
          setAccountDeletionNotice({ reference, deviceCleanupFailed: false });
        }
        recoveryRef.current = false;
        setIsPasswordRecovery(false);
        setLoading(false);
        setUser(null);
      }
    }
    clearCachedOfflineUser(deletedUserId);
    void Promise.all([clearOfflineDataForUser(deletedUserId), clearDeletedAccountShoppingJournal(deletedUserId)])
      .catch(() => setAccountDeletionNotice(current => (
        current?.reference === reference ? { ...current, deviceCleanupFailed: true } : current
      )));
  }, [setDraftOwner]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleStorage = event => {
      const deletedUserId = accountDeletedByStorageEvent(event);
      if (deletedUserId) clearDeletedAccount(deletedUserId);
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [clearDeletedAccount]);

  const normalizeFullName = (value) => {
    if (typeof value === 'string') return value.trim();
    if (value && typeof value === 'object' && typeof value.full_name === 'string') {
      return value.full_name.trim();
    }
    return '';
  };

  useEffect(() => {
    let isActive = true;
    let observedSession = null;
    let observedId = activeUserIdRef.current;
    let inspectionKey = null;
    let checkVersion = 0;
    let timeout = null;
    let gate = openMfaGate;
    let verifying = false;
    // Publish a fresh capability after StrictMode effect cleanup/replay.
    setDraftOwner(activeUserIdRef.current);

    const applyOfflineUser = () => {
      const cachedUser = cachedOfflineUserRef.current || loadCachedOfflineUser();
      if (!cachedUser || !isActive || deletedUsersRef.current.has(cachedUser.id)) return false;
      cachedOfflineUserRef.current = cachedUser;
      activeUserIdRef.current = cachedUser.id;
      setDraftOwner(cachedUser.id);
      setUser(cachedUser);
      return true;
    };

    const acceptSessionUser = (sessionUser) => {
      if (!sessionUser || !isActive || deletedUsersRef.current.has(sessionUser.id)) return false;
      setAccountDeletionNotice(null);
      cachedOfflineUserRef.current = sessionUser;
      activeUserIdRef.current = sessionUser.id;
      setDraftOwner(sessionUser.id);
      saveCachedOfflineUser(sessionUser);
      setUser(sessionUser);
      return true;
    };

    const acceptPendingProjectInvites = async (session) => {
      const accessToken = session?.access_token;
      const email = session?.user?.email;
      const isEmailVerified = Boolean(session?.user?.email_confirmed_at);
      if (!accessToken || !email || !isEmailVerified) return;

      try {
        await fetch('/api/project-members-accept-pending', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`
          }
        });
      } catch (error) {
        console.warn('Unable to check pending project invites:', error);
      }
    };

    const finishBootstrap = () => {
      if (!isActive) return;
      setLoading(false);
    };

    const updateGate = next => {
      gate = next;
      setMfaGate(next);
    };
    const cancelCheck = () => {
      checkVersion += 1;
      if (timeout !== null) clearTimeout(timeout);
      timeout = null;
    };
    const resetInspection = () => {
      cancelCheck();
      inspectionKey = null;
      updateGate(openMfaGate);
    };
    const hideWorkspace = () => {
      activeUserIdRef.current = null;
      setDraftOwner(null);
      setUser(null);
    };
    const setRecoveryMode = value => {
      recoveryRef.current = value;
      setIsPasswordRecovery(value);
    };
    const exposeSession = (session, acceptInvites) => {
      if (recoveryRef.current) {
        // A recovery session may reset the password without opening workspace data.
        setUser(session.user);
        return;
      }
      acceptSessionUser(session.user);
      if (acceptInvites) void acceptPendingProjectInvites(session);
    };
    const applySession = (session, { force = false, verified = false, acceptInvites = false } = {}) => {
      if (!isActive) return;
      const sessionUser = session?.user;
      if (sessionUser?.id && deletedUsersRef.current.has(sessionUser.id)) return;
      const nextId = sessionUser?.id || null;
      if (nextId !== observedId) {
        authEpochRef.current += 1;
        resetInspection();
        observedId = nextId;
      }
      observedSession = session;

      if (!sessionUser) {
        resetInspection();
        if (!browserStartsOffline() || !applyOfflineUser()) hideWorkspace();
        finishBootstrap();
        return;
      }

      const needsInspection = Boolean(session.access_token && (
        verified || gate.status !== 'open' || hasVerifiedMfaFactor(session)
      ));
      if (recoveryRef.current) hideWorkspace();
      if (browserStartsOffline() && needsInspection) {
        if (recoveryRef.current) {
          cancelCheck();
          inspectionKey = null;
          updateGate({ status: 'unavailable', factors: verifiedTotpFactors(sessionUser.factors) });
          finishBootstrap();
          return;
        }
        // Only a previously admitted, matching identity may use offline data.
        resetInspection();
        const cachedUser = cachedOfflineUserRef.current || loadCachedOfflineUser();
        if (cachedUser?.id !== nextId || !applyOfflineUser()) hideWorkspace();
        finishBootstrap();
        return;
      }

      if (!needsInspection || browserStartsOffline()) {
        resetInspection();
        exposeSession(session, acceptInvites);
        finishBootstrap();
        return;
      }

      const key = getMfaInspectionKey(session);
      if (!force && key === inspectionKey) {
        if (gate.status === 'open' && (recoveryRef.current || activeUserIdRef.current === nextId)) {
          exposeSession(session, acceptInvites);
        }
        return;
      }
      cancelCheck();
      const version = checkVersion;
      inspectionKey = key;
      const factors = verifiedTotpFactors(sessionUser.factors);
      // A refresh or enrollment can supply a new AAL2 token for the
      // already-open owner. Keep that workspace mounted during the recheck.
      const keepOpen = activeUserIdRef.current === nextId && gate.status === 'open' && hasAal2Session(session);
      if (!keepOpen) {
        hideWorkspace();
        updateGate({ status: 'checking', factors });
      }
      finishBootstrap();

      const settle = result => {
        if (!isActive || version !== checkVersion) return;
        cancelCheck();
        if (browserStartsOffline()) {
          applySession(observedSession, { force: true });
        } else if (result.unavailable && keepOpen) {
          inspectionKey = null;
        } else if (result.required || result.unavailable) {
          hideWorkspace();
          updateGate({ status: result.unavailable ? 'unavailable' : 'required', factors });
        } else {
          updateGate(openMfaGate);
          exposeSession(observedSession, acceptInvites);
        }
      };
      timeout = setTimeout(() => settle({ unavailable: true }), 8000);
      // Never await another Auth call inside Supabase's auth-state callback.
      void Promise.resolve().then(() => {
        if (!isActive || version !== checkVersion) return;
        return checkMfaChallengeRequired(supabase, { session, isOnline: !browserStartsOffline() }).then(settle);
      });
    };

    const reloadLiveSession = ({ force = false, showChecking = false } = {}) => {
      const epoch = authEpochRef.current;
      let reloadVersion = null;
      const factors = gate.factors?.length
        ? gate.factors
        : verifiedTotpFactors(observedSession?.user?.factors);
      if (showChecking) {
        cancelCheck();
        reloadVersion = checkVersion;
        inspectionKey = null;
        updateGate({ status: 'checking', factors });
        timeout = setTimeout(() => {
          if (!isActive || reloadVersion !== checkVersion || epoch !== authEpochRef.current) return;
          cancelCheck();
          updateGate({ status: 'unavailable', factors });
        }, 8000);
      }
      void Promise.resolve()
        .then(() => supabase.auth.getSession())
        .then(({ data, error }) => {
          if (!isActive || epoch !== authEpochRef.current) return;
          if (reloadVersion !== null && reloadVersion !== checkVersion) return;
          if (showChecking) cancelCheck();
          if (error) {
            if (showChecking) updateGate({ status: 'unavailable', factors });
            return;
          }
          if (!data?.session) {
            applySession(null);
            return;
          }
          applySession(data.session, { force, acceptInvites: true });
        })
        .catch(() => {
          if (!isActive || epoch !== authEpochRef.current) return;
          if (reloadVersion !== null && reloadVersion !== checkVersion) return;
          if (showChecking) {
            cancelCheck();
            updateGate({ status: 'unavailable', factors });
          }
        });
    };

    mfaActions.current = {
      userId: () => observedId,
      reset: () => { observedSession = null; observedId = null; authEpochRef.current += 1; resetInspection(); },
      refresh: () => {
        if (browserStartsOffline()) {
          if (observedSession) applySession(observedSession, { force: true, acceptInvites: false });
          return;
        }
        if (!observedSession || isSessionTokenExpired(observedSession)) {
          reloadLiveSession({ force: true, showChecking: true });
          return;
        }
        applySession(observedSession, { force: true, acceptInvites: true });
      },
      verify: async (factorId, code) => {
        if (verifying || browserStartsOffline() || gate.status !== 'required' || !gate.factors.some(factor => factor.id === factorId)) {
          throw new Error('This authenticator challenge is unavailable.');
        }
        const epoch = authEpochRef.current;
        const isCurrent = () => isActive && epoch === authEpochRef.current && !browserStartsOffline();
        verifying = true;
        try {
          const verified = await verifyTotpCode(supabase, { factorId, code, isCurrent });
          if (!isCurrent() || verified?.user?.id !== observedId || !verified.access_token) {
            throw new Error('The sign-in session changed.');
          }
          // Normally the SDK has already emitted MFA_CHALLENGE_VERIFIED.
          if (observedSession?.access_token !== verified.access_token) applySession(verified, { verified: true, acceptInvites: true });
        } finally {
          verifying = false;
        }
      },
    };

    const handleConnectivity = () => {
      if (browserStartsOffline()) {
        if (observedSession?.access_token) {
          applySession(observedSession, { force: true, acceptInvites: false });
        }
        return;
      }
      if (observedSession?.access_token && !isSessionTokenExpired(observedSession)) {
        applySession(observedSession, { force: true, acceptInvites: true });
      } else if (observedSession?.access_token || activeUserIdRef.current) {
        reloadLiveSession({ force: true, showChecking: false });
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleConnectivity);
      window.addEventListener('offline', handleConnectivity);
    }

    const stopBootstrap = startAuthBootstrap({
      auth: supabase.auth,
      onTimeout: () => {
        console.warn('Supabase session bootstrap timed out; continuing with fallback auth state.');
        applyOfflineUser();
        finishBootstrap();
      },
      onSession: (session) => {
        if (!isActive) return;
        // Supabase may already have consumed and removed the recovery hash.
        setRecoveryMode(recoveryRef.current || isPasswordRecoveryUrl());
        applySession(session, { acceptInvites: true });
      },
      onError: (error) => {
        console.warn('Unable to load initial Supabase session:', error);
        if (!isActive) return;
        if (!applyOfflineUser()) {
          setDraftOwner(null);
          setUser(null);
        }
        setRecoveryMode(recoveryRef.current || isPasswordRecoveryUrl());
        finishBootstrap();
      },

      onAuthStateChange: (event, session) => {
        if (!isActive) return;
        if (session?.user?.id && deletedUsersRef.current.has(session.user.id)) return;
        const previousUserId = observedId || activeUserIdRef.current;
        // Revoke immediately, before asynchronous device cleanup and before
        // React can batch a subsequent sign-in to the same account.
        if (event === 'SIGNED_OUT') {
          mfaActions.current.reset();
          taskCompletionSessionRef.current.revoke({ clearPersisted: true, userId: previousUserId });
          hideWorkspace();
          cachedOfflineUserRef.current = null;
          setRecoveryMode(false);
          clearRecoveryUrl();
          const cleanupPromise = clearSignedOutDeviceState(previousUserId);
          const pending = { userId: previousUserId, promise: cleanupPromise };
          pendingSignOutCleanupRef.current = pending;
          void cleanupPromise.catch(() => {}).finally(() => {
            if (pendingSignOutCleanupRef.current === pending) pendingSignOutCleanupRef.current = null;
          });
          finishBootstrap();
          return;
        }
        if (event === 'MFA_CHALLENGE_VERIFIED' && session?.user?.id !== observedId) return;
        if (event === 'PASSWORD_RECOVERY' || isPasswordRecoveryUrl()) setRecoveryMode(true);
        applySession(session, {
          verified: event === 'MFA_CHALLENGE_VERIFIED',
          acceptInvites: ['SIGNED_IN', 'USER_UPDATED', 'TOKEN_REFRESHED', 'MFA_CHALLENGE_VERIFIED'].includes(event),
        });
      },
    });

    return () => {
      isActive = false;
      cancelCheck();
      mfaActions.current = null;
      stopBootstrap();
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleConnectivity);
        window.removeEventListener('offline', handleConnectivity);
      }
      shoppingDraftOwnerRef.current.close();
      taskCompletionSessionRef.current.revoke();
    };
  }, [setDraftOwner]);

  const signUp = async (email, password, fullNameInput) => {
    const fullName = normalizeFullName(fullNameInput);
    const payload = {
      email,
      password
    };
    if (fullName) {
      payload.options = { data: { full_name: fullName } };
    }

    const { data, error } = await supabase.auth.signUp(payload);
    return { data, error };
  };

  const signIn = async (email, password) => {
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password
    });
    return { data, error };
  };

  const requestPasswordReset = async (email) => {
    const { data, error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: buildAuthRedirectUrl()
    });
    return { data, error };
  };

  const resendVerificationEmail = async (email) => {
    const { data, error } = await supabase.auth.resend({
      type: 'signup',
      email,
      options: {
        emailRedirectTo: buildAuthRedirectUrl()
      }
    });
    return { data, error };
  };

  const updatePassword = async (password) => {
    const { data, error } = await supabase.auth.updateUser({ password });
    return { data, error };
  };

  const signOut = async () => {
    const signedOutUserId = mfaActions.current?.userId() || activeUserIdRef.current || user?.id || null;
    const epoch = authEpochRef.current;
    const signingOutScope = shoppingDraftOwnerRef.current.getScope();
    taskCompletionSessionRef.current.revoke();
    const { error } = await supabase.auth.signOut();
    if (epoch !== authEpochRef.current) {
      if (!error) {
        const pendingCleanup = pendingSignOutCleanupRef.current;
        if (pendingCleanup && (!signedOutUserId || pendingCleanup.userId === signedOutUserId)) {
          await pendingCleanup.promise.catch(() => {});
        }
      }
      return { error };
    }
    if (error && activeUserIdRef.current && taskCompletionSessionRef.current.getScope() === null) {
      taskCompletionSessionRef.current.setOwner(activeUserIdRef.current);
    } else if (!error) {
      // A delayed sign-out response must not revoke an intervening sign-in.
      const currentScope = shoppingDraftOwnerRef.current.getScope();
      if (currentScope && currentScope !== signingOutScope) return { error };
      mfaActions.current?.reset();
      const signedOutEpoch = authEpochRef.current;
      taskCompletionSessionRef.current.revoke({ clearPersisted: true, userId: signedOutUserId });
      setDraftOwner(null);
      activeUserIdRef.current = null;
      cachedOfflineUserRef.current = null;
      await clearSignedOutDeviceState(signedOutUserId);
      if (signedOutEpoch !== authEpochRef.current || shoppingDraftOwnerRef.current.getScope()) return { error };
      setUser(null);
      recoveryRef.current = false;
      setIsPasswordRecovery(false);
      clearRecoveryUrl();
    }
    return { error };
  };

  const finishAccountDeletion = (deletedUserId, reference) => {
    clearDeletedAccount(deletedUserId, reference);
    publishAccountDeletion(deletedUserId);
  };

  const clearPasswordRecovery = async ({ signOutSession = false } = {}) => {
    if (signOutSession) return signOut();
    recoveryRef.current = false;
    setIsPasswordRecovery(false);
    clearRecoveryUrl();
    mfaActions.current?.refresh();
    return { error: null };
  };

  const value = {
    user: isPasswordRecovery ? null : user,
    recoveryUser: isPasswordRecovery ? user : null,
    shoppingDraftScope: !isPasswordRecovery && shoppingDraftScope?.userId === user?.id ? shoppingDraftScope : null,
    taskCompletionSession: taskCompletionSessionRef.current,
    loading,
    mfaChallengeRequired: mfaGate.status === 'required' || mfaGate.status === 'unavailable',
    mfaChecking: mfaGate.status === 'checking',
    mfaUnavailable: mfaGate.status === 'unavailable',
    mfaFactors: mfaGate.factors,
    completeMfaChallenge: (factorId, code) => mfaActions.current?.verify(factorId, code),
    refreshMfaState: () => mfaActions.current?.refresh(),
    signUp,
    signIn,
    signOut,
    finishAccountDeletion,
    accountDeletionNotice,
    requestPasswordReset,
    resendVerificationEmail,
    updatePassword,
    isPasswordRecovery,
    clearPasswordRecovery
  };

  return (
    <AuthContext.Provider value={value}>
      <TaskCompletionSessionContext.Provider value={taskCompletionSessionRef.current}>
        {children}
      </TaskCompletionSessionContext.Provider>
    </AuthContext.Provider>
  );
};
