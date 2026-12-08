import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from './AuthContext';
import {
  BILLING_SYNC_POLL_MS,
  BILLING_SYNC_TIMEOUT_MS,
  clearBillingSyncPending,
  hasBillingSyncPending,
} from '../utils/billingSync';
import { TRIAL_LENGTH_DAYS } from '../utils/trialOffer';
import {
  ALL_TABS,
  PLAN_LIMITS,
  canAccessHouseholdTools as canAccessHouseholdToolsFromProfile,
  canUsePlatformAi as canUsePlatformAiFromProfile,
  resolveOrganizationProjectPlan,
  resolveRealPlan,
} from '../utils/planAccess';
import { shouldRefreshAfterFocus } from '../utils/refreshThrottle';
import {
  loadCachedHouseholdAccess,
  loadCachedPlanProfile,
  readCachedPlanProfile,
  saveCachedHouseholdAccess,
  saveCachedPlanProfile,
} from '../utils/offlineState';
import {
  EMPTY_FINANCE_HOUSEHOLD_ACCESS,
  normalizeFinanceHouseholdAccess,
} from '../utils/financeAccess';

const PlanContext = createContext({});
const OrganizationPlanContext = createContext(null);
const EMPTY_ORGANIZATION_MEMBERSHIPS = Object.freeze([]);
const HOUSEHOLD_PROJECT_NAME = 'Shopping List';
const PROFILE_REFRESH_FRESHNESS_MS = 30_000;
const FINANCE_ACCESS_REFRESH_MS = 5 * 60_000;

/** @param {'personal'} [scope] */
export const usePlan = (scope) => {
  const personal = useContext(PlanContext);
  const organization = useContext(OrganizationPlanContext);
  return scope === 'personal' ? personal : organization ?? personal;
};

export const ProjectPlanProvider = ({ project, children }) => {
  const personal = useContext(PlanContext);
  const value = useMemo(() => {
    const organization = resolveOrganizationProjectPlan(project, personal.organizationMemberships);
    if (!organization) return null;
    const { plan, limits, isReadOnly } = organization;
    return {
      ...personal,
      organization,
      effectivePlan: plan,
      limits,
      isStarter: plan === 'starter',
      isFree: plan === 'starter',
      isPro: plan === 'pro',
      isPaid: plan !== 'starter',
      isReadOnly,
      isTrialActive: false,
      isTrialExpired: false,
      willCancel: false,
      isPastDue: false,
      // Organisation members need the cross-project Tasks hub on every tier.
      hasTabAccess: tabId => tabId === 'todo' || limits.fullAccessTabs === null || limits.fullAccessTabs.includes(tabId),
      canExport: limits.canExport,
      canImport: !isReadOnly && limits.canImport,
      canBaseline: !isReadOnly && limits.canBaseline,
      // AI billing and its usage counter remain tied to the signed-in account.
      canUseAi: limits.canUseAi && personal.canUseAi,
      canUseAiAssistant: limits.canUseAiAssistant && personal.canUseAiAssistant,
      canUseAiReport: limits.canUseAi && personal.canUseAiReport,
      canExportAiReport: limits.canExportAiReport && personal.canExportAiReport,
      canUsePlatformAi: limits.canUseAi && personal.canUsePlatformAi,
      aiReportsRemaining: limits.canUseAi ? personal.aiReportsRemaining : 0,
      getTaskLimit: () => limits.maxTasksPerProject,
      getTaskHardLimit: () => limits.maxTasksPerProject + limits.taskGrace,
      isInTaskGrace: taskCount => taskCount >= limits.maxTasksPerProject
        && taskCount < limits.maxTasksPerProject + limits.taskGrace,
    };
  }, [personal, project]);
  return React.createElement(OrganizationPlanContext.Provider, { value }, children);
};

// ── Plan simulator options (admin only) ──────────────────────
const SIMULATOR_OPTIONS = [
  { value: null, label: 'Real (Admin)' },
  { value: 'starter', label: 'Starter' },
  { value: 'trial_fresh', label: `Trial — Day 1 of ${TRIAL_LENGTH_DAYS}` },
  { value: 'trial_ending', label: 'Trial — 1 day left' },
  { value: 'trial_expired', label: 'Trial Expired → Starter' },
  { value: 'pro', label: 'Pro' },
  { value: 'pro_cancelling', label: 'Pro (Cancelling)' },
];

export { PLAN_LIMITS, ALL_TABS, SIMULATOR_OPTIONS };

