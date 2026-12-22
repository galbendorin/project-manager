import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import AuthenticatedFooter from './AuthenticatedFooter';
import AccountDeletionPanel from './AccountDeletionPanel';
import { usePlan } from '../contexts/PlanContext';
import { useAuth } from '../contexts/AuthContext';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { getAccountExportFilename } from '../utils/accountExport';
import { markBillingSyncPending } from '../utils/billingSync';
import { TRIAL_OFFER_LABEL } from '../utils/trialOffer';
import { supabase } from '../lib/supabase';

const AccountSecurityPanel = lazy(() => import('./AccountSecurityPanel'));
const AccountPasswordPanel = lazy(() => import('./AccountPasswordPanel'));
const AccountApiTokensPanel = lazy(() => import('./AccountApiTokensPanel'));

export default function BillingScreen({ onClose, onOpenPricing }) {
  const [portalLoading, setPortalLoading] = useState(false);
  const [portalError, setPortalError] = useState('');
  const [exportState, setExportState] = useState({ status: 'idle', message: '' });
  const [showSecurity, setShowSecurity] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showTokens, setShowTokens] = useState(false);
  const exportRequest = useRef(null);
  const isOnline = useOnlineStatus();
  const { user } = useAuth();
  const userId = user?.id;
  const { userProfile, effectivePlan, isAdmin, householdToolsEnabled } = usePlan('personal');

  useEffect(() => () => {
    exportRequest.current?.abort();
    exportRequest.current = null;
  }, [userId]);

  const stripeCustomerId = userProfile?.stripe_customer_id;
  const subscriptionStatus = userProfile?.subscription_status;
  const currentPeriodEnd = userProfile?.current_period_end;
  const trialEnds = userProfile?.trial_ends;
  const cancelAtPeriodEnd = userProfile?.cancel_at_period_end;

  const handleManageBilling = async () => {
    if (!stripeCustomerId) return;

    setPortalLoading(true);
    setPortalError('');
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const accessToken = session?.access_token;
      if (!accessToken) {
        throw new Error('Your session has expired. Please sign in again to manage billing.');
      }

      const res = await fetch('/api/customer-portal', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${accessToken}`,
        },
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.url) {
        throw new Error(data.error || 'Unable to open the billing portal right now.');
      }

      if (data.url) {
        markBillingSyncPending('portal');
        window.location.href = data.url;
      }
    } catch (err) {
      setPortalError(getPortalErrorMessage(err));
      console.error('Portal fetch error:', err);
    } finally {
      setPortalLoading(false);
    }
  };

  const handleAccountExport = async () => {
    if (!userId || !isOnline || exportRequest.current) return;

    const controller = new AbortController();
    const { signal } = controller;
    exportRequest.current = controller;
    setExportState({ status: 'loading', message: '' });

    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (signal.aborted) return;
      if (session?.user?.id !== userId || !session?.access_token) {
        throw new Error('Your session has expired. Please sign in again to download your data.');
      }

      const response = await fetch('/api/account-export', {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.access_token}` },
        signal,
      });
      if (!response.ok || !response.headers.get('Content-Type')?.startsWith('application/json')) {
        throw new Error(getAccountExportError(response.status));
      }

      const file = await response.blob();
      if (signal.aborted) return;
      const filename = response.headers.get('Content-Disposition')
        ?.match(/^attachment;\s*filename="(pm-workspace-export-\d{4}-\d{2}-\d{2}\.json)"$/i)?.[1]
        ?? getAccountExportFilename();
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.hidden = true;
      document.body.appendChild(link);
      try {
        link.click();
      } finally {
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      setExportState({ status: 'success', message: 'Your download has started.' });
    } catch (error) {
      if (!signal.aborted) {
        const message = !navigator.onLine
          ? 'You’re offline. Reconnect and try again.'
          : error instanceof TypeError
            ? 'Couldn’t connect. Check your connection and try again.'
            : error.message || getAccountExportError();
        setExportState({ status: 'error', message });
      }
    } finally {
      if (exportRequest.current === controller) exportRequest.current = null;
    }
  };

  const formatDate = (dateStr) => {
    if (!dateStr) return '—';
    return new Date(dateStr).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  };

  const getPlanLabel = () => {
    if (isAdmin) return 'Admin (Unlimited)';
    switch (effectivePlan) {
      case 'pro': return 'Pro';
      case 'trial': return 'Free Trial';
      case 'starter': return 'Starter (Free)';
      default: return effectivePlan;
    }
  };

  const getStatusBadge = () => {
    if (isAdmin) {
      return <span className="inline-flex px-2.5 py-1 rounded-full text-xs font-medium bg-purple-100 text-purple-700">Admin</span>;
    }
    if (cancelAtPeriodEnd) {
      return <span className="inline-flex px-2.5 py-1 rounded-full text-xs font-medium bg-amber-100 text-amber-700">Cancelling</span>;
    }
    switch (subscriptionStatus) {
      case 'active':
        return <span className="inline-flex px-2.5 py-1 rounded-full text-xs font-medium bg-emerald-100 text-emerald-700">Active</span>;
      case 'trialing':
        return <span className="inline-flex px-2.5 py-1 rounded-full text-xs font-medium bg-blue-100 text-blue-700">Trial</span>;
      case 'past_due':
        return <span className="inline-flex px-2.5 py-1 rounded-full text-xs font-medium bg-red-100 text-red-700">Past Due</span>;
      case 'unpaid':
        return <span className="inline-flex px-2.5 py-1 rounded-full text-xs font-medium bg-red-100 text-red-700">Unpaid</span>;
      case 'paused':
        return <span className="inline-flex px-2.5 py-1 rounded-full text-xs font-medium bg-amber-100 text-amber-700">Paused</span>;
      case 'incomplete':
        return <span className="inline-flex px-2.5 py-1 rounded-full text-xs font-medium bg-amber-100 text-amber-700">Payment Pending</span>;
      case 'canceled':
        return <span className="inline-flex px-2.5 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-600">Cancelled</span>;
      default:
        return <span className="inline-flex px-2.5 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-600">Free</span>;
    }
  };

  const hasRecoverableSubscription = Boolean(
    stripeCustomerId
    && userProfile?.subscription_id
    && ['active', 'trialing', 'past_due', 'unpaid', 'paused', 'incomplete'].includes(String(subscriptionStatus || '').toLowerCase())
  );

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl max-w-lg w-full relative max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain">
        {/* Close button */}
        <button
          onClick={onClose}
          className="absolute top-4 right-4 text-gray-400 hover:text-gray-600 transition-colors"
          aria-label="Close"
        >
          <svg width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>

        {/* Header */}
        <div className="px-5 sm:px-8 pt-8 pb-4">
          <h2 className="pr-8 text-2xl font-bold text-gray-900">Account &amp; Billing</h2>
          <p className="text-gray-500 mt-1 text-sm break-all">{user?.email}</p>
        </div>

        {/* Plan info card */}
        <div className="mx-5 sm:mx-8 p-5 rounded-xl bg-gray-50 border border-gray-100">
          <div className="flex items-center justify-between mb-4">
            <div>
              <p className="text-sm text-gray-500 mb-1">Current plan</p>
              <p className="text-xl font-bold text-gray-900">{getPlanLabel()}</p>
            </div>
            {getStatusBadge()}
          </div>

          {/* Renewal / expiry info */}
          {effectivePlan === 'pro' && currentPeriodEnd && !isAdmin && (
            <div className="pt-3 border-t border-gray-200">
              {cancelAtPeriodEnd ? (
                <p className="text-sm text-amber-600">
                  Pro access ends {formatDate(currentPeriodEnd)}. You won't be charged again.
                </p>
              ) : (
                <p className="text-sm text-gray-500">
                  Next renewal: {formatDate(currentPeriodEnd)}
                </p>
              )}
            </div>
          )}

          {effectivePlan === 'trial' && trialEnds && (
            <div className="pt-3 border-t border-gray-200">
              <p className="text-sm text-blue-600">
                You're on the {TRIAL_OFFER_LABEL}. Trial ends {formatDate(trialEnds)}. Upgrade to keep Pro features.
              </p>
            </div>
          )}

          {(subscriptionStatus === 'past_due' || subscriptionStatus === 'unpaid') && (
            <div className="pt-3 border-t border-gray-200">
              <p className="text-sm text-red-600">
                Your payment failed. Please update your payment method in the billing portal to keep or restore Pro access.
              </p>
            </div>
          )}

          {subscriptionStatus === 'paused' && (
            <div className="pt-3 border-t border-gray-200">
              <p className="text-sm text-amber-600">
                Your Pro subscription is paused. Manage billing below to resume Pro access.
              </p>
            </div>
          )}

          {subscriptionStatus === 'incomplete' && (
            <div className="pt-3 border-t border-gray-200">
              <p className="text-sm text-amber-600">
                Your initial Pro payment is still pending confirmation. Manage billing below to complete or update your payment method.
              </p>
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="px-5 sm:px-8 py-6 space-y-3">
          {portalError && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
              {portalError}
            </div>
          )}

          {/* Show "Manage Billing" if they have a Stripe customer */}
          {stripeCustomerId && (
            <button
              onClick={handleManageBilling}
              disabled={portalLoading}
              className={`w-full py-3 rounded-lg font-medium text-sm transition-colors ${
                subscriptionStatus === 'past_due' || subscriptionStatus === 'unpaid'
                  ? 'border border-red-200 bg-red-50 text-red-700 hover:bg-red-100'
                  : 'border border-gray-200 text-gray-700 hover:bg-gray-50'
              }`}
            >
              {portalLoading ? 'Opening billing portal...' : 'Manage billing & invoices'}
            </button>
          )}

          {/* Show upgrade button for non-pro users without an existing recoverable subscription */}
          {!isCurrentlyProOrAdmin(effectivePlan, isAdmin) && !hasRecoverableSubscription && (
            <button
              onClick={onOpenPricing}
              className="w-full py-3 rounded-lg bg-blue-600 text-white font-medium text-sm hover:bg-blue-700 transition-colors shadow-lg shadow-blue-600/25"
            >
              Upgrade to Pro
            </button>
          )}

          {/* Show resubscribe if cancelled */}
          {cancelAtPeriodEnd && (
            <p className="text-xs text-center text-gray-400">
              To resubscribe, click "Manage billing & invoices" above.
            </p>
          )}
        </div>

        <section className="mx-5 sm:mx-8 mb-6 border-t border-slate-200 pt-5" aria-labelledby="account-privacy-heading">
          <h3 id="account-privacy-heading" className="font-semibold text-gray-900">Account &amp; Privacy</h3>
          <p className="mt-1 text-sm text-gray-600">Save a copy of your account and the data you own.</p>
          <button
            type="button"
            onClick={handleAccountExport}
            disabled={!userId || !isOnline || exportState.status === 'loading'}
            aria-busy={exportState.status === 'loading'}
            className="mt-3 min-h-[44px] w-full rounded-lg border border-gray-200 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {exportState.status === 'loading' ? 'Preparing your download…' : 'Download my data (JSON)'}
          </button>
          {!isOnline && <p className="mt-2 text-sm text-gray-600" role="status">Reconnect to download your data.</p>}
          {exportState.message && (
            <p className={`mt-2 text-sm ${exportState.status === 'error' ? 'text-rose-700' : 'text-emerald-700'}`}
              role={exportState.status === 'error' ? 'alert' : 'status'}>
              {exportState.message}
            </p>
          )}
          {userId && <AccountDeletionPanel key={userId} isOnline={isOnline} onDownload={handleAccountExport}
            downloadPending={exportState.status === 'loading'} />}
        </section>

        <section className="mx-5 mb-6 border-t border-slate-200 pt-5 sm:mx-8" aria-labelledby="account-security-heading">
          <h3 id="account-security-heading" className="font-semibold text-gray-900">Account Security</h3>
          <p className="mt-1 text-sm text-gray-600">Change your password or manage two-factor authentication.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" aria-expanded={showPassword} aria-controls="account-password-panel"
              onClick={() => setShowPassword(open => !open)}
              className="pm-subtle-button min-h-[44px] rounded-lg px-3 py-2 text-sm font-semibold">
              {showPassword ? 'Hide password form' : 'Change password'}
            </button>
            <button type="button" aria-expanded={showSecurity} aria-controls="account-security-panel"
              onClick={() => setShowSecurity(open => !open)}
              className="pm-subtle-button min-h-[44px] rounded-lg px-3 py-2 text-sm font-semibold">
              {showSecurity ? 'Hide authenticator settings' : 'Manage authenticator'}
            </button>
            <button type="button" aria-expanded={showTokens} aria-controls="account-api-tokens-panel"
              onClick={() => setShowTokens(open => !open)}
              className="pm-subtle-button min-h-[44px] rounded-lg px-3 py-2 text-sm font-semibold">
              {showTokens ? 'Hide API tokens & shortcuts' : 'Manage API tokens & shortcuts'}
            </button>
          </div>
          <div id="account-password-panel">
            {showPassword && userId && (
              <Suspense fallback={<p role="status" className="mt-2 text-sm text-slate-600">Loading password settings…</p>}>
                <AccountPasswordPanel key={userId} userId={userId} isOnline={isOnline} />
              </Suspense>
            )}
          </div>
          <div id="account-security-panel">
            {showSecurity && userId && (
              <Suspense fallback={<p role="status" className="mt-2 text-sm text-slate-600">Loading authenticator settings…</p>}>
                <AccountSecurityPanel key={userId} userId={userId} isOnline={isOnline} />
              </Suspense>
            )}
          </div>
          <div id="account-api-tokens-panel">
            {showTokens && userId && (
              <Suspense fallback={<p role="status" className="mt-2 text-sm text-slate-600">Loading API tokens…</p>}>
                <AccountApiTokensPanel key={userId} userId={userId} isOnline={isOnline} householdToolsEnabled={householdToolsEnabled} />
              </Suspense>
            )}
          </div>
        </section>

        {/* Footer */}
        <AuthenticatedFooter
          compact
          note="Payments are processed securely via Stripe. Cancel anytime from the billing portal."
        />
      </div>
    </div>
  );
}

