import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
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
