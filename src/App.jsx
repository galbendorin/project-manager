import React, { useState, useCallback, useEffect, lazy, Suspense } from 'react';
import { useAuth } from './contexts/AuthContext';
import { supabase } from './lib/supabase';
import { ProjectPlanProvider, usePlan } from './contexts/PlanContext';
import { useCheckoutStatus, CheckoutToast } from './hooks/useCheckoutStatus.jsx';
import OfflineBanner from './components/OfflineBanner';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { useTodoSourceNavigation } from './hooks/useTodoSourceNavigation';
import { readDeletionAttemptNotice } from './utils/deletionAttemptNotice';
import { applyAccentTheme, loadAccentTheme, saveAccentTheme } from './utils/appearance';
import {
  clearLastProject,
  isHouseholdToolPath,
  loadLastAppPath,
  loadLastProject,
  saveLastAppPath,
  saveLastProject,
} from './utils/navigationState';
import { getFeatureByRoute } from './utils/featureRegistry';
import {
  getAuthenticatedToolRoute,
  getPublicRoute,
  isKnownAppRoute,
  normalizeAppPath,
  resolveAuthenticatedToolAccess,
  resolveSavedAppPath,
  shouldWaitForPlanOnRoute,
} from './utils/appRouteManifest';
import { readAppShortcutIntent } from './utils/appShortcutIntent';
import { activatePendingServiceWorker, hasPendingServiceWorker } from './utils/registerServiceWorker';
import { AppStartupReady } from './components/AppErrorBoundary';
import { canAccessItilQuiz } from './utils/itilQuizAccess';
import { hasPendingFinanceInvitation } from './utils/financeAccess';
import { resolveOrganizationProjectPlan } from './utils/planAccess';
import TaskCompletionSessionOverlay from './components/TaskCompletionSessionOverlay';

const AuthPage = lazy(() => import('./components/AuthPage'));
const MfaChallengeScreen = lazy(() => import('./components/MfaChallengeScreen'));
const LegalPage = lazy(() => import('./components/LegalPage'));
const PublicPricingPage = lazy(() => import('./components/PublicPricingPage'));
const ProjectSelector = lazy(() => import('./components/ProjectSelector'));
const MainApp = lazy(() => import('./components/AppWorkspaceShell').then((module) => ({ default: module.MainApp })));
const AuthenticatedTrackShell = lazy(() => import('./components/AuthenticatedToolShells').then((module) => ({ default: module.AuthenticatedTrackShell })));
const AuthenticatedShoppingShell = lazy(() => import('./components/AuthenticatedToolShells').then((module) => ({ default: module.AuthenticatedShoppingShell })));
const AuthenticatedMealPlannerShell = lazy(() => import('./components/AuthenticatedToolShells').then((module) => ({ default: module.AuthenticatedMealPlannerShell })));
const AuthenticatedBabyShell = lazy(() => import('./components/AuthenticatedToolShells').then((module) => ({ default: module.AuthenticatedBabyShell })));
const AuthenticatedHabitsShell = lazy(() => import('./components/AuthenticatedToolShells').then((module) => ({ default: module.AuthenticatedHabitsShell })));
const AuthenticatedWeightShell = lazy(() => import('./components/AuthenticatedToolShells').then((module) => ({ default: module.AuthenticatedWeightShell })));
const AuthenticatedLifePlanShell = lazy(() => import('./components/AuthenticatedToolShells').then((module) => ({ default: module.AuthenticatedLifePlanShell })));
const AuthenticatedItilQuizShell = lazy(() => import('./components/AuthenticatedToolShells').then((module) => ({ default: module.AuthenticatedItilQuizShell })));
const AuthenticatedFinancePlannerShell = lazy(() => import('./components/AuthenticatedToolShells').then((module) => ({ default: module.AuthenticatedFinancePlannerShell })));

const TOOL_SHELL_BY_ID = {
  timesheets: AuthenticatedTrackShell,
  'itil-quiz': AuthenticatedItilQuizShell,
  'financial-planner': AuthenticatedFinancePlannerShell,
  'shopping-list': AuthenticatedShoppingShell,
  'meal-planner': AuthenticatedMealPlannerShell,
  baby: AuthenticatedBabyShell,
  habits: AuthenticatedHabitsShell,
  weight: AuthenticatedWeightShell,
  'life-plan': AuthenticatedLifePlanShell,
};

