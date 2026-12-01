import assert from 'node:assert/strict';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import {
  checkMfaChallengeRequired, createAuthSessionStorage, disableTotpFactor, getMfaErrorMessage, getMfaInspectionKey, guardMfaVerificationFetch,
  isTotpCode, listVerifiedTotpFactors, startTotpEnrollment, verifyTotpCode,
} from './authMfa.js';

const session = { access_token: 'fixture-token', user: { id: 'a' } };
const client = mfa => ({ auth: { mfa, getSession: async () => ({ data: { session } }) } });
const totp = { id: 'factor-1', factor_type: 'totp', status: 'verified' };
const sdkError = Object.assign(new Error('fixture error'), { code: 'mfa_challenge_expired' });

test('checks protected assurance against the supplied live token', async () => {
  const sdk = client({ getAuthenticatorAssuranceLevel: async token => {
    assert.equal(token, session.access_token);
    return { data: { currentLevel: 'aal1', nextLevel: 'aal2' } };
  } });
  assert.deepEqual(await checkMfaChallengeRequired(sdk), {
    required: true, currentLevel: 'aal1', nextLevel: 'aal2', unavailable: false,
  });
  for (const level of ['aal1', 'aal2']) {
    sdk.auth.mfa.getAuthenticatorAssuranceLevel = async () => ({ data: { currentLevel: level, nextLevel: level } });
    assert.equal((await checkMfaChallengeRequired(sdk)).required, false);
  }
});

test('offline or signed-out callers never read assurance; Auth failure cannot pass a pending check', async () => {
  let calls = 0;
  const sdk = client({ getAuthenticatorAssuranceLevel: async () => { calls++; throw sdkError; } });
  assert.equal((await checkMfaChallengeRequired(sdk, { isOnline: false })).required, false);
  assert.equal((await checkMfaChallengeRequired(sdk, { session: null })).required, false);
  assert.equal(calls, 0);
  assert.equal((await checkMfaChallengeRequired(sdk, { session })).unavailable, true);
  assert.equal(calls, 1);
  sdk.auth.mfa.getAuthenticatorAssuranceLevel = async () => ({ data: { currentLevel: null, nextLevel: 'aal2' } });
  assert.equal((await checkMfaChallengeRequired(sdk, { session })).unavailable, true);
});

test('lists only verified TOTP and keeps factor-list errors distinct from having no factor', async () => {
  const sdk = client({ listFactors: async () => ({ data: { totp: [totp, { ...totp, status: 'unverified' }] } }) });
  assert.deepEqual(await listVerifiedTotpFactors(sdk), [totp]);
  sdk.auth.mfa.listFactors = async () => ({ error: sdkError });
  await assert.rejects(listVerifiedTotpFactors(sdk), sdkError);
});

test('enrolls TOTP, encodes SVG for image CSP, and never uses a remote QR URL', async () => {
  const svg = '<svg fill="#123456"></svg>';
  const enrollment = { id: 'factor-1', totp: { qr_code: `data:image/svg+xml;utf-8,${svg}`, secret: 'fixture', uri: 'otpauth://totp/fixture' } };
  const sdk = client({ enroll: async input => {
    assert.deepEqual(input, { factorType: 'totp', friendlyName: 'Phone' });
    return { data: enrollment };
  } });
  assert.deepEqual(await startTotpEnrollment(sdk, 'Phone'), {
    factorId: 'factor-1', qrCode: `data:image/svg+xml,${encodeURIComponent(svg)}`,
    secret: 'fixture', uri: 'otpauth://totp/fixture',
  });
  enrollment.totp.qr_code = 'https://other.example/qr.png';
  assert.equal((await startTotpEnrollment(sdk, 'Phone')).qrCode, null);
  sdk.auth.mfa.enroll = async () => ({ error: sdkError });
  await assert.rejects(startTotpEnrollment(sdk, 'Phone'), sdkError);
});

test('validates six digits, uses a fresh factor challenge and stops a stale request before verify', async () => {
  const calls = [];
  const sdk = client({
    challenge: async input => { calls.push(input); return { data: { id: 'fresh' } }; },
    verify: async input => { calls.push(input); return { data: session }; },
  });
  for (const code of ['00123', '0012345', '00123x', ' 01234', 123456, '١٢٣٤٥٦']) {
    assert.equal(isTotpCode(code), false);
    await assert.rejects(verifyTotpCode(sdk, { factorId: 'factor-1', code }), { code: 'invalid_totp_code' });
  }
  assert.equal(calls.length, 0);
  assert.equal(await verifyTotpCode(sdk, { factorId: 'factor-1', code: '001234' }), session);
  assert.deepEqual(calls, [{ factorId:'factor-1' }, { factorId:'factor-1', challengeId:'fresh', code:'001234' }]);
  let count = 0;
  await assert.rejects(verifyTotpCode(sdk, { factorId:'factor-1', code:'001234', isCurrent: () => ++count === 1 }), /changed/);
  assert.equal(calls.length, 3);
});

