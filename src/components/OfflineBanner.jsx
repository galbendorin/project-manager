import React from 'react';

export default function OfflineBanner({ isOnline }) {
  if (isOnline) return null;

  return (
    <div
      role="status"
      className="border-b border-amber-200 bg-amber-50 px-4 pb-2 text-sm text-amber-900"
      style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top, 0px))' }}
    >
      You&apos;re offline. Cached work stays available, and new changes will sync when your connection returns.
    </div>
  );
}
