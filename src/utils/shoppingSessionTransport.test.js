import test from 'node:test';
import assert from 'node:assert/strict';
import { createShoppingSessionTransport } from './shoppingSessionTransport.js';

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { resolve, promise }; };
const session = { data: { session: { user: { id: 'owner' }, access_token: 'synthetic-owner-token' } } };
function setup(overrides = {}) {
  let owner = 'owner';
  const abort = new AbortController();
  const requests = [];
  const transport = createShoppingSessionTransport({ userId: 'owner', getCurrentUserId: () => owner,
    url: 'https://database.example.test', anonKey: 'synthetic-public-key', signal: abort.signal,
    supabaseClient: { auth: { getSession: async () => session } },
    fetchImpl: async (url, options) => { requests.push({ url, options }); return { ok: true, json: async () => ({ confirmed: true }) }; },
    ...overrides });
  return { transport, requests, abort, switchOwner: value => { owner = value; } };
}

test('Shopping dispatch pins a verified owner token and cannot call a legacy RPC', async () => {
  const fixture = setup();
  assert.equal((await fixture.transport.rpc('apply_shopping_list_add_v3', { target_title: 'Milk' })).error, null);
  assert.equal(fixture.requests[0].options.headers.Authorization, 'Bearer synthetic-owner-token');
  assert.equal(fixture.requests[0].url, 'https://database.example.test/rest/v1/rpc/apply_shopping_list_add_v3');
  assert.ok((await fixture.transport.rpc('apply_shopping_list_add_v2', {})).error);
  assert.equal(fixture.requests.length, 1);
});

test('changing owners during session acquisition prevents HTTP dispatch', async () => {
  const gate = deferred();
  const fixture = setup({ supabaseClient: { auth: { getSession: () => gate.promise } } });
  const pending = fixture.transport.rpc('apply_shopping_list_add_v3', {});
  fixture.switchOwner('other'); gate.resolve(session);
  assert.equal((await pending).error.code, 'JOURNAL_OWNER_CHANGED');
  assert.equal(fixture.requests.length, 0);
});

test('a mismatched captured session never dispatches even when the UI owner is unchanged', async () => {
  const fixture = setup({ supabaseClient: { auth: { getSession: async () => ({ data: { session: {
    user: { id: 'other' }, access_token: 'synthetic-other-token' } } }) } } });
  assert.equal((await fixture.transport.rpc('apply_shopping_list_add_v3', {})).error.code, 'JOURNAL_OWNER_CHANGED');
  assert.equal(fixture.requests.length, 0);
});

test('closing the session permanently fences A to B to A recovery', async () => {
  const fixture = setup(); fixture.switchOwner('other'); fixture.abort.abort(); fixture.switchOwner('owner');
  assert.equal((await fixture.transport.rpc('apply_shopping_list_add_v3', {})).error.code, 'JOURNAL_OWNER_CHANGED');
  assert.equal(fixture.requests.length, 0);
});

test('a response arriving after close is rejected', async () => {
  const entered = deferred(), release = deferred();
  const fixture = setup({ fetchImpl: async () => { entered.resolve(); await release.promise; return { ok: true, json: async () => ({}) }; } });
  const pending = fixture.transport.rpc('apply_shopping_list_add_v3', {});
  await entered.promise; fixture.abort.abort(); release.resolve();
  assert.equal((await pending).error.code, 'JOURNAL_OWNER_CHANGED');
});

test('current-list refresh is project-scoped and rejects rows from another list', async () => {
  let target;
  let headers;
  const fixture = setup({ fetchImpl: async (url, options) => {
    target = new URL(url);
    headers = new Headers(options.headers);
    return { ok: true, json: async () => [{ id: 'row', project_id: 'other-project' }] };
  } });
  await assert.rejects(fixture.transport.readProject('project-a'));
  assert.equal(target.searchParams.get('project_id'), 'eq.project-a');
  assert.equal(target.searchParams.get('order'), 'status.desc,created_at.desc,id.desc');
  assert.equal(headers.get('Prefer'), 'count=exact');
  assert.equal(headers.get('Authorization'), 'Bearer synthetic-owner-token');
});

