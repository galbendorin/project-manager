import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PAT_PREFIX,
  authenticateExternalRequest,
  generatePersonalAccessToken,
  hashPersonalAccessToken,
} from '../../api/_patAuth.js';
import { createPatTokensHandler } from '../../api/_patTokens.js';
import { createQuickCaptureHandler } from '../../api/_quickCapture.js';
import { createMcpServerHandler } from '../../api/_mcpServer.js';

const createMockRes = () => {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    body: null,
    setHeader(key, value) { headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
    end() { return this; },
  };
};

const createFakeDb = ({
  tokens = [],
  projects = [],
  projectMembers = [],
  orgMembers = [],
  organizations = [],
  todos = [],
  userProfiles = [],
  lifeProfiles = [],
  lifePillars = [],
  lifeTaskLinks = [],
  lifeInboxItems = [],
  failTableInsert = null,
} = {}) => {
  const insertedTodos = [];
  let seq = 1;

  const filterRows = (rows, filters) => rows.filter((row) => filters.every((f) => {
    if (f.op === 'eq') return row[f.col] === f.val;
    if (f.op === 'is') return (row[f.col] ?? null) === f.val;
    if (f.op === 'not' && f.innerOp === 'is') return (row[f.col] ?? null) !== f.val;
    if (f.op === 'in') return f.val.includes(row[f.col]);
    if (f.op === 'or') {
      // Minimal parser for our exact `.or('and(project_id.is.null,user_id.eq.<uid>),project_id.in.(...)')`
      const uidMatch = /user_id\.eq\.([^),]+)/.exec(f.expr);
      const inMatch = /project_id\.in\.\(([^)]+)\)/.exec(f.expr);
      const allowPersonal = uidMatch && row.project_id === null && row.user_id === uidMatch[1];
      const allowProject = inMatch && inMatch[1].split(',').includes(row.project_id);
      return Boolean(allowPersonal || allowProject);
    }
    return true;
  }));

  const pickCols = (row, selectClause) => {
    if (!row || !selectClause || selectClause === '*') return { ...row };
    const out = {};
    for (const col of selectClause.split(',').map((s) => s.trim()).filter(Boolean)) {
      out[col] = row[col];
    }
    return out;
  };

  const storeMap = {
    personal_access_tokens: tokens,
    projects,
    project_members: projectMembers,
    organization_members: orgMembers,
    organizations,
    manual_todos: todos,
    user_profiles: userProfiles,
    life_profiles: lifeProfiles,
    life_pillars: lifePillars,
    life_task_links: lifeTaskLinks,
    life_inbox_items: lifeInboxItems,
  };

  return {
    insertedTodos,
    tokens,
    todos,
    lifeProfiles,
    lifePillars,
    lifeTaskLinks,
    lifeInboxItems,
    from(table) {
      const store = storeMap[table] || [];

      const buildChain = (action = 'select', payload = null, selectClause = '*') => {
        const filters = [];
        let limitVal = null;
        let orderOpts = null;

        const exec = () => {
          if (table === 'organization_members' && String(selectClause).split(',').map((s) => s.trim()).includes('id')) {
            return { data: null, error: { code: '42703', message: 'column organization_members.id does not exist' } };
          }
          if (table === 'organizations') {
            const cols = String(selectClause).split(',').map((s) => s.trim());
            const missing = cols.find((col) => col === 'status' || col === 'closed_at' || col === 'deleted_at');
            if (missing) {
              return { data: null, error: { code: '42703', message: `column organizations.${missing} does not exist` } };
            }
          }
          if (action === 'insert') {
            if (failTableInsert && failTableInsert === table) {
              return { data: null, error: { code: 'XX000', message: `Injected insert failure for ${table}` } };
            }
            const newRow = {
              id: payload.id || `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`,
              created_at: '2026-12-20T14:00:00.000Z',
              updated_at: '2026-12-20T14:00:00.000Z',
              revoked_at: null,
              last_used_at: null,
              ...payload,
            };
            store.push(newRow);
            if (table === 'manual_todos') insertedTodos.push(newRow);
            return { data: pickCols(newRow, selectClause), error: null };
          }
          if (action === 'update') {
            const matched = filterRows(store, filters);
            for (const row of matched) Object.assign(row, payload);
            return { data: matched.map((r) => pickCols(r, selectClause)), error: null };
          }
          if (action === 'delete') {
            const matched = new Set(filterRows(store, filters));
            const remaining = store.filter((row) => !matched.has(row));
            store.length = 0;
            store.push(...remaining);
            return { data: [...matched].map((r) => pickCols(r, selectClause)), error: null };
          }
          let matched = filterRows(store, filters);
          if (orderOpts) {
            matched = [...matched].sort((a, b) => {
              const av = a[orderOpts.col];
              const bv = b[orderOpts.col];
              const cmp = typeof av === 'number' && typeof bv === 'number'
                ? av - bv
                : String(av ?? '').localeCompare(String(bv ?? ''));
              return orderOpts.ascending ? cmp : -cmp;
            });
          }
          if (limitVal != null) matched = matched.slice(0, limitVal);
          return { data: matched.map((r) => pickCols(r, selectClause)), error: null };
        };

        const chain = {
          select(clause = '*') { selectClause = clause; return chain; },
          eq(col, val) { filters.push({ op: 'eq', col, val }); return chain; },
          is(col, val) { filters.push({ op: 'is', col, val }); return chain; },
          not(col, innerOp, val) { filters.push({ op: 'not', col, innerOp, val }); return chain; },
          in(col, val) { filters.push({ op: 'in', col, val }); return chain; },
          or(expr) { filters.push({ op: 'or', expr }); return chain; },
          order(col, opts = {}) { orderOpts = { col, ascending: opts.ascending !== false }; return chain; },
          limit(n) { limitVal = n; return chain; },
          async single() {
            const res = exec();
            if (res.error) return res;
            const row = Array.isArray(res.data) ? res.data[0] : res.data;
            return row ? { data: row, error: null } : { data: null, error: { code: 'PGRST116', message: 'Not found' } };
          },
          async maybeSingle() {
            const res = exec();
            if (res.error) return res;
            const row = Array.isArray(res.data) ? res.data[0] : res.data;
            return { data: row || null, error: null };
          },
          then(resolve, reject) {
            return Promise.resolve(exec()).then(resolve, reject);
          },
        };
        return chain;
      };

      return {
        select(clause = '*') { return buildChain('select', null, clause); },
        insert(payload) { return buildChain('insert', payload); },
        update(payload) { return buildChain('update', payload); },
        delete() { return buildChain('delete'); },
      };
    },
  };
};

