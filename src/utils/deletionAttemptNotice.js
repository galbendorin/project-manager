const key = 'pmw:account-deletion-attempt';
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
