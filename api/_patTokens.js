import { applyApiCors, getAdminSupabase, requireAuthenticatedUser } from './_auth.js';
import { ALLOWED_PAT_SCOPE_SET, generatePersonalAccessToken } from './_patAuth.js';
import { checkRateLimit, sendRateLimitResponse } from './_rateLimit.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ACTIVE_TOKENS_PER_USER = 10;
const PUBLIC_TOKEN_COLUMNS = 'id, user_id, name, token_prefix, scopes, expires_at, last_used_at, revoked_at, created_at';

const parseJsonBody = (body) => {
  if (!body) return {};
  if (typeof body === 'object') return body;
  try {
    const parsed = JSON.parse(String(body));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return null;
  }
};

export const createPatTokensHandler = ({
  supabase = getAdminSupabase(),
  applyCors = applyApiCors,
  requireUser = requireAuthenticatedUser,
  rateLimit = checkRateLimit,
  now = () => new Date(),
} = {}) => async function handlePatTokens(req, res) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (!['GET', 'POST', 'DELETE'].includes(req.method)) {
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  const user = await requireUser(req, res);
  if (!user) return;

  const limit = await rateLimit({
    key: `pat-tokens:${user.id}:${req.method}`,
    max: req.method === 'GET' ? 60 : 20,
    windowMs: 15 * 60 * 1000,
    strictShared: true,
  });
  if (!limit.ok) {
    return sendRateLimitResponse(res, limit);
  }

  if (!supabase) {
    return res.status(500).json({ error: 'Server database is not configured.' });
  }

  if (req.method === 'GET') {
    const { data, error } = await supabase
      .from('personal_access_tokens')
      .select(PUBLIC_TOKEN_COLUMNS)
      .eq('user_id', user.id)
      .order('created_at', { ascending: false });

    if (error) {
      return res.status(500).json({ error: 'Unable to load API tokens.' });
    }
    return res.status(200).json({ ok: true, tokens: data || [] });
  }

  if (req.method === 'POST') {
    const body = parseJsonBody(req.body);
    if (!body) {
      return res.status(400).json({ error: 'Invalid JSON request body.' });
    }

    const name = String(body.name || '').trim();
    if (!name || name.length > 80) {
      return res.status(400).json({ error: 'Token name must be between 1 and 80 characters.' });
    }

    const rawScopes = Array.isArray(body.scopes) ? body.scopes : [];
    const scopes = [...new Set(rawScopes.map((scope) => String(scope || '').trim()).filter(Boolean))];
    if (scopes.length === 0 || scopes.some((scope) => !ALLOWED_PAT_SCOPE_SET.has(scope))) {
      return res.status(400).json({ error: 'Select one or more valid token scopes.' });
    }

    let expiresAt = null;
    if (body.expiresInDays !== null && body.expiresInDays !== undefined && body.expiresInDays !== '') {
      const days = Number(body.expiresInDays);
      if (!Number.isInteger(days) || days < 1 || days > 365) {
        return res.status(400).json({ error: 'Expiry must be between 1 and 365 days, or no expiry.' });
      }
      const currentNow = typeof now === 'function' ? now() : new Date(now);
      expiresAt = new Date(currentNow.getTime() + days * 24 * 60 * 60 * 1000).toISOString();
    }

    const currentNow = typeof now === 'function' ? now() : new Date(now);
    const { data: activeRows, error: countError } = await supabase
      .from('personal_access_tokens')
      .select('id, expires_at')
      .eq('user_id', user.id)
      .is('revoked_at', null);

    if (countError) {
      return res.status(500).json({ error: 'Unable to check existing API tokens.' });
    }
    const activeUnexpiredCount = (activeRows || []).filter((row) => (
      !row.expires_at || new Date(row.expires_at).getTime() > currentNow.getTime()
    )).length;
    if (activeUnexpiredCount >= MAX_ACTIVE_TOKENS_PER_USER) {
      return res.status(400).json({
        error: `You can keep up to ${MAX_ACTIVE_TOKENS_PER_USER} active tokens. Revoke an unused token first.`,
      });
    }

    const { rawToken, tokenHash, tokenPrefix } = generatePersonalAccessToken();
    const { data: created, error: insertError } = await supabase
      .from('personal_access_tokens')
      .insert({
        user_id: user.id,
        name,
        token_hash: tokenHash,
        token_prefix: tokenPrefix,
        scopes,
        expires_at: expiresAt,
      })
      .select(PUBLIC_TOKEN_COLUMNS)
      .single();

    if (insertError || !created) {
      return res.status(500).json({ error: 'Unable to create API token.' });
    }

    return res.status(201).json({
      ok: true,
      token: rawToken,
      record: created,
    });
  }

  // DELETE: revoke token by id (never returns hash).
  const body = parseJsonBody(req.body);
  const queryId = (() => {
    if (req.query?.id) return String(Array.isArray(req.query.id) ? req.query.id.at(-1) : req.query.id).trim();
    try {
      return String(new URL(req.url || '', 'http://localhost').searchParams.get('id') || '').trim();
    } catch {
      return '';
    }
  })();
  const tokenId = String(body?.id || queryId || '').trim();
  if (!UUID_PATTERN.test(tokenId)) {
    return res.status(400).json({ error: 'Valid token id is required.' });
  }

  const currentNow = typeof now === 'function' ? now() : new Date(now);
  const { data: revoked, error: revokeError } = await supabase
    .from('personal_access_tokens')
    .update({ revoked_at: currentNow.toISOString() })
    .eq('id', tokenId)
    .eq('user_id', user.id)
    .is('revoked_at', null)
    .select(PUBLIC_TOKEN_COLUMNS)
    .maybeSingle();

  if (revokeError) {
    return res.status(500).json({ error: 'Unable to revoke API token.' });
  }
  if (!revoked) {
    return res.status(404).json({ error: 'Active API token not found.' });
  }

  return res.status(200).json({ ok: true, id: revoked.id, record: revoked });
};

export default createPatTokensHandler();
