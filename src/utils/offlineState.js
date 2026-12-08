const PROJECT_SNAPSHOT_PREFIX = 'pmworkspace:offline:project:v1';
const PROJECT_HOME_PREFIX = 'pmworkspace:offline:project-home:v1';
const SHOPPING_OFFLINE_PREFIX = 'pmworkspace:shopping-offline:v1';
const TIMESHEET_OFFLINE_PREFIX = 'pmworkspace:timesheet-offline:v1';
const ITIL_QUIZ_PREFIX = 'pmworkspace:itil-foundation-quiz';
const HOUSEHOLD_ACCESS_PREFIX = 'pmworkspace:household-access:v1';
const PLAN_PROFILE_PREFIX = 'pmworkspace:plan-profile:v1';
const RECURRING_RECOVERY_PREFIX = 'pmworkspace:recurring-recovery:v1';
const OFFLINE_USER_PREFIX = 'pmworkspace:offline-user:v1';
const ACTIVE_OFFLINE_USER_KEY = 'pmworkspace:offline-user-active:v1';
const NAVIGATION_CACHE_KEYS = new Set([
  'pmworkspace:last-path:v1',
  'pmworkspace:last-project:v1',
  ACTIVE_OFFLINE_USER_KEY,
]);
const OFFLINE_DB_NAME = 'pmworkspace-offline';
const OFFLINE_STORE_NAME = 'keyval';
const OFFLINE_STORAGE_TIMEOUT_MS = 1500;

const safeWindow = () => (typeof window !== 'undefined' ? window : null);
let openDbPromise = null;
const cleanupEpochs = new Map();
const cleanupEpochForKey = key => {
  let epoch = 0;
  for (const [userId, version] of cleanupEpochs) {
    if (shouldClearUserOfflineKey(key, userId)) epoch += version;
  }
  return epoch;
};

const getBrowserStorage = (name) => {
  try {
    return safeWindow()?.[name] || null;
  } catch {
    return null;
  }
};

const writeLocalStorageOnly = (key, value) => {
  const storage = getBrowserStorage('localStorage');
  if (!storage) return false;

  try {
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
};

const removeLocalStorageOnly = (key) => {
  const storage = getBrowserStorage('localStorage');
  if (!storage) return false;

  try {
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
};

const openOfflineDb = async () => {
  const indexedDb = getBrowserStorage('indexedDB');
  if (!indexedDb) return null;
  if (openDbPromise) return openDbPromise;

  const pendingOpen = new Promise((resolve) => {
    let settled = false;
    const finish = (db) => {
      if (settled) {
        // A timed-out open can still succeed later. Do not leak its connection.
        db?.close();
        return;
      }
      settled = true;
      clearTimeout(timeoutId);
      resolve(db);
    };
    const timeoutId = setTimeout(() => finish(null), OFFLINE_STORAGE_TIMEOUT_MS);

    try {
      const request = indexedDb.open(OFFLINE_DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(OFFLINE_STORE_NAME)) {
          db.createObjectStore(OFFLINE_STORE_NAME);
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        const forgetConnection = () => {
          if (openDbPromise === pendingOpen) openDbPromise = null;
        };
        db.onversionchange = () => {
          forgetConnection();
          db.close();
        };
        db.onclose = forgetConnection;
        finish(db);
      };
      request.onerror = () => finish(null);
      request.onblocked = () => finish(null);
    } catch {
      finish(null);
    }
  });
  openDbPromise = pendingOpen;
  const db = await pendingOpen;
  if (!db && openDbPromise === pendingOpen) openDbPromise = null;
  return db;
};

const runOfflineTransaction = async (mode, operation, fallback, getResult = (request) => request.result) => {
  const db = await openOfflineDb();
  if (!db) return fallback;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      resolve(value);
    };
    const timeoutId = setTimeout(() => finish(fallback), OFFLINE_STORAGE_TIMEOUT_MS);
    try {
      const transaction = db.transaction(OFFLINE_STORE_NAME, mode);
      const request = operation(transaction.objectStore(OFFLINE_STORE_NAME));
      transaction.oncomplete = () => finish(getResult(request));
      transaction.onabort = () => finish(fallback);
      transaction.onerror = () => finish(fallback);
      request.onerror = () => finish(fallback);
    } catch {
      // Safari can close an idle database while the app is suspended. Reopen it
      // on the next attempt instead of retaining a permanently unusable handle.
      openDbPromise = null;
      finish(fallback);
    }
    // A slow write may still commit after the deadline. Leave it intact: queued
    // offline changes must not be discarded to unblock startup or sign-out.
  });
};

