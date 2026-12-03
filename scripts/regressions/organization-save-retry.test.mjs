import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { React, create, act, sourceModules } from './react-source-runtime.mjs';

test('a lost create response keeps the name and retries the same operation after refreshing access', async () => {
  const requests = [];
  const callbacks = [];
  const receipts = new Map();
  const browserStorage = new Map();
  const userId = 'save-retry-actor';
  const load = await sourceModules({ auth: { getSession: async () => ({
    data: { session: { user: { id: userId }, access_token: 'test-token' } },
  }) } }, {
    AbortController,
    HTMLElement: class HTMLElement {},
    document: { activeElement: null },
    localStorage: {
      getItem: key => browserStorage.get(key) ?? null,
      setItem: (key, value) => browserStorage.set(key, value),
      removeItem: key => browserStorage.delete(key),
    },
    fetch: async (url, request) => {
      assert.equal(url, '/api/organizations-create');
      const input = JSON.parse(request.body);
      requests.push(input);
      if (!receipts.has(input.requestId)) {
        receipts.set(input.requestId, { code: 'ok', organizationId: 'created-team' });
        throw new TypeError('Connection dropped after commit');
      }
      return { status: 200, ok: true, json: async () => receipts.get(input.requestId) };
    },
  });
  const { default: Settings } = await load('src/components/OrganizationSettingsModal.jsx');
  let root;
  try {
    await act(async () => {
      root = create(React.createElement(Settings, {
        userId, isOnline: true, projects: [], onClose() {},
        async onSaved(operation, result) { callbacks.push([operation, result]); },
      }), { createNodeMock: () => ({ showModal() {}, close() {}, focus() {} }) });
    });
    const findButton = label => root.root.findAllByType('button').find(button => button.props.children === label);
    await act(async () => root.root.findByType('input').props.onChange({ target: { value: '  Recovery team ' } }));
    await act(async () => root.root.findByType('form').props.onSubmit({ preventDefault() {} }));
    for (let step = 0; step < 100 && findButton('Retry save')?.props.disabled !== false; step++) {
      await act(async () => delay(5));
    }
    assert.equal(receipts.size, 1);
    assert.equal(callbacks[0][0], 'save-unconfirmed');
    assert.equal(root.root.findByType('input').props.value, '  Recovery team ');
    assert.equal(findButton('Create organisation').props.disabled, true);
    assert.equal(findButton('Retry save').props.disabled, false);
    await act(async () => findButton('Retry save').props.onClick());
    assert.equal(callbacks.at(-1)[0], 'create');
    assert.equal(callbacks.at(-1)[1].organizationId, 'created-team');
    assert.deepEqual(requests, [requests[0], requests[0]]);
    assert.equal(requests[0].name, 'Recovery team');
    assert.equal(receipts.size, 1);
    assert.equal(browserStorage.size, 0);
  } finally {
    if (root) await act(async () => root.unmount());
  }
});
