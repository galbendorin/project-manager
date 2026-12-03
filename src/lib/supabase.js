import { createClient } from '@supabase/supabase-js';
import { createAuthSessionStorage, guardMfaVerificationFetch } from '../utils/authMfa';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const supabaseConfigStatus = {
  missingKeys: [
    !supabaseUrl ? 'VITE_SUPABASE_URL' : '',
    !supabaseAnonKey ? 'VITE_SUPABASE_ANON_KEY' : '',
  ].filter(Boolean),
};

export const isSupabaseConfigured = supabaseConfigStatus.missingKeys.length === 0;

const sessionKey = isSupabaseConfigured
  ? `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`
  : '';
const authSessionStorage = sessionKey ? createAuthSessionStorage(sessionKey) : null;

// Auth has already hard-deleted this user. Match the persisted session
// synchronously so a delayed deletion result cannot sign out a different user.
export function clearDeletedAuthSession(userId) {
  if (!authSessionStorage) return false;
  try {
    const value = authSessionStorage.getItem(sessionKey);
    if (value === null) return true;
    if (JSON.parse(value)?.user?.id !== userId) return false;
    authSessionStorage.removeItem(sessionKey);
    authSessionStorage.removeItem(`${sessionKey}-user`);
    authSessionStorage.removeItem(`${sessionKey}-code-verifier`);
    return true;
  } catch {
    return false;
  }
}

const createMissingSupabaseClient = () => new Proxy({}, {
  get() {
    throw new Error(`Supabase is not configured. Missing ${supabaseConfigStatus.missingKeys.join(', ')}.`);
  },
});

function createBrowserSupabase() {
  const readStoredToken = () => {
    try {
      const value = authSessionStorage.getItem(sessionKey);
      return value ? JSON.parse(value).access_token : null;
    } catch {
      return undefined;
    }
  };
  return createClient(supabaseUrl, supabaseAnonKey, {
    auth: { storageKey: sessionKey, storage: authSessionStorage },
    global: { fetch: guardMfaVerificationFetch((...args) => globalThis.fetch(...args), readStoredToken) },
  });
}

export const supabase = isSupabaseConfigured
  ? createBrowserSupabase()
  : createMissingSupabaseClient();