const getInitialAppPath = () => {
  if (typeof window === 'undefined') return '/';

  const pathname = normalizeAppPath(window.location.pathname);
  const shortcutIntent = readAppShortcutIntent(window.location.search);
  if (pathname === '/' && shortcutIntent) {
    return '/';
  }

  return pathname === '/' ? resolveSavedAppPath(loadLastAppPath()) : pathname;
};

const PageFallback = ({ label = 'Loading...' }) => (
  <div className="min-h-screen bg-gray-900 flex items-center justify-center">
    <div className="text-gray-400 text-lg">{label}</div>
  </div>
);

const renderLazyPage = (node, label) => (
  <Suspense fallback={<PageFallback label={label} />}>
    {node}
    <AppStartupReady />
  </Suspense>
);

const HouseholdToolUnavailable = ({ onGoToProjects, toolName = 'This tool' }) => (
  <div className="min-h-screen bg-[var(--pm-page-bg,#f8fafc)] px-4 py-10">
    <div className="mx-auto flex min-h-[70vh] max-w-xl items-center">
      <div className="w-full rounded-[32px] border border-slate-200 bg-white p-6 text-center shadow-[0_24px_80px_rgba(15,23,42,0.08)]">
        <p className="pm-kicker">Household tools</p>
        <h1 className="mt-3 text-3xl font-black tracking-[-0.05em] text-slate-950">
          {toolName} is not available on this account
        </h1>
        <p className="mt-3 text-sm leading-6 text-slate-500">
          {toolName} is a private personal mini-tool. It only appears when household tools are enabled for your account.
        </p>
        <button
          type="button"
          onClick={onGoToProjects}
          className="pm-toolbar-primary mt-6 rounded-2xl px-5 py-3 text-sm font-bold text-white"
        >
          Back to projects
        </button>
      </div>
    </div>
  </div>
);

const PrivateToolUnavailable = ({ onGoToProjects, toolName = 'This tool' }) => (
  <div className="min-h-screen bg-[var(--pm-page-bg,#f8fafc)] px-4 py-10">
    <div className="mx-auto flex min-h-[70vh] max-w-xl items-center">
      <div className="w-full rounded-[32px] border border-slate-200 bg-white p-6 text-center shadow-[0_24px_80px_rgba(15,23,42,0.08)]">
        <p className="pm-kicker">Private tool</p>
        <h1 className="mt-3 text-3xl font-black tracking-[-0.05em] text-slate-950">
          {toolName} is not available on this account
        </h1>
        <p className="mt-3 text-sm leading-6 text-slate-500">
          {toolName} is private. Ask the account owner to enable it or invite you to their household plan.
        </p>
        <button
          type="button"
          onClick={onGoToProjects}
          className="pm-toolbar-primary mt-6 rounded-2xl px-5 py-3 text-sm font-bold text-white"
        >
          Back to projects
        </button>
      </div>
    </div>
  </div>
);

const RouteNotFound = ({ onGoToProjects, path = '/' }) => (
  <div className="min-h-screen bg-[var(--pm-page-bg,#f8fafc)] px-4 py-10">
    <div className="mx-auto flex min-h-[70vh] max-w-xl items-center">
      <div className="w-full rounded-[32px] border border-slate-200 bg-white p-6 text-center shadow-[0_24px_80px_rgba(15,23,42,0.08)]">
        <p className="pm-kicker">Page not found</p>
        <h1 className="mt-3 text-3xl font-black tracking-[-0.05em] text-slate-950">
          This page could not be found
        </h1>
        <p className="mt-3 text-sm leading-6 text-slate-500">
          No workspace screen matches <code className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-700">{path}</code>. Return to your projects to continue.
        </p>
        <button
          type="button"
          onClick={onGoToProjects}
          className="pm-toolbar-primary mt-6 rounded-2xl px-5 py-3 text-sm font-bold text-white"
        >
          Back to projects
        </button>
      </div>
    </div>
  </div>
);

const getUserDisplayName = (user) => {
  const fullName = String(user?.user_metadata?.full_name || '').trim();
  if (fullName) return fullName;

  const localPart = String(user?.email || '').split('@')[0].trim();
  if (!localPart) return '';

  return localPart
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
};