test('readProject paginates when Content-Range indicates more rows and preserves newly added open items', async () => {
  const serverRows = [
    { id: 'open-newest', project_id: 'project-a', title: 'Fresh milk', status: 'Open' },
    { id: 'open-older', project_id: 'project-a', title: 'Bread', status: 'Open' },
    { id: 'done-3', project_id: 'project-a', title: 'Done 3', status: 'Done' },
    { id: 'done-2', project_id: 'project-a', title: 'Done 2', status: 'Done' },
    { id: 'done-1', project_id: 'project-a', title: 'Done 1', status: 'Done' },
  ];
  const calls = [];
  const fixture = setup({
    pageSize: 5,
    fetchImpl: async (url, options) => {
      const target = new URL(url);
      const offset = Number(target.searchParams.get('offset'));
      const limit = Number(target.searchParams.get('limit'));
      calls.push({ offset, limit, prefer: new Headers(options.headers).get('Prefer'), order: target.searchParams.get('order') });
      // Simulate server db-max-rows capping page size below requested limit (2 rows/page).
      const slice = serverRows.slice(offset, offset + 2);
      const end = offset + slice.length - 1;
      return {
        ok: true,
        headers: new Headers({ 'content-range': `${offset}-${end}/${serverRows.length}` }),
        json: async () => slice,
      };
    },
  });

  const rows = await fixture.transport.readProject('project-a');
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map(c => c.offset), [0, 2, 4]);
  assert.ok(calls.every(c => c.limit === 5 && c.prefer === 'count=exact' && c.order === 'status.desc,created_at.desc,id.desc'));
  assert.deepEqual(rows.map(row => row.id), ['open-newest', 'open-older', 'done-3', 'done-2', 'done-1']);
});

test('readProject deduplicates rows overlapping across page boundaries', async () => {
  const pages = [
    { rows: [{ id: 'a', project_id: 'project-a' }, { id: 'b', project_id: 'project-a' }], range: '0-1/4' },
    { rows: [{ id: 'b', project_id: 'project-a' }, { id: 'c', project_id: 'project-a' }], range: '2-3/4' },
  ];
  let index = 0;
  const fixture = setup({
    pageSize: 2,
    fetchImpl: async () => {
      const page = pages[index++];
      return {
        ok: true,
        headers: new Headers({ 'content-range': page.range }),
        json: async () => page.rows,
      };
    },
  });

  const rows = await fixture.transport.readProject('project-a');
  assert.deepEqual(rows.map(row => row.id), ['a', 'b', 'c']);
});

test('readProject rejects with JOURNAL_OWNER_CHANGED if owner switches between pages', async () => {
  const pageOneReady = deferred();
  const releasePageTwo = deferred();
  let page = 0;
  let fixture;
  fixture = setup({
    pageSize: 2,
    fetchImpl: async () => {
      page += 1;
      if (page === 1) {
        return {
          ok: true,
          headers: new Headers({ 'content-range': '0-1/4' }),
          json: async () => [{ id: 'a', project_id: 'project-a' }, { id: 'b', project_id: 'project-a' }],
        };
      }
      pageOneReady.resolve();
      await releasePageTwo.promise;
      return {
        ok: true,
        headers: new Headers({ 'content-range': '2-3/4' }),
        json: async () => [{ id: 'c', project_id: 'project-a' }, { id: 'd', project_id: 'project-a' }],
      };
    },
  });

  const reading = fixture.transport.readProject('project-a');
  await pageOneReady.promise;
  fixture.switchOwner('other');
  releasePageTwo.resolve();
  await assert.rejects(reading, error => error.code === 'JOURNAL_OWNER_CHANGED');
});

test('readProject fails closed when maxPages is exceeded', async () => {
  const fixture = setup({
    pageSize: 2,
    maxPages: 2,
    fetchImpl: async () => ({
      ok: true,
      headers: new Headers({ 'content-range': '0-1/10' }),
      json: async () => [{ id: crypto.randomUUID(), project_id: 'project-a' }, { id: crypto.randomUUID(), project_id: 'project-a' }],
    }),
  });

  await assert.rejects(fixture.transport.readProject('project-a'), /Unable to confirm this grocery list/);
});