const userA = '11111111-1111-4111-8111-111111111111';
const userB = '22222222-2222-4222-8222-222222222222';
const ownProject = '33333333-3333-4333-8333-333333333333';
const foreignProject = '44444444-4444-4444-8444-444444444444';
const orgViewerProject = '55555555-5555-4555-8555-555555555555';
const orgMemberProject = '66666666-6666-4666-8666-666666666666';

test('PAT CRUD creates hashed-only tokens, lists metadata without token_hash, and revokes cleanly', async () => {
  const db = createFakeDb();
  const handler = createPatTokensHandler({
    supabase: db,
    applyCors: () => {},
    requireUser: async () => ({ id: userA }),
    rateLimit: async () => ({ ok: true }),
    now: () => new Date('2026-12-20T14:00:00Z'),
  });

  const createRes = createMockRes();
  await handler({ method: 'POST', headers: {}, body: { name: 'iPhone Siri', scopes: ['tasks:write'], expiresInDays: 90 } }, createRes);
  assert.equal(createRes.statusCode, 201);
  assert.equal(createRes.body.ok, true);
  assert.ok(createRes.body.token.startsWith(PAT_PREFIX));
  assert.equal('token_hash' in createRes.body.record, false);
  assert.equal(db.tokens[0].token_hash, hashPersonalAccessToken(createRes.body.token));

  const listRes = createMockRes();
  await handler({ method: 'GET', headers: {} }, listRes);
  assert.equal(listRes.statusCode, 200);
  assert.equal(listRes.body.tokens.length, 1);
  assert.equal('token_hash' in listRes.body.tokens[0], false);

  const revokeRes = createMockRes();
  await handler({ method: 'DELETE', headers: {}, body: { id: createRes.body.record.id } }, revokeRes);
  assert.equal(revokeRes.statusCode, 200);
  assert.ok(db.tokens[0].revoked_at);
});

