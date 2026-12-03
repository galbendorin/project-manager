// @ts-check

import { TRIAL_LENGTH_DAYS } from './trialOffer.js';

/**
 * @typedef {'starter' | 'trial' | 'pro' | 'team'} PlanKey
 *
 * @typedef {Object} UserProfile
 * @property {string} [id]
 * @property {string | null} [plan]
 * @property {string | null} [subscription_status]
 * @property {string | null} [trial_start]
 * @property {string | number | Date | null} [trial_ends]
 * @property {number} [ai_reports_used]
 * @property {string | null} [ai_reports_reset_at]
 * @property {boolean} [is_admin]
 * @property {boolean} [household_tools_enabled]
 * @property {boolean} [platform_ai_enabled]
 * @property {boolean} [is_platform_admin]
 * @property {string} [created_at]
 * @property {string} [updated_at]
 *
 * @typedef {Object} PlanLimits
 * @property {string} label
 * @property {number} maxProjects
 * @property {number} maxTasksPerProject
 * @property {number} taskGrace
 * @property {number} aiReportsPerMonth
 * @property {boolean} canExport
 * @property {boolean} canImport
 * @property {boolean} canBaseline
 * @property {boolean} canUseAi
 * @property {boolean} canUseAiAssistant
 * @property {boolean} canExportAiReport
 * @property {string[] | null} fullAccessTabs
 */

/**
 * @param {UserProfile | null | undefined} [profile]
 * @returns {boolean}
 */
export const isAdminProfile = (profile = null) => Boolean(
  profile?.is_admin || profile?.is_platform_admin
);

/**
 * @param {UserProfile | null | undefined} [profile]
 * @param {{ hasSharedHouseholdProjectAccess?: boolean }} [options]
 * @returns {boolean}
 */
export const canAccessHouseholdTools = (profile = null, {
  hasSharedHouseholdProjectAccess = false,
} = {}) => Boolean(
  hasSharedHouseholdProjectAccess
  || profile?.household_tools_enabled
  || profile?.is_admin
  || profile?.is_platform_admin
);

/**
 * @param {UserProfile | null | undefined} [profile]
 * @returns {boolean}
 */
export const canUsePlatformAi = (profile = null) => Boolean(profile?.platform_ai_enabled);

/** @type {Record<PlanKey, PlanLimits>} */
export const PLAN_LIMITS = {
  starter: {
    label: 'Starter',
    maxProjects: 3,
    maxTasksPerProject: 30,
    taskGrace: 5,
    aiReportsPerMonth: 0,
    canExport: true,
    canImport: true,
    canBaseline: false,
    canUseAi: false,
    canUseAiAssistant: false,
    canExportAiReport: false,
    fullAccessTabs: ['schedule', 'issues', 'actions', 'tracker', 'timesheets'],
  },
  trial: {
    label: 'Pro Trial',
    maxProjects: 999,
    maxTasksPerProject: 999,
    taskGrace: 0,
    aiReportsPerMonth: 100,
    canExport: true,
    canImport: true,
    canBaseline: true,
    canUseAi: true,
    canUseAiAssistant: true,
    canExportAiReport: true,
    fullAccessTabs: null,
  },
  pro: {
    label: 'Pro',
    maxProjects: 999,
    maxTasksPerProject: 500,
    taskGrace: 0,
    aiReportsPerMonth: 100,
    canExport: true,
    canImport: true,
    canBaseline: true,
    canUseAi: true,
    canUseAiAssistant: true,
    canExportAiReport: true,
    fullAccessTabs: null,
  },
  team: {
    label: 'Team',
    maxProjects: 999,
    maxTasksPerProject: 999,
    taskGrace: 0,
    aiReportsPerMonth: 999,
    canExport: true,
    canImport: true,
    canBaseline: true,
    canUseAi: true,
    canUseAiAssistant: true,
    canExportAiReport: true,
    fullAccessTabs: null,
  },
};

export const ALL_TABS = [
  'timesheets', 'schedule', 'tracker', 'statusreport', 'todo',
  'risks', 'issues', 'actions', 'changes',
  'minutes', 'costs', 'stakeholdersmgmt', 'financials',
  'assumptions', 'decisions', 'lessons', 'raci',
];

export const ACTIVE_SUBSCRIPTION_STATUSES = ['active', 'trialing', 'past_due'];

/**
 * @param {{ profile?: UserProfile | null, now?: Date }} params
 * @returns {PlanKey}
 */
export const resolveRealPlan = ({ profile, now = new Date() }) => {
  if (isAdminProfile(profile)) return 'team';
  if (!profile) return 'starter';

  const subscriptionStatus = String(profile.subscription_status || '').toLowerCase();
  if (profile.plan === 'pro') {
    return ACTIVE_SUBSCRIPTION_STATUSES.includes(subscriptionStatus) ? 'pro' : 'starter';
  }

  if (profile.plan === 'trial') {
    const trialEnd = new Date(profile.trial_ends);
    if (!Number.isNaN(trialEnd.getTime()) && trialEnd > now) {
      return 'trial';
    }
    return 'starter';
  }

  if (profile.plan === 'team') return 'team';

  return 'starter';
};

/**
 * @param {string | null | undefined} plan
 * @returns {PlanLimits}
 */
export const getPlanLimits = (plan) => PLAN_LIMITS[plan] || PLAN_LIMITS.starter;

/**
 * Resolve a project against its own organisation and the current account's
 * membership. A personal project continues to use the account plan.
 * @param {{organization_id?: string | null} | null} project
 * @param {Array<{organizationId: string, role: string, organization: {plan: string, seat_limit: number}}>} [memberships]
 */
export function resolveOrganizationProjectPlan(project, memberships = []) {
  if (!project?.organization_id) return null;
  const membership = memberships.find(entry => entry.organizationId === project.organization_id);
  const candidate = membership?.organization.plan;
  /** @type {PlanKey} */
  const plan = candidate === 'pro' || candidate === 'team' ? candidate : 'starter';
  const role = membership?.role ?? null;
  return {
    organizationId: project.organization_id,
    plan,
    role,
    isReadOnly: role !== 'owner' && role !== 'admin' && role !== 'member',
    limits: getPlanLimits(plan),
    seatLimit: membership?.organization.seat_limit ?? null,
  };
}

/**
 * @param {string} userId
 * @param {Date} [now]
 */
export const buildDefaultUserProfile = (userId, now = new Date()) => {
  const currentMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const trialEnd = new Date(now.getTime() + TRIAL_LENGTH_DAYS * 24 * 60 * 60 * 1000);

  return {
    id: userId,
    plan: 'trial',
    subscription_status: 'trialing',
    trial_start: now.toISOString(),
    trial_ends: trialEnd.toISOString(),
    ai_reports_used: 0,
    ai_reports_reset_at: currentMonthStart.toISOString(),
    is_admin: false,
    household_tools_enabled: false,
    platform_ai_enabled: true,
    is_platform_admin: false,
    created_at: now.toISOString(),
    updated_at: now.toISOString(),
  };
};
