import { readLocalJson, removeLocalJson, writeLocalJson } from './offlineState.js';
import { isHouseholdFeaturePath } from './featureRegistry.js';

const LAST_PATH_KEY = 'pmworkspace:last-path:v1';
const LAST_PROJECT_KEY = 'pmworkspace:last-project:v1';
const lastProjectKey = userId => `${LAST_PROJECT_KEY}:${encodeURIComponent(userId)}`;

export const isHouseholdToolPath = (path = '') => {
  return isHouseholdFeaturePath(path);
};

export const loadLastAppPath = () => readLocalJson(LAST_PATH_KEY, '/');

export const saveLastAppPath = (path) => writeLocalJson(LAST_PATH_KEY, path || '/');

export const loadLastProject = userId => userId ? readLocalJson(lastProjectKey(userId), null) : null;

export const saveLastProject = (project, userId) => {
  if (!project || !userId) return false;
  return writeLocalJson(lastProjectKey(userId), {
    id: project.id,
    user_id: project.user_id,
    organization_id: project.organization_id ?? null,
    name: project.name,
    created_at: project.created_at,
    updated_at: project.updated_at,
    isOwned: Boolean(project.isOwned),
    isShared: Boolean(project.isShared),
    project_members: Array.isArray(project.project_members) ? project.project_members : [],
  });
};

export const clearLastProject = userId => userId && removeLocalJson(lastProjectKey(userId));
