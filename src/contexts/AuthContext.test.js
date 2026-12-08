import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { IDBFactory } from 'fake-indexeddb';
import { startAuthBootstrap } from '../utils/authBootstrap.js';
import * as authMfa from '../utils/authMfa.js';
import { createShoppingDraftOwner } from '../utils/shoppingDraftOwner.js';
import { createShoppingCreateJournal } from '../utils/shoppingCreateJournal.js';
import { createTaskCompletionSession } from '../utils/taskCompletionSession.js';

const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const tick = () => new Promise(setImmediate);
const value = { text: 'Private grocery', items: [{ title: 'Private grocery', operationId: 'stable-id' }] };

// Execute the actual AuthProvider and bootstrap; replace only JSX rendering
// with its context value. Slot/effect scheduling lets tests emit several auth
// events before React's next render, and hold sign-out/cleanup completions.
async function fixture(t, { offline = false, enabled = true, flag = { value: enabled ? 'true' : 'false' }, cached = null, mfa = {}, initialHash = '' } = {}) {
  const slots = [], effects = []; let cursor = 0, listener, mounted = true, cachedUser = cached;
  const initial = deferred(), signOut = deferred(), cleanup = deferred(), journals = [];
  const indexedDB = new IDBFactory(); let delayCleanup = false;
  const navigator = { onLine: !offline };
  const window = Object.assign(new EventTarget(), {
    location: { search: '', hash: initialHash, href: 'https://pmworkspace.example/' + initialHash }, history: { replaceState() {} },
  });
  const same = (a, b) => a && b && a.length === b.length && a.every((item, index) => Object.is(item, b[index]));
  const hooks = {
    createContext: () => ({}), useContext: () => ({}),
    useRef: initial => { const index = cursor++; return slots[index] ||= { current: initial }; },
    useState: initial => {
      const index = cursor++;
      if (!slots[index]) slots[index] = { value: typeof initial === 'function' ? initial() : initial,
        set: value => { slots[index].value = typeof value === 'function' ? value(slots[index].value) : value; } };
      return [slots[index].value, slots[index].set];
    },
    useCallback: (callback, deps) => {
      const index = cursor++;
      if (!slots[index] || !same(slots[index].deps, deps)) slots[index] = { value: callback, deps };
      return slots[index].value;
    },
    useEffect: (effect, deps) => {
      const index = cursor++;
      if (!slots[index] || !same(slots[index].deps, deps)) effects.push(() => {
        slots[index]?.cleanup?.(); slots[index] = { deps, effect, cleanup: effect() };
      });
    },
  };
  const auth = { getSession: () => initial.promise,
    onAuthStateChange: callback => { listener = callback; return { data: { subscription: { unsubscribe() {} } } }; },
    signOut: () => signOut.promise, mfa };
  const source = (await readFile(new URL('./AuthContext.jsx', import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*?from ['"][^'"]+['"];\n/gm, '')
    .replace(/export const /g, 'const ')
    .replace('import.meta.env.VITE_SHOPPING_DURABLE_CREATES', JSON.stringify(flag.value) ?? 'undefined')
    .replace(/return \(\s*<AuthContext.Provider[\s\S]*?<\/AuthContext.Provider>\s*\);/, 'return value;');
  const renderProvider = vm.runInNewContext(`${source}\nAuthProvider`, { ...hooks, ...authMfa, navigator, window,
    URL, URLSearchParams, setTimeout, clearTimeout, console: { warn() {} }, startAuthBootstrap, supabase: { auth },
    createTaskCompletionSession,
    TaskCompletionSessionContext: { Provider: ({ children }) => children },
    createShoppingDraftOwner: args => createShoppingDraftOwner({ ...args, createJournal: options => {
      const journal = createShoppingCreateJournal({ ...options, indexedDB }); journals.push(journal); return journal;
    } }),
    loadCachedOfflineUser: () => cachedUser, saveCachedOfflineUser: user => { cachedUser = user; },
    clearCachedOfflineUser: userId => { if (cachedUser?.id === userId) cachedUser = null; },
    clearAiSettings() {}, clearOfflineDataForUser: () => delayCleanup ? cleanup.promise : Promise.resolve(),
    clearDeletedAuthSession: () => true, publishAccountDeletion() {},
    clearDeletedAccountShoppingJournal: async () => {},
  });
  const render = () => { cursor = 0; const result = renderProvider({ children: null }); effects.splice(0).forEach(effect => effect()); return result; };
  const close = () => { if (mounted) { mounted = false; slots.forEach(slot => slot.cleanup?.()); } };
  t.after(close);
  return { render, close, journals, initial, signOut, cleanup, auth,
    clearHash: () => { window.location.hash = ''; },
    emit: (event, user = null, accessToken) => listener(event, user ? { user, access_token: accessToken } : null),
    setOnline: value => { navigator.onLine = value; window.dispatchEvent(new Event(value ? 'online' : 'offline')); },
    holdCleanup: () => { delayCleanup = true; },
    replayEffects: () => {
      const active = slots.filter(slot => slot.effect);
      active.forEach(slot => slot.cleanup?.()); active.forEach(slot => { slot.cleanup = slot.effect(); });
    },
  };
}

test('default rollout acquires a draft writer only after accepting the owner', async t => {
  const f = await fixture(t, { flag: { value: undefined } });
  assert.equal(f.render().shoppingDraftScope, null);
  assert.equal(f.journals.length, 0);
  f.initial.resolve({ data: { session: { user: { id: 'a' } } } }); await tick();
  const scope = f.render().shoppingDraftScope;
  assert.equal(scope.enabled, true);
  const runtime = scope.acquire();
  const lease = runtime.registry.attach({ userId: 'a', projectId: 'p' });
  lease.edit(value); await lease.flush();
  assert.equal(f.journals.length, 1);
});

test('unexpected rollout flag keeps the writer disabled', async t => {
  const f = await fixture(t, { flag: { value: 'invalid' } });
  f.render();
  f.initial.resolve({ data: { session: { user: { id: 'a' } } } }); await tick();
  const scope = f.render().shoppingDraftScope;
  assert.equal(scope.enabled, false);
  assert.throws(() => scope.acquire(), { code: 'JOURNAL_DRAFT_DISABLED' });
  assert.equal(f.journals.length, 0);
});

test('AuthProvider keeps online cached identity unavailable until bootstrap accepts it; flag OFF opens no journal', async t => {
  const f = await fixture(t, { enabled: false, cached: { id: 'cached' } });
  assert.equal(f.render().user, null); assert.equal(f.render().shoppingDraftScope, null);
  f.initial.resolve({ data: { session: { user: { id: 'a' } } } }); await tick();
  const context = f.render(); assert.equal(context.user.id, 'a'); assert.equal(context.shoppingDraftScope.enabled, false);
  assert.throws(() => context.shoppingDraftScope.acquire(), { code: 'JOURNAL_DRAFT_DISABLED' }); assert.equal(f.journals.length, 0);
});

test('offline startup and null-session fallback preserve the accepted cached owner and draft', async t => {
  const f = await fixture(t, { offline: true, cached: { id: 'a' } });
  const scope = f.render().shoppingDraftScope, runtime = scope.acquire();
  const lease = runtime.registry.attach({ userId: 'a', projectId: 'p' }); lease.edit(value); await lease.flush();
  f.initial.resolve({ data: { session: null } }); await tick();
  assert.equal(f.render().shoppingDraftScope, scope);
  f.emit('TOKEN_REFRESHED'); assert.equal(f.render().shoppingDraftScope, scope);
  assert.equal(lease.snapshot().value.text, value.text); assert.equal(f.journals.length, 1);
});

test('same-user refresh preserves authority; SIGNED_OUT then same-user SIGNED_IN before render revokes old scope', async t => {
  const f = await fixture(t); f.render(); f.emit('SIGNED_IN', { id: 'a' }); const scope = f.render().shoppingDraftScope;
  const runtime = scope.acquire(); const lease = runtime.registry.attach({ userId: 'a', projectId: 'p' });
  lease.edit(value); await lease.flush(); f.emit('TOKEN_REFRESHED', { id: 'a' });
  assert.equal(f.render().shoppingDraftScope, scope);
  f.emit('SIGNED_OUT'); f.emit('SIGNED_IN', { id: 'a' });
  assert.throws(() => scope.acquire(), { code: 'JOURNAL_OWNER_CHANGED' });
  assert.throws(() => lease.snapshot(), { code: 'JOURNAL_OWNER_CHANGED' });
  await assert.rejects(runtime.repository.list('p'), { code: 'JOURNAL_OWNER_CHANGED' });
  const fresh = f.render().shoppingDraftScope; assert.notEqual(fresh, scope); assert.equal(fresh.userId, 'a');
});

test('account switch closes old writer immediately, before React renders the replacement account', async t => {
  const f = await fixture(t); f.render(); f.emit('SIGNED_IN', { id: 'a' }); const scope = f.render().shoppingDraftScope;
  const runtime = scope.acquire(); f.emit('SIGNED_IN', { id: 'b' });
  assert.throws(() => scope.acquire(), { code: 'JOURNAL_OWNER_CHANGED' });
  await assert.rejects(runtime.repository.list('p'), { code: 'JOURNAL_OWNER_CHANGED' });
  assert.equal(f.render().shoppingDraftScope.userId, 'b');
});

test('effect cleanup/replay publishes a fresh offline capability and unmount closes both registry and journal', async t => {
  const f = await fixture(t, { offline: true, cached: { id: 'a' } }); const scope = f.render().shoppingDraftScope;
  const runtime = scope.acquire(); f.replayEffects();
  assert.throws(() => scope.acquire(), { code: 'JOURNAL_OWNER_CHANGED' });
  const next = f.render().shoppingDraftScope; assert.notEqual(next, scope); next.acquire(); f.close();
  assert.throws(() => next.acquire(), { code: 'JOURNAL_OWNER_CHANGED' });
  await assert.rejects(runtime.repository.list('p'), { code: 'JOURNAL_OWNER_CHANGED' });
});

for (const passwordRecovery of [false, true]) {
  test(`successful ${passwordRecovery ? 'recovery ' : ''}sign-out without an auth event revokes before async cleanup`, async t => {
    const f = await fixture(t); f.render(); f.emit('SIGNED_IN', { id: 'a' }); const context = f.render();
    const scope = context.shoppingDraftScope; scope.acquire(); f.holdCleanup();
    const leaving = passwordRecovery ? context.clearPasswordRecovery({ signOutSession: true }) : context.signOut();
    f.signOut.resolve({ error: null }); await tick();
    assert.throws(() => scope.acquire(), { code: 'JOURNAL_OWNER_CHANGED' });
    f.emit('SIGNED_IN', { id: 'b' }); const next = f.render().shoppingDraftScope;
    f.cleanup.resolve(); await leaving;
    assert.equal(f.render().user.id, 'b'); assert.equal(f.render().shoppingDraftScope, next);
  });
}

for (const passwordRecovery of [false, true]) {
  test(`a delayed old ${passwordRecovery ? 'recovery ' : ''}sign-out response cannot close a new same-account lineage`, async t => {
    const f = await fixture(t); f.render(); f.emit('SIGNED_IN', { id: 'a' }); const context = f.render();
    const leaving = passwordRecovery ? context.clearPasswordRecovery({ signOutSession: true }) : context.signOut();
    f.emit('SIGNED_OUT'); f.emit('SIGNED_IN', { id: 'a' });
    const next = f.render().shoppingDraftScope; f.signOut.resolve({ error: null }); await leaving;
    assert.equal(f.render().shoppingDraftScope, next); next.acquire();
  });
}

test('failed sign-out keeps the current draft authority and input', async t => {
  const f = await fixture(t); f.render(); f.emit('SIGNED_IN', { id: 'a' }); const context = f.render();
  const runtime = context.shoppingDraftScope.acquire(); const lease = runtime.registry.attach({ userId: 'a', projectId: 'p' });
  lease.edit(value); await lease.flush(); const leaving = context.signOut();
  f.signOut.resolve({ error: new Error('Offline') }); await leaving;
  assert.equal(f.render().shoppingDraftScope, context.shoppingDraftScope); assert.equal(lease.snapshot().value.text, value.text);
});

const factor = { id: 'totp-a', factor_type: 'totp', status: 'verified' };
const protectedUser = { id: 'a', factors: [factor] };
const assurance = (currentLevel, nextLevel = currentLevel) => ({ data: { currentLevel, nextLevel } });
const jwt = (sessionId, aal, iat = 1) =>
  `header.${Buffer.from(JSON.stringify({ sub:'a', session_id:sessionId, aal, iat })).toString('base64url')}.signature`;

test('a live account without a verified factor is published synchronously with zero assurance lookups', async t => {
  let checks = 0;
  const f = await fixture(t, { mfa: { getAuthenticatorAssuranceLevel: async () => { checks++; return assurance('aal1'); } } });
  f.render();
  f.emit('SIGNED_IN', { id:'a', factors:[{ ...factor, status:'unverified' }] }, 'token-a');
  assert.equal(f.render().user.id, 'a');
  assert.equal(f.render().mfaChecking, false);
  assert.equal(f.render().shoppingDraftScope.userId, 'a');
  await tick();
  assert.equal(checks, 0);
});

test('protected bootstrap withholds user and draft capability until the verified session passes assurance', async t => {
  const first = deferred(), elevated = deferred(), tokens = [];
  const f = await fixture(t, { mfa: {
    getAuthenticatorAssuranceLevel: token => { tokens.push(token); return token === 'aal1-token' ? first.promise : elevated.promise; },
  } });
  f.render();
  f.initial.resolve({ data: { session: { user:protectedUser, access_token:'aal1-token' } } });
  await tick();
  assert.equal(f.render().mfaChecking, true);
  assert.equal(f.render().user, null);
  assert.equal(f.render().shoppingDraftScope, null);
  first.resolve(assurance('aal1','aal2'));
  await tick();
  assert.equal(f.render().mfaChallengeRequired, true);
  assert.equal(f.render().mfaFactors[0].id, factor.id);
  f.emit('SIGNED_IN', protectedUser, 'aal1-token');
  await tick();
  assert.deepEqual(tokens, ['aal1-token']);

  f.auth.mfa.challenge = async () => ({ data: { id:'challenge-a' } });
  f.auth.mfa.verify = async () => {
    f.emit('MFA_CHALLENGE_VERIFIED', protectedUser, 'aal2-token');
    return { data:{ user:protectedUser, access_token:'aal2-token' } };
  };
  await f.render().completeMfaChallenge(factor.id,'001234');
  assert.equal(f.render().shoppingDraftScope, null);
  elevated.resolve(assurance('aal2'));
  await tick();
  assert.equal(f.render().user.id, 'a');
  assert.equal(f.render().mfaChallengeRequired, false);
  assert.equal(f.render().shoppingDraftScope.userId, 'a');
  assert.deepEqual(tokens, ['aal1-token','aal2-token']);
});

test('an MFA lookup from the former account cannot publish it after replacement sign-in', async t => {
  const reply = deferred();
  const f = await fixture(t, { mfa:{ getAuthenticatorAssuranceLevel: () => reply.promise } });
  f.render();
  f.emit('SIGNED_IN', protectedUser, 'token-a');
  await tick();
  f.emit('SIGNED_IN', { id:'b' }, 'token-b');
  const replacement = f.render().shoppingDraftScope;
  reply.resolve(assurance('aal2'));
  f.emit('MFA_CHALLENGE_VERIFIED', protectedUser, 'obsolete-token');
  await tick();
  assert.equal(f.render().user.id, 'b');
  assert.equal(f.render().shoppingDraftScope, replacement);
});

test('account deletion clears the pending MFA challenge and cannot restore the deleted account', async t => {
  const reply = deferred();
  const f = await fixture(t, { mfa: { getAuthenticatorAssuranceLevel: () => reply.promise } });
  f.render();
  f.emit('SIGNED_IN', protectedUser, 'deleted-token');
  await tick();
  assert.equal(f.render().mfaChecking, true);
  f.render().finishAccountDeletion('a', 'fixture-reference');
  reply.resolve(assurance('aal2'));
  f.emit('MFA_CHALLENGE_VERIFIED', protectedUser, 'deleted-elevated-token');
  await tick();
  assert.equal(f.render().mfaChecking, false);
  assert.equal(f.render().mfaChallengeRequired, false);
  assert.equal(f.render().user, null);
  assert.equal(f.render().shoppingDraftScope, null);
  assert.equal(f.render().accountDeletionNotice.reference, 'fixture-reference');
});

test('an unavailable check keeps online workspace closed and explicit retry can recover', async t => {
  let fail = true;
  const f = await fixture(t, { mfa:{ getAuthenticatorAssuranceLevel: async () => fail ? { error:new Error('offline') } : assurance('aal1','aal2') } });
  f.render();
  f.emit('SIGNED_IN', protectedUser, 'token-a');
  await tick();
  assert.equal(f.render().mfaUnavailable, true);
  assert.equal(f.render().user, null);
  fail = false;
  f.render().refreshMfaState();
  await tick();
  assert.equal(f.render().mfaChallengeRequired, true);
  assert.equal(f.render().mfaUnavailable, false);
});

test('offline cached access skips the network, then reconnect checks the live MFA session', async t => {
  const tokens = [];
  const f = await fixture(t, { offline:true, cached:{ id:'a' }, mfa:{
    getAuthenticatorAssuranceLevel: async token => { tokens.push(token); return assurance('aal1','aal2'); },
  } });
  const cachedScope = f.render().shoppingDraftScope;
  f.initial.resolve({ data: { session:{ user:protectedUser, access_token:'token-a' } } });
  await tick();
  assert.deepEqual(tokens, []);
  assert.equal(f.render().shoppingDraftScope, cachedScope);
  f.setOnline(true);
  await tick();
  assert.equal(f.render().mfaChallengeRequired, true);
  assert.equal(f.render().user, null);
  assert.throws(() => cachedScope.acquire(), /JOURNAL_OWNER_CHANGED/);
  f.setOnline(false);
  assert.equal(f.render().user.id, 'a');
  assert.equal(f.render().mfaChallengeRequired, false);
  assert.deepEqual(tokens, ['token-a']);
});

test('an unverified new identity never replaces a different cached owner when going offline', async t => {
  const f = await fixture(t, { cached:{ id:'cached' }, mfa:{ getAuthenticatorAssuranceLevel: async () => assurance('aal1','aal2') } });
  f.render();
  f.emit('SIGNED_IN', protectedUser, 'token-a');
  await tick();
  f.setOnline(false);
  assert.equal(f.render().user, null);
  assert.equal(f.render().mfaChallengeRequired, false);
  assert.equal(f.render().shoppingDraftScope, null);
});

test('password recovery for a protected account verifies MFA before allowing reset without opening workspace', async t => {
  const tokens = [];
  const f = await fixture(t, { mfa: { getAuthenticatorAssuranceLevel: async token => {
    tokens.push(token);
    return token === 'recovery-token' ? assurance('aal1', 'aal2') : assurance('aal2');
  } } });
  f.render();
  f.emit('PASSWORD_RECOVERY', protectedUser, 'recovery-token');
  assert.equal(f.render().isPasswordRecovery, true);
  assert.equal(f.render().mfaChecking, true);
  assert.equal(f.render().recoveryUser, null);
  await tick();
  assert.equal(f.render().mfaChallengeRequired, true);
  assert.equal(f.render().shoppingDraftScope, null);

  f.auth.mfa.challenge = async () => ({ data: { id: 'challenge-a' } });
  f.auth.mfa.verify = async () => {
    f.emit('MFA_CHALLENGE_VERIFIED', protectedUser, 'elevated-recovery-token');
    return { data: { user: protectedUser, access_token: 'elevated-recovery-token' } };
  };
  await f.render().completeMfaChallenge(factor.id, '001234');
  await tick();
  const recovery = f.render();
  assert.equal(recovery.mfaChallengeRequired, false);
  assert.equal(recovery.isPasswordRecovery, true);
  assert.equal(recovery.recoveryUser.id, 'a');
  assert.equal(recovery.user, null);
  assert.equal(recovery.shoppingDraftScope, null);
  assert.deepEqual(tokens, ['recovery-token', 'elevated-recovery-token']);

  const finish = recovery.clearPasswordRecovery({ signOutSession: true });
  f.emit('SIGNED_OUT');
  f.signOut.resolve({ error: null });
  await finish;
  assert.equal(f.render().isPasswordRecovery, false);
  assert.equal(f.render().user, null);
});

test('password recovery without a verified factor proceeds immediately', async t => {
  let checks = 0;
  const f = await fixture(t, { mfa: { getAuthenticatorAssuranceLevel: async () => { checks++; return assurance('aal1'); } } });
  f.render();
  f.emit('PASSWORD_RECOVERY', { id: 'a' }, 'recovery-token');
  const recovery = f.render();
  assert.equal(recovery.isPasswordRecovery, true);
  assert.equal(recovery.recoveryUser.id, 'a');
  assert.equal(recovery.user, null);
  assert.equal(recovery.shoppingDraftScope, null);
  assert.equal(recovery.mfaChecking, false);
  await tick();
  assert.equal(checks, 0);
});

test('bootstrap keeps recovery active when the SDK consumed the link hash', async t => {
  const f = await fixture(t, { initialHash: '#type=recovery' });
  f.render();
  f.clearHash();
  f.initial.resolve({ data: { session: { user: { id: 'a' }, access_token: 'recovery-token' } } });
  await tick();
  assert.equal(f.render().isPasswordRecovery, true);
  assert.equal(f.render().recoveryUser.id, 'a');
  assert.equal(f.render().user, null);
  assert.equal(f.render().shoppingDraftScope, null);
});

test('routine refresh of an accepted AAL2 session keeps workspace authority', async t => {
  let checks = 0;
  const f = await fixture(t, { mfa:{ getAuthenticatorAssuranceLevel:async () => { checks++; return assurance('aal2'); } } });
  f.render();
  f.emit('SIGNED_IN', protectedUser, jwt('session','aal2'));
  await tick();
  const scope = f.render().shoppingDraftScope;
  f.emit('TOKEN_REFRESHED', protectedUser, jwt('session','aal2',2));
  await tick();
  assert.equal(checks, 1);
  assert.equal(f.render().shoppingDraftScope, scope);
  f.emit('TOKEN_REFRESHED', { id:'a', factors:[] }, jwt('session','aal1',3));
  assert.equal(f.render().shoppingDraftScope, scope);
  assert.equal(f.render().mfaChallengeRequired, false);
  await tick();
  assert.equal(checks, 1);
});

const jwtWithExp = (sessionId, aal, exp, iat = 1) =>
  `header.${Buffer.from(JSON.stringify({ sub: 'a', session_id: sessionId, aal, exp, iat })).toString('base64url')}.signature`;

test('offline transition during protected password recovery keeps recoveryUser closed until reconnect and TOTP verify', async t => {
  const tokens = [];
  const f = await fixture(t, { mfa: { getAuthenticatorAssuranceLevel: async token => {
    tokens.push(token);
    return token === 'recovery-token' ? assurance('aal1', 'aal2') : assurance('aal2');
  } } });
  f.render();
  f.emit('PASSWORD_RECOVERY', protectedUser, 'recovery-token');
  await tick();
  assert.equal(f.render().mfaChallengeRequired, true);
  assert.equal(f.render().recoveryUser, null);

  f.setOnline(false);
  const offlineState = f.render();
  assert.equal(offlineState.isPasswordRecovery, true);
  assert.equal(offlineState.recoveryUser, null);
  assert.equal(offlineState.user, null);
  assert.equal(offlineState.shoppingDraftScope, null);
  assert.equal(offlineState.mfaChallengeRequired, true);
  assert.equal(offlineState.mfaUnavailable, true);

  f.setOnline(true);
  await tick();
  const reconnected = f.render();
  assert.equal(reconnected.mfaChallengeRequired, true);
  assert.equal(reconnected.mfaUnavailable, false);
  assert.equal(reconnected.recoveryUser, null);

  f.auth.mfa.challenge = async () => ({ data: { id: 'challenge-a' } });
  f.auth.mfa.verify = async () => {
    f.emit('MFA_CHALLENGE_VERIFIED', protectedUser, 'elevated-recovery-token');
    return { data: { user: protectedUser, access_token: 'elevated-recovery-token' } };
  };
  await reconnected.completeMfaChallenge(factor.id, '001234');
  await tick();
  const verified = f.render();
  assert.equal(verified.mfaChallengeRequired, false);
  assert.equal(verified.recoveryUser.id, 'a');
  assert.equal(verified.user, null);
  assert.equal(verified.shoppingDraftScope, null);
  assert.deepEqual(tokens, ['recovery-token', 'recovery-token', 'elevated-recovery-token']);
});

test('refreshMfaState reloads an expired session via getSession and ignores stale replies after account switch', async t => {
  const expiredToken = jwtWithExp('s1', 'aal1', Math.floor(Date.now() / 1000) - 60);
  const freshToken = jwtWithExp('s1', 'aal1', Math.floor(Date.now() / 1000) + 3600, 2);
  let sessionLookups = 0;
  const f = await fixture(t, { mfa: { getAuthenticatorAssuranceLevel: async token => (
    token === expiredToken ? { error: new Error('expired') } : assurance('aal1', 'aal2')
  ) } });
  f.render();
  f.auth.getSession = async () => {
    sessionLookups += 1;
    return { data: { session: { user: protectedUser, access_token: freshToken } }, error: null };
  };
  f.emit('SIGNED_IN', protectedUser, expiredToken);
  await tick();
  assert.equal(f.render().mfaUnavailable, true);

  f.render().refreshMfaState();
  await tick();
  assert.equal(sessionLookups, 1);
  assert.equal(f.render().mfaUnavailable, false);
  assert.equal(f.render().mfaChallengeRequired, true);

  // Stale getSession reply after switching to user b cannot overwrite user b.
  const staleSession = deferred();
  const f2 = await fixture(t, { mfa: { getAuthenticatorAssuranceLevel: async token => (
    token === expiredToken ? { error: new Error('expired') } : assurance('aal2')
  ) } });
  f2.render();
  f2.auth.getSession = () => staleSession.promise;
  f2.emit('SIGNED_IN', protectedUser, expiredToken);
  await tick();
  assert.equal(f2.render().mfaUnavailable, true);

  f2.render().refreshMfaState();
  f2.emit('SIGNED_IN', { id: 'b' }, 'token-b');
  const scopeB = f2.render().shoppingDraftScope;
  staleSession.resolve({ data: { session: { user: protectedUser, access_token: freshToken } }, error: null });
  await tick();
  assert.equal(f2.render().user.id, 'b');
  assert.equal(f2.render().shoppingDraftScope, scopeB);
  assert.equal(f2.render().mfaChallengeRequired, false);
});

test('offline cached startup closes workspace and revokes draft scope when reconnect confirms no session', async t => {
  const f = await fixture(t, { offline: true, cached: { id: 'a' } });
  const cachedScope = f.render().shoppingDraftScope;
  f.initial.resolve({ data: { session: null }, error: null });
  await tick();
  assert.equal(f.render().user.id, 'a');
  assert.equal(f.render().shoppingDraftScope, cachedScope);

  f.setOnline(true);
  await tick();
  assert.equal(f.render().user, null);
  assert.equal(f.render().shoppingDraftScope, null);
  assert.throws(() => cachedScope.acquire(), { code: 'JOURNAL_OWNER_CHANGED' });
});

test('signOut waits for local cleanup after synchronous SIGNED_OUT without disturbing an intervening replacement sign-in', async t => {
  const f = await fixture(t);
  f.holdCleanup();
  f.render();
  f.emit('SIGNED_IN', { id: 'a' }, 'token-a');
  const scopeA = f.render().shoppingDraftScope;
  scopeA.acquire();

  let settled = false;
  f.auth.signOut = () => {
    f.emit('SIGNED_OUT');
    return Promise.resolve({ error: null });
  };
  const leaving = f.render().signOut().then(res => { settled = true; return res; });
  await tick();
  assert.equal(settled, false);
  assert.equal(f.render().user, null);
  assert.throws(() => scopeA.acquire(), { code: 'JOURNAL_OWNER_CHANGED' });

  f.cleanup.resolve();
  await leaving;
  assert.equal(settled, true);

  // Replacement sign-in during cleanup remains intact when signOut resolves.
  const f2 = await fixture(t);
  f2.holdCleanup();
  f2.render();
  f2.emit('SIGNED_IN', { id: 'a' }, 'token-a');
  let leaving2Resolved = false;
  f2.auth.signOut = () => {
    f2.emit('SIGNED_OUT');
    f2.emit('SIGNED_IN', { id: 'b' }, 'token-b');
    return Promise.resolve({ error: null });
  };
  const leaving2 = f2.render().signOut().then(res => { leaving2Resolved = true; return res; });
  await tick();
  const scopeB = f2.render().shoppingDraftScope;
  assert.equal(f2.render().user.id, 'b');
  assert.equal(leaving2Resolved, false);
  f2.cleanup.resolve();
  await leaving2;
  assert.equal(leaving2Resolved, true);
  assert.equal(f2.render().user.id, 'b');
  assert.equal(f2.render().shoppingDraftScope, scopeB);
});

test('switching accounts during an in-flight MFA verification rejects stale verification and keeps replacement scope', async t => {
  const verifyDeferred = deferred();
  const f = await fixture(t, { mfa: {
    getAuthenticatorAssuranceLevel: async () => assurance('aal1', 'aal2'),
    challenge: async () => ({ data: { id: 'challenge-a' } }),
    verify: () => verifyDeferred.promise,
  } });
  f.render();
  f.emit('SIGNED_IN', protectedUser, 'token-a');
  await tick();
  assert.equal(f.render().mfaChallengeRequired, true);

  const verifying = f.render().completeMfaChallenge(factor.id, '001234');
  f.emit('SIGNED_IN', { id: 'b' }, 'token-b');
  const scopeB = f.render().shoppingDraftScope;
  verifyDeferred.resolve({ data: { user: protectedUser, access_token: 'elevated-a' } });
  await assert.rejects(verifying, /changed/);
  await tick();
  assert.equal(f.render().user.id, 'b');
  assert.equal(f.render().shoppingDraftScope, scopeB);
  assert.equal(f.render().mfaChallengeRequired, false);
});

test('ordinary sign-in and reconnect for accounts without 2FA remain synchronous with zero assurance lookups', async t => {
  let checks = 0;
  const f = await fixture(t, { mfa: { getAuthenticatorAssuranceLevel: async () => { checks++; return assurance('aal1'); } } });
  f.render();
  f.emit('SIGNED_IN', { id: 'plain-user', factors: [] }, 'plain-token');
  assert.equal(f.render().user.id, 'plain-user');
  const scope = f.render().shoppingDraftScope;
  assert.equal(scope.userId, 'plain-user');
  f.setOnline(false);
  assert.equal(f.render().user.id, 'plain-user');
  f.setOnline(true);
  assert.equal(f.render().user.id, 'plain-user');
  assert.equal(f.render().shoppingDraftScope, scope);
  await tick();
  assert.equal(checks, 0);
});