test('authenticateExternalRequest rejects missing, expired, revoked, and missing-scope PATs', async () => {
  const active = generatePersonalAccessToken();
  const expired = generatePersonalAccessToken();
  const revoked = generatePersonalAccessToken();
  const db = createFakeDb({
    tokens: [
      { id: 't1', user_id: userA, token_hash: active.tokenHash, scopes: ['tasks:read'], expires_at: null, revoked_at: null },
      { id: 't2', user_id: userA, token_hash: expired.tokenHash, scopes: ['tasks:write'], expires_at: '2026-01-01T00:00:00Z', revoked_at: null },
      { id: 't3', user_id: userA, token_hash: revoked.tokenHash, scopes: ['tasks:write'], expires_at: null, revoked_at: '2026-12-19T00:00:00Z' },
    ],
  });
  const now = () => new Date('2026-12-20T14:00:00Z');

  assert.equal((await authenticateExternalRequest({ headers: {} }, { supabase: db, now })).status, 401);
  assert.equal((await authenticateExternalRequest({ headers: { authorization: `Bearer ${expired.rawToken}` } }, { supabase: db, now })).status, 401);
  assert.equal((await authenticateExternalRequest({ headers: { authorization: `Bearer ${revoked.rawToken}` } }, { supabase: db, now })).status, 401);
  assert.equal(
    (await authenticateExternalRequest({ headers: { authorization: `Bearer ${active.rawToken}` } }, { requiredScope: 'tasks:write', supabase: db, now })).status,
    403,
  );
  const ok = await authenticateExternalRequest({ headers: { authorization: `Bearer ${active.rawToken}` } }, { requiredScope: 'tasks:read', supabase: db, now });
  assert.equal(ok.ok, true);
  assert.equal(ok.userId, userA);
});

test('quick-capture creates timed reminder, enforces tenant/viewer isolation, validates payloads, and rate limits', async () => {
  const pat = generatePersonalAccessToken();
  const db = createFakeDb({
    tokens: [{ id: 't1', user_id: userA, token_hash: pat.tokenHash, scopes: ['tasks:write'], expires_at: null, revoked_at: null }],
    projects: [
      { id: ownProject, name: 'Client Alpha', user_id: userA, organization_id: null },
      { id: foreignProject, name: 'Foreign Co', user_id: userB, organization_id: null },
      { id: orgViewerProject, name: 'ReadOnly Org Proj', user_id: userB, organization_id: 'org-viewer' },
      { id: orgMemberProject, name: 'Active Org Proj', user_id: userB, organization_id: 'org-member' },
    ],
    orgMembers: [
      { organization_id: 'org-viewer', user_id: userA, role: 'viewer' },
      { organization_id: 'org-member', user_id: userA, role: 'member' },
    ],
  });

  const handler = createQuickCaptureHandler({
    supabase: db,
    applyCors: () => {},
    rateLimit: async () => ({ ok: true }),
    now: () => new Date('2026-12-20T14:00:00Z'),
  });

  // Positive: Siri dictation with time into own project
  const okRes = createMockRes();
  await handler({
    method: 'POST',
    headers: { authorization: `Bearer ${pat.rawToken}` },
    body: { text: 'Call dentist tomorrow at 9:30', projectId: ownProject, reminderTimezone: 'Europe/London' },
  }, okRes);
  assert.equal(okRes.statusCode, 201);
  assert.equal(okRes.body.task.title, 'Call dentist');
  assert.equal(okRes.body.task.remindAt, '2026-12-21T09:30:00.000Z');
  assert.equal(okRes.body.task.projectId, ownProject);

  // Positive: Active org member project write (uses composite key without id)
  const orgOkRes = createMockRes();
  await handler({
    method: 'POST',
    headers: { authorization: `Bearer ${pat.rawToken}` },
    body: { title: 'Org task', projectId: orgMemberProject },
  }, orgOkRes);
  assert.equal(orgOkRes.statusCode, 201);

  const countBeforeNegatives = db.insertedTodos.length;

  // Negative: foreign tenant projectId -> 403, zero inserts
  const foreignRes = createMockRes();
  await handler({
    method: 'POST',
    headers: { authorization: `Bearer ${pat.rawToken}` },
    body: { title: 'Hack foreign', projectId: foreignProject },
  }, foreignRes);
  assert.equal(foreignRes.statusCode, 403);

  // Negative: org viewer role -> 403, zero inserts
  const viewerRes = createMockRes();
  await handler({
    method: 'POST',
    headers: { authorization: `Bearer ${pat.rawToken}` },
    body: { title: 'Viewer write', projectId: orgViewerProject },
  }, viewerRes);
  assert.equal(viewerRes.statusCode, 403);

  // Negative: malformed JSON -> 400, zero inserts
  const badRes = createMockRes();
  await handler({
    method: 'POST',
    headers: { authorization: `Bearer ${pat.rawToken}` },
    body: '{bad json',
  }, badRes);
  assert.equal(badRes.statusCode, 400);

  assert.equal(db.insertedTodos.length, countBeforeNegatives);

  // Negative: rate limited -> 429
  const limitedHandler = createQuickCaptureHandler({
    supabase: db,
    applyCors: () => {},
    rateLimit: async () => ({ ok: false, status: 429, limit: 60, remaining: 0, retryAfterSeconds: 30 }),
  });
  const limitRes = createMockRes();
  await limitedHandler({ method: 'POST', headers: { authorization: `Bearer ${pat.rawToken}` }, body: { title: 'Blocked' } }, limitRes);
  assert.equal(limitRes.statusCode, 429);
});

