import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { Writable } from 'node:stream';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { createAccountHandler, resolveAccountOp } from '../../api/account.js';
import { createAccountExportHandler } from '../../api/_accountExport.js';
import { buildAccountExport } from './accountExport.js';

const user = { id: 'account-a', email: 'owner@example.test', created_at: '2026-11-01',
  email_confirmed_at: '2026-11-02', user_metadata: { full_name: 'Export Owner', token: 'secret' } };
const otherId = 'account-b';

function responseRecorder() {
  const chunks = [];
  const headers = new Map();
  const res = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(chunk);
      callback();
    },
  });
  res.setHeader = (key, value) => headers.set(key.toLowerCase(), value);
  res.status = (statusCode) => { res.statusCode = statusCode; return res; };
  res.json = (body) => res.end(JSON.stringify(body));
  return { res, headers, chunks, body: () => JSON.parse(Buffer.concat(chunks).toString()) };
}

async function request(handler, options = {}) {
  const recorder = responseRecorder();
  await handler({
    method: 'POST',
    query: { op: 'export' },
    headers: { origin: 'https://pmworkspace.com', 'x-forwarded-for': '192.0.2.1' },
    ...options,
  }, recorder.res);
  return recorder;
}

// Use the real Supabase query builder while keeping the two accounts and all data synthetic.
function mockSupabase(fixtures = {}, errors = {}, canRead = () => true) {
  const calls = [];
  const supabase = createClient('https://export-fixture.supabase.co', 'fixture-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    realtime: { transport: class UnexpectedWebSocket {
      constructor() {
        throw new Error('Account export tests use the REST transport only.');
      }
    } },
    global: { headers: { Authorization: 'Bearer fixture-token' }, fetch: async (input, { headers }) => {
      const url = new URL(input);
      const name = url.pathname.split('/').at(-1);
      const query = url.searchParams;
      assert.equal(new Headers(headers).get('authorization'), 'Bearer fixture-token');
      calls.push({ name, query });
      const error = errors[name];
      if (error) return Response.json({ code: error, message: 'private database detail' }, { status: 400 });

      const projection = query.get('select');
      const join = projection.match(/export_owner:(\w+)!\w+!inner\(user_id\)/);
      const ownerKey = join ? 'export_owner.user_id' : name === 'user_profiles' ? 'id' : 'user_id';
      assert.equal(query.get(ownerKey), `eq.${user.id}`, `Missing ownership filter on ${name}`);

      const sortKey = query.get('order').split('.')[0];
      const cursor = query.getAll(sortKey).find((filter) => filter.startsWith('gt.'))?.slice(3) ?? '';
      const rows = (fixtures[name] || [])
        .filter((row) => canRead(name, row))
        .filter((row) => (join ? row.export_owner?.user_id : row[ownerKey]) === user.id && row[sortKey] > cursor)
        .sort((left, right) => left[sortKey].localeCompare(right[sortKey]))
        .slice(0, Math.min(2, Number(query.get('limit'))));
      return Response.json(rows);
    } },
  });
  return { supabase, calls };
}

function testHandler({ supabase, ...overrides } = {}) {
  return createAccountHandler({ handleExport: createAccountExportHandler({
    getSupabaseForUser: () => supabase,
    getFinanceSupabase: () => supabase,
    requireUser: async () => user,
    rateLimit: async () => ({ ok: true }),
    logError: () => {},
    metric: () => {},
    ...overrides,
  }) });
}

test('formats the exported account and strips internal fields and nested credentials', () => {
  const payload = buildAccountExport({
    user: { ...user, identities: [{ token: 'secret' }], app_metadata: { provider: 'email' } },
    exportedAt: '2026-11-29T00:00:00.000Z',
    unavailableTables: [],
    tables: {
      user_profiles: [{
        id: user.id, plan: 'pro', subscription_status: 'active', ai_reports_used: 9,
        stripe_customer_id: 'secret', subscription_id: 'secret', billing_revision: 4, is_admin: true,
      }],
      projects: [{ id: 'project-a', user_id: user.id, name: 'Owned project', external_share_link: 'secret',
        tasks: [{ name: 'Keep this task', credentials: [{ auth: 'secret' }] }] }],
      project_members: [{ id: 'member-a', project_id: 'shared-project', user_id: user.id, role: 'editor',
        invited_by_user_id: otherId, member_email: user.email }],
      finance_month_reconciliations: [{ id: 'rec-a', finalize_token: 'secret' }],
      finance_scenario_changes: [{ id: 'scenario-a', payload: {
        label: 'Keep this title', token: 'secret', nested: [{ auth_key: 'secret', p256dh: 'secret', apiKey: 'secret' }],
      } }],
    },
  });

  assert.deepEqual(payload.account, {
    id: user.id, email: user.email, created_at: user.created_at,
    email_confirmed_at: user.email_confirmed_at, user_metadata: { full_name: 'Export Owner' },
  });
  assert.deepEqual(payload.data.user_profiles, {
    id: user.id, plan: 'pro', subscription_status: 'active', ai_reports_used: 9,
  });
  assert.equal(payload.data.projects[0].tasks[0].name, 'Keep this task');
  assert.deepEqual(payload.data.project_members[0], {
    id: 'member-a', project_id: 'shared-project', user_id: user.id, role: 'editor',
  });
  assert.equal(payload.data.finance_scenario_changes[0].payload.label, 'Keep this title');
  assert.doesNotMatch(JSON.stringify(payload), /secret|auth_key|p256dh|finalize_token|is_admin|billing_revision/);
});

