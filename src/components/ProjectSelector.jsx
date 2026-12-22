import React, { lazy, Suspense, useState, useEffect, useCallback, useId, useMemo, useRef } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../contexts/AuthContext';
import { usePlan } from '../contexts/PlanContext';
import { buildDemoProjectPayload } from '../utils/demoProjectBuilder';
import { createEmptyProjectSnapshot } from '../hooks/projectData/defaults';
import AuthenticatedFooter from './AuthenticatedFooter';
import AdminHealthPanel from './AdminHealthPanel';
import FinanceHouseholdInvitationCard from './FinanceHouseholdInvitationCard';
import ProjectShareModal from './ProjectShareModal';
import PmWorkspaceLogo from './PmWorkspaceLogo';
import AccentThemePicker from './AccentThemePicker';
import { TABS } from '../utils/constants';
import {
  normalizeProjectRecord,
  summarizeProjectAccess,
} from '../utils/projectSharing';
import { createProjectWithLimits, getProjectCreationErrorMessage } from '../utils/projectCreation';
import { loadLastProject } from '../utils/navigationState';
import { getStoredProjectTab } from '../utils/projectTabMemory';
import { getProjectHomeLaunchFeatures } from '../utils/featureRegistry';
import { canAccessItilQuiz } from '../utils/itilQuizAccess';
import { useProjectHomeLoading } from '../hooks/useProjectHomeLoading';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { useOrganizationWorkspaces } from '../hooks/useOrganizationWorkspaces';
import {
  canManageOrganization, filterWorkspaceProjects, getMovablePersonalProjects, ORGANIZATION_ROLE_LABELS,
} from '../utils/organizationUi';

const BillingScreen = lazy(() => import('./BillingScreen'));
const PricingPage = lazy(() => import('./PricingPage'));
const OrganizationSettingsModal = lazy(() => import('./OrganizationSettingsModal'));

const PROJECT_TAB_LABEL_BY_ID = new Map(TABS.map((tab) => [tab.id, tab.label]));

const isMissingColumnError = (error, columnName) => {
  const msg = `${error?.message || ''} ${error?.details || ''}`.toLowerCase();
  return msg.includes(columnName.toLowerCase()) && msg.includes('column');
};

const isMissingRelationError = (error, relationName) => {
  const msg = `${error?.message || ''} ${error?.details || ''} ${error?.hint || ''}`.toLowerCase();
  return msg.includes(relationName.toLowerCase()) && (msg.includes('relation') || msg.includes('relationship'));
};

const isRowLevelSecurityError = (error, tableName = '') => {
  const msg = `${error?.message || ''} ${error?.details || ''} ${error?.hint || ''}`.toLowerCase();
  return msg.includes('row-level security')
    && (!tableName || msg.includes(tableName.toLowerCase()));
};

const getFriendlyProjectCreateErrorMessage = (error) => {
  if (isRowLevelSecurityError(error, 'projects')) {
    return 'We could not create the project right away. Refresh once and try again.';
  }
  return getProjectCreationErrorMessage(error);
};