test('MCP server supports initialize, tools/list, and tools/call with both PAT and Supabase JWT', async () => {
  const pat = generatePersonalAccessToken();
  const db = createFakeDb({
    tokens: [{ id: 't1', user_id: userA, token_hash: pat.tokenHash, scopes: ['projects:read', 'tasks:read', 'tasks:write'], expires_at: null, revoked_at: null }],
    projects: [
      { id: ownProject, name: 'Client Alpha', user_id: userA, organization_id: null },
      { id: '99999999-9999-4999-8999-999999999999', name: 'Shopping List', user_id: userA, organization_id: null },
    ],
  });

  const handler = createMcpServerHandler({
    supabase: db,
    applyCors: () => {},
    rateLimit: async () => ({ ok: true }),
    authenticate: (req, opts) => authenticateExternalRequest(req, {
      ...opts,
      authClient: {
        auth: {
          getUser: async (tok) => (tok === 'valid-oauth-jwt' ? { data: { user: { id: userA } }, error: null } : { data: null, error: new Error('bad') }),
        },
      },
    }),
  });

  const initRes = createMockRes();
  await handler({
    method: 'POST',
    headers: { authorization: `Bearer ${pat.rawToken}` },
    body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
  }, initRes);
  assert.equal(initRes.statusCode, 200);
  assert.equal(initRes.body.result.serverInfo.name, 'pm-workspace');

  const listToolsRes = createMockRes();
  await handler({
    method: 'POST',
    headers: { authorization: 'Bearer valid-oauth-jwt' },
    body: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  }, listToolsRes);
  assert.equal(listToolsRes.statusCode, 200);
  assert.deepEqual(
    listToolsRes.body.result.tools.map((t) => t.name),
    ['list_projects', 'list_tasks', 'create_task', 'complete_task'],
  );

  // Shopping List excluded from list_projects
  const projRes = createMockRes();
  await handler({
    method: 'POST',
    headers: { authorization: `Bearer ${pat.rawToken}` },
    body: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_projects', arguments: {} } },
  }, projRes);
  const projPayload = JSON.parse(projRes.body.result.content[0].text);
  assert.equal(projPayload.projects.length, 1);
  assert.equal(projPayload.projects[0].name, 'Client Alpha');

  // Create task via MCP then complete it
  const createRes = createMockRes();
  await handler({
    method: 'POST',
    headers: { authorization: 'Bearer valid-oauth-jwt' },
    body: {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'create_task', arguments: { title: 'Prepare Q1 roadmap', projectId: ownProject, remindAt: '2026-12-22T09:00:00Z' } },
    },
  }, createRes);
  const created = JSON.parse(createRes.body.result.content[0].text);
  assert.equal(created.ok, true);

  const completeRes = createMockRes();
  await handler({
    method: 'POST',
    headers: { authorization: `Bearer ${pat.rawToken}` },
    body: { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'complete_task', arguments: { todoId: created.task.id } } },
  }, completeRes);
  const completed = JSON.parse(completeRes.body.result.content[0].text);
  assert.equal(completed.task.status, 'Done');
  assert.equal(completed.task.projectName, 'Client Alpha');

  // Recurring task cannot be completed externally (409, remains Open)
  const recurringCreateRes = createMockRes();
  await handler({
    method: 'POST',
    headers: { authorization: 'Bearer valid-oauth-jwt' },
    body: {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'create_task', arguments: { title: 'Weekly standup', projectId: ownProject, recurrence: 'weekly' } },
    },
  }, recurringCreateRes);
  const recurringCreated = JSON.parse(recurringCreateRes.body.result.content[0].text);

  const recurringCompleteRes = createMockRes();
  await handler({
    method: 'POST',
    headers: { authorization: `Bearer ${pat.rawToken}` },
    body: { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'complete_task', arguments: { todoId: recurringCreated.task.id } } },
  }, recurringCompleteRes);
  assert.equal(recurringCompleteRes.body.result.isError, true);
  const recurringErr = JSON.parse(recurringCompleteRes.body.result.content[0].text);
  assert.equal(recurringErr.status, 409);
  const storedRecurring = db.todos.find((t) => t.id === recurringCreated.task.id);
  assert.equal(storedRecurring.status, 'Open');
});

