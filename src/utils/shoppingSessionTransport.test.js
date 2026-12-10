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

const parseCursorFilter = (raw) => {
  if (!raw) return null;
  const match = String(raw).match(/^\(?created_at\.lt\."([^"]+)",and\(created_at\.eq\."([^"]+)",id\.lt\."([^"]+)"\)\)?$/);
  if (!match || match[1] !== match[2]) throw new Error(`Unexpected cursor filter: ${raw}`);
  return { createdAt: match[1], id: match[3] };
};

const sortDescByCursor = (rows) => [...rows].sort((a, b) => (
  b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id)
));

const filterAfterCursor = (rows, cursor) => {
  if (!cursor) return rows;
  return rows.filter((row) => (
    row.created_at < cursor.createdAt
    || (row.created_at === cursor.createdAt && row.id < cursor.id)
  ));
};

test('current-list refresh is project-scoped and rejects rows from another list', async () => {
  let target;
  let headers;
  const fixture = setup({ fetchImpl: async (url, options) => {
    target = new URL(url);
    headers = new Headers(options.headers);
    return { ok: true, json: async () => [{ id: 'row', project_id: 'other-project', created_at: '2026-12-10T10:00:00.000000+00:00' }] };
  } });
  await assert.rejects(fixture.transport.readProject('project-a'));
  assert.equal(target.searchParams.get('project_id'), 'eq.project-a');
  assert.equal(target.searchParams.get('order'), 'created_at.desc,id.desc');
  assert.equal(target.searchParams.get('offset'), null);
  assert.equal(target.searchParams.get('limit'), '1000');
  assert.equal(headers.get('Prefer'), 'count=exact');
  assert.equal(headers.get('Authorization'), 'Bearer synthetic-owner-token');
});

test('readProject paginates via immutable keyset cursor preserving microsecond +00:00 timestamps and equal-timestamp ties', async () => {
  const serverRows = [
    { id: 'open-newest', project_id: 'project-a', title: 'Fresh milk', status: 'Open', created_at: '2026-12-10T10:05:00.123456+00:00' },
    { id: 'open-older', project_id: 'project-a', title: 'Bread', status: 'Open', created_at: '2026-12-10T10:04:00.000000+00:00' },
    { id: 'done-3', project_id: 'project-a', title: 'Done 3', status: 'Done', created_at: '2026-12-10T10:03:00.000000+00:00' },
    { id: 'done-2', project_id: 'project-a', title: 'Done 2', status: 'Done', created_at: '2026-12-10T10:03:00.000000+00:00' },
    { id: 'done-1', project_id: 'project-a', title: 'Done 1', status: 'Done', created_at: '2026-12-10T10:01:00.000000+00:00' },
  ];
  const calls = [];
  const fixture = setup({
    pageSize: 5,
    fetchImpl: async (url, options) => {
      const target = new URL(url);
      const rawOr = target.searchParams.get('or');
      const cursor = parseCursorFilter(rawOr);
      const limit = Number(target.searchParams.get('limit'));
      calls.push({
        rawOr,
        offset: target.searchParams.get('offset'),
        limit,
        prefer: new Headers(options.headers).get('Prefer'),
        order: target.searchParams.get('order'),
      });
      // Simulate server db-max-rows capping page size below requested limit (2 rows/page).
      const remaining = filterAfterCursor(sortDescByCursor(serverRows), cursor);
      const slice = remaining.slice(0, 2);
      const end = slice.length > 0 ? slice.length - 1 : 0;
      return {
        ok: true,
        headers: new Headers({ 'content-range': `0-${end}/${remaining.length}` }),
        json: async () => slice,
      };
    },
  });

  const rows = await fixture.transport.readProject('project-a');
  assert.equal(calls.length, 3);
  assert.equal(calls[0].rawOr, null);
  assert.equal(calls[1].rawOr, '(created_at.lt."2026-12-10T10:04:00.000000+00:00",and(created_at.eq."2026-12-10T10:04:00.000000+00:00",id.lt."open-older"))');
  assert.equal(calls[2].rawOr, '(created_at.lt."2026-12-10T10:03:00.000000+00:00",and(created_at.eq."2026-12-10T10:03:00.000000+00:00",id.lt."done-2"))');
  assert.ok(calls.every(c => c.offset === null && c.limit === 5 && c.prefer === 'count=exact' && c.order === 'created_at.desc,id.desc'));
  assert.deepEqual(rows.map(row => row.id), ['open-newest', 'open-older', 'done-3', 'done-2', 'done-1']);
});

