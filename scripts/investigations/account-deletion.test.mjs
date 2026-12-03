import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createShoppingTestDatabase } from './shopping-test-database.mjs';

const db = await createShoppingTestDatabase();
const migration = await readFile(new URL('../../supabase/migrations/20261130220000_guarded_account_deletion.sql', import.meta.url), 'utf8');
const projectAccess = await readFile(new URL('../sql/2026-03-24_add_project_members_and_shared_access.sql', import.meta.url), 'utf8');
const email = id => `${id}@example.test`;
const query = (sql, parameters = []) => db.query(sql, parameters).then(result => result.rows);
const scalar = (sql, parameters) => query(sql, parameters).then(([row]) => Object.values(row)[0]);

const guestRelations = {
  project_id: ['task_board_columns', 'task_board_cards', 'task_card_checklists', 'task_card_checklist_items', 'time_entries', 'shopping_contributions'],
  household_project_id: ['baby_profiles', 'baby_feed_entries', 'baby_nappy_entries', 'baby_sleep_blocks', 'baby_weight_entries', 'habit_items', 'habit_entries', 'habit_reminders'],
  shopping_project_id: ['meal_library_meals', 'meal_plan_weeks', 'meal_plan_grocery_batches'],
};
const createRelation = (name, key) => `create table public.${name} (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users on delete cascade,
  ${key} uuid references public.projects on delete cascade
);`;

