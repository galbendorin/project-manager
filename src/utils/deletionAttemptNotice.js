const key = 'pmw:account-deletion-attempt';
const completionKey = 'pmw:account-deletion-completed';
const validForMs = 24 * 60 * 60 * 1000;

export function readDeletionAttemptNotice() {
  try {
    const value = JSON.parse(window.sessionStorage.getItem(key));
    return value?.reference && Date.now() - value.startedAt < validForMs ? value : null;
  } catch {
    return null;
  }
}

export function saveDeletionAttemptNotice(userId, reference) {
  try {
    window.sessionStorage.setItem(key, JSON.stringify({ userId, reference, startedAt: Date.now() }));
  } catch { /* A private browser can disable storage. */ }
}

export function clearDeletionAttemptNotice(userId) {
  if (readDeletionAttemptNotice()?.userId !== userId) return;
  try { window.sessionStorage.removeItem(key); } catch { /* Storage is optional. */ }
}

export function publishAccountDeletion(userId) {
  try {
    // A storage event reaches the other tabs even when the Auth SDK has no
    // sign-out event for a server-side deletion. Keep no local identity record.
    window.localStorage.setItem(completionKey, userId);
    window.localStorage.removeItem(completionKey);
  } catch { /* The current tab still clears its own session. */ }
}

export function accountDeletedByStorageEvent(event) {
  const id = event.key === completionKey ? event.newValue : null;
  return typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? id : null;
}
