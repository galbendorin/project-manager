import React, { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';

const TOKENS_ENDPOINT = '/api/account-tokens';
const QUICK_CAPTURE_URL = 'https://pmworkspace.com/api/quick-capture';
const MCP_URL = 'https://pmworkspace.com/api/mcp';

const SCOPE_OPTIONS = [
  { id: 'projects:read', label: 'Read projects' },
  { id: 'tasks:read', label: 'Read tasks' },
  { id: 'tasks:write', label: 'Create & complete tasks' },
];

const EXPIRY_OPTIONS = [
  { value: '90', label: '90 days' },
  { value: '30', label: '30 days' },
  { value: '365', label: '1 year' },
  { value: '', label: 'No expiry' },
];

const actionClass = 'pm-subtle-button min-h-[44px] rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-60';
const primaryClass = 'min-h-[44px] rounded-lg bg-indigo-700 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-800 disabled:opacity-55';

const formatShortDate = (value) => {
  if (!value) return '';
  try {
    return new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  } catch {
    return '';
  }
};

export default function AccountApiTokensPanel({ userId, isOnline, householdToolsEnabled = false }) {
  const [tokens, setTokens] = useState([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [name, setName] = useState('iPhone Siri');
  const [scopes, setScopes] = useState(['projects:read', 'tasks:read', 'tasks:write']);
  const [expiresInDays, setExpiresInDays] = useState('90');
  const [revealedToken, setRevealedToken] = useState('');
  const [copiedKey, setCopiedKey] = useState('');
  const ownerRef = useRef(userId);
  ownerRef.current = userId;

  const getAuthHeaders = useCallback(async () => {
    const { data, error: sessionError } = await supabase.auth.getSession();
    if (sessionError || !data?.session?.access_token || data.session.user?.id !== ownerRef.current) {
      throw new Error('Sign in again to manage API tokens.');
    }
    return {
      Authorization: `Bearer ${data.session.access_token}`,
      'Content-Type': 'application/json',
    };
  }, []);

  const loadTokens = useCallback(async () => {
    if (!isOnline || !userId) return;
    setLoading(true);
    setError('');
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(TOKENS_ENDPOINT, { method: 'GET', headers });
      const data = await res.json().catch(() => ({}));
      if (ownerRef.current !== userId) return;
      if (!res.ok) {
        throw new Error(data.error || 'Unable to load API tokens.');
      }
      setTokens(Array.isArray(data.tokens) ? data.tokens : []);
    } catch (cause) {
      if (ownerRef.current === userId) setError(cause?.message || 'Unable to load API tokens.');
    } finally {
      if (ownerRef.current === userId) setLoading(false);
    }
  }, [getAuthHeaders, isOnline, userId]);

  useEffect(() => {
    void loadTokens();
  }, [loadTokens]);

  const toggleScope = (scopeId) => {
    setScopes((prev) => (
      prev.includes(scopeId)
        ? prev.filter((item) => item !== scopeId)
        : [...prev, scopeId]
    ));
  };

  const handleCreate = async (event) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName || scopes.length === 0 || busy || !isOnline) return;
    setBusy('create');
    setError('');
    setMessage('');
    setRevealedToken('');
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(TOKENS_ENDPOINT, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: trimmedName,
          scopes,
          expiresInDays: expiresInDays ? Number(expiresInDays) : null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (ownerRef.current !== userId) return;
      if (!res.ok || !data.token) {
        throw new Error(data.error || 'Unable to create API token.');
      }
      setRevealedToken(data.token);
      setName('');
      setTokens((prev) => (data.record ? [data.record, ...prev] : prev));
      setMessage('Token created. Copy it now — it will not be shown again.');
    } catch (cause) {
      if (ownerRef.current === userId) setError(cause?.message || 'Unable to create API token.');
    } finally {
      if (ownerRef.current === userId) setBusy('');
    }
  };

  const handleRevoke = async (tokenId) => {
    if (!tokenId || busy || !isOnline) return;
    setBusy(tokenId);
    setError('');
    setMessage('');
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(TOKENS_ENDPOINT, {
        method: 'DELETE',
        headers,
        body: JSON.stringify({ id: tokenId }),
      });
      const data = await res.json().catch(() => ({}));
      if (ownerRef.current !== userId) return;
      if (!res.ok) {
        throw new Error(data.error || 'Unable to revoke API token.');
      }
      setTokens((prev) => prev.map((item) => (
        item.id === tokenId ? (data.record || { ...item, revoked_at: new Date().toISOString() }) : item
      )));
      setMessage('Token revoked.');
    } catch (cause) {
      if (ownerRef.current === userId) setError(cause?.message || 'Unable to revoke API token.');
    } finally {
      if (ownerRef.current === userId) setBusy('');
    }
  };

  const copyText = async (key, text) => {
    try {
      await navigator.clipboard?.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? '' : current));
      }, 2000);
    } catch {
      setError('Could not copy automatically. Select and copy the text manually.');
    }
  };

  return (
    <div className="mt-4 space-y-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-sm text-slate-700">
      <div>
        <h3 className="text-sm font-bold text-slate-900">API tokens &amp; shortcuts</h3>
        <p className="mt-1 text-xs leading-5 text-slate-600">
          Connect your iPhone Siri / Apple Shortcut or MCP assistants (Claude, ChatGPT, Antigravity, Gemini CLI). Tokens are stored hashed and can be revoked anytime.
        </p>
      </div>

      {error ? <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</p> : null}
      {message ? <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">{message}</p> : null}

      {revealedToken ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 space-y-2" role="region" aria-label="New API token">
          <p className="text-xs font-semibold text-amber-900">Copy this token now — it will not be shown again.</p>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <code className="min-w-0 flex-1 overflow-x-auto rounded-lg border border-amber-200 bg-white px-2.5 py-2 font-mono text-xs text-slate-900 break-all">
              {revealedToken}
            </code>
            <button type="button" className={actionClass} onClick={() => { void copyText('token', revealedToken); }}>
              {copiedKey === 'token' ? 'Copied' : 'Copy token'}
            </button>
          </div>
        </div>
      ) : null}

      <form onSubmit={handleCreate} className="space-y-3 rounded-xl border border-slate-200 bg-white p-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1">
            <span className="text-xs font-semibold text-slate-700">Token name</span>
            <input
              type="text"
              aria-label="Token name"
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. iPhone Siri"
              className="min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-semibold text-slate-700">Expires</span>
            <select
              aria-label="Token expiry"
              value={expiresInDays}
              onChange={(e) => setExpiresInDays(e.target.value)}
              className="min-h-[44px] w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm"
            >
              {EXPIRY_OPTIONS.map((option) => (
                <option key={option.label} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
        </div>

        <fieldset className="space-y-1.5">
          <legend className="text-xs font-semibold text-slate-700">Permissions</legend>
          <div className="flex flex-wrap gap-3">
            {SCOPE_OPTIONS.map((option) => (
              <label key={option.id} className="inline-flex min-h-[36px] items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={scopes.includes(option.id)}
                  onChange={() => toggleScope(option.id)}
                  className="h-4 w-4 rounded border-slate-300"
                />
                <span>{option.label}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <button
          type="submit"
          disabled={!isOnline || !name.trim() || scopes.length === 0 || Boolean(busy)}
          className={primaryClass}
        >
          {busy === 'create' ? 'Creating…' : 'Create token'}
        </button>
      </form>

      <div className="space-y-2">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Your tokens</h4>
        {loading ? (
          <p className="text-xs text-slate-500">Loading tokens…</p>
        ) : tokens.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-200 bg-white px-3 py-3 text-xs text-slate-500">
            No API tokens yet. Create one above for your iPhone Shortcut or MCP client.
          </p>
        ) : (
          <ul className="space-y-2">
            {tokens.map((item) => {
              const revoked = Boolean(item.revoked_at);
              const expired = !revoked && Boolean(item.expires_at) && new Date(item.expires_at).getTime() <= Date.now();
              return (
                <li
                  key={item.id}
                  className={`flex flex-col gap-2 rounded-xl border px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between ${
                    revoked || expired ? 'border-slate-200 bg-slate-100/80 text-slate-500' : 'border-slate-200 bg-white'
                  }`}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-900 break-words">{item.name}</span>
                      <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600">
                        {item.token_prefix}…
                      </code>
                      {revoked ? <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">Revoked</span> : null}
                      {expired ? <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800">Expired</span> : null}
                    </div>
                    <p className="text-[11px] text-slate-500 break-words">
                      {(item.scopes || []).join(', ')}
                      {item.expires_at ? ` · Expires ${formatShortDate(item.expires_at)}` : ' · No expiry'}
                      {item.last_used_at ? ` · Last used ${formatShortDate(item.last_used_at)}` : ''}
                    </p>
                  </div>
                  {!revoked ? (
                    <button
                      type="button"
                      disabled={Boolean(busy) || !isOnline}
                      onClick={() => { void handleRevoke(item.id); }}
                      className="min-h-[44px] shrink-0 rounded-lg border border-rose-200 bg-white px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-60"
                    >
                      {busy === item.id ? 'Revoking…' : 'Revoke'}
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <details className="rounded-xl border border-slate-200 bg-white p-3">
        <summary className="cursor-pointer min-h-[32px] text-xs font-semibold text-slate-800">
          iPhone Siri / Apple Shortcut setup
        </summary>
        <div className="mt-3 space-y-2 text-xs leading-5 text-slate-600">
          <p>In the iPhone <strong>Shortcuts</strong> app, create a shortcut called <em>Add PM Reminder</em> with:</p>
          <ol className="list-decimal pl-5 space-y-1">
            <li>Action: <strong>Dictate Text</strong> (or <em>Ask for Input</em>)</li>
            <li>Action: <strong>Get Contents of URL</strong> — method <strong>POST</strong></li>
            <li>Header: <code>Authorization</code> = <code>Bearer YOUR_TOKEN</code></li>
            <li>Body (JSON): <code>{'{ "text": "[Dictated Text]", "reminderTimezone": "Europe/London" }'}</code></li>
          </ol>
          <div className="flex flex-col gap-2 pt-1 sm:flex-row sm:items-center">
            <code className="min-w-0 flex-1 overflow-x-auto rounded bg-slate-100 px-2 py-1.5 font-mono text-[11px] text-slate-800 break-all">
              {QUICK_CAPTURE_URL}
            </code>
            <button type="button" className={actionClass} onClick={() => { void copyText('qc', QUICK_CAPTURE_URL); }}>
              {copiedKey === 'qc' ? 'Copied' : 'Copy URL'}
            </button>
          </div>
          <p className="text-[11px] text-slate-500">Try saying: “Call dentist tomorrow at 9:30” or “Check invoice in 2 hours”.</p>
          {householdToolsEnabled ? (
            <p className="text-[11px] text-slate-500">
              Life Plan: end with <code>#Health</code> or <code>pillar: Personal Growth</code> to link directly, or add <code>&quot;captureToLifeInbox&quot;: true</code> to send it to your Kaizen Inbox.
            </p>
          ) : null}
        </div>
      </details>

      <details className="rounded-xl border border-slate-200 bg-white p-3">
        <summary className="cursor-pointer min-h-[32px] text-xs font-semibold text-slate-800">
          AI Assistant (MCP) setup
        </summary>
        <div className="mt-3 space-y-2 text-xs leading-5 text-slate-600">
          <p>Point any remote MCP client (Claude, ChatGPT, Antigravity, or Gemini CLI) to this URL with header <code>Authorization: Bearer YOUR_TOKEN</code>:</p>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <code className="min-w-0 flex-1 overflow-x-auto rounded bg-slate-100 px-2 py-1.5 font-mono text-[11px] text-slate-800 break-all">
              {MCP_URL}
            </code>
            <button type="button" className={actionClass} onClick={() => { void copyText('mcp', MCP_URL); }}>
              {copiedKey === 'mcp' ? 'Copied' : 'Copy URL'}
            </button>
          </div>
          <p className="text-[11px] text-slate-500">
            Exposes narrow typed tools: <code>list_projects</code>, <code>list_tasks</code>, <code>create_task</code>, and <code>complete_task</code>. Note: Google&apos;s consumer Gemini app custom MCP menu is currently US-only; use Gemini CLI, Claude, ChatGPT, or the iPhone Shortcut in the UK.
          </p>
          {householdToolsEnabled ? (
            <p className="text-[11px] text-slate-500">
              Life Plan tools: also exposes <code>list_life_pillars</code>, <code>capture_life_inbox</code>, and optional <code>lifePillarName</code> on <code>create_task</code>.
            </p>
          ) : null}
        </div>
      </details>
    </div>
  );
}
