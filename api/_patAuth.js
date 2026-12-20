import { createHash, randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { getAdminSupabase, getBearerToken } from './_auth.js';

export const PAT_PREFIX = 'pmw_pat_';
export const ALLOWED_PAT_SCOPES = Object.freeze(['projects:read', 'tasks:read', 'tasks:write']);
export const ALLOWED_PAT_SCOPE_SET = new Set(ALLOWED_PAT_SCOPES);

const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;

let cachedAuthClient = null;
const getDefaultAuthClient = () => {
  if (cachedAuthClient) return cachedAuthClient;
  if (!supabaseUrl || !supabaseAnonKey) return null;
  cachedAuthClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return cachedAuthClient;
};

export const hashPersonalAccessToken = (rawToken) => (
  createHash('sha256').update(String(rawToken || ''), 'utf8').digest('hex')
);

export const generatePersonalAccessToken = () => {
  const secret = randomBytes(32).toString('base64url');
  const rawToken = `${PAT_PREFIX}${secret}`;
  const tokenHash = hashPersonalAccessToken(rawToken);
  const tokenPrefix = rawToken.slice(0, PAT_PREFIX.length + 8);
  return { rawToken, tokenHash, tokenPrefix };
};

export const authenticateExternalRequest = async (req, {
  requiredScope = '',
  allowSupabaseJwt = false,
  supabase = getAdminSupabase(),
  authClient = getDefaultAuthClient(),
  now = () => new Date(),
} = {}) => {
  const token = getBearerToken(req);
  if (!token) {
    return { ok: false, status: 401, error: 'Authentication required.' };
  }

  if (token.startsWith(PAT_PREFIX)) {
    if (!supabase) {
      return { ok: false, status: 500, error: 'Server authentication is not configured.' };
    }
    if (token.length < 32 || token.length > 256) {
      return { ok: false, status: 401, error: 'Invalid access token.' };
    }

    const tokenHash = hashPersonalAccessToken(token);
    const { data: row, error } = await supabase
      .from('personal_access_tokens')
      .select('id, user_id, scopes, expires_at, revoked_at')
      .eq('token_hash', tokenHash)
      .maybeSingle();

    if (error) {
      return { ok: false, status: 500, error: 'Unable to verify access token.' };
    }
    if (!row || row.revoked_at) {
      return { ok: false, status: 401, error: 'Invalid or revoked access token.' };
    }

    const currentNow = typeof now === 'function' ? now() : new Date(now);
    if (row.expires_at) {
      const expiresMs = new Date(row.expires_at).getTime();
      if (!Number.isFinite(expiresMs) || expiresMs <= currentNow.getTime()) {
        return { ok: false, status: 401, error: 'Access token has expired.' };
      }
    }

    const scopes = Array.isArray(row.scopes)
      ? row.scopes.filter((scope) => ALLOWED_PAT_SCOPE_SET.has(scope))
      : [];

    if (requiredScope && !scopes.includes(requiredScope)) {
      return { ok: false, status: 403, error: `Access token is missing required scope: ${requiredScope}.` };
    }

    // Best-effort last_used_at update; never fail an authorized request if this write errors.
    try {
      await supabase
        .from('personal_access_tokens')
        .update({ last_used_at: currentNow.toISOString() })
        .eq('id', row.id);
    } catch {
      // Ignore telemetry timestamp write errors.
    }

    return {
      ok: true,
      authType: 'pat',
      userId: row.user_id,
      tokenId: row.id,
      tokenPrefix: token.slice(0, PAT_PREFIX.length + 8),
      scopes,
    };
  }

  if (allowSupabaseJwt) {
    if (!authClient) {
      return { ok: false, status: 500, error: 'Server authentication is not configured.' };
    }
    const { data, error } = await authClient.auth.getUser(token);
    if (error || !data?.user?.id) {
      return { ok: false, status: 401, error: 'Invalid or expired bearer token.' };
    }
    return {
      ok: true,
      authType: 'jwt',
      userId: data.user.id,
      tokenId: null,
      tokenPrefix: '',
      scopes: [...ALLOWED_PAT_SCOPES],
    };
  }

  return { ok: false, status: 401, error: 'Invalid access token format.' };
};
