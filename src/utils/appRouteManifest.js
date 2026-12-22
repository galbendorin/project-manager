import { normalizeFeatureRoute } from './featureRegistry.js';

export const normalizeAppPath = (value = '/') => {
  const stripped = String(value || '/').trim().split(/[?#]/)[0] || '/';
  return normalizeFeatureRoute(stripped);
};

export const PUBLIC_ROUTES = [
  { route: '/privacy', kind: 'legal', page: 'privacy', loadingLabel: 'Loading policy...' },
  { route: '/terms', kind: 'legal', page: 'terms', loadingLabel: 'Loading terms...' },
  { route: '/cookie-storage-notice', kind: 'legal', page: 'cookies', loadingLabel: 'Loading notice...' },
  { route: '/cookies', kind: 'legal', page: 'cookies', loadingLabel: 'Loading notice...' },
  { route: '/privacy-requests', kind: 'legal', page: 'privacy-requests', loadingLabel: 'Loading privacy requests...' },
  { route: '/subprocessors', kind: 'legal', page: 'subprocessors', loadingLabel: 'Loading subprocessors...' },
  { route: '/pricing', kind: 'pricing', loadingLabel: 'Loading pricing...' },
];

export const AUTHENTICATED_TOOL_ROUTES = [
  { route: '/track', id: 'timesheets', access: 'authenticated', loadingLabel: 'Loading Timesheet...', waitsForPlan: false },
  { route: '/itil-quiz', id: 'itil-quiz', access: 'private-itil', loadingLabel: 'Loading ITIL Quiz...', waitsForPlan: false },
  { route: '/finance', id: 'financial-planner', access: 'private-finance', loadingLabel: 'Loading Financial Planner...', waitsForPlan: true },
  { route: '/shopping', id: 'shopping-list', access: 'household', loadingLabel: 'Loading Shopping List...', waitsForPlan: true },
  { route: '/meals', id: 'meal-planner', access: 'household', loadingLabel: 'Loading Meal Planner...', waitsForPlan: true },
  { route: '/baby', id: 'baby', access: 'household', loadingLabel: 'Loading Baby...', waitsForPlan: true },
  { route: '/habits', id: 'habits', access: 'household', loadingLabel: 'Loading Habits...', waitsForPlan: true },
  { route: '/weight', id: 'weight', access: 'household', loadingLabel: 'Loading Weight Tracker...', waitsForPlan: true },
  { route: '/life', id: 'life-plan', access: 'household', loadingLabel: 'Loading Life Plan...', waitsForPlan: true },
];

export const getPublicRoute = (path = '/') => {
  const normalized = normalizeAppPath(path);
  return PUBLIC_ROUTES.find((entry) => entry.route === normalized) || null;
};

export const getAuthenticatedToolRoute = (path = '/') => {
  const normalized = normalizeAppPath(path);
  return AUTHENTICATED_TOOL_ROUTES.find((entry) => entry.route === normalized) || null;
};

export const isKnownAppRoute = (path = '/') => {
  const normalized = normalizeAppPath(path);
  return normalized === '/' || Boolean(getPublicRoute(normalized) || getAuthenticatedToolRoute(normalized));
};

export const resolveSavedAppPath = (savedPath = '/') => {
  const normalized = normalizeAppPath(savedPath);
  return isKnownAppRoute(normalized) ? normalized : '/';
};

export const shouldWaitForPlanOnRoute = (path = '/', { householdToolsEnabled = false } = {}) => {
  const toolRoute = getAuthenticatedToolRoute(path);
  if (!toolRoute || !toolRoute.waitsForPlan) return false;
  if (toolRoute.access === 'household') return !householdToolsEnabled;
  return true;
};

export const resolveAuthenticatedToolAccess = (
  route,
  { householdToolsEnabled = false, canUseItilQuiz = false, canUseFinancePlanner = false } = {}
) => {
  if (!route) {
    return { allowed: false, deniedKind: null };
  }
  if (route.access === 'authenticated') {
    return { allowed: true, deniedKind: null };
  }
  if (route.access === 'household') {
    return householdToolsEnabled
      ? { allowed: true, deniedKind: null }
      : { allowed: false, deniedKind: 'household' };
  }
  if (route.access === 'private-itil') {
    return canUseItilQuiz
      ? { allowed: true, deniedKind: null }
      : { allowed: false, deniedKind: 'private' };
  }
  if (route.access === 'private-finance') {
    return canUseFinancePlanner
      ? { allowed: true, deniedKind: null }
      : { allowed: false, deniedKind: 'private' };
  }
  return { allowed: false, deniedKind: 'private' };
};
