import { createClient } from '@supabase/supabase-js';
import { guardMfaVerificationFetch } from '../utils/authMfa';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const supabaseConfigStatus = {
  missingKeys: [
    !supabaseUrl ? 'VITE_SUPABASE_URL' : '',
    !supabaseAnonKey ? 'VITE_SUPABASE_ANON_KEY' : '',
  ].filter(Boolean),
};

export const isSupabaseConfigured = supabaseConfigStatus.missingKeys.length === 0;

const createMissingSupabaseClient = () => new Proxy({}, {
  get() {
    throw new Error(`Supabase is not configured. Missing ${supabaseConfigStatus.missingKeys.join(', ')}.`);
  },
});

function createBrowserSupabase() {
  const storageKey = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
  const readStoredToken = () => {
    if (typeof window === 'undefined') return undefined;
    try {
      const value = window.localStorage.getItem(storageKey);
      return value ? JSON.parse(value).access_token : null;
    } catch {
      // Supabase falls back to in-memory sessions when browser storage is denied.
      return undefined;
    }
  };
  return createClient(supabaseUrl, supabaseAnonKey, {
    auth: { storageKey },
    global: { fetch: guardMfaVerificationFetch((...args) => globalThis.fetch(...args), readStoredToken) },
  });
}

export const supabase = isSupabaseConfigured
  ? createBrowserSupabase()
  : createMissingSupabaseClient();
