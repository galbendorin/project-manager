import test from 'node:test';
import assert from 'node:assert/strict';
import { React, act, create, mockTransport, sourceModules } from './react-source-runtime.mjs';

const textContent = (node) => {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node || !Array.isArray(node.children)) return '';
  return node.children.map(textContent).join('');
};

const findAll = (root, predicate) => {
  const out = [];
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (predicate(node)) out.push(node);
    if (Array.isArray(node.children)) node.children.forEach(visit);
  };
  visit(root);
  return out;
};

async function loadPanel({ fetchImpl, sessionUserId = 'user-1' } = {}) {
  const transport = mockTransport(() => {
    throw new Error('AccountApiTokensPanel must use /api/account-tokens, not direct table writes');
  });
  transport.auth = {
    getSession: async () => ({
      data: {
        session: {
          access_token: 'jwt-abc',
          user: { id: sessionUserId },
        },
      },
      error: null,
    }),
  };
  const load = await sourceModules(transport, {
    fetch: fetchImpl,
    window: { setTimeout, clearTimeout },
    navigator: { clipboard: { writeText: async () => {} } },
  });
  return (await load('src/components/AccountApiTokensPanel.jsx')).default;
}

test('AccountApiTokensPanel loads empty state, creates token with one-time reveal, and revokes token', async () => {
  const calls = [];
  const createdRecord = {
    id: 'tok-1',
    user_id: 'user-1',
    name: 'iPhone Siri',
    token_prefix: 'pmw_pat_12345678',
    scopes: ['projects:read', 'tasks:read', 'tasks:write'],
    expires_at: '2027-03-20T00:00:00.000Z',
    last_used_at: null,
    revoked_at: null,
    created_at: '2026-12-20T14:00:00.000Z',
  };

  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method, body: init.body });
    if (init.method === 'GET') {
      return { ok: true, status: 200, json: async () => ({ ok: true, tokens: [] }) };
    }
    if (init.method === 'POST') {
      return {
        ok: true,
        status: 201,
        json: async () => ({ ok: true, token: 'pmw_pat_12345678_secretvalue', record: createdRecord }),
      };
    }
    if (init.method === 'DELETE') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, id: 'tok-1', record: { ...createdRecord, revoked_at: '2026-12-20T14:05:00.000Z' } }),
      };
    }
    return { ok: false, status: 500, json: async () => ({ error: 'Unexpected request' }) };
  };

  const Panel = await loadPanel({ fetchImpl });
  let root;
  await act(async () => {
    root = create(React.createElement(Panel, { userId: 'user-1', isOnline: true }));
  });
  await act(async () => { await Promise.resolve(); });

  assert.match(textContent(root.toJSON()), /No API tokens yet/);
  assert.match(textContent(root.toJSON()), /iPhone Siri \/ Apple Shortcut setup/);
  assert.match(textContent(root.toJSON()), /AI Assistant \(MCP\) setup/);

  // Create token
  const form = findAll(root.toJSON(), (n) => n.type === 'form')[0];
  await act(async () => {
    await form.props.onSubmit({ preventDefault: () => {} });
  });

  const afterCreateText = textContent(root.toJSON());
  assert.match(afterCreateText, /Copy this token now — it will not be shown again/);
  assert.match(afterCreateText, /pmw_pat_12345678_secretvalue/);

  // Revoke token
  const revokeBtn = findAll(root.toJSON(), (n) => n.type === 'button' && textContent(n) === 'Revoke')[0];
  assert.ok(revokeBtn, 'expected Revoke button');
  await act(async () => {
    revokeBtn.props.onClick();
  });
  await act(async () => { await Promise.resolve(); });

  assert.match(textContent(root.toJSON()), /Revoked/);
  assert.equal(calls.map((c) => c.method).join(','), 'GET,POST,DELETE');
});

test('AccountApiTokensPanel surfaces API errors cleanly', async () => {
  const fetchImpl = async () => ({
    ok: false,
    status: 503,
    json: async () => ({ error: 'Request throttling is temporarily unavailable.' }),
  });

  const Panel = await loadPanel({ fetchImpl });
  let root;
  await act(async () => {
    root = create(React.createElement(Panel, { userId: 'user-1', isOnline: true }));
  });
  await act(async () => { await Promise.resolve(); });

  assert.match(textContent(root.toJSON()), /Request throttling is temporarily unavailable/);
});