function getAccountExportError(status) {
  switch (status) {
    case 401:
      return 'Your session has expired. Please sign in again to download your data.';
    case 429:
      return 'You’ve reached the download limit. Please try again later.';
    case 503:
      return 'Data downloads are temporarily unavailable. Please try again shortly.';
    default:
      return 'Unable to prepare your data download right now. Please try again.';
  }
}

function isCurrentlyProOrAdmin(plan, isAdmin) {
  return isAdmin || plan === 'pro' || plan === 'team';
}

function getPortalErrorMessage(error) {
  const message = error instanceof Error ? error.message : String(error || '');

  if (!message) {
    return 'Unable to open the billing portal right now. Please try again in a moment.';
  }

  if (
    message.includes('Billing is not linked to this account yet') ||
    message.includes('Missing stripeCustomerId')
  ) {
    return 'Billing is not linked to this account yet. Try again after your first successful checkout.';
  }

  if (
    message.includes('Authentication required') ||
    message.includes('expired') ||
    message.includes('Invalid or expired session')
  ) {
    return 'Your session has expired. Please sign in again to manage billing.';
  }

  if (message.toLowerCase().includes('network')) {
    return 'Network error while connecting to Stripe. Check your connection and try again.';
  }

  return 'Unable to open the billing portal right now. Please try again in a moment.';
}
