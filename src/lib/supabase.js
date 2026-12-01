import { createClient } from '@supabase/supabase-js';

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

// Auth has already hard-deleted this user. Match the persisted session
// synchronously so a delayed deletion result cannot sign out a different user.
export function clearDeletedAuthSession(userId) {
  if (!sessionKey) return false;
  try {
    const storage = window.localStorage;
    const value = storage.getItem(sessionKey);
    if (value === null) return true;
    if (JSON.parse(value)?.user?.id !== userId) return false;
    storage.removeItem(sessionKey);
    storage.removeItem(`${sessionKey}-user`);
    storage.removeItem(`${sessionKey}-code-verifier`);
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

export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, { auth: { storageKey: sessionKey } })
  : createMissingSupabaseClient();