function App() {
  const {
    user, loading: authLoading, signOut, isPasswordRecovery, taskCompletionSession, mfaChallengeRequired, mfaChecking,
    accountDeletionNotice,
  } = useAuth();
  const {
    financeHouseholdAccess,
    financeToolsEnabled,
    householdToolsEnabled,
    loading: planLoading,
    organizationMemberships = [],
    organizationMembershipsLoading = false,
    organizationMembershipsUnavailable = false,
  } = usePlan();
  const checkoutStatus = useCheckoutStatus();
  const isOnline = useOnlineStatus();
  const [currentProject, setCurrentProject] = useState(null);
  const userId = user?.id;
  const projectAccess = resolveOrganizationProjectPlan(currentProject, organizationMemberships);
  const organizationAccessLost = Boolean(projectAccess && !projectAccess.role
    && !organizationMembershipsLoading && !organizationMembershipsUnavailable);
  const [workspaceAccessNotice, setWorkspaceAccessNotice] = useState('');
  const selectSourceProject = useCallback((project) => {
    setWorkspaceAccessNotice('');
    setCurrentProject(project);
    saveLastProject(project, userId);
  }, [userId]);
  const sourceNavigation = useTodoSourceNavigation(user?.id, selectSourceProject);
  const [accentTheme, setAccentTheme] = useState(() => loadAccentTheme());
  const [currentPath, setCurrentPath] = useState(() => getInitialAppPath());
  const [launchShortcut, setLaunchShortcut] = useState(() => (
    typeof window !== 'undefined' ? readAppShortcutIntent(window.location.search) : null
  ));
  const [updateReady, setUpdateReady] = useState(hasPendingServiceWorker);
  const [applyingUpdate, setApplyingUpdate] = useState(false);
  const [updateFailed, setUpdateFailed] = useState(false);
  const currentFeature = getFeatureByRoute(currentPath);
  const canUseItilQuiz = canAccessItilQuiz(user?.email);
  const canUseFinancePlanner = financeToolsEnabled;
  const hasPendingFinanceAccess = hasPendingFinanceInvitation(financeHouseholdAccess);

  useEffect(() => {
    applyAccentTheme(accentTheme);
    saveAccentTheme(accentTheme);
  }, [accentTheme]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const handlePopState = () => {
      setCurrentPath(normalizeAppPath(window.location.pathname));
      setLaunchShortcut(readAppShortcutIntent(window.location.search));
    };

    const handleUpdateAvailable = () => {
      setUpdateReady(true);
    };

    window.addEventListener('popstate', handlePopState);
    window.addEventListener('pmworkspace:update-available', handleUpdateAvailable);
    // Registration can finish between the initial render and this subscription.
    if (hasPendingServiceWorker()) handleUpdateAvailable();
    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('pmworkspace:update-available', handleUpdateAvailable);
    };
  }, []);

  const navigateToPath = useCallback((path, { replace = false } = {}) => {
    const nextPath = normalizeAppPath(path);
    if (typeof window !== 'undefined' && normalizeAppPath(window.location.pathname) !== nextPath) {
      const historyMethod = replace ? 'replaceState' : 'pushState';
      window.history[historyMethod]({}, '', nextPath);
    }
    setCurrentPath(nextPath);
    if (isKnownAppRoute(nextPath)) {
      saveLastAppPath(nextPath);
    }
  }, []);

  const openProjectSelector = useCallback(() => {
    setCurrentProject(null);
    clearLastProject(userId);
    navigateToPath('/');
  }, [navigateToPath, userId]);

  const handleApplyUpdate = useCallback(async () => {
    setApplyingUpdate(true);
    setUpdateFailed(false);
    const activated = await activatePendingServiceWorker();
    if (activated) {
      window.location.reload();
      return;
    }
    setApplyingUpdate(false);
    setUpdateFailed(true);
  }, []);

  useEffect(() => {
    if (!userId || currentProject || currentPath !== '/' || hasPendingFinanceAccess) return;
    const savedProject = loadLastProject(userId);
    if (!savedProject?.id) return;
    let canceled = false;
    const restore = async () => {
      let next = savedProject;
      if (isOnline) {
        let { data, error } = await supabase.from('projects')
          .select('id,name,user_id,organization_id').eq('id', savedProject.id).maybeSingle();
        if (['42703', 'PGRST204'].includes(error?.code) && error.message?.includes('organization_id')) {
          ({ data, error } = await supabase.from('projects')
            .select('id,name,user_id').eq('id', savedProject.id).maybeSingle());
        }
        if (canceled || error) return;
        if (!data) {
          if (loadLastProject(userId)?.id === savedProject.id) clearLastProject(userId);
          return;
        }
        next = { ...savedProject, organization_id: null, ...data };
      }
      if (next.organization_id) {
        if (organizationMembershipsLoading || organizationMembershipsUnavailable) return;
        if (!organizationMemberships.some(entry => entry.organizationId === next.organization_id)) {
          clearLastProject(userId);
          return;
        }
      }
      if (!canceled) setCurrentProject(current => current || next);
    };
    void restore().catch(() => {});
    return () => { canceled = true; };
  }, [currentPath, currentProject, hasPendingFinanceAccess, organizationMemberships,
    organizationMembershipsLoading, organizationMembershipsUnavailable, isOnline, userId]);

  useEffect(() => {
    if (organizationAccessLost) {
      setWorkspaceAccessNotice('Your access to that organisation project has ended.');
      openProjectSelector();
    }
  }, [organizationAccessLost, openProjectSelector]);

  useEffect(() => {
    if (planLoading || currentPath !== '/finance' || !hasPendingFinanceAccess) return;
    navigateToPath('/', { replace: true });
  }, [currentPath, hasPendingFinanceAccess, navigateToPath, planLoading]);

  useEffect(() => {
    if (authLoading || !user || planLoading || householdToolsEnabled || !isHouseholdToolPath(currentPath)) return;
    navigateToPath('/', { replace: true });
  }, [authLoading, currentPath, householdToolsEnabled, navigateToPath, planLoading, user]);

  const publicRoute = getPublicRoute(currentPath);
  if (publicRoute) {
    return renderLazyPage(
      publicRoute.kind === 'pricing'
        ? <PublicPricingPage />
        : <LegalPage page={publicRoute.page} />,
      publicRoute.loadingLabel
    );
  }

  if (authLoading) {
    return (
      <>
        <OfflineBanner isOnline={isOnline} />
        <PageFallback label="Loading..." />
        <CheckoutToast status={checkoutStatus} />
      </>
    );
  }

  if (!mfaChallengeRequired && !mfaChecking && (isPasswordRecovery || !user)) {
    const unconfirmedDeletion = !user && !accountDeletionNotice ? readDeletionAttemptNotice() : null;
    return (
      <>
        <OfflineBanner isOnline={isOnline} />
        {accountDeletionNotice && (
          <div role="status" className="border-b border-emerald-200 bg-emerald-50 px-4 py-3 text-center text-sm text-emerald-950">
            Your PM Workspace account was deleted.
            {accountDeletionNotice.deviceCleanupFailed && (
              <> Some data could not be cleared from this device. <a className="underline" href="/privacy-requests">Contact privacy support</a>{accountDeletionNotice.reference && ` with reference ${accountDeletionNotice.reference}`}.</>
            )}
          </div>
        )}
        {unconfirmedDeletion && (
          <div role="status" className="border-b border-amber-200 bg-amber-50 px-4 py-3 text-center text-sm text-amber-950">
            Account deletion is unconfirmed. If you can’t sign in, <a className="underline" href="/privacy-requests">contact privacy support</a> with reference <span className="break-all">{unconfirmedDeletion.reference}</span>.
          </div>
        )}
        {renderLazyPage(<AuthPage />, 'Loading sign in...')}
        <CheckoutToast status={checkoutStatus} />
      </>
    );
  }

  if (mfaChallengeRequired || mfaChecking) {
    return (
      <>
        <OfflineBanner isOnline={isOnline} />
        {renderLazyPage(<MfaChallengeScreen isOnline={isOnline} isPasswordRecovery={isPasswordRecovery} />, 'Checking sign-in security...')}
        <CheckoutToast status={checkoutStatus} />
      </>
    );
  }

  if (planLoading && shouldWaitForPlanOnRoute(currentPath, { householdToolsEnabled })) {
    return (
      <>
        <OfflineBanner isOnline={isOnline} />
        <PageFallback label="Loading workspace..." />
        <CheckoutToast status={checkoutStatus} />
      </>
    );
  }

  const updateNotice = updateReady ? (
    <div className="fixed inset-x-4 bottom-4 z-[70] flex justify-center">
      <div className="flex max-w-xl items-center gap-3 rounded-2xl border border-indigo-200 bg-white px-4 py-3 shadow-[0_18px_40px_rgba(15,23,42,0.16)]">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-slate-950">Update ready</div>
          <div className="text-xs text-slate-600">
            {updateFailed ? 'The update is taking longer than expected. Please try again.' : 'A new version of PM Workspace is available.'}
          </div>
        </div>
        <button
          type="button"
          onClick={handleApplyUpdate}
          disabled={applyingUpdate}
          className="min-h-[44px] whitespace-nowrap rounded-xl bg-[var(--pm-accent)] px-3 py-2 text-xs font-semibold text-white"
        >
          {applyingUpdate ? 'Updating…' : 'Update now'}
        </button>
      </div>
    </div>
  ) : null;

  if (!currentProject || organizationAccessLost) {
    const activeToolRoute = getAuthenticatedToolRoute(currentPath);
    const ActiveToolShell = activeToolRoute ? TOOL_SHELL_BY_ID[activeToolRoute.id] : null;
    const toolAccess = resolveAuthenticatedToolAccess(activeToolRoute, {
      householdToolsEnabled,
      canUseItilQuiz,
      canUseFinancePlanner,
    });
    const toolShellProps = {
      currentUserId: user.id,
      userEmail: user.email,
      onGoToProjects: openProjectSelector,
      onSignOut: signOut,
      accentTheme,
      onAccentThemeChange: setAccentTheme,
    };

    let pageContent = null;
    if (activeToolRoute && ActiveToolShell) {
      if (toolAccess.allowed) {
        pageContent = renderLazyPage(<ActiveToolShell {...toolShellProps} />, activeToolRoute.loadingLabel);
      } else if (toolAccess.deniedKind === 'household') {
        pageContent = (
          <HouseholdToolUnavailable
            onGoToProjects={openProjectSelector}
            toolName={currentFeature?.label || 'This tool'}
          />
        );
      } else {
        pageContent = (
          <PrivateToolUnavailable
            onGoToProjects={openProjectSelector}
            toolName={currentFeature?.label || 'This tool'}
          />
        );
      }
    } else if (currentPath !== '/') {
      pageContent = <RouteNotFound onGoToProjects={openProjectSelector} path={currentPath} />;
    } else {
      pageContent = renderLazyPage(
        <ProjectSelector
          onSelectProject={(project) => {
            selectSourceProject(project);
            navigateToPath('/');
          }}
          onOpenTrack={() => navigateToPath('/track')}
          onOpenShopping={() => householdToolsEnabled && navigateToPath('/shopping')}
          onOpenMeals={() => householdToolsEnabled && navigateToPath('/meals')}
          onOpenBaby={() => householdToolsEnabled && navigateToPath('/baby')}
          onOpenHabits={() => householdToolsEnabled && navigateToPath('/habits')}
          onOpenWeight={() => householdToolsEnabled && navigateToPath('/weight')}
          onOpenLifePlan={() => householdToolsEnabled && navigateToPath('/life')}
          onOpenItilQuiz={() => canUseItilQuiz && navigateToPath('/itil-quiz')}
          onOpenFinance={() => canUseFinancePlanner && navigateToPath('/finance')}
          accentTheme={accentTheme}
          onAccentThemeChange={setAccentTheme}
        />,
        'Loading projects...'
      );
    }

    return (
      <>
        <OfflineBanner isOnline={isOnline} />
        {updateNotice}
        {workspaceAccessNotice && <p role="status" className="bg-amber-50 px-4 py-2 text-center text-sm text-amber-900">{workspaceAccessNotice}</p>}
        {pageContent}
        <CheckoutToast status={checkoutStatus} />
        <TaskCompletionSessionOverlay session={taskCompletionSession} userId={user.id} />
      </>
    );
  }

  return (
    <>
      <OfflineBanner isOnline={isOnline} />
      {updateNotice}
      {renderLazyPage(
        <ProjectPlanProvider project={currentProject}>
          <MainApp
            key={`${currentProject.id}:${projectAccess?.isReadOnly ? 'viewer' : 'editor'}`}
            sourceNavigation={sourceNavigation.request}
            onSourceNavigationHandled={sourceNavigation.clear}
            onOpenSourceTodo={sourceNavigation.openSource}
            project={currentProject}
            currentUserId={user.id}
            currentUserName={getUserDisplayName(user)}
            accentTheme={accentTheme}
            onAccentThemeChange={setAccentTheme}
            isOnline={isOnline}
            launchShortcut={currentPath === '/' ? launchShortcut : null}
            onBackToProjects={openProjectSelector}
          />
        </ProjectPlanProvider>,
        'Loading project...'
      )}
      <CheckoutToast status={checkoutStatus} />
      {!projectAccess?.isReadOnly && <TaskCompletionSessionOverlay session={taskCompletionSession} userId={user.id} />}
      {sourceNavigation.error ? <p role="alert" className="fixed bottom-4 left-4 right-4 z-[90] rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm">{sourceNavigation.error}</p> : null}
    </>
  );
}

export default App;