test('challenge, verification and unenrollment propagate errors; expired codes have safe feedback', async () => {
  const sdk = client({
    challenge: async () => ({ error: sdkError }),
    verify: async () => assert.fail('Must not verify a failed challenge'),
    unenroll: async ({ factorId }) => { assert.equal(factorId, 'factor-1'); return { error: sdkError }; },
  });
  const details = { factorId:'factor-1', code:'001234' };
  await assert.rejects(verifyTotpCode(sdk, details), sdkError);
  sdk.auth.mfa.challenge = async () => ({ data: { id: 'fresh' } });
  sdk.auth.mfa.verify = async () => ({ error: sdkError });
  await assert.rejects(verifyTotpCode(sdk, details), sdkError);
  await assert.rejects(disableTotpFactor(sdk, 'factor-1'), sdkError);
  sdk.auth.mfa.unenroll = async () => ({ error: null });
  await disableTotpFactor(sdk, 'factor-1');
  assert.match(getMfaErrorMessage(sdkError, 'fallback'), /expired/);
});

const token = (id, lineage, aal, iat = 1) => `header.${Buffer.from(JSON.stringify({ sub:id, session_id:lineage, aal, iat })).toString('base64url')}.signature`;

test('routine token refresh reuses assurance only for the same session, level and factors', () => {
  const withToken = (key, factors = [totp]) => ({ access_token:key, user: { id:'a', factors } });
  const original = getMfaInspectionKey(withToken(token('a','session-one','aal2')));
  assert.equal(original, getMfaInspectionKey(withToken(token('a','session-one','aal2',2))));
  assert.notEqual(original, getMfaInspectionKey(withToken(token('a','session-two','aal2'))));
  assert.notEqual(original, getMfaInspectionKey(withToken(token('a','session-one','aal1'))));
  assert.notEqual(original, getMfaInspectionKey(withToken(token('a','session-one','aal2'), [])));
});

test('MFA verification transport blocks a response after account switch and forwards other requests untouched', async () => {
  const expected = token('a','one','aal1');
  let stored = expected;
  const options = { headers: { Authorization: `Bearer ${expected}` } };
  const verifyUrl = 'https://example.test/auth/v1/factors/id/verify';
  const body = { user: { id:'a' } };
  let reads = 0;
  const network = async () => Response.json(body);
  const guarded = guardMfaVerificationFetch(network, () => { reads++; return stored; });
  assert.deepEqual(await (await guarded('https://example.test/rest/v1/projects')).json(), body);
  assert.equal(reads, 0);
  const stale = await guarded(verifyUrl, options);
  stored = token('b','two','aal1');
  await assert.rejects(stale.json(), /session changed/);
  assert.throws(() => guarded(verifyUrl, options), /session changed/);
  stored = token('a','one','aal1',2);
  assert.deepEqual(await (await guarded(verifyUrl, options)).json(), body);
});

test('the installed SDK and guard share the writable-storage fallback and protect replacement sessions', async () => {
  const expires_at = Math.floor(Date.now() / 1000) + 3600;
  const original = { access_token:token('a','one','aal1'), expires_at, refresh_token:'fixture-old', user:{ id:'a' } };
  const replacement = { access_token:token('b','two','aal1'), expires_at, refresh_token:'fixture-new', user:{ id:'b' } };
  const elevated = { ...original, access_token:token('a','one','aal2'), expires_in:3600 };
  const key = 'fixture-auth-storage';
  const storage = createAuthSessionStorage(key, () => ({
    getItem: () => JSON.stringify(replacement),
    setItem: () => { throw new Error('Storage quota exceeded'); },
  }));
  storage.setItem(key, JSON.stringify(original));
  let requestedVerification = false;
  let replaceOnResponse = false;
  const sdk = createClient('https://fixture.supabase.co','fixture-key', {
    auth:{
      storageKey:key, autoRefreshToken:false, detectSessionInUrl:false,
      storage,
    },
    realtime:{ transport:class UnexpectedSocket { constructor() { throw new Error('A socket was not expected'); } } },
    global:{ fetch:guardMfaVerificationFetch(async (url, options) => {
      assert.match(url,/\/auth\/v1\/factors\/factor-1\/verify$/);
      assert.equal(new Headers(options.headers).get('authorization'),`Bearer ${original.access_token}`);
      requestedVerification = true;
      if (replaceOnResponse) storage.setItem(key,JSON.stringify(replacement));
      return Response.json(elevated);
    }, () => JSON.parse(storage.getItem(key)).access_token) },
  });
  const verify = () => sdk.auth.mfa.verify({ factorId:'factor-1', challengeId:'fixture-challenge', code:'123456' });
  const success = await verify();
  assert.equal(success.error, null);
  assert.equal(success.data.access_token, elevated.access_token);
  assert.equal(JSON.parse(storage.getItem(key)).access_token, elevated.access_token);
  storage.setItem(key, JSON.stringify(original));
  replaceOnResponse = true;
  const result = await verify()
    .catch(error => ({ error }));
  assert.equal(requestedVerification,true);
  assert.ok(result.error);
  assert.deepEqual(JSON.parse(storage.getItem(key)), replacement);
});