test('expired tokens do not count against the 10 active token limit', async () => {
  const existing = Array.from({ length: 10 }, (_, idx) => ({
    id: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
    user_id: userA,
    name: `Token ${idx + 1}`,
    token_hash: String(idx).repeat(64).slice(0, 64),
    token_prefix: `pmw_pat_0000000${idx}`,
    scopes: ['tasks:write'],
    expires_at: idx === 0 ? '2026-01-01T00:00:00.000Z' : '2027-06-01T00:00:00.000Z',
    revoked_at: null,
    last_used_at: null,
    created_at: '2026-12-01T00:00:00.000Z',
  }));
  const db = createFakeDb({ tokens: existing });
  const handler = createPatTokensHandler({
    supabase: db,
    applyCors: () => {},
    requireUser: async () => ({ id: userA }),
    rateLimit: async () => ({ ok: true }),
    now: () => new Date('2026-12-20T14:00:00Z'),
  });

  const createRes = createMockRes();
  await handler({ method: 'POST', headers: {}, body: { name: 'Replacement token', scopes: ['tasks:write'], expiresInDays: 90 } }, createRes);
  assert.equal(createRes.statusCode, 201);

  const blockedRes = createMockRes();
  await handler({ method: 'POST', headers: {}, body: { name: 'Eleventh active', scopes: ['tasks:write'], expiresInDays: 90 } }, blockedRes);
  assert.equal(blockedRes.statusCode, 400);
});

test('quick-capture and MCP pre-auth rate limit keys ignore arbitrary Bearer headers and use IP', async () => {
  const pat = generatePersonalAccessToken();
  const db = createFakeDb({
    tokens: [{ id: 't1', user_id: userA, token_hash: pat.tokenHash, scopes: ['tasks:write'], expires_at: null, revoked_at: null }],
  });

  const qcKeys = [];
  const qcHandler = createQuickCaptureHandler({
    supabase: db,
    applyCors: () => {},
    rateLimit: async ({ key }) => { qcKeys.push(key); return { ok: true }; },
    now: () => new Date('2026-12-20T14:00:00Z'),
  });
  await qcHandler({
    method: 'POST',
    headers: { 'x-forwarded-for': '203.0.113.9', authorization: `Bearer ${pat.rawToken}` },
    body: { title: 'IP limit check' },
  }, createMockRes());
  assert.equal(qcKeys[0], 'quick-capture-ip:203.0.113.9');
  assert.equal(qcKeys[1], `quick-capture-user:${userA}`);

  const mcpKeys = [];
  const mcpHandler = createMcpServerHandler({
    supabase: db,
    applyCors: () => {},
    rateLimit: async ({ key }) => { mcpKeys.push(key); return { ok: true }; },
    now: () => new Date('2026-12-20T14:00:00Z'),
  });
  await mcpHandler({
    method: 'POST',
    headers: { 'x-forwarded-for': '203.0.113.10', authorization: 'Bearer bogus-random-header-value' },
    body: { jsonrpc: '2.0', id: 1, method: 'ping' },
  }, createMockRes());
  assert.deepEqual(mcpKeys, ['mcp-ip:203.0.113.10']);
});