before(async () => {
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    create schema auth;
    create schema storage;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    grant usage on schema auth to authenticated;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz default now());
    create table public.profiles (id uuid primary key references auth.users on delete cascade);
    create table public.user_profiles (
      id uuid primary key references auth.users on delete cascade, plan text default 'starter',
      stripe_customer_id text, subscription_id text, stripe_subscription_id text, subscription_status text,
      is_admin boolean default false, is_platform_admin boolean default false
    );
    create table public.projects (
      id uuid primary key, user_id uuid not null references public.profiles on delete cascade, name text not null,
      tasks jsonb default '[]', registers jsonb default '{}', tracker jsonb default '[]', baseline jsonb, status_report jsonb,
      updated_at timestamptz default now()
    );
    create table public.project_members (
      id uuid primary key default gen_random_uuid(), project_id uuid not null references public.projects on delete cascade,
      user_id uuid not null references auth.users on delete cascade, invited_by_user_id uuid not null references auth.users,
      member_email text not null, role text not null default 'editor'
    );
    create table public.project_member_invites (
      id uuid primary key default gen_random_uuid(), project_id uuid not null references public.projects on delete cascade,
      invited_by_user_id uuid not null references auth.users, accepted_by_user_id uuid references auth.users,
      member_email text not null, role text not null default 'editor', revoked_at timestamptz, accepted_at timestamptz
    );
    create table public.finance_household_members (
      id uuid primary key default gen_random_uuid(), owner_user_id uuid not null references auth.users on delete cascade,
      member_user_id uuid references auth.users on delete cascade, invited_by_user_id uuid references auth.users on delete set null,
      member_email text not null, role text default 'editor', revoked_at timestamptz, accepted_at timestamptz
    );
    create table storage.objects (id uuid primary key default gen_random_uuid(), owner uuid, owner_id text);
    create table public.api_rate_limits (rate_key text primary key);
    create table public.finance_categories (id uuid primary key default gen_random_uuid(), user_id uuid references auth.users on delete cascade);
    create table public.finance_budget_items (id uuid primary key, user_id uuid references auth.users on delete cascade,
      category_id uuid references public.finance_categories on delete set null);
    create table public.finance_scenarios (id uuid primary key, user_id uuid references auth.users on delete cascade);
    create table public.finance_month_reconciliations (id uuid primary key, user_id uuid references auth.users on delete cascade);
    create table public.billing_checkout_sessions (
      id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users on delete cascade,
      stripe_session_id text, stripe_customer_id text
    );
    ${Object.entries(guestRelations).flatMap(([key, names]) => names.map(name => createRelation(name, key))).join('\n')}
    ${createRelation('manual_todos','project_id')}
    alter table public.manual_todos add column assignee_user_id uuid references auth.users on delete set null;
    alter table public.meal_plan_weeks add unique (id,shopping_project_id);
    alter table public.meal_library_meals add unique (id,shopping_project_id);
    create table public.meal_plan_entries (
      id uuid primary key, week_id uuid not null references public.meal_plan_weeks on delete cascade,
      meal_id uuid not null references public.meal_library_meals, shopping_project_id uuid not null,
      foreign key (week_id, shopping_project_id) references public.meal_plan_weeks(id,shopping_project_id),
      foreign key (meal_id, shopping_project_id) references public.meal_library_meals(id,shopping_project_id)
    );
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  `);
  await db.exec(projectAccess.replace('create extension if not exists pgcrypto;', ''));
  await db.exec('grant select, update on public.projects, public.manual_todos to authenticated');
  await db.exec(migration);
});
after(() => db.close());

async function user() {
  const id = randomUUID();
  await query('insert into auth.users (id,email) values ($1,$2)', [id, email(id)]);
  await query('insert into profiles values ($1)', [id]);
  await query('insert into user_profiles (id) values ($1)', [id]);
  return id;
}
async function project(owner) {
  const id = randomUUID();
  await query('insert into projects (id,user_id,name) values ($1,$2,$3)', [id, owner, 'Shared fixture']);
  return id;
}
async function invite(owner, recipient, projectId, connection = db) {
  await connection.query('insert into project_member_invites (project_id,member_email,invited_by_user_id) values ($1,$2,$3)',
    [projectId, email(recipient), owner]);
}
const manageSql = 'select public.manage_account_deletion_v1($1,$2,$3,$4,$5,$6,$7)';
const manage = (id, operation, { expected = null, confirmed = null, agreed = false, reference = null, attempt = null } = {}) =>
  scalar(manageSql, [id, operation, confirmed, expected, agreed, reference, attempt]);
const inspect = id => manage(id, 'inspect');
const start = (id, expected, agreed = false, reference = randomUUID()) =>
  manage(id, 'begin', { expected, confirmed: email(id).toUpperCase(), agreed, reference });
const mark = (id, attempt) => manage(id, 'mark_billing', { attempt });
const release = (id, attempt) => manage(id, 'release', { attempt });
const hardDelete = id => query('delete from auth.users where id = $1 returning id', [id]);
async function visibleAs(actor, projectId) {
  return db.transaction(async session => {
    await session.query("select set_config('request.jwt.claim.sub', $1, true)", [actor]);
    await session.exec('set local role authenticated');
    return (await session.query('select id from public.projects where id=$1', [projectId])).rows;
  });
}

test('deletion RPC, receipt and helpers are private under Supabase default grants', async () => {
  assert.deepEqual(await query(`
    select r, has_function_privilege(r,'public.manage_account_deletion_v1(uuid,text,text,text,boolean,uuid,uuid)','EXECUTE') as run,
      has_function_privilege(r,'public.account_deletion_scope_v1(uuid,text)','EXECUTE') as helper,
      has_table_privilege(r,'public.account_deletion_requests','SELECT') as read,
      has_table_privilege(r,'public.account_deletion_requests','UPDATE') as modify
    from unnest(array['anon','authenticated','service_role']) r order by r`), [
    { r: 'anon', run: false, helper: false, read: false, modify: false },
    { r: 'authenticated', run: false, helper: false, read: false, modify: false },
    { r: 'service_role', run: true, helper: false, read: true, modify: false },
  ]);
});

test('guest-authored records and Storage fail closed before any deletion is started', async () => {
  const guest = await user(), owner = await user(), space = await project(owner);
  for (const [key, names] of Object.entries({ ...guestRelations, project_id: [...guestRelations.project_id, 'manual_todos'] })) {
    for (const name of names) {
      await query(`insert into ${name} (user_id,${key}) values ($1,$2)`, [guest,space]);
      const result = await inspect(guest);
      assert.equal(result.supportReason, 'shared_contributions', name);
      assert.equal((await start(guest,result.scopeToken)).code, 'support', name);
      assert.equal(await scalar(`select count(*)::int from ${name} where user_id = $1`, [guest]), 1);
      await query(`delete from ${name} where user_id = $1`, [guest]);
    }
  }
  await query('insert into storage.objects (owner_id) values ($1)', [guest]);
  assert.equal((await inspect(guest)).supportReason, 'storage_objects');
  assert.equal(await scalar('select count(*)::int from account_deletion_requests where user_id = $1', [guest]), 0);
});

test('guest membership and nullable actor references are removed while surviving projects and records remain', async () => {
  const guest = await user(), owner = await user(), space = await project(owner);
  await invite(owner, guest, space);
  await query('update project_member_invites set accepted_at = now(), accepted_by_user_id = $1 where project_id = $2', [guest,space]);
  await query('insert into project_members (project_id,user_id,invited_by_user_id,member_email) values ($1,$2,$3,$4)', [space,guest,owner,email(guest)]);
  await query('insert into manual_todos (user_id,project_id,assignee_user_id) values ($1,$2,$3)', [owner,space,guest]);
  await query('insert into finance_household_members (owner_user_id,member_user_id,member_email) values ($1,$2,$3)', [owner,guest,email(guest)]);
  await query('insert into api_rate_limits values ($1),($2)', [`account-delete:${guest}:127.0.0.1`, `checkout:${owner}:127.0.0.1`]);
  assert.deepEqual(await visibleAs(guest,space),[{ id:space }]);
  const intent = await start(guest, (await inspect(guest)).scopeToken);
  assert.equal(intent.code, 'started');
  await assert.rejects(hardDelete(guest), /ACCOUNT_DELETION_NOT_READY/);
  assert.equal((await mark(guest,intent.attemptId)).code, 'billing_verified');
  await hardDelete(guest);
  assert.deepEqual(await query('select user_id,assignee_user_id from manual_todos where project_id = $1', [space]), [
    { user_id: owner, assignee_user_id: null },
  ]);
  for (const name of ['project_member_invites','project_members']) {
    assert.equal(await scalar(`select count(*)::int from ${name} where project_id = $1`, [space]), 0);
  }
  assert.equal(await scalar('select count(*)::int from auth.users where id = $1', [guest]), 0);
  assert.deepEqual(await visibleAs(guest,space),[]);
  assert.deepEqual(await visibleAs(owner,space),[{ id:space }]);
  assert.deepEqual(await query('select rate_key from api_rate_limits'),[{ rate_key:`checkout:${owner}:127.0.0.1` }]);
  const [receipt] = await query('select * from account_deletion_requests where reference = $1', [intent.reference]);
  assert.equal(receipt.user_id, null);
  assert.equal(receipt.billing_token, null);
  assert.equal(receipt.scope_token, null);
  assert.ok(receipt.completed_at);
});

test('unexpected cascade paths and cross-owner Finance references require support', async () => {
  const owner = await user(), survivor = await user();
  const category = await scalar('insert into finance_categories (user_id) values ($1) returning id',[owner]);
  await query('insert into finance_budget_items values ($1,$2,$3)',[randomUUID(),survivor,category]);
  assert.equal((await inspect(owner)).supportReason,'shared_contributions');
  await query('delete from finance_budget_items where category_id=$1',[category]);
  await db.exec('create table public.unreviewed_owner_link (user_id uuid references auth.users on delete cascade)');
  try {
    assert.equal((await inspect(owner)).supportReason,'schema_review');
  } finally {
    await db.exec('drop table public.unreviewed_owner_link');
  }
});

test('changed Stripe identifiers invalidate verified billing and must be reconciled again', async () => {
  const owner = await user();
  const initial = await inspect(owner);
  const intent = await start(owner,initial.scopeToken);
  await mark(owner,intent.attemptId);
  await query("update user_profiles set stripe_customer_id='cus_fixture' where id=$1",[owner]);
  await assert.rejects(hardDelete(owner), /ACCOUNT_DELETION_SCOPE_CHANGED/);
  await release(owner,intent.attemptId);
  const retry = await start(owner,initial.scopeToken);
  assert.equal(retry.stage,'started');
  assert.equal(retry.billing.customer,'cus_fixture');
  await mark(owner,retry.attemptId);
  await hardDelete(owner);
});

test('scope changes require fresh consent and rollback all database changes after billing was verified', async () => {
  const owner = await user(), guest = await user(), space = await project(owner);
  const initial = await inspect(owner);
  const intent = await start(owner,initial.scopeToken);
  assert.equal(intent.code,'started');
  assert.equal((await start(owner,initial.scopeToken)).code,'busy');
  await assert.rejects(query('insert into billing_checkout_sessions (user_id) values ($1)', [owner]), /ACCOUNT_DELETION_IN_PROGRESS/);
  await mark(owner,intent.attemptId);
  await invite(owner,guest,space);
  await assert.rejects(hardDelete(owner), /ACCOUNT_DELETION_SCOPE_CHANGED/);
  assert.equal(await scalar('select count(*)::int from projects where id = $1', [space]), 1);
  await release(owner,intent.attemptId);
  const updated = await start(owner,initial.scopeToken);
  assert.equal(updated.code,'scope_changed');
  assert.deepEqual(updated.sharedSpaces,[{ kind:'project', name:'Shared fixture', collaborators:0, pendingInvitations:1 }]);
  assert.equal((await start(owner,updated.scopeToken)).code,'scope_changed');
  const resumed = await start(owner,updated.scopeToken,true);
  assert.equal(resumed.stage,'billing_verified');
  assert.equal(resumed.reference,intent.reference);
  await release(owner,intent.attemptId);
  assert.equal((await start(owner,updated.scopeToken,true)).code,'busy');
  await hardDelete(owner);
  assert.equal(await scalar('select count(*)::int from projects where id=$1', [space]), 0);
  assert.equal(await scalar('select count(*)::int from auth.users where id=$1', [guest]), 1);
});

test('owned project cleanup respects Q08 composite associations', async () => {
  const owner = await user(), guest = await user(), space = await project(owner);
  const meal = await scalar('insert into meal_library_meals (user_id,shopping_project_id) values ($1,$2) returning id', [guest,space]);
  const week = await scalar('insert into meal_plan_weeks (user_id,shopping_project_id) values ($1,$2) returning id', [guest,space]);
  await query('insert into meal_plan_entries values ($1,$2,$3,$4)', [randomUUID(),week,meal,space]);
  await invite(owner,guest,space);
  const scope = await inspect(owner);
  const intent = await start(owner,scope.scopeToken,true);
  await mark(owner,intent.attemptId);
  await hardDelete(owner);
  assert.equal(await scalar('select count(*)::int from meal_plan_entries where week_id=$1', [week]), 0);
  assert.equal(await scalar('select count(*)::int from meal_library_meals where id=$1', [meal]), 0);
  assert.equal(await scalar('select count(*)::int from auth.users where id=$1', [guest]), 1);
});

test('an invite accepted concurrently with Auth deletion invalidates the approved scope', { skip: !db.native }, async () => {
  const owner = await user(), guest = await user(), space = await project(owner);
  await invite(owner,guest,space);
  const intent = await start(owner,(await inspect(owner)).scopeToken,true);
  await mark(owner,intent.attemptId);
  const writer = await db.connection();
  try {
    await writer.query('begin');
    await writer.query('update project_member_invites set accepted_at=now(), accepted_by_user_id=$1 where project_id=$2',[guest,space]);
    // The new membership's inviter FK holds a key-share lock on the owner.
    await writer.query('insert into project_members (project_id,user_id,invited_by_user_id,member_email) values ($1,$2,$3,$4)',
      [space,guest,owner,email(guest)]);
    const deleting = assert.rejects(hardDelete(owner), /ACCOUNT_DELETION_SCOPE_CHANGED/);
    await writer.query("select pg_sleep(0.10)");
    const { rows: waits } = await writer.query(
      "select count(*)::int as n from pg_stat_activity where query like 'delete from auth.users%' and wait_event_type = 'Lock'");
    assert.equal(waits[0].n,1);
    await writer.query('commit');
    await deleting;
    assert.equal(await scalar('select count(*)::int from project_members where project_id=$1',[space]),1);
  } finally { await writer.close(); }
});

async function applyOrganizationMigrations() {
  await db.exec('grant delete on public.projects to authenticated');
  await db.exec(`alter table public.projects add column is_demo boolean not null default false,
    add column created_at timestamptz default now();
    alter table public.manual_todos add column meta jsonb not null default '{}';
    create function public.get_or_create_user_profile(uuid) returns public.user_profiles language sql as
      $$ select p from public.user_profiles p where p.id = $1 $$;
    create function public.resolve_profile_access_plan(public.user_profiles, timestamptz) returns text language sql as
      $$ select ($1).plan $$;`);
  const entitlementSource = await readFile(new URL('../sql/2026-04-18_harden_server_entitlements_and_checkout.sql', import.meta.url), 'utf8');
  for (const name of ['normalize_shopping_title', 'plan_max_projects', 'plan_task_hard_limit']) {
    await db.exec(entitlementSource.match(new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\$\\$;`))[0]);
  }
  for (const name of [
    '20261201181000_add_organizations.sql', '20261201190000_organization_operations.sql', '20261201210000_organization_lifecycle.sql',
    '20261202220000_organization_save_retries.sql', '20261203100000_organization_recreate_closed.sql',
  ]) {
    await db.exec(await readFile(new URL(`../../supabase/migrations/${name}`, import.meta.url), 'utf8'));
  }
  await db.exec(`create trigger trg_projects_enforce_creation_quota before insert or update of user_id on public.projects
    for each row execute function public.enforce_project_creation_quota();`);
}

