import test from 'node:test';
import assert from 'node:assert/strict';
import { APP_FEATURES } from './featureRegistry.js';
import {
  AUTHENTICATED_TOOL_ROUTES,
  PUBLIC_ROUTES,
  getAuthenticatedToolRoute,
  getPublicRoute,
  isKnownAppRoute,
  normalizeAppPath,
  resolveAuthenticatedToolAccess,
  resolveSavedAppPath,
  shouldWaitForPlanOnRoute,
} from './appRouteManifest.js';

test('normalizeAppPath strips trailing slashes, whitespace, query, and hash', () => {
  assert.equal(normalizeAppPath(), '/');
  assert.equal(normalizeAppPath(''), '/');
  assert.equal(normalizeAppPath('   ///  '), '/');
  assert.equal(normalizeAppPath('/meals/'), '/meals');
  assert.equal(normalizeAppPath('  /shopping/?shortcut=groceries#list  '), '/shopping');
  assert.equal(normalizeAppPath('/?view=today'), '/');
});

test('PUBLIC_ROUTES resolves every public legal page and pricing route including aliases', () => {
  for (const entry of PUBLIC_ROUTES) {
    assert.deepEqual(getPublicRoute(entry.route), entry);
    assert.equal(isKnownAppRoute(entry.route), true);
  }
  assert.equal(getPublicRoute('/cookies')?.page, 'cookies');
  assert.equal(getPublicRoute('/cookie-storage-notice')?.page, 'cookies');
  assert.equal(getPublicRoute('/unknown'), null);
});

test('AUTHENTICATED_TOOL_ROUTES stays aligned with all non-root routes in APP_FEATURES', () => {
  const expectedFeatureRoutes = APP_FEATURES
    .filter((feature) => feature.route !== '/')
    .map((feature) => ({ id: feature.id, route: feature.route }))
    .sort((a, b) => a.route.localeCompare(b.route));

  const manifestRoutes = AUTHENTICATED_TOOL_ROUTES
    .map((entry) => ({ id: entry.id, route: entry.route }))
    .sort((a, b) => a.route.localeCompare(b.route));

  assert.deepEqual(manifestRoutes, expectedFeatureRoutes);
});

test('isKnownAppRoute and resolveSavedAppPath filter out unknown or stale routes', () => {
  assert.equal(isKnownAppRoute('/'), true);
  assert.equal(isKnownAppRoute('/finance/'), true);
  assert.equal(isKnownAppRoute('/does-not-exist'), false);

  assert.equal(resolveSavedAppPath('/meals/'), '/meals');
  assert.equal(resolveSavedAppPath('/pricing'), '/pricing');
  assert.equal(resolveSavedAppPath('/stale/old-route'), '/');
  assert.equal(resolveSavedAppPath(null), '/');
});

test('shouldWaitForPlanOnRoute waits only when required by tool access mode', () => {
  assert.equal(shouldWaitForPlanOnRoute('/finance', { householdToolsEnabled: false }), true);
  assert.equal(shouldWaitForPlanOnRoute('/finance', { householdToolsEnabled: true }), true);
  assert.equal(shouldWaitForPlanOnRoute('/shopping', { householdToolsEnabled: false }), true);
  assert.equal(shouldWaitForPlanOnRoute('/shopping', { householdToolsEnabled: true }), false);
  assert.equal(shouldWaitForPlanOnRoute('/track', { householdToolsEnabled: false }), false);
  assert.equal(shouldWaitForPlanOnRoute('/itil-quiz', { householdToolsEnabled: false }), false);
  assert.equal(shouldWaitForPlanOnRoute('/', { householdToolsEnabled: false }), false);
  assert.equal(shouldWaitForPlanOnRoute('/unknown', { householdToolsEnabled: false }), false);
});

test('resolveAuthenticatedToolAccess enforces authenticated, household, and private access checks', () => {
  assert.deepEqual(resolveAuthenticatedToolAccess(null, {}), { allowed: false, deniedKind: null });

  assert.deepEqual(
    resolveAuthenticatedToolAccess(getAuthenticatedToolRoute('/track'), {}),
    { allowed: true, deniedKind: null }
  );

  assert.deepEqual(
    resolveAuthenticatedToolAccess(getAuthenticatedToolRoute('/meals'), { householdToolsEnabled: false }),
    { allowed: false, deniedKind: 'household' }
  );
  assert.deepEqual(
    resolveAuthenticatedToolAccess(getAuthenticatedToolRoute('/meals'), { householdToolsEnabled: true }),
    { allowed: true, deniedKind: null }
  );

  assert.deepEqual(
    resolveAuthenticatedToolAccess(getAuthenticatedToolRoute('/itil-quiz'), { canUseItilQuiz: false }),
    { allowed: false, deniedKind: 'private' }
  );
  assert.deepEqual(
    resolveAuthenticatedToolAccess(getAuthenticatedToolRoute('/itil-quiz'), { canUseItilQuiz: true }),
    { allowed: true, deniedKind: null }
  );

  assert.deepEqual(
    resolveAuthenticatedToolAccess(getAuthenticatedToolRoute('/finance'), { canUseFinancePlanner: false }),
    { allowed: false, deniedKind: 'private' }
  );
  assert.deepEqual(
    resolveAuthenticatedToolAccess(getAuthenticatedToolRoute('/finance'), { canUseFinancePlanner: true }),
    { allowed: true, deniedKind: null }
  );
});
