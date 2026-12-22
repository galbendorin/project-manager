import test from 'node:test';
import assert from 'node:assert/strict';

import {
  isHouseholdToolPath, loadLastProject, saveLastProject, clearLastProject,
} from './navigationState.js';

test('last project is scoped to the signed-in account and ignores unowned legacy state', t => {
  const stored = new Map([['pmworkspace:last-project:v1', JSON.stringify({ id: 'legacy' })]]);
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  globalThis.window = { localStorage: {
    getItem: key => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
    removeItem: key => stored.delete(key),
  } };
  t.after(() => {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else delete globalThis.window;
  });
  assert.equal(loadLastProject('first'), null);
  assert.equal(loadLastProject(), null);
  assert.equal(saveLastProject({ id: 'private-project' }, 'first'), true);
  assert.equal(saveLastProject({ id: 'team-project', organization_id: 'team' }, 'second'), true);
  assert.equal(loadLastProject('first').id, 'private-project');
  assert.equal(loadLastProject('second').organization_id, 'team');
  clearLastProject('second');
  assert.equal(loadLastProject('second'), null);
  assert.equal(loadLastProject('first').id, 'private-project');
});

test('isHouseholdToolPath recognizes gated household routes', () => {
  assert.equal(isHouseholdToolPath('/shopping'), true);
  assert.equal(isHouseholdToolPath('/shopping/'), true);
  assert.equal(isHouseholdToolPath('/meals'), true);
  assert.equal(isHouseholdToolPath('/baby'), true);
  assert.equal(isHouseholdToolPath('/habits'), true);
  assert.equal(isHouseholdToolPath('/weight'), true);
  assert.equal(isHouseholdToolPath('/life'), true);
});

test('isHouseholdToolPath ignores public and project workspace routes', () => {
  assert.equal(isHouseholdToolPath('/'), false);
  assert.equal(isHouseholdToolPath('/pricing'), false);
  assert.equal(isHouseholdToolPath('/track'), false);
  assert.equal(isHouseholdToolPath('/shopping-list'), false);
});