test('MCP excludes promoted project-plan tasks from list_tasks and returns 409 on complete_task', async () => {
  const pat = generatePersonalAccessToken();
  const promotedId = '77777777-7777-4777-8777-777777777777';
  const plainId = '88888888-8888-4888-8888-888888888888';
  const db = createFakeDb({
    tokens: [{ id: 't1', user_id: userA, token_hash: pat.tokenHash, scopes: ['tasks:read', 'tasks:write'], expires_at: null, revoked_at: null }],
    projects: [{ id: ownProject, name: 'Client Alpha', user_id: userA, organization_id: null }],
    todos: [
      {
        id: promotedId,
        user_id: userA,
        project_id: ownProject,
        title: 'Stale promoted source title',
        description: '',
        due_date: '2026-12-01',
        status: 'Open',
        recurrence: null,
        meta: { projectPlanLink: { projectId: ownProject, taskId: 42 } },
      },
      {
        id: plainId,
        user_id: userA,
        project_id: ownProject,
        title: 'Regular manual task',
        description: '',
        due_date: null,
        status: 'Open',
        recurrence: null,
        meta: {},
      },
    ],
  });

  const handler = createMcpServerHandler({
    supabase: db,
    applyCors: () => {},
    rateLimit: async () => ({ ok: true }),
    now: () => new Date('2026-12-20T14:00:00Z'),
  });

  const listRes = createMockRes();
  await handler({
    method: 'POST',
    headers: { authorization: `Bearer ${pat.rawToken}` },
    body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_tasks', arguments: { status: 'all' } } },
  }, listRes);
  const listPayload = JSON.parse(listRes.body.result.content[0].text);
  assert.deepEqual(listPayload.tasks.map((t) => t.id), [plainId]);

  const completeRes = createMockRes();
  await handler({
    method: 'POST',
    headers: { authorization: `Bearer ${pat.rawToken}` },
    body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'complete_task', arguments: { todoId: promotedId } } },
  }, completeRes);
  assert.equal(completeRes.body.result.isError, true);
  assert.equal(JSON.parse(completeRes.body.result.content[0].text).status, 409);
  assert.equal(db.todos.find((t) => t.id === promotedId).status, 'Open');
});