const organizationSql = 'select public.manage_organization_v1($1,$2,$3::jsonb) as result';
const organizationOp = (actor, op, payload = {}) => scalar(organizationSql, [actor, op, JSON.stringify(payload)]);
const organizationSaveSql = 'select public.manage_organization_save_v1($1,$2,$3::jsonb,$4) as result';
const organizationSave = (actor, op, payload, requestId) => scalar(organizationSaveSql,
  [actor, op, JSON.stringify(payload), requestId]);
async function sendOrganizationInvite(actor, organizationId, recipient, role = 'member') {
  return organizationOp(actor, 'invite', { organizationId, email: email(recipient), role });
}

test('organisation operations integrate with guarded deletion and preserve personal access', async (t) => {
  await applyOrganizationMigrations();

  await t.test('committed organisation saves replay safely and receipts are removed with the actor', async () => {
    assert.deepEqual(await query(`select r,
      has_function_privilege(r,'public.manage_organization_save_v1(uuid,text,jsonb,uuid)','EXECUTE') can_run,
      has_table_privilege(r,'public.organization_save_receipts','SELECT') can_read
      from unnest(array['anon','authenticated','service_role']) r order by r`), [
      { r: 'anon', can_run: false, can_read: false }, { r: 'authenticated', can_run: false, can_read: false },
      { r: 'service_role', can_run: true, can_read: false },
    ]);
    const owner = await user(), other = await user();
    const requestId = randomUUID();
    const input = { name: 'Save retry fixture' };
    const original = await organizationSave(owner, 'create', input, requestId);
    assert.equal(original.code, 'ok');
    assert.deepEqual(await organizationSave(owner, 'create', input, requestId), original);
    // An actor cannot claim somebody else's response simply by supplying the same UUID.
    const otherResult = await organizationSave(other, 'create', input, requestId);
    assert.notEqual(otherResult.organizationId, original.organizationId);
    assert.equal((await organizationSave(owner, 'create', { name: 'Changed' }, requestId)).code, 'conflict');
    assert.equal(await scalar(`select count(*)::int from public.organizations o join public.organization_members m
      on m.organization_id=o.id where m.user_id=$1 and o.name=$2`, [owner, input.name]), 1);

    const { organizationId } = original;
    const rename = { organizationId, name: 'Original rename' };
    const renameId = randomUUID();
    const confirmed = await organizationSave(owner, 'update', rename, renameId);
    const invite = { organizationId, email: email(other), role: 'viewer' };
    const inviteId = randomUUID();
    const invited = await organizationSave(owner, 'invite', invite, inviteId);
    assert.equal(invited.code, 'ok');
    assert.deepEqual(await organizationSave(owner, 'invite', invite, inviteId), invited);
    assert.equal(await scalar('select count(*)::int from organization_invites where organization_id=$1', [organizationId]), 1);
    assert.equal((await organizationSave(owner, 'update', { organizationId, name: 'Newer rename' }, randomUUID())).code, 'ok');
    assert.deepEqual(await organizationSave(owner, 'update', rename, renameId), confirmed);
    assert.equal(await scalar('select name from organizations where id=$1', [organizationId]), 'Newer rename');

    const close = { organizationId, delete: true };
    const closeId = randomUUID();
    const closed = await organizationSave(owner, 'update', close, closeId);
    assert.equal(closed.deleted, true);
    assert.deepEqual(await organizationSave(owner, 'update', close, closeId), closed);
    assert.equal((await organizationSave(owner, 'create', input, requestId)).code, 'not_found');
    const scope = await inspect(owner);
    assert.equal(scope.code, 'eligible');
    const intent = await start(owner, scope.scopeToken);
    await mark(owner, intent.attemptId);
    await hardDelete(owner);
    assert.equal(await scalar('select count(*)::int from organization_save_receipts where actor_id=$1', [owner]), 0);
    assert.equal(await scalar('select count(*)::int from organization_save_receipts where actor_id=$1', [other]), 1);
  });

  await t.test('concurrent replays wait for the first transaction and create one workspace', { skip: !db.native }, async () => {
    const owner = await user();
    const name = 'Concurrent save fixture';
    const args = [owner, 'create', JSON.stringify({ name }), randomUUID()];
    const writer = await db.connection();
    try {
      await writer.query('begin');
      const first = (await writer.query(organizationSaveSql, args)).rows[0].result;
      const replay = scalar(organizationSaveSql, args);
      await writer.query('select pg_sleep(0.10)');
      const waiting = (await writer.query(`select count(*)::int as n from pg_stat_activity
        where query like 'select public.manage_organization_save_v1%' and wait_event_type = 'Lock'`)).rows[0].n;
      await writer.query('commit');
      assert.deepEqual(await replay, first);
      assert.equal(waiting, 1);
      assert.equal(await scalar('select count(*)::int from organizations where name=$1', [name]), 1);
    } finally { await writer.close(); }
  });

  await t.test('closed creates offer one stable successor while removed access never offers one', async () => {
    const owner = await user(), coOwner = await user();
    const input = { name: 'Recreated organisation' };
    const requestId = randomUUID();
    const original = await organizationSave(owner, 'create', input, requestId);
    assert.equal((await organizationOp(owner, 'update', { organizationId: original.organizationId, delete: true })).code, 'ok');

    const closed = await organizationSave(owner, 'create', input, requestId);
    assert.equal(closed.code, 'not_found');
    assert.match(closed.nextCreateRequestId, /^[0-9a-f-]{36}$/);
    assert.notEqual(closed.nextCreateRequestId, requestId);
    assert.deepEqual(await organizationSave(owner, 'create', input, requestId), closed);
    assert.equal(await scalar('select count(*)::int from organizations where name=$1', [input.name]), 0);

    const recreated = await organizationSave(owner, 'create', input, closed.nextCreateRequestId);
    assert.equal(recreated.code, 'ok');
    assert.notEqual(recreated.organizationId, original.organizationId);
    assert.deepEqual(await organizationSave(owner, 'create', input, closed.nextCreateRequestId), recreated);
    assert.equal(await scalar('select count(*)::int from organizations where name=$1', [input.name]), 1);

    const { organizationId } = recreated;
    assert.equal((await sendOrganizationInvite(owner, organizationId, coOwner, 'owner')).code, 'ok');
    assert.equal((await organizationOp(coOwner, 'accept-invites')).acceptedCount, 1);
    assert.equal((await organizationOp(coOwner, 'member-remove', { organizationId, userId: owner })).code, 'ok');
    assert.deepEqual(await organizationSave(owner, 'create', input, closed.nextCreateRequestId), { code: 'not_found' });
    assert.equal(await scalar('select count(*)::int from organizations where name=$1', [input.name]), 1);
  });

  await t.test('personal accounts remain deletable and unknown dependants still fail closed', async () => {
    const actor = await user();
    assert.equal((await inspect(actor)).code, 'eligible');
    await db.exec('create table public.unreviewed_org_link (organization_id uuid references public.organizations on delete cascade)');
    try {
      assert.equal((await inspect(actor)).supportReason, 'schema_review');
    } finally {
      await db.exec('drop table public.unreviewed_org_link');
    }
    const intent = await start(actor, (await inspect(actor)).scopeToken);
    assert.equal((await mark(actor, intent.attemptId)).code, 'billing_verified');
    await hardDelete(actor);
  });

  await t.test('only the service role can call the RPC and organisation creation is atomic', async () => {
    assert.deepEqual(await query(`select r, has_function_privilege(r,'public.manage_organization_v1(uuid,text,jsonb)','EXECUTE') can_run
      from unnest(array['anon','authenticated','service_role']) r order by r`), [
      { r: 'anon', can_run: false }, { r: 'authenticated', can_run: false }, { r: 'service_role', can_run: true },
    ]);
    const owner = await user();
    const org = await db.transaction(async session => {
      await session.exec('set local role service_role');
      return (await session.query(organizationSql, [owner, 'create', '{"name":"Team"}'])).rows[0].result;
    });
    assert.equal(org.role, 'owner');
    assert.equal(await scalar('select role from organization_members where organization_id=$1 and user_id=$2', [org.organizationId, owner]), 'owner');
  });

  await t.test('roles, reserved seats, verification and ownership handover are enforced', async () => {
    const owner = await user(), admin = await user(), viewer = await user(), outsider = await user();
    const { organizationId } = await organizationOp(owner, 'create', { name: 'Delivery team' });
    await query('update organizations set seat_limit=3 where id=$1', [organizationId]);
    assert.equal((await organizationOp(outsider, 'update', { organizationId, name: 'No' })).code, 'forbidden');
    assert.equal((await sendOrganizationInvite(owner, organizationId, admin, 'admin')).code, 'ok');
    assert.equal((await sendOrganizationInvite(owner, organizationId, viewer, 'viewer')).code, 'ok');
    assert.equal((await sendOrganizationInvite(owner, organizationId, outsider)).code, 'seat_limit');
    await query('update auth.users set email_confirmed_at=null where id=$1', [viewer]);
    assert.equal((await organizationOp(viewer, 'accept-invites')).code, 'email_not_verified');
    await query('update auth.users set email_confirmed_at=now() where id=$1', [viewer]);
    assert.equal((await organizationOp(viewer, 'accept-invites')).acceptedCount, 1);
    assert.equal((await organizationOp(admin, 'accept-invites')).acceptedCount, 1);
    assert.equal((await organizationOp(admin, 'accept-invites')).acceptedCount, 0);
    assert.equal((await sendOrganizationInvite(admin, organizationId, outsider, 'owner')).code, 'forbidden');
    assert.equal((await organizationOp(admin, 'member-role', { organizationId, userId: viewer, role: 'owner' })).code, 'forbidden');
    assert.equal((await organizationOp(admin, 'member-remove', { organizationId, userId: owner })).code, 'forbidden');
    assert.equal((await organizationOp(admin, 'update', { organizationId, delete: true })).code, 'forbidden');
    assert.equal((await organizationOp(admin, 'update', { organizationId, name: 'Renamed' })).name, 'Renamed');
    assert.equal((await sendOrganizationInvite(viewer, organizationId, outsider)).code, 'forbidden');
    await assert.rejects(organizationOp(owner, 'member-remove', { organizationId, userId: owner }), /ORGANIZATION_LAST_OWNER_REQUIRED/);
    assert.equal((await inspect(owner)).supportReason, 'organization_last_owner');
    assert.equal((await start(owner, (await inspect(owner)).scopeToken)).code, 'support');
    assert.equal((await organizationOp(owner, 'member-role', { organizationId, userId: admin, role: 'owner' })).code, 'ok');
    const intent = await start(owner, (await inspect(owner)).scopeToken);
    assert.equal(intent.code, 'started');
    await mark(owner, intent.attemptId);
    await query('insert into api_rate_limits(rate_key) values ($1)', [`organization:invite:${owner}:127.0.0.1`]);
    await hardDelete(owner);
    assert.equal(await scalar('select count(*)::int from api_rate_limits where rate_key=$1',
      [`organization:invite:${owner}:127.0.0.1`]), 0);
    assert.equal(await scalar("select count(*)::int from organization_members where organization_id=$1 and role='owner'", [organizationId]), 1);
    assert.equal(await scalar('select name from organizations where id=$1', [organizationId]), 'Renamed');
  });

  await t.test('expired invites free seats and acceptance matches the verified account email', async () => {
    const owner = await user(), expired = await user(), recipient = await user();
    const { organizationId } = await organizationOp(owner, 'create', { name: 'Two seats' });
    await query('update organizations set seat_limit=2 where id=$1', [organizationId]);
    const { inviteId } = await sendOrganizationInvite(owner, organizationId, expired);
    await query("update organization_invites set expires_at=now()-interval '1 day' where id=$1", [inviteId]);
    assert.equal((await sendOrganizationInvite(owner, organizationId, recipient)).code, 'ok');
    assert.equal((await organizationOp(expired, 'accept-invites')).acceptedCount, 0);
    assert.equal((await organizationOp(recipient, 'accept-invites')).acceptedCount, 1);
  });

  await t.test('only the sole member can close a project-free organisation without billing', async () => {
    const owner = await user(), guest = await user();
    const { organizationId } = await organizationOp(owner, 'create', { name: 'Close workspace' });
    const close = () => organizationOp(owner, 'update', { organizationId, delete: true });
    assert.equal((await inspect(owner)).supportReason, 'organization_last_owner');
    await sendOrganizationInvite(owner, organizationId, guest);
    await organizationOp(guest, 'accept-invites');
    assert.equal((await close()).code, 'organization_has_members');
    await organizationOp(owner, 'member-remove', { organizationId, userId: guest });
    await query("update organizations set stripe_customer_id='cus_fixture' where id=$1", [organizationId]);
    assert.equal((await close()).code, 'organization_has_billing');
    await query('update organizations set stripe_customer_id=null where id=$1', [organizationId]);
    const projectId = await project(owner);
    await organizationOp(owner, 'assign-project', { organizationId, projectId });
    assert.equal((await close()).code, 'organization_has_projects');
    await query('delete from projects where id=$1', [projectId]);
    await sendOrganizationInvite(owner, organizationId, await user());
    assert.equal((await close()).deleted, true);
    assert.equal(await scalar('select count(*)::int from organization_invites where organization_id=$1', [organizationId]), 0);
    assert.equal((await inspect(owner)).code, 'eligible');
  });

  await t.test('last owner can recover an interrupted deletion without discarding verified billing', async () => {
    const owner = await user(), coOwner = await user(), replacement = await user();
    const { organizationId } = await organizationOp(owner, 'create', { name: 'Recovery workspace' });
    for (const [recipient, role] of [[coOwner, 'owner'], [replacement, 'member']]) {
      await sendOrganizationInvite(owner, organizationId, recipient, role);
      assert.equal((await organizationOp(recipient, 'accept-invites')).acceptedCount, 1);
    }
    const consent = await inspect(owner);
    const intent = await start(owner, consent.scopeToken);
    assert.equal((await mark(owner, intent.attemptId)).code, 'billing_verified');
    await organizationOp(coOwner, 'member-remove', { organizationId, userId: coOwner });
    const handover = () => organizationOp(owner, 'member-role', { organizationId, userId: replacement, role: 'owner' });
    assert.equal((await inspect(owner)).supportReason, 'organization_last_owner');
    assert.equal((await handover()).code, 'deletion_in_progress');
    await release(owner, intent.attemptId);
    const replacementIntent = await start(replacement, (await inspect(replacement)).scopeToken);
    await release(replacement, replacementIntent.attemptId);
    assert.equal((await handover()).code, 'deletion_in_progress');
    await query('delete from account_deletion_requests where user_id=$1', [replacement]);
    assert.equal((await organizationOp(owner, 'update', { organizationId, name: 'Blocked' })).code, 'deletion_in_progress');
    assert.equal((await handover()).code, 'ok');
    const refreshed = await inspect(owner);
    assert.equal(refreshed.stage, 'billing_verified');
    assert.equal((await start(owner, consent.scopeToken)).code, 'scope_changed');
    assert.equal((await start(owner, refreshed.scopeToken)).stage, 'billing_verified');
    await hardDelete(owner);
    assert.equal(await scalar('select role from organization_members where user_id=$1', [replacement]), 'owner');
  });

  await t.test('an expired deletion lease still permits closing an eligible workspace', async () => {
    const owner = await user(), coOwner = await user();
    const { organizationId } = await organizationOp(owner, 'create', { name: 'Closure recovery' });
    await sendOrganizationInvite(owner, organizationId, coOwner, 'owner');
    await organizationOp(coOwner, 'accept-invites');
    const intent = await start(owner, (await inspect(owner)).scopeToken);
    assert.equal(intent.code, 'started');
    await organizationOp(coOwner, 'member-remove', { organizationId, userId: coOwner });
    const close = () => organizationOp(owner, 'update', { organizationId, delete: true });
    assert.equal((await close()).code, 'deletion_in_progress');
    await query("update account_deletion_requests set leased_until=now()-interval '1 second' where user_id=$1", [owner]);
    assert.equal((await close()).deleted, true);
    const eligible = await inspect(owner);
    assert.equal(eligible.reference, intent.reference);
    assert.equal((await start(owner, eligible.scopeToken)).code, 'started');
  });

  await t.test('revocation releases seats and losing invite authority revokes pending invitations', async () => {
    const owner = await user(), admin = await user(), recipient = await user(), next = await user();
    const { organizationId } = await organizationOp(owner, 'create', { name: 'Invite authority' });
    await query('update organizations set seat_limit=3 where id=$1', [organizationId]);
    await sendOrganizationInvite(owner, organizationId, admin, 'admin');
    await organizationOp(admin, 'accept-invites');
    const { inviteId } = await sendOrganizationInvite(owner, organizationId, recipient, 'owner');
    const revoke = actor => organizationOp(actor, 'invite-revoke', { organizationId, inviteId });
    assert.equal((await revoke(admin)).code, 'forbidden');
    assert.equal((await revoke(owner)).code, 'ok');
    assert.equal((await revoke(owner)).code, 'ok');
    assert.equal((await organizationOp(recipient, 'accept-invites')).acceptedCount, 0);
    const pending = await sendOrganizationInvite(admin, organizationId, next, 'admin');
    assert.equal(pending.code, 'ok');
    await organizationOp(owner, 'member-role', { organizationId, userId: admin, role: 'member' });
    assert.ok(await scalar('select revoked_at from organization_invites where id=$1', [pending.inviteId]));
    await query('update organization_invites set revoked_at=null where id=$1', [pending.inviteId]);
    assert.equal((await organizationOp(next, 'accept-invites')).acceptedCount, 0);
    assert.ok(await scalar('select revoked_at from organization_invites where id=$1', [pending.inviteId]));
    assert.equal((await sendOrganizationInvite(owner, organizationId, recipient)).code, 'ok');
  });

  await t.test('account deletion removes recipient details and revokes unaccepted invites the account issued', async () => {
    const owner = await user(), leaving = await user(), invited = await user();
    let { organizationId } = await organizationOp(owner, 'create', { name: 'Member departure' });
    const { inviteId: accepted } = await sendOrganizationInvite(owner, organizationId, leaving, 'admin');
    await organizationOp(leaving, 'accept-invites');
    const { inviteId: issued } = await sendOrganizationInvite(leaving, organizationId, invited);
    ({ organizationId } = await organizationOp(owner, 'create', { name: 'Pending recipient' }));
    await query('update organizations set seat_limit=2 where id=$1', [organizationId]);
    const { inviteId: pending } = await sendOrganizationInvite(owner, organizationId, leaving);
    const intent = await start(leaving, (await inspect(leaving)).scopeToken);
    await mark(leaving, intent.attemptId);
    await hardDelete(leaving);
    assert.deepEqual(await query('select member_email, accepted_by_user_id from organization_invites where id=$1', [accepted]),
      [{ member_email: '', accepted_by_user_id: null }]);
    assert.deepEqual(await query('select id from organization_invites where id=$1', [pending]), []);
    assert.ok(await scalar('select revoked_at from organization_invites where id=$1', [issued]));
    assert.equal((await organizationOp(invited, 'accept-invites')).acceptedCount, 0);
    assert.equal((await sendOrganizationInvite(owner, organizationId, invited)).code, 'ok');
  });

  await t.test('guarded Auth deletion waits for an in-flight invitation to its email and removes it', { skip: !db.native }, async () => {
    const owner = await user(), leaving = await user();
    const { organizationId } = await organizationOp(owner, 'create', { name: 'Invite cleanup race' });
    const intent = await start(leaving, (await inspect(leaving)).scopeToken);
    await mark(leaving, intent.attemptId);
    const issuer = await db.connection(), deleter = await db.connection();
    let pending;
    try {
      await issuer.query('begin');
      const result = await issuer.query(organizationSql, [
        owner, 'invite', JSON.stringify({ organizationId, email: email(leaving), role: 'member' }),
      ]);
      const { code, inviteId } = result.rows[0].result;
      assert.equal(code, 'ok');
      const { rows: [{ pid }] } = await deleter.query('select pg_backend_pid() as pid');
      pending = deleter.query('delete from auth.users where id=$1 returning id', [leaving]);
      void pending.catch(() => {});
      let waits = false;
      for (let attempt = 0; attempt < 80 && !waits; attempt++) {
        waits = await scalar("select wait_event_type='Lock' and wait_event='advisory' from pg_stat_activity where pid=$1", [pid]);
        if (!waits) await delay(20);
      }
      assert.ok(waits, 'Auth deletion must wait for the recipient invitation lock');
      await issuer.query('commit');
      assert.deepEqual((await pending).rows, [{ id: leaving }]);
      assert.deepEqual(await query('select id from organization_invites where id=$1', [inviteId]), []);
    } finally {
      await issuer.query('rollback');
      await pending?.catch(() => {});
      await Promise.all([issuer.close(), deleter.close()]);
    }
  });

  await t.test('only organisation owners and admins can permanently delete its projects', async () => {
    const owner = await user(), admin = await user(), member = await user(), viewer = await user();
    const { organizationId } = await organizationOp(owner, 'create', { name: 'Project deletion roles' });
    for (const [actor, role] of [[admin, 'admin'], [member, 'member'], [viewer, 'viewer']]) {
      await sendOrganizationInvite(owner, organizationId, actor, role);
      await organizationOp(actor, 'accept-invites');
    }
    const remove = (actor, projectId) => db.transaction(async session => {
      await session.query("select set_config('request.jwt.claim.sub', $1, true)", [actor]);
      await session.exec('set local role authenticated');
      return (await session.query('delete from projects where id=$1 returning id', [projectId])).rows;
    });
    const projectId = await project(owner);
    assert.equal((await organizationOp(owner, 'assign-project', { organizationId, projectId })).code, 'ok');
    assert.deepEqual(await remove(member, projectId), []);
    assert.deepEqual(await remove(viewer, projectId), []);
    assert.deepEqual(await remove(admin, projectId), [{ id: projectId }]);
    const other = await project(admin);
    assert.equal((await organizationOp(admin, 'assign-project', { organizationId, projectId: other })).code, 'ok');
    assert.deepEqual(await remove(owner, other), [{ id: other }]);
    const personal = await project(member);
    assert.deepEqual(await remove(member, personal), [{ id: personal }]);
  });

  await t.test('transfers protect household data, enforce the workspace plan, and retain manual tasks', async () => {
    const owner = await user(), peer = await user();
    const { organizationId } = await organizationOp(owner, 'create', { name: 'Operations' });
    const transfer = projectId => organizationOp(owner, 'assign-project', { organizationId, projectId });
    const shopping = await project(owner);
    await query("update projects set name='Shopping List' where id=$1", [shopping]);
    assert.equal((await transfer(shopping)).code, 'household_project');
    await query("update projects set name='Family' where id=$1", [shopping]);
    await query('insert into baby_profiles(user_id,household_project_id) values ($1,$2)', [owner, shopping]);
    assert.equal((await transfer(shopping)).code, 'household_project');
    const shared = await project(owner);
    await invite(owner, peer, shared);
    assert.equal((await transfer(shared)).code, 'shared_project');
    const personal = await project(owner);
    assert.equal((await organizationOp(peer, 'assign-project', { organizationId, projectId: personal })).code, 'forbidden');
    await assert.rejects(db.transaction(async session => {
      await session.query("select set_config('request.jwt.claim.sub',$1,true), set_config('pmw.organization_project_transfer',$2,true)", [owner, personal]);
      await session.exec('set local role authenticated');
      await session.query('update projects set organization_id=$1 where id=$2', [organizationId, personal]);
    }), /PROJECT_ORGANIZATION_IMMUTABLE/);
    await query("update user_profiles set plan='pro' where id=$1", [owner]);
    await query('update projects set tasks=(select jsonb_agg(i) from generate_series(1,36) i) where id=$1', [personal]);
    assert.equal((await transfer(personal)).code, 'project_task_limit');
    await query("update organizations set plan='pro' where id=$1", [organizationId]);
    await query('insert into manual_todos(user_id,project_id) values ($1,$2)', [owner, personal]);
    assert.equal((await transfer(personal)).code, 'ok');
    assert.equal((await transfer(personal)).code, 'ok');
    assert.equal(await scalar('select organization_id from projects where id=$1', [personal]), organizationId);
    assert.equal(await scalar('select count(*)::int from manual_todos where project_id=$1', [personal]), 1);
    await sendOrganizationInvite(owner, organizationId, peer, 'owner');
    await organizationOp(peer, 'accept-invites');
    assert.equal((await inspect(owner)).supportReason, 'organization_owned_data');
    assert.equal((await organizationOp(owner, 'update', { organizationId, delete: true })).code, 'organization_has_projects');

    // The author still has both personal slots consumed by the other two projects.
    await query("update user_profiles set plan='starter' where id=$1", [owner]);
    const third = await project(owner);
    await assert.rejects(project(owner), /PROJECT_QUOTA_EXCEEDED:3/);
    assert.equal((await transfer(third)).code, 'ok');
    await query("update organizations set plan='starter' where id=$1", [organizationId]);
    assert.equal((await transfer(await project(owner))).code, 'ok');
    assert.equal((await transfer(await project(owner))).code, 'project_limit');
  });

  await t.test('concurrent requests for the last seat commit at most one reservation', { skip: !db.native }, async () => {
    const owner = await user(), firstUser = await user(), secondUser = await user();
    const { organizationId } = await organizationOp(owner, 'create', { name: 'One remaining seat' });
    await query('update organizations set seat_limit=2 where id=$1', [organizationId]);
    const first = await db.connection();
    const second = await db.connection();
    let pending;
    try {
      await first.query('begin');
      const input = recipient => JSON.stringify({ organizationId, email: email(recipient), role: 'member' });
      assert.equal((await first.query(organizationSql, [owner, 'invite', input(firstUser)])).rows[0].result.code, 'ok');
      const { rows: [{ pid }] } = await second.query('select pg_backend_pid() as pid');
      pending = second.query(organizationSql, [owner, 'invite', input(secondUser)]);
      void pending.catch(() => {});
      let waits = false;
      for (let attempt = 0; attempt < 80 && !waits; attempt++) {
        waits = await scalar("select wait_event_type = 'Lock' from pg_stat_activity where pid=$1", [pid]);
        if (!waits) await delay(20);
      }
      assert.ok(waits, 'second seat reservation must wait for the organisation lock');
      await first.query('commit');
      assert.equal((await pending).rows[0].result.code, 'seat_limit');
      assert.equal(await scalar('select count(*)::int from organization_invites where organization_id=$1', [organizationId]), 1);
    } finally {
      await first.query('rollback');
      await pending?.catch(() => {});
      await Promise.all([first.close(), second.close()]);
    }
  });

  await t.test('active plan links block transfer and historical return receipts do not', async () => {
    const owner = await user(), projectId = await project(owner);
    const { organizationId } = await organizationOp(owner, 'create', { name: 'Plan link workspace' });
    const transfer = () => organizationOp(owner, 'assign-project', { organizationId, projectId });
    const link = { projectId, taskId: 1 };
    for (const [field, linked, returned] of [
      ['tasks', [{ id: 1, originRef: link }], [{ id: 1, originRef: null }]],
      ['registers', { actions: [{ projectPlanLink: link }] }, { actions: [{ projectPlanLastLink: link }] }],
      ['tracker', [{ projectPlanLink: link }], [{ projectPlanLastLink: link }]],
    ]) {
      await query(`update projects set ${field}=$2::jsonb where id=$1`, [projectId, JSON.stringify(linked)]);
      assert.equal((await transfer()).code, 'linked_plan_tasks', field);
      assert.equal(await scalar('select organization_id from projects where id=$1', [projectId]), null);
      await query(`update projects set ${field}=$2::jsonb where id=$1`, [projectId, JSON.stringify(returned)]);
    }
    const todoId = await scalar('insert into manual_todos(user_id,project_id,meta) values ($1,$2,$3::jsonb) returning id',
      [owner, projectId, JSON.stringify({ projectPlanLink: link })]);
    assert.equal((await transfer()).code, 'linked_plan_tasks');
    await query('update manual_todos set meta=$2::jsonb where id=$1',
      [todoId, JSON.stringify({ projectPlanLink: null, projectPlanLastLink: link })]);
    assert.equal((await transfer()).code, 'ok');
  });

  await t.test('a household link waiting behind a project move is rejected after the move commits', { skip: !db.native }, async () => {
    const owner = await user(), projectId = await project(owner);
    const { organizationId } = await organizationOp(owner, 'create', { name: 'Concurrent transfer' });
    const mover = await db.connection();
    const writer = await db.connection();
    let pending;
    try {
      await mover.query('begin');
      assert.equal((await mover.query(organizationSql, [
        owner, 'assign-project', JSON.stringify({ organizationId, projectId }),
      ])).rows[0].result.code, 'ok');
      const { rows: [{ pid }] } = await writer.query('select pg_backend_pid() as pid');
      pending = assert.rejects(writer.query('insert into baby_profiles(user_id,household_project_id) values ($1,$2)',
        [owner, projectId]), /ORGANIZATION_PROJECT_LEGACY_LINK/);
      void pending.catch(() => {});
      let waits = false;
      for (let attempt = 0; attempt < 80 && !waits; attempt++) {
        waits = await scalar("select wait_event_type = 'Lock' from pg_stat_activity where pid=$1", [pid]);
        if (!waits) await delay(20);
      }
      assert.ok(waits, 'new household link must wait for the project lock');
      await mover.query('commit');
      await pending;
      assert.equal(await scalar('select count(*)::int from baby_profiles where household_project_id=$1', [projectId]), 0);
    } finally {
      await mover.query('rollback');
      await pending?.catch(() => {});
      await Promise.all([mover.close(), writer.close()]);
    }
  });
});