test('exports only the caller’s own rows and scoped children, including pages below the requested size', async () => {
  const { supabase, calls } = mockSupabase({
    user_profiles: [{ id: user.id, plan: 'starter' }, { id: otherId, plan: 'pro' }],
    projects: [
      { id: 'p-a', user_id: user.id, name: 'My project', tasks: [{ name: 'My plan' }] },
      { id: 'p-b', user_id: otherId, name: 'Other owner PRIVATE project' },
    ],
    project_members: [
      { id: 'membership-a', user_id: user.id, project_id: 'p-b', role: 'editor' },
      { id: 'membership-b', user_id: otherId, project_id: 'p-a', role: 'editor' },
    ],
    manual_todos: ['1', '2', '3', '4', '5'].map((id) => ({ id, user_id: user.id, title: `Task ${id}` }))
      .concat({ id: '6', user_id: otherId, project_id: 'p-a', title: 'PRIVATE task' }),
    baby_feed_entries: [
      { id: 'feed-a', user_id: user.id, household_project_id: 'shared-household' },
      { id: 'feed-b', user_id: otherId, household_project_id: 'shared-household', notes: 'PRIVATE feed' },
    ],
    finance_profiles: [{ user_id: user.id }, { user_id: otherId, note: 'PRIVATE finance' }],
    life_profiles: [{ user_id: user.id, mission: 'Own mission' }, { user_id: otherId, mission: 'PRIVATE mission' }],
    life_pillars: [
      { id: 'pillar-a', user_id: user.id, name: 'Health' },
      { id: 'pillar-b', user_id: otherId, name: 'PRIVATE pillar' },
    ],
    life_goals: [
      { id: 'goal-a', user_id: user.id, pillar_id: 'pillar-a', title: 'Run weekly' },
      { id: 'goal-b', user_id: otherId, pillar_id: 'pillar-b', title: 'PRIVATE goal' },
    ],
    life_task_links: ['todo-1', 'todo-2', 'todo-3'].map((todo_id) => ({
      todo_id, user_id: user.id, pillar_id: 'pillar-a', goal_id: 'goal-a', plan_year: 2026, plan_month: 12,
    })).concat({ todo_id: 'todo-other', user_id: otherId, pillar_id: 'pillar-b', title: 'PRIVATE link' }),
    life_inbox_items: [
      { id: 'inbox-a', user_id: user.id, title: 'Sort reading list' },
      { id: 'inbox-b', user_id: otherId, title: 'PRIVATE inbox' },
    ],
    ...Object.fromEntries([
      'baby_sleep_entries', 'meal_plan_entries', 'meal_library_ingredients', 'weekly_timesheet_entries',
    ].map((table) => [table, [
      { id: `${table}-a`, export_owner: { user_id: user.id } },
      { id: `${table}-b`, export_owner: { user_id: otherId }, note: 'PRIVATE child' },
    ]])),
  });
  const result = await request(testHandler({ supabase }), {
    query: { op: 'export', user_id: otherId },
    body: { user_id: otherId },
  });
  assert.equal(result.res.statusCode, 200);
  assert.equal(result.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.match(result.headers.get('content-disposition'), /^attachment; filename="pm-workspace-export-\d{4}-\d{2}-\d{2}\.json"$/);
  const payload = result.body();
  assert.equal(payload.schemaVersion, 1);
  assert.equal(payload.account.id, user.id);
  assert.match(result.headers.get('content-disposition'), new RegExp(payload.exportedAt.slice(0, 10)));
  assert.deepEqual(payload.data.projects.map(({ id }) => id), ['p-a']);
  assert.deepEqual(payload.data.project_members, [{ id: 'membership-a', project_id: 'p-b', user_id: user.id, role: 'editor' }]);
  assert.equal(payload.data.manual_todos.length, 5);
  assert.equal(payload.data.baby_feed_entries.length, 1);
  assert.deepEqual(payload.data.life_profiles, [{ user_id: user.id, mission: 'Own mission' }]);
  assert.deepEqual(payload.data.life_pillars.map(({ id }) => id), ['pillar-a']);
  assert.deepEqual(payload.data.life_goals.map(({ id }) => id), ['goal-a']);
  assert.deepEqual(payload.data.life_task_links.map(({ todo_id }) => todo_id), ['todo-1', 'todo-2', 'todo-3']);
  assert.deepEqual(payload.data.life_inbox_items.map(({ id }) => id), ['inbox-a']);
  assert.deepEqual(payload.data.meal_plan_entries, [{ id: 'meal_plan_entries-a' }]);
  assert.deepEqual(payload.unavailableTables, []);
  assert.doesNotMatch(JSON.stringify(payload), /PRIVATE|account-b|export_owner/);
  for (const table of ['baby_sleep_entries', 'meal_plan_entries', 'meal_library_ingredients', 'weekly_timesheet_entries']) {
    assert.equal(payload.data[table].length, 1);
  }
  assert.match(calls.find(({ name }) => name === 'meal_plan_entries').query.get('select'), /!meal_plan_entries_week_id_fkey!inner/);
  assert.ok(calls.every(({ name }) => !['push_subscriptions', 'billing_checkout_sessions', 'project_member_invites'].includes(name)));
});

test('exports only currently accessible authored household rows through the caller-scoped client', async () => {
  const babyProfile = { id: 'baby-a', user_id: user.id };
  const { supabase, calls } = mockSupabase({
    baby_profiles: [babyProfile],
    baby_feed_entries: [{ id: 'feed-a', user_id: user.id }],
    baby_sleep_entries: [{ id: 'sleep-a', export_owner: babyProfile }],
    habit_entries: [{ id: 'habit-a', user_id: user.id }],
    weight_entries: [{ id: 'personal-weight', user_id: user.id }],
  }, {}, (name) => name === 'weight_entries' || activeMembership);
  let activeMembership = true;
  const handler = testHandler({
    supabase,
    getSupabaseForUser: (req) => {
      assert.equal(req.headers.authorization, 'Bearer fixture-token');
      return supabase;
    },
  });
  const download = () => request(handler, { headers: { authorization: 'Bearer fixture-token' } });
  const householdTables = ['baby_profiles', 'baby_feed_entries', 'baby_sleep_entries', 'habit_entries'];
  const active = (await download()).body();
  for (const table of householdTables) assert.equal(active.data[table].length, 1);

  activeMembership = false;
  const revoked = (await download()).body();
  for (const table of householdTables) assert.deepEqual(revoked.data[table], []);
  assert.deepEqual(revoked.data.weight_entries.map(({ id }) => id), ['personal-weight']);
  assert.deepEqual(revoked.unavailableTables, []);
  assert.ok(calls.some(({ name, query }) => (
    name === 'baby_sleep_entries' && query.get('export_owner.user_id') === `eq.${user.id}`
  )));
});

test('retained Finance data is scoped to the Finance owner even when their entitlement is off', async () => {
  const userData = mockSupabase({}, {}, (name) => !name.startsWith('finance_'));
  const finance = mockSupabase({
    finance_goals: [
      { id: 'own-goal', user_id: user.id },
      { id: 'other-household-goal', user_id: otherId },
    ],
  });
  const result = await request(testHandler({
    supabase: userData.supabase,
    getFinanceSupabase: () => finance.supabase,
  }));
  assert.equal(result.res.statusCode, 200);
  assert.deepEqual(result.body().data.finance_goals, [{ id: 'own-goal', user_id: user.id }]);
  assert.equal(new Set(finance.calls.map(({ name }) => name)).size, 11);
  assert.ok(finance.calls.every(({ name, query }) => (
    name.startsWith('finance_') && query.get('user_id') === `eq.${user.id}`
  )));
  assert.ok(userData.calls.every(({ name }) => !name.startsWith('finance_')));
});

test('fails closed when the caller-scoped export client is unavailable', async () => {
  const { supabase, calls } = mockSupabase();
  const result = await request(testHandler({ getFinanceSupabase: () => supabase }));
  assert.equal(result.res.statusCode, 503);
  assert.equal(result.headers.get('content-disposition'), undefined);
  assert.equal(calls.length, 0);
});

test('optional missing tables and their dependent children are reported without dropping other data', async () => {
  const { supabase, calls } = mockSupabase({ projects: [{ id: 'p-a', user_id: user.id }] }, {
    habit_entries: '42P01',
    finance_goals: 'PGRST205',
    baby_profiles: '42P01',
  });
  const result = await request(testHandler({ supabase }));
  assert.equal(result.res.statusCode, 200);
  const payload = result.body();
  assert.deepEqual(payload.unavailableTables, ['baby_profiles', 'habit_entries', 'baby_sleep_entries', 'finance_goals']);
  assert.deepEqual(payload.data.habit_entries, []);
  assert.equal(payload.data.projects.length, 1);
  assert.ok(!calls.some(({ name }) => name === 'baby_sleep_entries'));
});

test('non-missing query failures and missing core tables fail without generating an attachment', async () => {
  for (const errors of [{ projects: '42P01' }, { habit_entries: '42501' }, { meal_plan_entries: 'PGRST200' }]) {
    const { supabase } = mockSupabase({}, errors);
    const logs = [];
    const result = await request(testHandler({ supabase, logError: (entry) => logs.push(entry) }));
    assert.equal(result.res.statusCode, 500);
    assert.equal(result.headers.get('content-disposition'), undefined);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.equal(logs[0].event, 'account_export.failed');
    assert.doesNotMatch(JSON.stringify([logs, result.body()]), /private database detail|owner@example|account-a/);
  }
});

test('streams large JSON attachments in bounded chunks', async () => {
  const notes = '✓'.repeat(1_700_000);
  const { supabase } = mockSupabase({ projects: [
    { id: 'p-a', user_id: user.id, tasks: [{ notes }] },
  ] });
  const result = await request(testHandler({ supabase }));
  assert.equal(result.res.statusCode, 200);
  assert.ok(result.chunks.reduce((bytes, chunk) => bytes + chunk.length, 0) > 4_500_000);
  assert.ok(result.chunks.every((chunk) => chunk.length <= 256 * 1024));
  assert.equal(result.body().data.projects[0].tasks[0].notes, notes);
});

test('handles OPTIONS and enforces methods, authentication, and a strict per-user and IP rate limit', async () => {
  const { supabase, calls } = mockSupabase();
  const handler = testHandler({
    supabase,
    requireUser: async (req, res) => {
      if (req.headers.authorization) return user;
      res.status(401).json({ error: 'Authentication required.' });
      return null;
    },
    rateLimit: async (options) => {
      assert.deepEqual(options, { key: `account-export:${user.id}:192.0.2.1`, max: 3, windowMs: 3_600_000, strictShared: true });
      return { ok: false, retryAfterSeconds: 120 };
    },
  });
  const preflight = await request(handler, { method: 'OPTIONS' });
  assert.equal(preflight.res.statusCode, 200);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://pmworkspace.com');
  assert.equal((await request(handler, { method: 'GET' })).res.statusCode, 405);
  assert.equal((await request(handler)).res.statusCode, 401);
  const limited = await request(handler, { headers: {
    authorization: 'Bearer fixture-token', 'x-forwarded-for': '192.0.2.1',
  } });
  assert.equal(limited.res.statusCode, 429);
  assert.equal(limited.headers.get('retry-after'), '120');
  const unavailable = await request(testHandler({
    supabase,
    rateLimit: async () => ({ ok: false, status: 503 }),
  }));
  assert.equal(unavailable.res.statusCode, 503);
  assert.equal(calls.length, 0);
});

test('dispatches the trailing rewritten operation and rejects unsupported operations', async () => {
  const handler = createAccountHandler({ handleExport: (_req, res) => res.status(200).json({ dispatched: true }) });
  assert.deepEqual((await request(handler)).body(), { dispatched: true });
  assert.deepEqual((await request(handler, { query: { op: ['delete', 'export'] } })).body(), { dispatched: true });
  assert.equal(resolveAccountOp({ url: '/api/account?op=delete&op=export' }), 'export');
  assert.equal((await request(handler, { query: { op: ['export', 'unsupported'] } })).res.statusCode, 404);
  assert.equal((await request(handler, { query: { op: 'unknown' } })).res.statusCode, 404);
});

test('routes the export before the SPA fallback and stays within the Vercel function ceiling', async () => {
  const config = JSON.parse(await readFile(new URL('../../vercel.json', import.meta.url), 'utf8'));
  const exportIndex = config.rewrites.findIndex(({ source }) => source === '/api/account-export');
  assert.equal(config.rewrites[exportIndex]?.destination, '/api/account?op=export');
  assert.ok(exportIndex < config.rewrites.findIndex(({ source }) => source === '/((?!api/).*)'));
  const functions = (await readdir(new URL('../../api', import.meta.url), { withFileTypes: true }))
    .filter((entry) => entry.isFile() && !entry.name.startsWith('_') && entry.name.endsWith('.js'));
  assert.ok(functions.length <= 12);
  assert.equal(functions.some(({ name }) => name === 'account.js'), true);
});