test('readProject does not skip items when another household member marks a page-1 row Done or deletes it between pages', async () => {
  let serverRows = [
    { id: 'item-a', project_id: 'project-a', title: 'Apples', status: 'Open', created_at: '2026-12-10T10:05:00.123456+00:00' },
    { id: 'item-b', project_id: 'project-a', title: 'Bananas', status: 'Open', created_at: '2026-12-10T10:04:00.000000+00:00' },
    { id: 'item-c', project_id: 'project-a', title: 'Carrots', status: 'Open', created_at: '2026-12-10T10:03:00.000000+00:00' },
    { id: 'item-d', project_id: 'project-a', title: 'Dates', status: 'Open', created_at: '2026-12-10T10:02:00.000000+00:00' },
    { id: 'item-e', project_id: 'project-a', title: 'Eggs', status: 'Done', created_at: '2026-12-10T10:01:00.000000+00:00' },
  ];
  let requestCount = 0;
  const fixture = setup({
    pageSize: 2,
    fetchImpl: async (url) => {
      requestCount += 1;
      const cursor = parseCursorFilter(new URL(url).searchParams.get('or'));
      const remaining = filterAfterCursor(sortDescByCursor(serverRows), cursor);
      const slice = remaining.slice(0, 2);
      if (requestCount === 1) {
        // Concurrent household edits after page 1 returns: item-a marked Done, item-b deleted, item-f added at top.
        serverRows = serverRows
          .map(row => (row.id === 'item-a' ? { ...row, status: 'Done' } : row))
          .filter(row => row.id !== 'item-b')
          .concat({ id: 'item-f', project_id: 'project-a', title: 'Flour', status: 'Open', created_at: '2026-12-10T10:06:00.000000+00:00' });
      }
      return {
        ok: true,
        headers: new Headers({ 'content-range': `0-${Math.max(0, slice.length - 1)}/${remaining.length}` }),
        json: async () => slice,
      };
    },
  });

  const rows = await fixture.transport.readProject('project-a');
  assert.deepEqual(rows.map(row => row.id), ['item-a', 'item-b', 'item-c', 'item-d', 'item-e']);
});

test('readProject deduplicates rows overlapping across page boundaries', async () => {
  const pages = [
    {
      rows: [
        { id: 'a', project_id: 'project-a', created_at: '2026-12-10T10:03:00Z' },
        { id: 'b', project_id: 'project-a', created_at: '2026-12-10T10:02:00Z' },
      ],
      range: '0-1/3',
    },
    {
      rows: [
        { id: 'b', project_id: 'project-a', created_at: '2026-12-10T10:02:00Z' },
        { id: 'c', project_id: 'project-a', created_at: '2026-12-10T10:01:00Z' },
      ],
      range: '0-1/2',
    },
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
          json: async () => [
            { id: 'a', project_id: 'project-a', created_at: '2026-12-10T10:04:00Z' },
            { id: 'b', project_id: 'project-a', created_at: '2026-12-10T10:03:00Z' },
          ],
        };
      }
      pageOneReady.resolve();
      await releasePageTwo.promise;
      return {
        ok: true,
        headers: new Headers({ 'content-range': '0-1/2' }),
        json: async () => [
          { id: 'c', project_id: 'project-a', created_at: '2026-12-10T10:02:00Z' },
          { id: 'd', project_id: 'project-a', created_at: '2026-12-10T10:01:00Z' },
        ],
      };
    },
  });

  const reading = fixture.transport.readProject('project-a');
  await pageOneReady.promise;
  fixture.switchOwner('other');
  releasePageTwo.resolve();
  await assert.rejects(reading, error => error.code === 'JOURNAL_OWNER_CHANGED');
});

test('readProject fails closed when cursor fields are missing, stalled, or maxPages is exceeded', async () => {
  const missingCursor = setup({
    pageSize: 2,
    fetchImpl: async () => ({
      ok: true,
      headers: new Headers({ 'content-range': '0-1/4' }),
      json: async () => [{ id: 'a', project_id: 'project-a' }, { id: 'b', project_id: 'project-a' }],
    }),
  });
  await assert.rejects(missingCursor.transport.readProject('project-a'), /Unable to confirm this grocery list/);

  const stalledCursor = setup({
    pageSize: 2,
    fetchImpl: async () => ({
      ok: true,
      headers: new Headers({ 'content-range': '0-1/4' }),
      json: async () => [
        { id: 'a', project_id: 'project-a', created_at: '2026-12-10T10:02:00Z' },
        { id: 'b', project_id: 'project-a', created_at: '2026-12-10T10:01:00Z' },
      ],
    }),
  });
  await assert.rejects(stalledCursor.transport.readProject('project-a'), /Unable to confirm this grocery list/);

  let seq = 10;
  const maxPagesOverflow = setup({
    pageSize: 2,
    maxPages: 2,
    fetchImpl: async () => {
      const n1 = seq--;
      const n2 = seq--;
      return {
        ok: true,
        headers: new Headers({ 'content-range': '0-1/10' }),
        json: async () => [
          { id: crypto.randomUUID(), project_id: 'project-a', created_at: `2026-12-10T10:${String(n1).padStart(2, '0')}:00Z` },
          { id: crypto.randomUUID(), project_id: 'project-a', created_at: `2026-12-10T10:${String(n2).padStart(2, '0')}:00Z` },
        ],
      };
    },
  });
  await assert.rejects(maxPagesOverflow.transport.readProject('project-a'), /Unable to confirm this grocery list/);
});