export const PlanProvider = ({ children }) => {
  const { user, taskCompletionSession } = useAuth();
  // Token refreshes may replace the auth user object without changing accounts.
  // Keep confirmed access while that account revalidates in the background.
  const userId = user?.id || null;
  const accessSession = useRef({ userId, active: true });
  if (accessSession.current.userId !== userId) {
    accessSession.current.active = false;
    accessSession.current = { userId, active: true };
  }
  useEffect(() => {
    const session = accessSession.current;
    session.active = true;
    return () => { session.active = false; };
  }, [userId]);
  const [profile, setProfile] = useState(null);
  const [profileLoading, setProfileLoading] = useState(true);
  const [householdAccessLoading, setHouseholdAccessLoading] = useState(true);
  const [financeAccessLoading, setFinanceAccessLoading] = useState(true);
  const [accessUserId, setAccessUserId] = useState(null);
  const [projectCount, setProjectCount] = useState(0);
  const [organizationAccess, setOrganizationAccess] = useState(null);
  const [hasSharedHouseholdProjectAccess, setHasSharedHouseholdProjectAccess] = useState(false);
  const [financeHouseholdAccess, setFinanceHouseholdAccess] = useState(EMPTY_FINANCE_HOUSEHOLD_ACCESS);
  const isOfflineUserRef = useRef(Boolean(user?.isOfflineFallback));
  isOfflineUserRef.current = Boolean(user?.isOfflineFallback);
  const lastExternalRefreshAtRef = useRef(0);
  const profileAccessResolvedRef = useRef(false);
  const householdAccessResolvedRef = useRef(false);
  const financeAccessRequestRef = useRef(0);
  const profileRequestRef = useRef(0);
  const householdAccessRequestRef = useRef(0);
  const projectCountRequestRef = useRef(0);
  const organizationAccessRequestRef = useRef(0);

  // ── Plan simulator state (admin only) ───────────────────────
  const [simulatedPlan, setSimulatedPlan] = useState(null);

  // ── Load profile ────────────────────────────────────────────
  const loadProfile = useCallback(async () => {
    const session = accessSession.current;
    if (session.userId !== userId || !session.active) return;
    const requestId = ++profileRequestRef.current;
    const current = () => session === accessSession.current && session.active && requestId === profileRequestRef.current;
    if (!userId) {
      setProfile(null);
      setProfileLoading(false);
      return;
    }

    const applyCachedProfileFallback = async () => {
      if (profileAccessResolvedRef.current) return;
      const localCached = loadCachedPlanProfile(userId);
      if (localCached) {
        if (current()) setProfile(localCached);
        return;
      }
      const durableCached = await readCachedPlanProfile(userId);
      if (durableCached && current()) setProfile(durableCached);
    };

    try {
      if (globalThis.navigator?.onLine === false) {
        await applyCachedProfileFallback();
        return;
      }

      const { data, error } = await supabase
        .rpc('get_or_create_current_user_profile')
        .single();

      if (!current()) return;

      if (error) {
        console.error('Failed to load profile:', error);
        await applyCachedProfileFallback();
      } else {
        profileAccessResolvedRef.current = true;
        setProfile(data);
        saveCachedPlanProfile(userId, data);
      }
    } catch (err) {
      console.error('Profile load error:', err);
      await applyCachedProfileFallback();
    } finally {
      if (current()) setProfileLoading(false);
    }
  }, [userId]);

  const loadHouseholdProjectAccess = useCallback(async () => {
    const session = accessSession.current;
    if (session.userId !== userId || !session.active) return;
    const requestId = ++householdAccessRequestRef.current;
    const current = () => session === accessSession.current && session.active && requestId === householdAccessRequestRef.current;
    if (!userId) {
      setHasSharedHouseholdProjectAccess(false);
      setHouseholdAccessLoading(false);
      return;
    }

    try {
      if (globalThis.navigator?.onLine === false) {
        return;
      }

      const { count, error } = await supabase
        .from('projects')
        .select('id', { count: 'exact', head: true })
        .eq('name', HOUSEHOLD_PROJECT_NAME);

      if (!current()) return;

      if (error) {
        console.error('Failed to load household project access:', error);
      } else {
        const hasAccess = (count || 0) > 0;
        householdAccessResolvedRef.current = true;
        setHasSharedHouseholdProjectAccess(hasAccess);
      }
    } catch (err) {
      console.error('Household project access load error:', err);
    } finally {
      if (current()) setHouseholdAccessLoading(false);
    }
  }, [userId]);

  const loadFinanceHouseholdAccess = useCallback(async () => {
    const session = accessSession.current;
    if (session.userId !== userId || !session.active) return;
    const requestId = financeAccessRequestRef.current + 1;
    financeAccessRequestRef.current = requestId;

    const current = () => session === accessSession.current && session.active && financeAccessRequestRef.current === requestId;
    if (!userId) {
      setFinanceHouseholdAccess(EMPTY_FINANCE_HOUSEHOLD_ACCESS);
      setFinanceAccessLoading(false);
      return;
    }

    try {
      if (globalThis.navigator?.onLine === false) {
        return;
      }

      const { data, error } = await supabase
        .rpc('get_my_finance_household_access')
        .single();

      if (error) {
        console.error('Failed to load finance household access:', error);
        if (current()) {
          setFinanceHouseholdAccess(EMPTY_FINANCE_HOUSEHOLD_ACCESS);
        }
      } else if (current()) {
        setFinanceHouseholdAccess(normalizeFinanceHouseholdAccess(data));
      }
    } catch (err) {
      console.error('Finance household access load error:', err);
      if (current()) {
        setFinanceHouseholdAccess(EMPTY_FINANCE_HOUSEHOLD_ACCESS);
      }
    } finally {
      if (current()) {
        setFinanceAccessLoading(false);
      }
    }
  }, [userId]);

  // ── Count projects ──────────────────────────────────────────
  const loadProjectCount = useCallback(async () => {
    const session = accessSession.current;
    if (!userId || session.userId !== userId || !session.active) {
      if (!userId) setProjectCount(0);
      return;
    }
    if (globalThis.navigator?.onLine === false) return;
    const requestId = ++projectCountRequestRef.current;
    const buildQuery = () => supabase
      .from('projects')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId);
    let response = await buildQuery().is('organization_id', null);
    if (['42703', 'PGRST204'].includes(response.error?.code) && response.error?.message?.includes('organization_id')) {
      response = await buildQuery();
    }
    if (!response.error && session === accessSession.current && session.active && requestId === projectCountRequestRef.current) {
      setProjectCount(response.count || 0);
    }
  }, [userId]);

  const loadOrganizationMemberships = useCallback(async () => {
    const session = accessSession.current;
    if (!userId || session.userId !== userId || !session.active || globalThis.navigator?.onLine === false) return;
    const requestId = ++organizationAccessRequestRef.current;
    const current = () => session === accessSession.current && session.active && requestId === organizationAccessRequestRef.current;
    const retainUnavailableMemberships = () => setOrganizationAccess(previous => previous?.userId === userId
      ? { ...previous, unavailable: true }
      : { userId, memberships: EMPTY_ORGANIZATION_MEMBERSHIPS, unavailable: true, schemaAvailable: false });
    try {
      const { data, error } = await supabase.from('organization_members')
        .select('organization_id,role,organizations(id,name,slug,plan,seat_limit)')
        .eq('user_id', userId);
      if (!current()) return;
      if (error) {
        if (['42P01', 'PGRST205', 'PGRST200'].includes(error.code)) {
          setOrganizationAccess(previous => previous?.userId === userId && previous.schemaAvailable
            ? { ...previous, unavailable: true }
            : { userId, memberships: EMPTY_ORGANIZATION_MEMBERSHIPS, unavailable: false, schemaAvailable: false });
        } else {
          retainUnavailableMemberships();
        }
        return;
      }
      const memberships = (data ?? [])
        .filter(row => row.organizations?.id === row.organization_id && ['owner', 'admin', 'member', 'viewer'].includes(row.role))
        .map(row => ({ organizationId: row.organization_id, role: row.role, organization: row.organizations }));
      taskCompletionSession?.setOrganizationMemberships(userId, memberships);
      setOrganizationAccess({ userId, memberships, unavailable: false, schemaAvailable: true });
      return memberships;
    } catch {
      if (current()) retainUnavailableMemberships();
    }
  }, [taskCompletionSession, userId]);

  useEffect(() => {
    setAccessUserId(userId);
    setOrganizationAccess(null);
    lastExternalRefreshAtRef.current = 0;
    if (!userId) {
      financeAccessRequestRef.current += 1;
      setProfile(null);
      setProjectCount(0);
      setHasSharedHouseholdProjectAccess(false);
      setFinanceHouseholdAccess(EMPTY_FINANCE_HOUSEHOLD_ACCESS);
      setProfileLoading(false);
      setHouseholdAccessLoading(false);
      setFinanceAccessLoading(false);
      return;
    }

    const shouldHydrateCachedPlan = globalThis.navigator?.onLine === false || isOfflineUserRef.current;
    setProfile(shouldHydrateCachedPlan ? loadCachedPlanProfile(userId) : null);
    profileAccessResolvedRef.current = false;
    householdAccessResolvedRef.current = false;
    setHasSharedHouseholdProjectAccess(loadCachedHouseholdAccess(userId));
    setProfileLoading(true);
    setHouseholdAccessLoading(true);
    setFinanceAccessLoading(true);
    void loadProfile();
    void loadProjectCount();
    void loadOrganizationMemberships();
    void loadHouseholdProjectAccess();
    void loadFinanceHouseholdAccess();
  }, [loadFinanceHouseholdAccess, loadHouseholdProjectAccess, loadOrganizationMemberships, loadProfile, loadProjectCount, userId]);

  const refreshProfileFromExternalChange = useCallback(({ force = false, reconnected = false } = {}) => {
    if (!userId) return;

    const shouldBypassThrottle = force || (reconnected && !profileAccessResolvedRef.current);
    const now = Date.now();
    if (!shouldBypassThrottle && !shouldRefreshAfterFocus(lastExternalRefreshAtRef.current, now, PROFILE_REFRESH_FRESHNESS_MS)) {
      if (reconnected) void loadOrganizationMemberships();
      return;
    }

    lastExternalRefreshAtRef.current = now;
    void loadProfile();
    if (reconnected && !profileAccessResolvedRef.current) void loadProjectCount();
    void loadHouseholdProjectAccess();
    void loadFinanceHouseholdAccess();
    void loadOrganizationMemberships();
  }, [userId, loadFinanceHouseholdAccess, loadHouseholdProjectAccess, loadOrganizationMemberships, loadProfile, loadProjectCount]);

  useEffect(() => {
    if (!userId || typeof window === 'undefined') return undefined;

    const handleFocus = () => {
      refreshProfileFromExternalChange();
    };
    const handleOnline = () => refreshProfileFromExternalChange({ reconnected: true });

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refreshProfileFromExternalChange();
      }
    };

    window.addEventListener('focus', handleFocus);
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    let intervalId = null;
    let timeoutId = null;

    if (hasBillingSyncPending()) {
      clearBillingSyncPending();
      refreshProfileFromExternalChange({ force: true });

      intervalId = window.setInterval(() => {
        refreshProfileFromExternalChange({ force: true });
      }, BILLING_SYNC_POLL_MS);

      timeoutId = window.setTimeout(() => {
        if (intervalId) {
          window.clearInterval(intervalId);
        }
      }, BILLING_SYNC_TIMEOUT_MS);
    }

    return () => {
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);

      if (intervalId) {
        window.clearInterval(intervalId);
      }

      if (timeoutId) {
        window.clearTimeout(timeoutId);
      }
    };
  }, [userId, refreshProfileFromExternalChange]);

  useEffect(() => {
    if (!userId || typeof window === 'undefined') return undefined;
    const intervalId = window.setInterval(() => {
      void loadFinanceHouseholdAccess();
    }, FINANCE_ACCESS_REFRESH_MS);
    return () => window.clearInterval(intervalId);
  }, [loadFinanceHouseholdAccess, userId]);

  // ── Derived state ───────────────────────────────────────────
  // Auth can resolve one render before this provider starts the user's requests.
  // Do not let that render treat the signed-out access result as a denial.
  const loading = Boolean(userId && accessUserId !== userId)
    || profileLoading || householdAccessLoading || financeAccessLoading;
  const isAdmin = useMemo(() => Boolean(profile?.is_admin || profile?.is_platform_admin), [profile?.is_admin, profile?.is_platform_admin]);
  const householdToolsEnabled = useMemo(
    () => canAccessHouseholdToolsFromProfile(profile, { hasSharedHouseholdProjectAccess }),
    [hasSharedHouseholdProjectAccess, profile]
  );
  const financeToolsEnabled = Boolean(
    financeHouseholdAccess.hasAccess && financeHouseholdAccess.ownerUserId
  );

  useEffect(() => {
    if (
      !userId
      || profileLoading
      || householdAccessLoading
      || !profileAccessResolvedRef.current
      || !householdAccessResolvedRef.current
    ) {
      return;
    }

    saveCachedHouseholdAccess(userId, householdToolsEnabled);
  }, [householdAccessLoading, householdToolsEnabled, profileLoading, userId]);

  // ── Resolve REAL plan (before simulator override) ───────────
  const realPlan = useMemo(() => {
    return resolveRealPlan({ profile, now: new Date() });
  }, [profile]);

  // ── Effective plan (with simulator override for admin) ──────
  const effectivePlan = useMemo(() => {
    if (!isAdmin || !simulatedPlan) return realPlan;

    // Simulator overrides
    switch (simulatedPlan) {
      case 'starter':         return 'starter';
      case 'trial_fresh':     return 'trial';
      case 'trial_ending':    return 'trial';
      case 'trial_expired':   return 'starter';
      case 'pro':             return 'pro';
      case 'pro_cancelling':  return 'pro';
      default:                return realPlan;
    }
  }, [realPlan, simulatedPlan, isAdmin]);

  const limits = useMemo(() => PLAN_LIMITS[effectivePlan] || PLAN_LIMITS.starter, [effectivePlan]);

  // ── Trial info ──────────────────────────────────────────────
  const trialDaysLeft = useMemo(() => {
    // Simulator overrides
    if (isAdmin && simulatedPlan === 'trial_fresh') return 30;
    if (isAdmin && simulatedPlan === 'trial_ending') return 1;
    if (isAdmin && simulatedPlan === 'trial_expired') return 0;

    if (!profile || realPlan !== 'trial') return 0;
    const end = new Date(profile.trial_ends);
    const now = new Date();
    return Math.max(0, Math.ceil((end - now) / (1000 * 60 * 60 * 24)));
  }, [profile, realPlan, isAdmin, simulatedPlan]);

  const isTrialActive = effectivePlan === 'trial';
  const isTrialExpired = useMemo(() => {
    if (isAdmin && simulatedPlan === 'trial_expired') return true;
    if (!profile) return false;
    if (profile.plan !== 'trial') return false;
    return new Date(profile.trial_ends) <= new Date();
  }, [profile, isAdmin, simulatedPlan]);

  // ── Subscription awareness ──────────────────────────────────
  const subscriptionEndsAt = useMemo(() => {
    if (isAdmin && simulatedPlan === 'pro_cancelling') {
      return new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
    }
    if (!profile?.current_period_end) return null;
    return new Date(profile.current_period_end);
  }, [profile, isAdmin, simulatedPlan]);

  const willCancel = useMemo(() => {
    if (isAdmin && simulatedPlan === 'pro_cancelling') return true;
    return profile?.cancel_at_period_end === true;
  }, [profile, isAdmin, simulatedPlan]);

  const isPastDue = useMemo(() => {
    return profile?.subscription_status === 'past_due';
  }, [profile]);

  const isStarter = effectivePlan === 'starter';
  const isPro = effectivePlan === 'pro';
  const isPaid = effectivePlan === 'pro' || effectivePlan === 'team';
  const isFree = effectivePlan === 'starter';

  // ── Tab gating ─────────────────────────────────────────────
  const hasTabAccess = useCallback((tabId) => {
    if (limits.fullAccessTabs === null) return true;
    return limits.fullAccessTabs.includes(tabId);
  }, [limits]);

  // ── Gating checks ──────────────────────────────────────────
  const canCreateProject = useMemo(() => {
    return projectCount < limits.maxProjects;
  }, [projectCount, limits]);

  const canUseAiReport = useMemo(() => {
    if (!limits.canUseAi) return false;
    if (!profile) return false;
    return (profile.ai_reports_used || 0) < limits.aiReportsPerMonth;
  }, [profile, limits]);

  const aiReportsRemaining = useMemo(() => {
    if (!limits.canUseAi) return 0;
    if (!profile) return 0;
    return Math.max(0, limits.aiReportsPerMonth - (profile.ai_reports_used || 0));
  }, [profile, limits]);

  const getTaskLimit = useCallback(() => {
    return limits.maxTasksPerProject;
  }, [limits]);

  const getTaskHardLimit = useCallback(() => {
    return limits.maxTasksPerProject + (limits.taskGrace || 0);
  }, [limits]);

  const isInTaskGrace = useCallback((taskCount) => {
    return taskCount >= limits.maxTasksPerProject &&
           taskCount < limits.maxTasksPerProject + (limits.taskGrace || 0);
  }, [limits]);

  const canExport = limits.canExport;
  const canImport = limits.canImport;
  const canBaseline = limits.canBaseline;
  const canUseAi = limits.canUseAi;
  const canUseAiAssistant = limits.canUseAiAssistant;
  const canExportAiReport = limits.canExportAiReport;
  const canUsePlatformAi = useMemo(
    () => canUsePlatformAiFromProfile(profile) && limits.canUseAi,
    [limits.canUseAi, profile]
  );

  // ── Read-only mode (downgraded Pro with too many projects) ──
  const isReadOnly = useMemo(() => {
    if (effectivePlan !== 'starter') return false;
    return projectCount > limits.maxProjects;
  }, [effectivePlan, projectCount, limits]);

  // ── Actions ────────────────────────────────────────────────
  const incrementAiReports = useCallback(async () => {
    const session = accessSession.current;
    if (!userId || !profile || session.userId !== userId || !session.active) return false;
    const requestId = ++profileRequestRef.current;

    const { data, error } = await supabase
      .rpc('increment_current_user_ai_reports')
      .single();

    if (!error && data && session === accessSession.current && session.active) {
      if (requestId === profileRequestRef.current) setProfile(data);
      return true;
    }
    return false;
  }, [userId, profile]);

  const refreshProjectCount = useCallback(() => {
    loadProjectCount();
  }, [loadProjectCount]);

  const refreshProfile = useCallback(() => {
    void loadProfile();
    void loadHouseholdProjectAccess();
    void loadFinanceHouseholdAccess();
  }, [loadFinanceHouseholdAccess, loadHouseholdProjectAccess, loadProfile]);

  // ── Context value ──────────────────────────────────────────
  const value = useMemo(() => ({
    // State
    profile,
    userProfile: profile,   // Alias — used by PricingPage & BillingScreen for Stripe fields
    loading,
    effectivePlan,
    limits,
    projectCount,
    organizationMemberships: organizationAccess?.userId === userId
      ? organizationAccess.memberships : EMPTY_ORGANIZATION_MEMBERSHIPS,
    organizationMembershipsLoading: Boolean(userId && organizationAccess?.userId !== userId),
    organizationMembershipsUnavailable: organizationAccess?.userId === userId && organizationAccess.unavailable,
    organizationSchemaAvailable: organizationAccess?.userId === userId && organizationAccess.schemaAvailable,
    refreshOrganizationMemberships: loadOrganizationMemberships,

    // Plan booleans
    isStarter,
    isFree,
    isPro,
    isPaid,
    isAdmin,
    isReadOnly,

    // Trial
    isTrialActive,
    isTrialExpired,
    trialDaysLeft,

    // Subscription
    subscriptionEndsAt,
    willCancel,
    isPastDue,

    // Tab gating
    hasTabAccess,

    // Feature gating
    canCreateProject,
    canUseAiReport,
    canExport,
    canImport,
    canBaseline,
    canUseAi,
    canUseAiAssistant,
    canExportAiReport,
    canUsePlatformAi,
    aiReportsRemaining,
    getTaskLimit,
    getTaskHardLimit,
    isInTaskGrace,
    householdToolsEnabled,
    hasSharedHouseholdProjectAccess,
    financeToolsEnabled,
    financeHouseholdAccess,
    financeAccessLoading,

    // Actions
    incrementAiReports,
    refreshProjectCount,
    refreshProfile,
    refreshFinanceAccess: loadFinanceHouseholdAccess,

    // Plan simulator (admin only)
    simulatedPlan,
    setSimulatedPlan: isAdmin ? setSimulatedPlan : () => {},
    simulatorOptions: isAdmin ? SIMULATOR_OPTIONS : [],
  }), [
    profile, loading, effectivePlan, limits, projectCount, organizationAccess, userId, loadOrganizationMemberships,
    isStarter, isFree, isPro, isPaid, isAdmin, isReadOnly,
    isTrialActive, isTrialExpired, trialDaysLeft,
    subscriptionEndsAt, willCancel, isPastDue,
    hasTabAccess,
    canCreateProject, canUseAiReport, canExport, canImport,
    canBaseline, canUseAi, canUseAiAssistant, canExportAiReport, canUsePlatformAi,
    aiReportsRemaining, getTaskLimit, getTaskHardLimit, isInTaskGrace, householdToolsEnabled, hasSharedHouseholdProjectAccess,
    financeToolsEnabled, financeHouseholdAccess, financeAccessLoading,
    incrementAiReports, refreshProjectCount, refreshProfile, loadFinanceHouseholdAccess,
    simulatedPlan,
  ]);

  return (
    <PlanContext.Provider value={value}>
      {children}
    </PlanContext.Provider>
  );
};
