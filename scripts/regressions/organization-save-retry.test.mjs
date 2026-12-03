import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { React, create, act, sourceModules } from './react-source-runtime.mjs';

async function mountCreate(t, onRequest) {
  const requests = [];
  const callbacks = [];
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
      const result = onRequest(input, requests.length);
      return { status: result.code === 'ok' ? 200 : 404, ok: result.code === 'ok', json: async () => result };
    },
  });
  const { default: Settings } = await load('src/components/OrganizationSettingsModal.jsx');
  let root;
  await act(async () => {
    root = create(React.createElement(Settings, {
      userId, isOnline: true, projects: [], onClose() {},
      async onSaved(operation, result) { callbacks.push([operation, result]); },
    }), { createNodeMock: () => ({ showModal() {}, close() {}, focus() {} }) });
  });
  t.after(async () => act(async () => root.unmount()));
  const button = label => root.root.findAllByType('button').find(node => node.props.children === label);
  const submit = async () => {
    await act(async () => root.root.findByType('input').props.onChange({ target: { value: '  Recovery team ' } }));
    await act(async () => root.root.findByType('form').props.onSubmit({ preventDefault() {} }));
    for (let step = 0; step < 100 && button('Saving…'); step++) await act(async () => delay(5));
    assert.equal(button('Saving…'), undefined);
  };
  const retry = async () => act(async () => button('Retry save').props.onClick());
  return { root, submit, retry, button, requests, callbacks, browserStorage };
}

test('a lost create response keeps the name and retries the same operation after refreshing access', async t => {
  const receipts = new Map();
  const ui = await mountCreate(t, input => {
    if (!receipts.has(input.requestId)) {
      receipts.set(input.requestId, { code: 'ok', organizationId: 'created-team' });
      throw new TypeError('Connection dropped after commit');
    }
    return receipts.get(input.requestId);
  });
  await ui.submit();
  assert.equal(ui.callbacks[0][0], 'save-unconfirmed');
  assert.equal(ui.root.root.findByType('input').props.value, '  Recovery team ');
  assert.equal(ui.button('Create organisation').props.disabled, true);
  await ui.retry();
  assert.equal(ui.callbacks.at(-1)[1].organizationId, 'created-team');
  assert.deepEqual(ui.requests, [ui.requests[0], ui.requests[0]]);
  assert.equal(ui.requests[0].name, 'Recovery team');
  assert.equal(receipts.size, 1);
  assert.equal(ui.browserStorage.size, 0);
});

const replacementId = '9ab299a9-01ff-4bfb-9d34-b014b6daa382';

test('a fresh create advances a closed receipt on the first click and retains its replacement if the response is lost', async t => {
  const ui = await mountCreate(t, (_input, count) => {
    if (count === 1) return { code: 'not_found', nextCreateRequestId: replacementId };
    if (count === 2) throw new TypeError('Connection dropped after replacement commit');
    return { code: 'ok', organizationId: 'replacement-team' };
  });
  await ui.submit();
  assert.deepEqual(ui.requests.map(input => input.requestId), [ui.requests[0].requestId, replacementId]);
  assert.notEqual(ui.requests[0].requestId, replacementId);
  assert.deepEqual([...ui.browserStorage.values()], [replacementId]);
  await ui.retry();
  assert.deepEqual(ui.requests[2], ui.requests[1]);
  assert.equal(ui.callbacks.at(-1)[1].organizationId, 'replacement-team');
  assert.equal(ui.browserStorage.size, 0);
});

test('plain not_found and retrying a closed save never create a replacement automatically', async t => {
  const ui = await mountCreate(t, (_input, count) => {
    if (count === 1) return { code: 'not_found' };
    if (count === 2) throw new TypeError('Connection dropped');
    return { code: 'not_found', nextCreateRequestId: replacementId };
  });
  await ui.submit();
  assert.equal(ui.requests.length, 1);
  await ui.submit();
  assert.equal(ui.requests.length, 2);
  await ui.retry();
  assert.equal(ui.requests.length, 3);
  assert.deepEqual(ui.requests[2], ui.requests[1]);
  assert.equal(ui.browserStorage.size, 0);
});