test('quick-capture and MCP support Life Pillar targeting, Kaizen Inbox capture, B2B isolation, cross-tenant rejection, and rollback', async () => {
  const patA = generatePersonalAccessToken();
  const patB2b = generatePersonalAccessToken();
  const healthPillarId = 'aaaa1111-1111-4111-8111-111111111111';
  const growthPillarId = 'bbbb2222-2222-4222-8222-222222222222';
  const foreignPillarId = 'cccc3333-3333-4333-8333-333333333333';

  const db = createFakeDb({
    tokens: [
      { id: 'tA', user_id: userA, token_hash: patA.tokenHash, scopes: ['projects:read', 'tasks:read', 'tasks:write'], expires_at: null, revoked_at: null },
      { id: 'tB', user_id: userB, token_hash: patB2b.tokenHash, scopes: ['projects:read', 'tasks:read', 'tasks:write'], expires_at: null, revoked_at: null },
    ],
    userProfiles: [
      { id: userA, household_tools_enabled: true, is_admin: false, is_platform_admin: false },
      { id: userB, household_tools_enabled: false, is_admin: false, is_platform_admin: false },
    ],
    projects: [
      { id: ownProject, name: 'Personal Hub', user_id: userA, organization_id: null },
    ],
    lifeProfiles: [
      { user_id: userA, mission: 'Stay healthy and build calmly', vision: 'Sustainable life', kaizen_lanes: ['Backlog', 'Doing', 'Today'] },
    ],
    lifePillars: [
      { id: healthPillarId, user_id: userA, name: 'Health', color: '#10b981', cadence: 'monthly', linked_project_id: ownProject, sort_order: 0, archived_at: null },
      { id: growthPillarId, user_id: userA, name: 'Personal Growth', color: '#ef4444', cadence: 'monthly', linked_project_id: null, sort_order: 1, archived_at: null },
      { id: foreignPillarId, user_id: userB, name: 'Foreign Pillar', color: '#6366f1', cadence: 'monthly', linked_project_id: null, sort_order: 0, archived_at: null },
    ],
  });

  const qc = createQuickCaptureHandler({
    supabase: db,
    applyCors: () => {},
    rateLimit: async () => ({ ok: true }),
    now: () => new Date('2026-12-20T14:00:00Z'),
  });

  // Positive: Siri #Health hashtag links task, defaults to pillar's linked_project_id, uses custom first lane
  const hashRes = createMockRes();
  await qc({
    method: 'POST',
    headers: { authorization: `Bearer ${patA.rawToken}` },
    body: { text: 'Book physio #Health tomorrow at 9:30', reminderTimezone: 'Europe/London' },
  }, hashRes);
  assert.equal(hashRes.statusCode, 201);
  assert.equal(hashRes.body.task.title, 'Book physio');
  assert.equal(hashRes.body.task.projectId, ownProject);
  assert.equal(hashRes.body.task.lifePillar.id, healthPillarId);
  assert.equal(hashRes.body.task.lifePillar.kaizenLane, 'Backlog');
  assert.match(hashRes.body.message, /to Health with reminder/);
  assert.equal(db.lifeTaskLinks.length, 1);
  assert.equal(db.todos[0].meta.lifePillarName, 'Health');

  // Positive: explicit pillar: Personal Growth prefix
  const prefixRes = createMockRes();
  await qc({
    method: 'POST',
    headers: { authorization: `Bearer ${patA.rawToken}` },
    body: { text: 'Finish chapter 3 pillar: Personal Growth' },
  }, prefixRes);
  assert.equal(prefixRes.statusCode, 201);
  assert.equal(prefixRes.body.task.title, 'Finish chapter 3');
  assert.equal(prefixRes.body.task.lifePillar.id, growthPillarId);

  // Positive: non-matching #sprint9 keeps original title and succeeds unlinked
  const unmatchedRes = createMockRes();
  await qc({
    method: 'POST',
    headers: { authorization: `Bearer ${patA.rawToken}` },
    body: { text: 'Fix bug #sprint9' },
  }, unmatchedRes);
  assert.equal(unmatchedRes.statusCode, 201);
  assert.equal(unmatchedRes.body.task.title, 'Fix bug #sprint9');
  assert.equal(unmatchedRes.body.task.lifePillar, undefined);

  // Positive: captureToLifeInbox routes to life_inbox_items
  const inboxRes = createMockRes();
  await qc({
    method: 'POST',
    headers: { authorization: `Bearer ${patA.rawToken}` },
    body: { text: 'Research marathon plan #Health', captureToLifeInbox: true },
  }, inboxRes);
  assert.equal(inboxRes.statusCode, 201);
  assert.equal(inboxRes.body.inboxItem.title, 'Research marathon plan');
  assert.equal(inboxRes.body.inboxItem.pillarName, 'Health');
  assert.equal(db.lifeInboxItems.length, 1);

  const countTodosBeforeNeg = db.todos.length;
  const countLinksBeforeNeg = db.lifeTaskLinks.length;

  // Negative: cross-tenant pillarId owned by userB -> 404, zero inserts
  const crossRes = createMockRes();
  await qc({
    method: 'POST',
    headers: { authorization: `Bearer ${patA.rawToken}` },
    body: { title: 'Cross tenant', pillarId: foreignPillarId },
  }, crossRes);
  assert.equal(crossRes.statusCode, 404);
  assert.equal(db.todos.length, countTodosBeforeNeg);
  assert.equal(db.lifeTaskLinks.length, countLinksBeforeNeg);

  // Negative: B2B user without household access cannot target pillar or inbox
  const b2bQcDb = createFakeDb({
    tokens: [{ id: 'tB', user_id: userB, token_hash: patB2b.tokenHash, scopes: ['projects:read', 'tasks:read', 'tasks:write'], expires_at: null, revoked_at: null }],
    userProfiles: [{ id: userB, household_tools_enabled: false, is_admin: false, is_platform_admin: false }],
  });
  const b2bQc = createQuickCaptureHandler({
    supabase: b2bQcDb,
    applyCors: () => {},
    rateLimit: async () => ({ ok: true }),
    now: () => new Date('2026-12-20T14:00:00Z'),
  });
  const b2bPillarRes = createMockRes();
  await b2bQc({
    method: 'POST',
    headers: { authorization: `Bearer ${patB2b.rawToken}` },
    body: { title: 'Not allowed', pillarName: 'Health' },
  }, b2bPillarRes);
  assert.equal(b2bPillarRes.statusCode, 403);
  const b2bInboxRes = createMockRes();
  await b2bQc({
    method: 'POST',
    headers: { authorization: `Bearer ${patB2b.rawToken}` },
    body: { title: 'Not allowed inbox', captureToLifeInbox: true },
  }, b2bInboxRes);
  assert.equal(b2bInboxRes.statusCode, 403);
  assert.equal(b2bQcDb.todos.length, 0);
  assert.equal(b2bQcDb.lifeInboxItems.length, 0);

  // MCP: household user sees list_life_pillars & capture_life_inbox and can call them + create_task with lifePillarName
  const mcp = createMcpServerHandler({
    supabase: db,
    applyCors: () => {},
    rateLimit: async () => ({ ok: true }),
    now: () => new Date('2026-12-20T14:00:00Z'),
  });
  const toolsListA = createMockRes();
  await mcp({
    method: 'POST',
    headers: { authorization: `Bearer ${patA.rawToken}` },
    body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
  }, toolsListA);
  assert.deepEqual(
    toolsListA.body.result.tools.map((t) => t.name),
    ['list_projects', 'list_tasks', 'create_task', 'complete_task', 'list_life_pillars', 'capture_life_inbox'],
  );

  const pillarsCall = createMockRes();
  await mcp({
    method: 'POST',
    headers: { authorization: `Bearer ${patA.rawToken}` },
    body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_life_pillars', arguments: {} } },
  }, pillarsCall);
  const pillarsPayload = JSON.parse(pillarsCall.body.result.content[0].text);
  assert.equal(pillarsPayload.pillars.length, 2);
  assert.deepEqual(pillarsPayload.kaizenLanes, ['Backlog', 'Doing', 'Today']);

  const inboxCall = createMockRes();
  await mcp({
    method: 'POST',
    headers: { authorization: `Bearer ${patA.rawToken}` },
    body: {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'capture_life_inbox', arguments: { title: 'Learn pottery', pillarName: 'Personal Growth', motivation: 'want' } },
    },
  }, inboxCall);
  assert.equal(inboxCall.body.result.isError, false);
  assert.equal(db.lifeInboxItems.length, 2);

  const createLinkedCall = createMockRes();
  await mcp({
    method: 'POST',
    headers: { authorization: `Bearer ${patA.rawToken}` },
    body: {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'create_task', arguments: { title: 'Run 5k', lifePillarName: 'Health', motivation: 'must' } },
    },
  }, createLinkedCall);
  const linkedTaskPayload = JSON.parse(createLinkedCall.body.result.content[0].text);
  assert.equal(linkedTaskPayload.task.lifePillar.id, healthPillarId);
  assert.equal(linkedTaskPayload.task.lifePillar.motivation, 'must');

  // MCP: B2B user does NOT see Life tools and gets 403 calling them
  const b2bMcp = createMcpServerHandler({
    supabase: b2bQcDb,
    applyCors: () => {},
    rateLimit: async () => ({ ok: true }),
    now: () => new Date('2026-12-20T14:00:00Z'),
  });
  const toolsListB = createMockRes();
  await b2bMcp({
    method: 'POST',
    headers: { authorization: `Bearer ${patB2b.rawToken}` },
    body: { jsonrpc: '2.0', id: 5, method: 'tools/list' },
  }, toolsListB);
  assert.deepEqual(
    toolsListB.body.result.tools.map((t) => t.name),
    ['list_projects', 'list_tasks', 'create_task', 'complete_task'],
  );
  const deniedCall = createMockRes();
  await b2bMcp({
    method: 'POST',
    headers: { authorization: `Bearer ${patB2b.rawToken}` },
    body: { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'list_life_pillars', arguments: {} } },
  }, deniedCall);
  assert.equal(deniedCall.statusCode, 403);

  // Rollback: if life_task_links insert fails, the newly created manual_todos row is deleted
  const rollbackDb = createFakeDb({
    tokens: [{ id: 'tA', user_id: userA, token_hash: patA.tokenHash, scopes: ['tasks:write'], expires_at: null, revoked_at: null }],
    userProfiles: [{ id: userA, household_tools_enabled: true }],
    lifePillars: [{ id: healthPillarId, user_id: userA, name: 'Health', color: '#10b981', cadence: 'monthly', linked_project_id: null, sort_order: 0, archived_at: null }],
    failTableInsert: 'life_task_links',
  });
  const rollbackQc = createQuickCaptureHandler({
    supabase: rollbackDb,
    applyCors: () => {},
    rateLimit: async () => ({ ok: true }),
    now: () => new Date('2026-12-20T14:00:00Z'),
  });
  const rollbackRes = createMockRes();
  await rollbackQc({
    method: 'POST',
    headers: { authorization: `Bearer ${patA.rawToken}` },
    body: { title: 'Should roll back', pillarId: healthPillarId },
  }, rollbackRes);
  assert.equal(rollbackRes.statusCode, 500);
  assert.equal(rollbackDb.todos.length, 0);
  assert.equal(rollbackDb.lifeTaskLinks.length, 0);
});