const readIndexedDbJson = (key) => (
  runOfflineTransaction('readonly', (store) => store.get(key), undefined)
);

const writeIndexedDbJson = (key, value) => (
  runOfflineTransaction('readwrite', (store) => store.put(value, key), false, () => true)
);

const removeIndexedDbJson = (key) => (
  runOfflineTransaction('readwrite', (store) => store.delete(key), false, () => true)
);

export const readLocalJson = (key, fallback) => {
  const storage = getBrowserStorage('localStorage');
  if (!storage) return fallback;

  try {
    const raw = storage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
};

export const writeLocalJson = (key, value) => {
  const didWriteLocal = writeLocalStorageOnly(key, value);
  void writeIndexedDbJson(key, value);
  return didWriteLocal;
};

export const removeLocalJson = (key) => {
  const didRemoveLocal = removeLocalStorageOnly(key);
  void removeIndexedDbJson(key);
  return didRemoveLocal;
};

export const readOfflineJson = async (key, fallback, { hydrateLocal = true } = {}) => {
  const cleanupEpoch = cleanupEpochForKey(key);
  const localValue = readLocalJson(key, undefined);
  const indexedValue = await readIndexedDbJson(key);

  // A read begun before sign-out cannot revive data cleared by that sign-out.
  // A new session's synchronous write, if present, is the current value.
  if (cleanupEpochForKey(key) !== cleanupEpoch) return readLocalJson(key, fallback);

  if (typeof indexedValue !== 'undefined') {
    if (hydrateLocal && typeof localValue === 'undefined' && typeof readLocalJson(key, undefined) === 'undefined') {
      writeLocalStorageOnly(key, indexedValue);
    }
    return indexedValue;
  }

  return typeof localValue === 'undefined' ? fallback : localValue;
};

export const createOfflineTempId = (prefix = 'offline') => {
  const randomPart = (
    typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`
  );

  return `${prefix}-${randomPart}`;
};

export const isOfflineTempId = (value = '') => String(value || '').startsWith('offline-');

export const buildProjectSnapshotKey = (projectId, userId = 'anon') => (
  `${PROJECT_SNAPSHOT_PREFIX}:${userId}:${projectId}`
);

const projectHomeKey = userId => `${PROJECT_HOME_PREFIX}:${encodeURIComponent(userId)}`;
const isOwnedPersonalProject = (project, userId) => (
  Boolean(project?.id && project.user_id === userId && !project.organization_id)
);

export const saveOfflineProjectHome = (userId, projects) => {
  if (!userId) return;
  const summaries = projects.filter(project => isOwnedPersonalProject(project, userId))
    .map(({ id, user_id, name, is_demo, created_at, updated_at }) => ({
      id, user_id, name, is_demo, created_at, updated_at, organization_id: null,
    }));
  writeLocalJson(projectHomeKey(userId), summaries);
};

export const loadOfflineProjectHome = async (userId) => {
  if (!userId) return [];
  const summaries = await readOfflineJson(projectHomeKey(userId), []);
  if (!Array.isArray(summaries) || !summaries.length) return [];

  const keys = new Set(await runOfflineTransaction('readonly', store => store.getAllKeys(), []));
  return summaries.filter(project => {
    if (!isOwnedPersonalProject(project, userId)) return false;
    const key = buildProjectSnapshotKey(project.id, userId);
    return keys.has(key) || Boolean(readLocalJson(key, null));
  });
};

export const buildHouseholdAccessKey = (userId = 'anon') => (
  `${HOUSEHOLD_ACCESS_PREFIX}:${userId}`
);

export const buildRecurringRecoveryKey = (userId = 'anon') => (
  `${RECURRING_RECOVERY_PREFIX}:${userId}`
);

export const buildOfflineUserKey = (userId = 'anon') => (
  `${OFFLINE_USER_PREFIX}:${userId}`
);

const normalizeOfflineUser = (user) => {
  const id = String(user?.id || '').trim();
  if (!id) return null;

  const fullName = String(user?.user_metadata?.full_name || '').trim();
  return {
    id,
    email: String(user?.email || '').trim(),
    user_metadata: fullName ? { full_name: fullName } : {},
    isOfflineFallback: true,
  };
};

export const loadCachedOfflineUser = () => {
  const activeUserId = String(readLocalJson(ACTIVE_OFFLINE_USER_KEY, '') || '').trim();
  if (!activeUserId) return null;

  return normalizeOfflineUser(readLocalJson(buildOfflineUserKey(activeUserId), null));
};

export const saveCachedOfflineUser = (user) => {
  const normalizedUser = normalizeOfflineUser(user);
  if (!normalizedUser) return false;

  const savedUser = writeLocalJson(buildOfflineUserKey(normalizedUser.id), normalizedUser);
  const savedPointer = writeLocalJson(ACTIVE_OFFLINE_USER_KEY, normalizedUser.id);
  return savedUser && savedPointer;
};

export const clearCachedOfflineUser = (userId) => {
  const normalizedUserId = String(userId || '').trim();
  if (normalizedUserId) {
    removeLocalJson(buildOfflineUserKey(normalizedUserId));
  }
  const activeUserId = readLocalJson(ACTIVE_OFFLINE_USER_KEY, '');
  if (!normalizedUserId || activeUserId === normalizedUserId) {
    removeLocalJson(ACTIVE_OFFLINE_USER_KEY);
  }
};

export const loadCachedHouseholdAccess = (userId) => (
  readLocalJson(buildHouseholdAccessKey(userId), false) === true
);

export const saveCachedHouseholdAccess = (userId, enabled = true) => (
  writeLocalJson(buildHouseholdAccessKey(userId), enabled === true)
);

export const buildCachedPlanProfileKey = (userId = 'anon') => (
  `${PLAN_PROFILE_PREFIX}:${userId}`
);

const normalizeCachedPlanProfile = (profile, expectedUserId) => {
  const userId = String(expectedUserId || '').trim();
  if (!userId || !profile || typeof profile !== 'object' || Array.isArray(profile)) return null;
  if (profile.id && String(profile.id).trim() !== userId) return null;

  return {
    id: userId,
    plan: profile.plan ?? null,
    subscription_status: profile.subscription_status ?? null,
    trial_start: profile.trial_start ?? null,
    trial_ends: profile.trial_ends ?? null,
    current_period_end: profile.current_period_end ?? null,
    cancel_at_period_end: profile.cancel_at_period_end === true,
    is_admin: profile.is_admin === true,
    is_platform_admin: profile.is_platform_admin === true,
    household_tools_enabled: profile.household_tools_enabled === true,
    platform_ai_enabled: profile.platform_ai_enabled === true,
    ai_reports_used: Number.isFinite(Number(profile.ai_reports_used)) ? Number(profile.ai_reports_used) : 0,
    ai_reports_reset_at: profile.ai_reports_reset_at ?? null,
  };
};

export const loadCachedPlanProfile = (userId) => (
  normalizeCachedPlanProfile(readLocalJson(buildCachedPlanProfileKey(userId), null), userId)
);

export const readCachedPlanProfile = async (userId) => (
  normalizeCachedPlanProfile(await readOfflineJson(buildCachedPlanProfileKey(userId), null), userId)
);

export const saveCachedPlanProfile = (userId, profile) => {
  const normalized = normalizeCachedPlanProfile(profile, userId);
  if (!normalized) return false;
  return writeLocalJson(buildCachedPlanProfileKey(userId), normalized);
};

const SHOPPING_INPUT_BATCH_PREFIX = 'pmworkspace:shopping-input-batch:v1:';
const SHOPPING_TYPED_DRAFT_PREFIX = 'pmworkspace:shopping-typed-draft:v2:';
const SHOPPING_LEGACY_DRAFT_PREFIX = 'pmworkspace:shopping-draft:v1:';
const NEW_RECIPE_DRAFT_STORAGE_KEY = 'pmworkspace.mealPlanner.newRecipeDraft.v1';

export const buildNewRecipeDraftStorageKey = (userId = '') => {
  const normalizedUserId = String(userId || '').trim();
  if (!normalizedUserId) return null;
  return `${NEW_RECIPE_DRAFT_STORAGE_KEY}:${encodeURIComponent(normalizedUserId)}`;
};

export const shouldClearUserOfflineKey = (key, userId) => {
  const normalizedKey = String(key || '');
  const normalizedUserId = String(userId || '').trim();
  if (!normalizedUserId) return false;
  if (NAVIGATION_CACHE_KEYS.has(normalizedKey) || normalizedKey === NEW_RECIPE_DRAFT_STORAGE_KEY) {
    return true;
  }

  const encodedUserId = encodeURIComponent(normalizedUserId);
  return normalizedKey.startsWith(`${PROJECT_SNAPSHOT_PREFIX}:${normalizedUserId}:`)
    || normalizedKey === projectHomeKey(normalizedUserId)
    || normalizedKey === `pmworkspace:last-project:v1:${encodedUserId}`
    || normalizedKey === `${SHOPPING_OFFLINE_PREFIX}:${normalizedUserId}`
    || normalizedKey === `${TIMESHEET_OFFLINE_PREFIX}:${normalizedUserId}`
    || normalizedKey.startsWith(`${ITIL_QUIZ_PREFIX}:${normalizedUserId}:`)
    || normalizedKey === buildOfflineUserKey(normalizedUserId)
    || normalizedKey === buildHouseholdAccessKey(normalizedUserId)
    || normalizedKey === buildCachedPlanProfileKey(normalizedUserId)
    || normalizedKey === buildRecurringRecoveryKey(normalizedUserId)
    || normalizedKey === `pmworkspace:todo-matrix-focus:v1:${normalizedUserId}`
    || normalizedKey === `pmworkspace:todo-matrix-layout:v1:${normalizedUserId}`
    || normalizedKey.startsWith(`${SHOPPING_INPUT_BATCH_PREFIX}${encodedUserId}:`)
    || normalizedKey.startsWith(`${SHOPPING_INPUT_BATCH_PREFIX}${normalizedUserId}:`)
    || normalizedKey.startsWith(`${SHOPPING_TYPED_DRAFT_PREFIX}${encodedUserId}:`)
    || normalizedKey.startsWith(`${SHOPPING_TYPED_DRAFT_PREFIX}${normalizedUserId}:`)
    || normalizedKey === `${SHOPPING_LEGACY_DRAFT_PREFIX}${normalizedUserId}`
    || normalizedKey === `${SHOPPING_LEGACY_DRAFT_PREFIX}${encodedUserId}`
    || normalizedKey === `${NEW_RECIPE_DRAFT_STORAGE_KEY}:${normalizedUserId}`
    || normalizedKey === `${NEW_RECIPE_DRAFT_STORAGE_KEY}:${encodedUserId}`;
};

const listStorageKeys = (storageName) => {
  const storage = getBrowserStorage(storageName);
  if (!storage) return [];

  try {
    return Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter(Boolean);
  } catch {
    return [];
  }
};

export const clearOfflineDataForUser = async (userId) => {
  const normalizedUserId = String(userId || '').trim();
  if (!normalizedUserId) return [];
  cleanupEpochs.set(normalizedUserId, (cleanupEpochs.get(normalizedUserId) || 0) + 1);

  const activeUserId = readLocalJson(ACTIVE_OFFLINE_USER_KEY, '');
  const clearNavigation = !activeUserId || activeUserId === normalizedUserId;
  const belongsToLeavingUser = key => shouldClearUserOfflineKey(key, normalizedUserId)
    && ((!NAVIGATION_CACHE_KEYS.has(String(key)) && String(key) !== NEW_RECIPE_DRAFT_STORAGE_KEY) || clearNavigation);
  // Remove the leaving session's local and session state before yielding. A replacement
  // sign-in can then write its own identity, navigation and queue safely.
  const localKeys = listStorageKeys('localStorage').filter(belongsToLeavingUser);
  localKeys.forEach(removeLocalStorageOnly);
  const sessionStorage = getBrowserStorage('sessionStorage');
  const sessionKeys = listStorageKeys('sessionStorage').filter(belongsToLeavingUser);
  sessionKeys.forEach((key) => {
    try {
      sessionStorage?.removeItem(key);
    } catch {
      // Ignore restricted sessionStorage failures.
    }
  });
  // Scan and delete in one transaction, queued before subsequent writes. A
  // separate async scan followed by deletes could erase the new session's data.
  const indexedKeys = await runOfflineTransaction('readwrite', store => {
    const request = store.getAllKeys();
    request.onsuccess = () => {
      request.result.filter(belongsToLeavingUser).forEach(key => store.delete(key));
    };
    return request;
  }, [], request => request.result.filter(belongsToLeavingUser).map(String));
  return [...new Set([...localKeys, ...sessionKeys, ...indexedKeys])];
};
