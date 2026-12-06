const available = { required: false, currentLevel: null, nextLevel: null, unavailable: false };
const unavailable = { ...available, unavailable: true };

export function verifiedTotpFactors(factors) {
  return Array.isArray(factors)
    ? factors.filter(factor => factor.factor_type === 'totp' && factor.status === 'verified')
    : [];
}

export function hasVerifiedMfaFactor(session) {
  return session?.user?.factors?.some(factor => factor.status === 'verified') === true;
}

function sessionClaims(session) {
  try {
    return JSON.parse(atob(session.access_token.split('.')[1].replaceAll('-', '+').replaceAll('_', '/')));
  } catch {
    return {};
  }
}

export const hasAal2Session = session => sessionClaims(session).aal === 'aal2';

export function isSessionTokenExpired(session, nowMs = Date.now(), marginMs = 30_000) {
  const { exp } = sessionClaims(session);
  return typeof exp === 'number' && Number.isFinite(exp) && exp * 1000 <= nowMs + marginMs;
}

export function sameMfaSession(left, right) {
  if (!left || !right) return false;
  if (left === right) return true;
  const a = sessionClaims({ access_token: left });
  const b = sessionClaims({ access_token: right });
  return Boolean(a.sub && a.session_id && a.sub === b.sub && a.session_id === b.session_id);
}

// Match Supabase's writable-browser-storage check. Both Auth and the
// verification guard must use the same fallback when writes are denied.
export function createAuthSessionStorage(storageKey, getStorage = () => globalThis.localStorage) {
  try {
    const storage = getStorage();
    const probe = `${storageKey}-probe`;
    storage.setItem(probe, '1');
    storage.removeItem(probe);
    return storage;
  } catch {
    const memory = new Map();
    return {
      getItem: key => memory.get(key) ?? null,
      setItem: (key, value) => { memory.set(key, value); },
      removeItem: key => { memory.delete(key); },
    };
  }
}

// GoTrue saves a successful verification response in its shared browser
// session. Reject an old response before the SDK can republish that session.
export function guardMfaVerificationFetch(fetchRequest, readStoredToken) {
  return (input, options) => {
    if (typeof input !== 'string' || !/\/auth\/v1\/factors\/[^/]+\/verify$/.test(input)) {
      return fetchRequest(input, options);
    }
    const token = new Headers(options?.headers).get('authorization')?.replace(/^Bearer /i, '');
    const assertSession = () => {
      const stored = readStoredToken();
      if (stored !== undefined && !sameMfaSession(token, stored)) throw new Error('The sign-in session changed.');
    };
    assertSession();
    return fetchRequest(input, options).then(response => {
      if (response.ok) {
        const read = response.json.bind(response);
        response.json = async () => {
          const body = await read();
          assertSession();
          return body;
        };
      }
      return response;
    });
  };
}

// Refreshes normally keep the same session ID, level and enrolled factors.
export function getMfaInspectionKey(session) {
  const { session_id: sessionId, aal } = sessionClaims(session);
  const lineage = sessionId && aal ? `${sessionId}:${aal}` : session.access_token;
  const factors = session.user.factors?.filter(factor => factor.status === 'verified').map(factor => factor.id).sort();
  return JSON.stringify([session.user.id, lineage, factors]);
}

export async function checkMfaChallengeRequired(supabaseClient, {
  session, isOnline = typeof navigator === 'undefined' || navigator.onLine !== false,
} = {}) {
  if (!isOnline) return available;
  try {
    if (session === undefined) {
      const result = await supabaseClient.auth.getSession();
      if (result.error) return unavailable;
      session = result.data?.session;
    }
    if (!session?.user?.id || !session.access_token) return available;
    // Pin the assurance lookup to the observed session, even if another
    // account becomes current while the network request is in flight.
    const { data, error } = await supabaseClient.auth.mfa.getAuthenticatorAssuranceLevel(session.access_token);
    if (error || !['aal1', 'aal2'].includes(data?.currentLevel) || !['aal1', 'aal2'].includes(data?.nextLevel)) {
      return unavailable;
    }
    const { currentLevel, nextLevel } = data;
    return { required: currentLevel === 'aal1' && nextLevel === 'aal2', currentLevel, nextLevel, unavailable: false };
  } catch {
    return unavailable;
  }
}

export async function listVerifiedTotpFactors(supabaseClient) {
  const { data, error } = await supabaseClient.auth.mfa.listFactors();
  if (error) throw error;
  if (!Array.isArray(data?.totp)) throw new Error('Authenticator devices are unavailable.');
  return verifiedTotpFactors(data.totp);
}

export async function startTotpEnrollment(supabaseClient, friendlyName) {
  const { data, error } = await supabaseClient.auth.mfa.enroll({ factorType: 'totp', friendlyName });
  if (error) throw error;
  const { qr_code: image, secret, uri } = data?.totp ?? {};
  if (!data?.id || !secret || !uri) throw new Error('Authenticator setup is unavailable.');
  // Supabase's QR generator can put an XML declaration and a comment before the SVG.
  const svg = typeof image === 'string'
    ? image.match(/^data:image\/svg\+xml;utf-8,\s*(?:<\?xml [^?]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(<svg[\s>][\s\S]*<\/svg>)\s*$/i)
    : null;
  const qrCode = svg ? `data:image/svg+xml,${encodeURIComponent(svg[1])}` : null;
  return { factorId: data.id, qrCode, secret, uri };
}

export const isTotpCode = code => typeof code === 'string' && /^[0-9]{6}$/.test(code);

export async function verifyTotpCode(supabaseClient, { factorId, code, isCurrent = () => true }) {
  if (!isTotpCode(code)) throw Object.assign(new Error('Enter the six-digit code from your authenticator app.'), { code: 'invalid_totp_code' });
  if (!factorId || !isCurrent()) throw new Error('The sign-in session changed.');
  const { data: challenge, error: challengeError } = await supabaseClient.auth.mfa.challenge({ factorId });
  if (challengeError) throw challengeError;
  if (!challenge?.id || !isCurrent()) throw new Error('The sign-in session changed.');
  const { data, error } = await supabaseClient.auth.mfa.verify({ factorId, challengeId: challenge.id, code });
  if (error) throw error;
  return data;
}

export async function disableTotpFactor(supabaseClient, factorId) {
  if (!factorId) throw new Error('Choose an authenticator device.');
  const { error } = await supabaseClient.auth.mfa.unenroll({ factorId });
  if (error) throw error;
}

export function getMfaErrorMessage(error, fallback) {
  switch (error?.code) {
    case 'invalid_totp_code':
      return 'Enter the six-digit code from your authenticator app.';
    case 'mfa_challenge_expired':
      return 'That code expired. Wait for the next code and try again.';
    case 'mfa_verification_failed':
    case 'mfa_verification_rejected':
      return 'That code didn’t match. Check your authenticator app and try again.';
    case 'mfa_totp_enroll_not_enabled':
    case 'mfa_totp_verify_not_enabled':
      return 'Authenticator apps are temporarily unavailable. Try again later.';
    default:
      return fallback;
  }
}