const ProjectSelector = ({ onSelectProject, onOpenBaby, onOpenFinance, onOpenHabits, onOpenItilQuiz, onOpenLifePlan, onOpenMeals, onOpenTrack, onOpenShopping, onOpenWeight, accentTheme, onAccentThemeChange }) => {
  const { user, signOut } = useAuth();
  const {
    canCreateProject,
    financeHouseholdAccess,
    financeToolsEnabled,
    householdToolsEnabled,
    isReadOnly,
    limits,
    organizationMemberships,
    organizationMembershipsUnavailable,
    organizationSchemaAvailable,
    refreshFinanceAccess,
    refreshOrganizationMemberships,
    refreshProjectCount,
  } = usePlan();
  const isOnline = useOnlineStatus();
  const workspaceLabelId = useId();
  const [newProjectName, setNewProjectName] = useState('');
  const [creating, setCreating] = useState(false);
  const [creatingSample, setCreatingSample] = useState(false);
  const [createError, setCreateError] = useState('');
  const [organizationDeleteError, setOrganizationDeleteError] = useState(null);
  const [sampleProjectError, setSampleProjectError] = useState('');
  const [shareProjectId, setShareProjectId] = useState(null);
  const [accountPanel, setAccountPanel] = useState(null);
  const [storedLastProject, setStoredLastProject] = useState(() => loadLastProject(user?.id));
  const supportsIsDemoRef = useRef(true);
  const supportsProjectMembersRef = useRef(true);
  const supportsOrganizationColumnRef = useRef(true);
  const inputRef = useRef(null);

  const normalizeProject = useCallback((project) => normalizeProjectRecord(project, user?.id), [user?.id]);

  const showInternalLaunchCards = householdToolsEnabled;
  const canUseItilQuiz = useMemo(() => canAccessItilQuiz(user?.email), [user?.email]);
  const canUseFinancePlanner = financeToolsEnabled;
  const projectHomeLaunchFeatures = useMemo(() => (
    getProjectHomeLaunchFeatures({
      includeHouseholdTools: showInternalLaunchCards,
      includeItilQuiz: canUseItilQuiz,
      includeFinancePlanner: canUseFinancePlanner,
    })
  ), [canUseFinancePlanner, canUseItilQuiz, showInternalLaunchCards]);
  const launchActionById = useMemo(() => ({
    'meal-planner': onOpenMeals,
    'shopping-list': onOpenShopping,
    baby: onOpenBaby,
    habits: onOpenHabits,
    weight: onOpenWeight,
    'life-plan': onOpenLifePlan,
    'itil-quiz': onOpenItilQuiz,
    'financial-planner': onOpenFinance,
    timesheets: onOpenTrack,
  }), [onOpenBaby, onOpenFinance, onOpenHabits, onOpenItilQuiz, onOpenLifePlan, onOpenMeals, onOpenShopping, onOpenTrack, onOpenWeight]);

  const createProjectRecord = useCallback(async (payload, includeIsDemo = supportsIsDemoRef.current) => {
    const snapshot = {
      tasks: payload?.tasks || [],
      registers: payload?.registers || {},
      tracker: payload?.tracker || [],
      status_report: payload?.status_report || {},
      baseline: payload?.baseline ?? null,
    };

    const { data, error } = await createProjectWithLimits({
      projectId: payload?.id || null,
      name: payload?.name || '',
      snapshot,
      isDemo: includeIsDemo ? Boolean(payload?.is_demo) : false,
    });

    if (error || !data) {
      return { data: null, error: error || new Error('Project create failed') };
    }
    return { data: normalizeProject(data), error: null };
  }, [normalizeProject]);

  const runProjectQuery = useCallback(async (includeIsDemo, includeMembers, includeOrganization) => {
    const selectParts = ['id', 'user_id', 'name', includeIsDemo ? 'is_demo' : null, 'created_at', 'updated_at',
      includeOrganization ? 'organization_id' : null,
      includeMembers ? 'project_members(id, user_id, member_email, role, invited_by_user_id, created_at)' : null].filter(Boolean);
    return supabase.from('projects').select(selectParts.join(', ')).order('updated_at', { ascending: false });
  }, []);
  const queryProjects = useCallback(async () => {
    let includeIsDemo = supportsIsDemoRef.current;
    let includeMembers = supportsProjectMembersRef.current;
    let includeOrganization = supportsOrganizationColumnRef.current;
    let data = null;
    let error = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const response = await runProjectQuery(includeIsDemo, includeMembers, includeOrganization);
      data = response.data;
      error = response.error;
      if (!error) break;
      let shouldRetry = false;
      if (includeMembers && isMissingRelationError(error, 'project_members')) {
        supportsProjectMembersRef.current = false;
        includeMembers = false;
        shouldRetry = true;
      }
      if (includeIsDemo && isMissingColumnError(error, 'is_demo')) {
        supportsIsDemoRef.current = false;
        includeIsDemo = false;
        shouldRetry = true;
      }
      if (includeOrganization && isMissingColumnError(error, 'organization_id')) {
        supportsOrganizationColumnRef.current = false;
        includeOrganization = false;
        shouldRetry = true;
      }
      if (!shouldRetry) break;
    }
    return { data, error };
  }, [runProjectQuery]);
  const { projects, loading, loadingMessage, error: loadError, fetchProjects } = useProjectHomeLoading({
    userId: user?.id, isOnline, queryProjects, normalizeProject,
  });
  const workspace = useOrganizationWorkspaces({
    userId: user?.id, isOnline, schemaAvailable: organizationSchemaAvailable,
    memberships: organizationMemberships, refreshMemberships: refreshOrganizationMemberships,
    refreshProjects: fetchProjects, refreshProjectCount,
  });
  const organization = workspace.selectedMembership?.organization;
  const organizationRole = workspace.selectedMembership?.role;
  const visibleProjects = useMemo(
    () => filterWorkspaceProjects(projects, workspace.selectedMembership?.organizationId ?? null),
    [projects, workspace.selectedMembership?.organizationId],
  );
  const movableProjects = useMemo(() => getMovablePersonalProjects(projects, user?.id), [projects, user?.id]);
  const accessSummary = useMemo(
    () => summarizeProjectAccess(projects.filter(project => !project.organization_id), user?.id),
    [projects, user?.id],
  );
  const ownedSampleProject = useMemo(() => projects.find(project => project.isOwned && project.is_demo) || null, [projects]);
  const shareProject = !organization && visibleProjects.find(project => project.id === shareProjectId) || null;
  const continueProject = useMemo(() => (
    (storedLastProject?.id && visibleProjects.find(project => project.id === storedLastProject.id)) || visibleProjects[0] || null
  ), [visibleProjects, storedLastProject?.id]);
  const continueProjectTabLabel = useMemo(() => PROJECT_TAB_LABEL_BY_ID.get(getStoredProjectTab(continueProject?.id)) || 'Project Plan', [continueProject?.id]);
  const continueActionLabel = storedLastProject?.id === continueProject?.id ? 'Continue' : 'Open latest';

  const createSampleProject = useCallback(async () => {
    if (!user?.id || ownedSampleProject || creatingSample) return;

    if (!canCreateProject) {
      setSampleProjectError(`Your ${limits.label} plan allows ${limits.maxProjects} project${limits.maxProjects !== 1 ? 's' : ''}. Upgrade to Pro for more.`);
      return;
    }

    setSampleProjectError('');
    setCreatingSample(true);

    const demoPayload = buildDemoProjectPayload({
      anchorDate: user?.created_at,
      startOffsetDays: 0
    });
    const { data, error } = await createProjectRecord({
      user_id: user.id,
      name: 'Network Transformation Sample',
      tasks: demoPayload.tasks,
      registers: demoPayload.registers,
      tracker: demoPayload.tracker,
      status_report: demoPayload.status_report,
      baseline: demoPayload.baseline,
      is_demo: true
    });

    if (!error && data) {
      refreshProjectCount();
      onSelectProject(data);
      setCreatingSample(false);
      return;
    }

    setSampleProjectError(getFriendlyProjectCreateErrorMessage(error));
    setCreatingSample(false);
  }, [
    canCreateProject,
    createProjectRecord,
    creatingSample,
    limits.label,
    limits.maxProjects,
    onSelectProject,
    ownedSampleProject,
    refreshProjectCount,
    user?.created_at,
    user?.id,
  ]);

  useEffect(() => {
    setShareProjectId((currentId) => (
      currentId && projects.some((project) => project.id === currentId) ? currentId : null
    ));
    setStoredLastProject(loadLastProject(user?.id));
  }, [projects, user?.id]);

  // Bug A fix: use a separate handler that doesn't trigger re-renders during typing
  const handleNameChange = useCallback((e) => {
    if (createError) setCreateError('');
    setNewProjectName(e.target.value);
  }, [createError]);

  const handleCreateSubmit = useCallback(async (e) => {
    // Prevent form submission default (avoids page reload on mobile)
    if (e) e.preventDefault();

    const name = newProjectName.trim();
    if (!name || creating) return;

    // Check project limit
    if (!canCreateProject) {
      setCreateError(`Your ${limits.label} plan allows ${limits.maxProjects} project${limits.maxProjects !== 1 ? 's' : ''}. Upgrade to Pro for more.`);
      return;
    }

    setCreateError('');
    setCreating(true);

    const emptyProjectSnapshot = createEmptyProjectSnapshot();
    const { data, error } = await createProjectRecord({
      user_id: user.id,
      name: name,
      ...emptyProjectSnapshot,
      is_demo: false
    });

    if (!error && data) {
      setNewProjectName('');
      refreshProjectCount();
      onSelectProject(data);
    } else {
      // If create failed, keep the name and re-focus input
      setCreateError(getFriendlyProjectCreateErrorMessage(error));
      if (inputRef.current) {
        inputRef.current.focus();
      }
    }
    setCreating(false);
  }, [newProjectName, creating, createProjectRecord, user?.id, onSelectProject, canCreateProject, limits, refreshProjectCount]);

  const deleteProject = async (projectId, e) => {
    e.stopPropagation();
    if (organization && (!isOnline || !canManageOrganization(organizationRole))) return;
    if (!confirm('Are you sure you want to delete this project? This cannot be undone.')) return;

    const request = supabase.from('projects').delete().eq('id', projectId);
    if (organization) {
      setOrganizationDeleteError(null);
      const { data, error } = await request.eq('organization_id', organization.id).select('id').maybeSingle();
      if (error || !data) {
        setOrganizationDeleteError({ id: organization.id, message: 'The project could not be deleted. Check your access and try again.' });
      }
    } else {
      await request.eq('user_id', user.id);
      refreshProjectCount();
    }
    await fetchProjects(true);
  };

  const formatDate = (dateStr) => {
    const d = new Date(dateStr);
    return d.toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  const renderUtilityLaunchCard = (feature, className = '') => {
    const handleOpen = launchActionById[feature.id];
    if (!handleOpen) return null;

    return (
      <div key={`${feature.id}-${className}`} className={`pm-utility-card rounded-[22px] px-3.5 py-3 ${className}`}>
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="pm-kicker mb-1">{feature.label}</p>
            <h2 className="truncate text-base font-semibold text-slate-900">{feature.homeTitle}</h2>
          </div>
          <button
            type="button"
            onClick={handleOpen}
            className="pm-subtle-button shrink-0 rounded-xl px-3 py-1.5 text-xs font-semibold transition"
          >
            Open
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="pm-accent-scope min-h-screen pm-shell-bg flex flex-col">
      <div className="flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
        <div className="mx-auto max-w-7xl">
          <div className="grid gap-6 lg:grid-cols-[320px_minmax(0,1fr)] xl:grid-cols-[360px_minmax(0,1fr)]">
            <aside className="min-w-0 lg:sticky lg:top-6 lg:self-start">
              <div className="pm-workspace-panel rounded-[30px] p-5">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <p className="pm-kicker">Workspace</p>
                    <PmWorkspaceLogo size="sm" />
                    <h1 className="mt-4 truncate text-[1.55rem] font-bold tracking-[-0.04em] text-slate-950">Your projects</h1>
                    <p className="mt-1 truncate text-sm text-slate-500">{user.email}</p>
                    <button
                      type="button"
                      onClick={() => setAccountPanel('billing')}
                      className="pm-subtle-button mt-3 inline-flex min-h-[44px] items-center rounded-xl px-3 text-sm font-semibold"
                    >
                      Account &amp; Billing
                    </button>
                    {organizationSchemaAvailable && organizationMemberships.length === 0 && (
                      <button type="button" onClick={() => workspace.openDialog('create')}
                        className="ml-1 inline-flex min-h-[44px] items-center rounded-xl px-2 text-sm font-medium text-slate-600 hover:text-slate-950">
                        Create team workspace
                      </button>
                    )}
                    <p className="mt-3 max-w-[22rem] text-sm leading-6 text-slate-500">
                      Keep projects, shared work, and weekly time in one calmer workspace.
                    </p>
                  </div>
                  {!organization && <div className="hidden rounded-full border border-white/60 bg-white/70 px-2.5 py-1 text-[11px] font-semibold text-slate-500 shadow-sm lg:block">
                    {limits.label}
                  </div>}
                </div>

                {organizationMemberships.length > 0 && (
                  <div className="mt-5 space-y-2 border-t border-slate-200 pt-4">
                    <div className="min-w-0 space-y-1">
                      <label htmlFor={workspaceLabelId} className="block text-sm font-semibold text-slate-700">Workspace</label>
                      <select id={workspaceLabelId} className="pm-input block min-h-[44px] w-full min-w-0 rounded-xl px-3 py-2 text-base text-slate-950"
                        value={workspace.selectedMembership?.organizationId ?? ''} onChange={event => {
                          setShareProjectId(null);
                          workspace.selectWorkspace(event.target.value);
                        }}>
                        <option value="">Personal</option>
                        {organizationMemberships.map(entry => <option key={entry.organizationId} value={entry.organizationId}>
                          {entry.organization.name}
                        </option>)}
                      </select>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2">
                      {organizationRole && <span className="rounded-full bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-900">
                        {ORGANIZATION_ROLE_LABELS[organizationRole]}
                      </span>}
                      {canManageOrganization(organizationRole) && <button type="button"
                        className="pm-subtle-button min-h-[44px] rounded-xl px-3 py-2 text-sm font-semibold"
                        onClick={() => workspace.openDialog('settings')}>Org settings</button>}
                      <button type="button" className="min-h-[44px] rounded-xl px-2 text-sm font-semibold text-slate-600 hover:text-slate-950"
                        onClick={() => workspace.openDialog('create')}>+ New organisation</button>
                    </div>
                  </div>
                )}
                {organizationMembershipsUnavailable && <div className="mt-3 text-sm text-slate-700" role="status">
                  <p>Organisation workspaces could not refresh.</p>
                  <button type="button" disabled={!isOnline} onClick={() => void refreshOrganizationMemberships()}
                    className="pm-subtle-button min-h-[44px] rounded-xl px-3 text-sm font-semibold disabled:opacity-50">
                    Retry workspaces
                  </button>
                </div>}
                {workspace.notice && <p role="status" className="mt-3 text-sm text-slate-700">{workspace.notice}</p>}

                {!organization && <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
                  <div className="pm-metric-card rounded-2xl px-4 py-3">
                    <div className="pm-kicker">Owned</div>
                    <div className="mt-1 text-2xl font-bold text-slate-950">
                      {accessSummary.ownedCount}
                      <span className="ml-1 text-sm font-medium text-slate-400">
                        / {limits.maxProjects === 999 ? '∞' : limits.maxProjects}
                      </span>
                    </div>
                  </div>
                  <div className="pm-metric-card rounded-2xl px-4 py-3">
                    <div className="pm-kicker">Shared</div>
                    <div className="mt-1 flex items-center gap-2">
                      <span className="text-2xl font-bold text-slate-950">{accessSummary.sharedCount}</span>
                      <span className="text-xs font-medium text-slate-500">projects visible to you</span>
                    </div>
                  </div>
                </div>}

                {onAccentThemeChange && (
                  <div className="pm-surface-soft mt-5 rounded-[24px] px-4 py-4">
                    <AccentThemePicker
                      value={accentTheme}
                      onChange={onAccentThemeChange}
                      mode="inline"
                    />
                  </div>
                )}

                {!organization && projectHomeLaunchFeatures.map((feature) => renderUtilityLaunchCard(
                  feature,
                  'mt-3 hidden lg:block'
                ))}
              </div>
            </aside>

            <main className="min-w-0">
              <div className="pm-home-panel rounded-[30px] p-5 sm:p-6">
                <div className="hidden lg:flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
                  <div>
                    <p className="pm-kicker">Project home</p>
                    <h2 className="mt-2 text-3xl font-bold tracking-[-0.04em] text-slate-950">Projects</h2>
                    <p className="mt-2 text-sm leading-6 text-slate-500">
                      {organization ? `Projects in ${organization.name}` : 'Create a workspace project, open shared work, and keep active projects close at hand.'}
                    </p>
                  </div>

                  <button
                    onClick={signOut}
                    className="pm-subtle-button hidden lg:inline-flex items-center justify-center rounded-2xl px-4 py-2.5 text-sm font-semibold transition-colors"
                  >
                    Sign Out
                  </button>
                </div>

                {!organization && accessSummary.ownedCount === 0 && accessSummary.sharedCount > 0 && (
                  <div className="mt-5 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 shadow-sm">
                    You have shared access to {accessSummary.sharedCount} project{accessSummary.sharedCount === 1 ? '' : 's'}. You can collaborate there and still create your own personal workspace projects below.
                  </div>
                )}

                {!organization && <div className="mt-5 hidden flex-col gap-3 lg:flex lg:flex-row lg:items-center lg:justify-between">
                  <div className="text-sm text-slate-500">
                    Owned {accessSummary.ownedCount} of {limits.maxProjects === 999 ? '∞' : limits.maxProjects}
                    {accessSummary.sharedCount > 0 ? ` · ${accessSummary.sharedCount} shared` : ''}
                  </div>
                  {!canCreateProject && (
                    <button
                      onClick={() => window.open('/pricing', '_blank', 'noopener,noreferrer')}
                      className="text-sm font-semibold text-indigo-600 hover:text-indigo-700"
                    >
                      Upgrade to Pro →
                    </button>
                  )}
                </div>}

                {!organization && isReadOnly && (
                  <div className="mt-5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-4">
                    <p className="text-sm font-medium text-amber-800">Read-only mode</p>
                    <p className="mt-1 text-xs leading-5 text-amber-700">
                      Your {limits.label} plan allows {limits.maxProjects} project{limits.maxProjects !== 1 ? 's' : ''}. Delete extra projects to regain edit access, or upgrade.
                    </p>
                    <button
                      onClick={() => window.open('/pricing', '_blank', 'noopener,noreferrer')}
                      className="pm-toolbar-primary mt-3 rounded-xl px-4 py-2 text-xs font-bold text-white transition-colors"
                    >
                      Upgrade to Pro — £7.99/mo
                    </button>
                  </div>
                )}

                {!organization && <AdminHealthPanel />}

                {!organization && <FinanceHouseholdInvitationCard
                  access={financeHouseholdAccess}
                  onAccessChanged={refreshFinanceAccess}
                  onOpenFinance={onOpenFinance}
                />}

                {!organization && projectHomeLaunchFeatures.map((feature) => renderUtilityLaunchCard(
                  feature,
                  'mt-3 lg:hidden'
                ))}

                {continueProject ? (
                  <button
                    type="button"
                    onClick={() => onSelectProject(continueProject)}
                    className="pm-utility-card mt-4 flex w-full items-center justify-between gap-3 rounded-[22px] px-3.5 py-3 text-left transition active:scale-[0.99] lg:hidden"
                  >
                    <div className="min-w-0">
                      <p className="pm-kicker mb-1">{continueActionLabel}</p>
                      <h2 className="truncate text-base font-semibold text-slate-900">{continueProject.name}</h2>
                      <p className="mt-1 truncate text-xs text-slate-500">
                        {continueProjectTabLabel} · Updated {formatDate(continueProject.updated_at)}
                      </p>
                    </div>
                    <span className="shrink-0 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700">
                      Open
                    </span>
                  </button>
                ) : null}

                {!organization && isOnline && <>
                <form
                  onSubmit={handleCreateSubmit}
                  className="pm-surface-soft mt-5 rounded-[28px] p-4 sm:p-5"
                >
                  <div className="mb-4">
                    <p className="pm-kicker">Create project</p>
                    <h3 className="mt-2 text-xl font-semibold tracking-[-0.03em] text-slate-950">Start a new workspace</h3>
                    <p className="mt-1 text-sm text-slate-500">Add a project and keep it ready for planning, logs, and reporting.</p>
                  </div>

                  <div className="flex flex-col gap-3 md:flex-row md:items-end">
                    <div className="min-w-0 flex-1">
                      <input
                        ref={inputRef}
                        type="text"
                        value={newProjectName}
                        onChange={handleNameChange}
                        placeholder="New project name..."
                        autoComplete="off"
                        autoCorrect="off"
                        spellCheck="false"
                        enterKeyHint="go"
                        className="pm-input w-full rounded-2xl px-4 py-3 text-base text-slate-900 placeholder-slate-400 sm:text-sm"
                      />
                    </div>
                    <div className="md:self-end">
                      <button
                        type="submit"
                        disabled={creating || !newProjectName.trim() || !canCreateProject}
                        className="pm-toolbar-primary w-full rounded-2xl px-5 py-3 text-sm font-semibold text-white transition disabled:bg-slate-200 disabled:text-slate-400 md:w-auto"
                      >
                        {!canCreateProject ? 'Limit reached' : creating ? '...' : '+ Create'}
                      </button>
                    </div>
                  </div>
                  {createError && (
                    <p className="mt-3 text-xs text-rose-600">{createError}</p>
                  )}
                </form>

                <div className="pm-surface-soft mt-4 rounded-[28px] p-4 sm:p-5">
                  <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                    <div className="min-w-0">
                      <p className="pm-kicker">Optional sample</p>
                      <h3 className="mt-2 text-xl font-semibold tracking-[-0.03em] text-slate-950">Explore a sample project</h3>
                      <p className="mt-1 text-sm text-slate-500">
                        Load a ready-made workspace with schedule, RAID, tracker, and reporting data. It counts as one project and you can delete it any time.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void createSampleProject()}
                      disabled={creatingSample || ownedSampleProject || !canCreateProject}
                      className="pm-subtle-button shrink-0 rounded-2xl px-5 py-3 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {ownedSampleProject ? 'Sample added' : creatingSample ? 'Adding sample...' : '+ Add sample project'}
                    </button>
                  </div>
                  {sampleProjectError && (
                    <p className="mt-3 text-xs text-rose-600">{sampleProjectError}</p>
                  )}
                </div>
                </>}

                <div className="mt-6">
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="pm-kicker text-sm">{isOnline ? 'Projects' : 'Saved on this device'}</h3>
                    <span className="text-xs text-slate-600">{loading ? loadingMessage : loadError && visibleProjects.length === 0 ? 'Unavailable' : `${visibleProjects.length} visible`}</span>
                  </div>

                  <div className="pm-list-shell space-y-3 rounded-[28px] p-3 sm:p-4">
                    {organization && organizationDeleteError?.id === organization.id && (
                      <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-900">{organizationDeleteError.message}</p>
                    )}
                    {loadError && (
                      <div role="alert" className="rounded-[24px] border border-amber-200 bg-amber-50 p-4 sm:p-5">
                        <h4 className="font-semibold text-amber-950">Projects could not load</h4>
                        <p className="mt-1 text-sm leading-6 text-amber-900">{loadError}</p>
                        {visibleProjects.length > 0 && <p className="mt-1 text-sm text-amber-900">Showing your last loaded projects.</p>}
                        <button type="button" onClick={() => void fetchProjects(true)} disabled={loading}
                          className="pm-subtle-button mt-3 rounded-2xl px-4 py-3 text-sm font-semibold disabled:opacity-60">
                          {loading ? 'Retrying...' : 'Retry loading projects'}
                        </button>
                      </div>
                    )}
                    {loading && visibleProjects.length === 0 ? (
                      <div className="pm-surface-card text-center py-12 rounded-[24px] shadow-sm">
                        <div className="inline-block w-8 h-8 border-3 border-indigo-200 border-t-indigo-600 rounded-full animate-spin mb-3" style={{ borderWidth: '3px' }}></div>
                        <p className="text-slate-500 text-sm">{loadingMessage}</p>
                      </div>
                    ) : loadError && visibleProjects.length === 0 ? null : visibleProjects.length === 0 ? (
                      <div className="pm-surface-card rounded-[24px] px-4 py-12 text-center shadow-sm">
                        {!organization && isOnline && <div className="mb-3 text-4xl">📋</div>}
                        <p className="mb-1 font-medium text-slate-700">
                          {!isOnline ? 'No projects saved on this device' : organization ? 'No projects in this organisation yet' : 'Your workspace is ready for its first project'}
                        </p>
                        <p className="text-sm text-slate-600">{!isOnline
                          ? 'Open a personal project while online to make it available offline.'
                          : organization
                          ? canManageOrganization(organizationRole) ? 'Move a personal project from Org settings.' : 'Projects will appear here when they’re added.'
                          : 'Create a project above or add the sample project to explore the workspace.'}
                        </p>
                      </div>
                    ) : (
                      visibleProjects.map((project) => (
                        <div
                          key={project.id}
                          role="button"
                          tabIndex={0}
                          onClick={() => onSelectProject(project)}
                          onKeyDown={(e) => {
                            if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                              e.preventDefault();
                              onSelectProject(project);
                            }
                          }}
                          className="group w-full cursor-pointer rounded-[24px] border border-slate-200 bg-white p-4 text-left shadow-sm transition-all hover:-translate-y-0.5 hover:border-indigo-200 hover:bg-slate-50"
                        >
                          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <h4 className="truncate text-base font-semibold text-slate-900 group-hover:text-indigo-600 transition-colors">
                                  {project.name}
                                </h4>
                                {project.is_demo && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded-full border border-indigo-200 text-indigo-600 bg-indigo-50 font-semibold">
                                    Sample
                                  </span>
                                )}
                                {project.isSharedWithMe && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded-full border border-emerald-200 text-emerald-700 bg-emerald-50 font-semibold">
                                    Shared with you
                                  </span>
                                )}
                                {project.isSharedByMe && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded-full border border-sky-200 text-sky-700 bg-sky-50 font-semibold">
                                    Shared
                                  </span>
                                )}
                              </div>
                              <p className="mt-1 text-xs text-slate-400">
                                Last updated: {formatDate(project.updated_at)}
                              </p>
                            </div>

                            <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
                              {isOnline && !organization && supportsProjectMembersRef.current && project.isOwned && (
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setShareProjectId(project.id);
                                  }}
                                  className="pm-subtle-button rounded-full px-3 py-1.5 text-xs font-semibold transition"
                                  title="Share project"
                                  type="button"
                                >
                                  Share
                                </button>
                              )}
                              <span className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 transition group-hover:border-violet-200 group-hover:text-violet-700">
                                Open
                              </span>
                              {isOnline && (organization ? canManageOrganization(organizationRole) : project.isOwned) && (
                                <button
                                  onClick={(e) => deleteProject(project.id, e)}
                                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full text-slate-500 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                                  title="Delete project"
                                  type="button"
                                  aria-label={`Delete ${project.name}`}
                                >
                                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                      strokeWidth={2}
                                      d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                                    />
                                  </svg>
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="mt-6 lg:hidden">
                  <button
                    onClick={signOut}
                    className="pm-subtle-button inline-flex w-full items-center justify-center rounded-2xl px-4 py-3 text-sm font-semibold transition-colors"
                  >
                    Sign Out
                  </button>
                </div>
              </div>
            </main>
          </div>
        </div>
      </div>
      <AuthenticatedFooter className="mt-auto" />
      <ProjectShareModal
        isOpen={Boolean(shareProject)}
        project={shareProject}
        onClose={() => setShareProjectId(null)}
        onMembershipChanged={fetchProjects}
      />
      {workspace.dialogMode && <Suspense fallback={null}>
        <OrganizationSettingsModal
          key={`${user.id}:${workspace.dialogMode === 'settings' ? workspace.selectedMembership.organizationId : 'create'}`}
          membership={workspace.dialogMode === 'settings' ? workspace.selectedMembership : null}
          userId={user.id}
          isOnline={isOnline}
          projects={movableProjects}
          organizationHasProjects={visibleProjects.length > 0}
          onClose={workspace.closeDialog}
          onSaved={workspace.onSaved}
        />
      </Suspense>}
      {accountPanel && (
        <Suspense fallback={null}>
          {accountPanel === 'billing' ? (
            <BillingScreen onClose={() => setAccountPanel(null)} onOpenPricing={() => setAccountPanel('pricing')} />
          ) : (
            <PricingPage onClose={() => setAccountPanel(null)} />
          )}
        </Suspense>
      )}
    </div>
  );
};

export default ProjectSelector;
